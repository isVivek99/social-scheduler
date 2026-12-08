import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { Toaster, toast } from 'sonner';
import { Calendar } from '@/components/Calendar';
import { AccountMenu } from '@/components/AccountMenu';
import { Compose } from '@/components/Compose';
import { PostPreview } from '@/components/PostPreview';
import { Upcoming } from '@/components/Upcoming';
import { Badge } from '@/components/ui/badge';
import { api, groupPosts, platformNames, type Account, type Config, type Post, type Row } from '@/lib/api';

export default function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  // The chosen account lives in the address (?account=2), so a refresh or a shared link keeps it.
  const [second, setSecond] = useState(() => new URLSearchParams(location.search).get('account') === '2');
  useEffect(() => {
    const u = new URL(location.href);
    if (second) u.searchParams.set('account', '2');
    else u.searchParams.delete('account');
    history.replaceState(null, '', u);
  }, [second]);
  const [rows, setRows] = useState<Row[]>([]);
  const [date, setDate] = useState(() => new Date());
  const [day, setDay] = useState<Date | null>(null);
  const [open, setOpen] = useState<Post | null>(null);
  const [view, setView] = useState<'week' | 'month'>('week');
  const calendarRef = useRef<HTMLDivElement>(null);
  const failed = useRef(false);
  const posts = useMemo(() => groupPosts(rows), [rows]);
  // Lists and calendar show only the selected account's deliveries (vivek_l99 = platforms ending in 2).
  const visible = useMemo(
    () => posts.map((p) => ({ ...p, deliveries: p.deliveries.filter((d) => d.platform.endsWith('2') === second) })).filter((p) => p.deliveries.length),
    [posts, second],
  );

  const refresh = useCallback(() =>
    api<Row[]>('/api/posts')
      .then((r) => { failed.current = false; setRows(r); })
      .catch((e: Error) => {
        if (!failed.current) toast.error(e.message); // once per failure streak, not every poll
        failed.current = true;
      }), []);
  useEffect(() => {
    api<Config>('/api/config').then(setConfig).catch(() => {});
    api<Account[]>('/api/accounts').then(setAccounts).catch(() => {});
    refresh();
    // Poll only while visible; refresh on return so the view is never stale.
    const tick = () => document.visibilityState === 'visible' && refresh();
    const t = setInterval(tick, 45000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [refresh]);

  const mode = !config
    ? 'Loading…'
    : config.preview
      ? 'Local preview · publishing paused'
      : config.connected.length
        ? config.connected.length + ' connected'
        : 'None connected';
  // Full list in the hover tooltip so the pill stays small.
  const detail = config?.connected.map((p) => platformNames[p] ?? p) ?? [];

  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto max-w-6xl px-4 py-6">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid size-9 place-items-center rounded-lg bg-primary font-bold text-primary-foreground">S</div>
            <div>
              <div className="font-semibold leading-tight">SkipTheSub</div>
              <div className="text-xs text-muted-foreground">Publishing desk</div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="group relative" tabIndex={0}>
              <Badge className="cursor-default select-none">{mode}</Badge>
              {detail.length > 0 && !config?.preview && (
                <div role="tooltip" className="pointer-events-none invisible absolute right-0 top-full z-20 mt-2 rounded-lg border bg-card px-3 py-2 text-xs opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100">
                  {detail.map((d) => <div key={d} className="whitespace-nowrap">{d}</div>)}
                </div>
              )}
            </div>
            <AccountMenu accounts={accounts} config={config} second={second} onChange={setSecond} />
          </div>
        </header>
        <main className="grid gap-6 lg:grid-cols-2 lg:items-start">
          <Compose
            config={config}
            second={second}
            day={day}
            account={accounts.find((a) => a.platform === (second ? 'instagram2' : 'instagram'))}
            taken={visible.filter((p) => p.deliveries.some((d) => d.stage !== 'attention')).map((p) => p.scheduled)}
            onScheduled={(when) => {
              setDate(when);
              refresh();
            }}
          />
          <div className="space-y-6">
            <div ref={calendarRef} className="scroll-mt-6">
              <Calendar posts={visible} date={date} onDate={setDate} onOpen={setOpen} onCompose={setDay} view={view} setView={setView} />
            </div>
            <Upcoming posts={visible} onOpen={setOpen} onViewAll={() => { setView('month'); calendarRef.current?.scrollIntoView({ behavior: 'smooth' }); }} />
          </div>
        </main>
      </div>
      <PostPreview accounts={accounts} post={open ? (posts.find((p) => p.id === open.id) ?? null) : null} onClose={() => setOpen(null)} onChanged={refresh} />
      <Toaster theme="dark" />
    </MotionConfig>
  );
}
