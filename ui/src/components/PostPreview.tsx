import { PlatformIcon } from '@/components/PlatformIcon';
import { PlatformPreview } from '@/components/PlatformPreview';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { api, platformNames, stageInfo, type Account, type Post, isTrial } from '@/lib/api';

const localInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export function PostPreview({ post, onClose, onChanged, accounts }: { post: Post | null; onClose: () => void; onChanged: () => void; accounts: Account[] }) {
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<'details' | 'preview'>('details');
  const act = async (url: string, method: string, body: unknown, done: string, close = false, studioNote = '') => {
    setBusy(true);
    try {
      const r = await api<{ studio?: string }>(url, method, body);
      if (r.studio && studioNote) {
        const link = r.studio;
        toast.warning(done + '. ' + studioNote, { duration: 20000, action: { label: 'YouTube Studio ↗', onClick: () => window.open(link, '_blank', 'noreferrer') } });
      } else toast.success(done);
      setWhen('');
      if (close) onClose();
      await onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // Matches the server: YouTube uploads early, so its uploading/scheduled stages are still changeable.
  const second = !!post?.deliveries.some((d) => d.platform.endsWith('2'));
  const who = accounts.find((a) => a.platform === (second ? 'instagram2' : 'instagram'));
  const queued = !!post && post.deliveries.every((d) => d.stage === 'queued' || (d.platform === 'youtube' && ['uploading', 'youtube_scheduled'].includes(d.stage)));
  const stuck = !!post && post.deliveries.some((d) => d.stage === 'attention');
  return (
    <Dialog open={!!post} onOpenChange={(o) => { if (!o) { setWhen(''); setTab('details'); onClose(); } }}>
      <DialogContent open={!!post}>
        {post && (
          <div className="space-y-3">
            <DialogTitle className="pr-6">{post.title}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {new Date(post.scheduled).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}
            </DialogDescription>
            <div className="flex w-fit gap-1 rounded-md border p-0.5" role="tablist" aria-label="Post view">
              {(['details', 'preview'] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded px-3 py-1 text-xs capitalize ${tab === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>{t}</button>
              ))}
            </div>
            {tab === 'preview' ? (
              post.media ? (
                <PlatformPreview
                  platforms={[...new Set(post.deliveries.map((d) => d.platform.replace(/2$/, '')))]}
                  video={`/api/media/${post.id}/video`}
                  cover={post.cover ? `/api/media/${post.id}/cover` : undefined}
                  caption={post.caption}
                  title={post.title}
                  name={who?.username ?? (second ? 'vivek_l99' : 'skipthesub')}
                  picture={who?.picture}
                />
              ) : (
                <p className="text-sm text-muted-foreground">The video was removed from storage after publishing, so there is nothing to preview. Use the links in Details.</p>
              )
            ) : (
            <>
            {post.media ? (
              <video
                controls
                preload="metadata"
                poster={post.cover ? `/api/media/${post.id}/cover` : undefined}
                src={`/api/media/${post.id}/video`}
                className="max-h-[60vh] w-full rounded-lg bg-black"
              />
            ) : (
              <p className="text-sm text-muted-foreground">The video was removed from storage after publishing.</p>
            )}
            <div className="flex flex-wrap gap-1.5">
              {post.deliveries.some((d) => isTrial(post, d.platform)) && <Badge tone="trial">🧪 Trial reel · non-followers first · {post.trial === 'MANUAL' ? 'you share it to followers in the app' : 'shared to followers if it does well'}</Badge>}
              {post.deliveries.map((d) => {
                const { label, tone } = stageInfo(d.stage);
                return <Badge key={d.platform} tone={tone}><PlatformIcon platform={d.platform} className="size-3.5" />{platformNames[d.platform] ?? d.platform} · {label}</Badge>;
              })}
            </div>
            {post.deliveries.some((d) => d.url) && (
              <div className="flex flex-wrap gap-3 text-sm">
                {post.deliveries.map((d) => d.url && (
                  <a key={d.platform} href={d.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                    Open on {platformNames[d.platform] ?? d.platform} ↗
                  </a>
                ))}
              </div>
            )}
            {stuck && (
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => act(`/api/posts/${post.id}/retry`, 'POST', undefined, 'Retry queued')}>Retry</Button>
                <Button variant="outline" disabled={busy} onClick={() => confirm('Remove the failed destinations from this post? Published ones stay.') && act(`/api/posts/${post.id}/failed`, 'DELETE', undefined, 'Failed destinations removed', true)}>Remove failed</Button>
              </div>
            )}
            {queued && (
              <div className="flex flex-wrap items-center gap-2">
                <Input type="datetime-local" className="w-auto" aria-label="New publish time" value={when || localInput(post.scheduled)} onChange={(e) => setWhen(e.target.value)} />
                <Button variant="outline" disabled={busy} onClick={() => act(`/api/posts/${post.id}`, 'PATCH', { scheduled: new Date(when || post.scheduled).toISOString() }, 'Rescheduled', false, 'YouTube already has this video with the old time. Change it there too')}>Reschedule</Button>
                <Button variant="outline" disabled={busy} onClick={() => confirm('Cancel this post and delete its media?') && act(`/api/posts/${post.id}`, 'DELETE', undefined, 'Post cancelled', true, 'The video is still scheduled on YouTube. Delete it there')}>Cancel post</Button>
              </div>
            )}
            {post.caption && <p className="whitespace-pre-wrap text-sm">{post.caption}</p>}
            </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
