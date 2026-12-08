import { PlatformIcon } from '@/components/PlatformIcon';
import { motion } from 'motion/react';
import { Badge } from '@/components/ui/badge';
import { isTrial, platformNames, stageInfo, type Post } from '@/lib/api';

export function PostRow({ post, index, showDate, onOpen }: { post: Post; index: number; showDate?: boolean; onOpen: (post: Post) => void }) {
  const when = new Date(post.scheduled);
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0, transition: { delay: index * 0.04 } }}
      exit={{ opacity: 0, scale: 0.97 }}
      className="rounded-lg border"
    >
      <button type="button" onClick={() => onOpen(post)} className="block w-full rounded-lg px-3 py-2 text-left outline-none hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring">
      <div className="text-xs text-muted-foreground">
        {showDate ? when.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' : ''}
        {when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
      </div>
      <div className="mt-0.5 truncate text-sm font-medium" title={post.title}>{post.title}</div>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {post.deliveries.some((d) => isTrial(post, d.platform)) && <Badge tone="trial">🧪 Trial reel · non-followers first</Badge>}
        {post.deliveries.map((d) => {
          const { label, tone } = stageInfo(d.stage);
          return (
            <Badge key={d.platform} tone={tone}>
              {tone === 'active' && (
                <motion.span
                  className="size-1.5 rounded-full bg-current"
                  animate={{ opacity: [1, 0.3, 1] }}
                  transition={{ duration: 1.4, repeat: Infinity }}
                />
              )}
              <PlatformIcon platform={d.platform} className="size-3.5" />
              {platformNames[d.platform] ?? d.platform} · {label}
            </Badge>
          );
        })}
      </div>
      {post.deliveries.some((d) => d.url) && (
        <div className="flex flex-wrap gap-3 px-3 pb-2 text-xs">
          {post.deliveries.map((d) => d.url && (
            <a key={d.platform} href={d.url} target="_blank" rel="noreferrer" className="text-muted-foreground underline underline-offset-2 hover:text-foreground">
              Open on {platformNames[d.platform] ?? d.platform} ↗
            </a>
          ))}
        </div>
      )}
      {post.deliveries.map((d) => d.error && (
        <p key={d.platform} className="mt-2 text-xs text-red-400">
          {platformNames[d.platform] ?? d.platform}: {d.error}
        </p>
      ))}
      </button>
    </motion.li>
  );
}
