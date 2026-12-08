import { PlatformIcon } from '@/components/PlatformIcon';
import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { PostRow } from '@/components/PostRow';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { platformNames, type Post } from '@/lib/api';

const dayKey = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const weekStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));

export function Calendar({ posts, date, onDate, onOpen, onCompose }: { posts: Post[]; date: Date; onDate: (d: Date) => void; onOpen: (p: Post) => void; onCompose: (d: Date) => void }) {
  const [view, setView] = useState<'week' | 'month'>('week');
  const month = view === 'month';
  const first = month ? weekStart(new Date(date.getFullYear(), date.getMonth(), 1)) : weekStart(date);
  const days = Array.from({ length: month ? 42 : 7 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const on = (d: Date) => posts.filter((p) => dayKey(new Date(p.scheduled)) === dayKey(d));
  const errors = (ps: Post[]) => ps.flatMap((p) => p.deliveries.filter((x) => x.stage === 'attention').map((x) => (platformNames[x.platform] ?? x.platform) + ': ' + (x.error ?? 'Needs attention')));
  const shift = (n: number) => {
    if (!month) return onDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7 * n));
    const last = new Date(date.getFullYear(), date.getMonth() + n + 1, 0).getDate();
    onDate(new Date(date.getFullYear(), date.getMonth() + n, Math.min(date.getDate(), last)));
  };
  const pick = (d: Date) => {
    onDate(d);
    if (!on(d).length) onCompose(d);
  };
  const today = on(date);
  const unit = month ? 'month' : 'week';
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>{date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</CardTitle>
        <div className="flex flex-wrap gap-1">
          <div className="relative flex rounded-md border p-0.5" role="group" aria-label="Calendar view">
            {(['week', 'month'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className="relative rounded px-2.5 py-1 text-xs capitalize outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
                {view === v && <motion.span layoutId="view" className="absolute inset-0 rounded bg-primary" transition={{ type: 'spring', stiffness: 400, damping: 30 }} />}
                <span className={`relative ${view === v ? 'text-primary-foreground' : 'text-muted-foreground'}`}>{v}</span>
              </button>
            ))}
          </div>
          <Button variant="outline" size="icon" aria-label={'Previous ' + unit} onClick={() => shift(-1)}><ChevronLeft /></Button>
          <Button variant="outline" size="sm" onClick={() => onDate(new Date())}>Today</Button>
          <Button variant="outline" size="icon" aria-label={'Next ' + unit} onClick={() => shift(1)}><ChevronRight /></Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {month && (
          <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground">
            {days.slice(0, 7).map((d) => <span key={d.getDay()}>{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>)}
          </div>
        )}
        <div className="grid grid-cols-7 gap-1">
          {days.map((d) => {
            const sel = dayKey(d) === dayKey(date);
            const ps = on(d);
            const bad = errors(ps);
            const out = month && d.getMonth() !== date.getMonth();
            const fg = sel ? 'text-primary-foreground' : '';
            return (
              <motion.button
                key={dayKey(d)}
                whileTap={{ scale: 0.94 }}
                whileHover={{ y: -1 }}
                aria-pressed={sel}
                aria-label={d.toDateString() + (ps.length ? ', ' + ps.length + ' scheduled' : '') + (bad.length ? ', needs attention' : '')}
                title={bad.join('\n') || undefined}
                onClick={() => pick(d)}
                className={`relative flex flex-col items-center rounded-md text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring ${month ? 'min-h-14 py-1.5' : 'py-2'} ${out ? 'opacity-40' : ''}`}
              >
                {sel && <motion.span layoutId="day" className="absolute inset-0 rounded-md bg-primary" transition={{ type: 'spring', stiffness: 400, damping: 30 }} />}
                {!month && <span className={`relative ${sel ? fg : 'text-muted-foreground'}`}>{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>}
                <b className={`relative text-base ${fg}`}>{d.getDate()}</b>
                {bad.length > 0 && <span className="absolute right-1 top-1 size-2 rounded-full bg-red-500 ring-2 ring-background" />}
                <span className={`relative mt-1 flex min-h-1.5 flex-wrap justify-center gap-0.5 ${fg}`}>
                  {!month && ps.length > 0 && <span className={`size-1.5 rounded-full ${sel ? 'bg-primary-foreground' : 'bg-primary'}`} />}
                  {month && (ps.length > 3 ? <span>{ps.length} posts</span> : ps.map((p) => p.deliveries.map((x) => <PlatformIcon key={p.id + x.platform} platform={x.platform} className="size-3.5" />)))}
                </span>
              </motion.button>
            );
          })}
        </div>
        {today.length ? (
          <ul className="max-h-48 space-y-2 overflow-y-auto pr-1"><AnimatePresence initial={false} mode="popLayout">{today.map((p, i) => <PostRow key={p.id} post={p} index={i} onOpen={onOpen} />)}</AnimatePresence></ul>
        ) : (
          <p className="text-sm text-muted-foreground">No posts scheduled for this day.</p>
        )}
      </CardContent>
    </Card>
  );
}
