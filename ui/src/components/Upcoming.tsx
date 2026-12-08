import { useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { PostRow } from '@/components/PostRow';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Post } from '@/lib/api';

export function Upcoming({ posts, onOpen }: { posts: Post[]; onOpen: (p: Post) => void }) {
  const [tab, setTab] = useState<'upcoming' | 'published'>('upcoming');
  const done = (p: Post) => p.deliveries.every((d) => d.stage === 'published');
  // Upcoming soonest first; published newest first.
  const list = tab === 'upcoming' ? posts.filter((p) => !done(p)) : posts.filter(done).reverse();
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>{tab === 'upcoming' ? 'Upcoming' : 'Published'}</CardTitle>
        <div className="flex rounded-md border p-0.5" role="tablist" aria-label="Post list">
          {(['upcoming', 'published'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded px-2.5 py-1 text-xs capitalize outline-none focus-visible:ring-[3px] focus-visible:ring-ring ${tab === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
              {t}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        {list.length ? (
          <ul className="max-h-64 space-y-2 overflow-y-auto pr-1"><AnimatePresence initial={false}>{list.map((p, i) => <PostRow key={p.id} post={p} index={i} showDate onOpen={onOpen} />)}</AnimatePresence></ul>
        ) : (
          <p className="text-sm text-muted-foreground">{tab === 'upcoming' ? 'Nothing waiting to publish.' : 'Nothing published yet.'}</p>
        )}
      </CardContent>
    </Card>
  );
}
