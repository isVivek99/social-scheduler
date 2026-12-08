import { useEffect, useState } from 'react';
import { Heart, MessageCircle, MoreHorizontal, Repeat2, Send, Share2, ThumbsDown, ThumbsUp } from 'lucide-react';
import { PlatformIcon } from '@/components/PlatformIcon';

type Props = { platforms: string[]; video?: string; cover?: string; caption: string; title: string; name: string; picture?: string | null };
const label: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube' };

function Avatar({ picture, name }: { picture?: string | null; name: string }) {
  return picture ? (
    <img src={picture} alt="" referrerPolicy="no-referrer" className="size-7 rounded-full object-cover ring-1 ring-white/40" />
  ) : (
    <span className="grid size-7 place-items-center rounded-full bg-primary text-xs font-bold uppercase text-primary-foreground">{name[0]}</span>
  );
}
const Rail = ({ items }: { items: [React.ElementType, string][] }) => (
  <div className="absolute bottom-16 right-2 flex flex-col items-center gap-3 text-white">
    {items.map(([Icon, n], i) => (
      <div key={i} className="flex flex-col items-center text-[10px]"><Icon className="size-5 drop-shadow" />{n}</div>
    ))}
  </div>
);

// Rough look of the reel on each app, so the caption cut-off and cover can be checked before scheduling.
export function PlatformPreview({ platforms, video, cover, caption, title, name, picture }: Props) {
  const [tab, setTab] = useState(platforms[0]);
  useEffect(() => { if (!platforms.includes(tab)) setTab(platforms[0]); }, [platforms, tab]);
  if (!platforms.length || !tab) return null;
  const text = tab === 'youtube' ? title : caption;
  return (
    <div className="space-y-2">
      <div className="flex gap-1" role="tablist" aria-label="Preview">
        {platforms.map((p) => (
          <button key={p} type="button" role="tab" aria-selected={tab === p} onClick={() => setTab(p)} className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs ${tab === p ? 'border-primary text-foreground' : 'text-muted-foreground'}`}>
            <PlatformIcon platform={p} className="size-3.5" />{label[p]}
          </button>
        ))}
      </div>
      <div className="relative mx-auto aspect-[9/16] w-56 overflow-hidden rounded-2xl border bg-black text-white shadow-lg">
        {video ? (
          <video key={video} src={video} poster={cover} muted loop autoPlay playsInline className="absolute inset-0 size-full object-cover" />
        ) : cover ? (
          <img src={cover} alt="" className="absolute inset-0 size-full object-cover" />
        ) : (
          <div className="absolute inset-0 grid place-items-center text-xs text-white/50">Choose a video to preview</div>
        )}
        <div className="absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/60 to-transparent px-3 py-2 text-sm font-semibold">
          <span>{tab === 'youtube' ? 'Shorts' : 'Reels'}</span>
          {tab === 'instagram' && <MoreHorizontal className="size-4" />}
        </div>
        <div className="absolute inset-x-0 bottom-0 space-y-1.5 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 pr-10 pt-10 text-xs">
          <div className="flex items-center gap-2">
            <Avatar picture={picture} name={name} />
            <span className="truncate font-semibold">{tab === 'youtube' ? '@' + name : name}</span>
            {tab === 'youtube' ? (
              <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-black">Subscribe</span>
            ) : (
              <span className="rounded-md border border-white/70 px-1.5 py-0.5 text-[10px] font-semibold">Follow</span>
            )}
          </div>
          {text && <p className={`whitespace-pre-line break-words ${tab === 'youtube' ? 'line-clamp-2 font-medium' : 'line-clamp-2'}`}>{text}</p>}
        </div>
        <Rail
          items={
            tab === 'instagram'
              ? [[Heart, '1.2K'], [MessageCircle, '48'], [Send, '']]
              : tab === 'facebook'
                ? [[ThumbsUp, '1.2K'], [MessageCircle, '48'], [Share2, '']]
                : [[ThumbsUp, '1.2K'], [ThumbsDown, ''], [MessageCircle, '48'], [Repeat2, '']]
          }
        />
      </div>
      <p className="text-center text-xs text-muted-foreground">Approximate look. Each app crops and cuts text a little differently.</p>
    </div>
  );
}
