import { AnimatePresence } from 'motion/react';
import { PostRow } from '@/components/PostRow';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Post } from '@/lib/api';

export function Upcoming({ posts, onOpen }: { posts: Post[]; onOpen: (p: Post) => void }) {
  const list = posts.filter((p) => p.deliveries.some((d) => d.stage !== 'published'));
  return (
    <Card>
      <CardHeader><CardTitle>Upcoming</CardTitle></CardHeader>
      <CardContent>
        {list.length ? (
          <ul className="max-h-72 space-y-2 overflow-y-auto pr-1"><AnimatePresence initial={false}>{list.map((p, i) => <PostRow key={p.id} post={p} index={i} showDate onOpen={onOpen} />)}</AnimatePresence></ul>
        ) : (
          <p className="text-sm text-muted-foreground">Nothing waiting to publish.</p>
        )}
      </CardContent>
    </Card>
  );
}
