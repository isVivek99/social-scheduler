import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { Account, Config } from '@/lib/api';

// shortcut: two fixed accounts; make this a list from the API when a third is added.
export const accountList = [
  { second: false, platform: 'instagram', name: 'skipthesub' },
  { second: true, platform: 'instagram2', name: 'vivek_l99' },
];

function Avatar({ src, name }: { src?: string | null; name: string }) {
  const [bad, setBad] = useState(false);
  return src && !bad ? (
    <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBad(true)} className="size-7 rounded-full object-cover" />
  ) : (
    <span className="grid size-7 place-items-center rounded-full bg-primary text-xs font-bold uppercase text-primary-foreground">{name[0]}</span>
  );
}

export function AccountMenu({ accounts, config, second, onChange }: { accounts: Account[]; config: Config | null; second: boolean; onChange: (second: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const info = (a: (typeof accountList)[number]) => {
    const live = accounts.find((x) => x.platform === a.platform);
    return { name: live?.username || a.name, picture: live?.picture, ok: !config || config.preview || config.connected.includes(a.platform) };
  };
  const current = info(accountList.find((a) => a.second === second)!);
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring">
        <Avatar src={current.picture} name={current.name} />
        {current.name}
        <ChevronDown className="size-4 text-muted-foreground" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-20 mt-2 w-60 rounded-lg border bg-card p-1 shadow-lg">
          {accountList.map((a) => {
            const i = info(a);
            return (
              <button key={a.platform} type="button" role="menuitemradio" aria-checked={a.second === second} disabled={!i.ok} onClick={() => { onChange(a.second); setOpen(false); }} className="flex w-full items-center gap-3 rounded-md p-2 text-left text-sm hover:bg-accent disabled:opacity-50">
                <Avatar src={i.picture} name={i.name} />
                <span className="flex-1">{i.name}{!i.ok && <small className="block text-xs text-muted-foreground">Not connected</small>}</span>
                {a.second === second && <Check className="size-4" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
