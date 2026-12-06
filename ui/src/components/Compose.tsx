import { PlatformIcon } from '@/components/PlatformIcon';
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Film, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, mimeFor, platformNames, uploadFile, type Config } from '@/lib/api';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDate = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const inOneHour = () => localDate(new Date(Date.now() + 3600000));
const size = (n: number) => (n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB');

export function Compose({ config, second, onScheduled, day }: { config: Config | null; second: boolean; onScheduled: (when: Date) => void; day: Date | null }) {
  const [platforms, setPlatforms] = useState(['facebook']);
  const [video, setVideo] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [scheduled, setScheduled] = useState(inOneHour);
  const [dmOn, setDmOn] = useState(false);
  const [dm, setDm] = useState({ keyword: '', replies: '', message: '', link: '', gate: false });
  const setField = (k: keyof typeof dm, v: string | boolean) => setDm((d) => ({ ...d, [k]: v }));
  useEffect(() => {
    if (!day) return;
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9); // 9am; today or past falls back to +1h
    setScheduled(d > new Date() ? localDate(d) : inOneHour());
  }, [day]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);
  const id = useRef(crypto.randomUUID());
  const videoInput = useRef<HTMLInputElement>(null);
  const keys = useRef(new WeakMap<File, string>()); // finished uploads survive a retry

  const [videoUrl, setVideoUrl] = useState<string>();
  const [coverUrl, setCoverUrl] = useState<string>();
  // Object URLs are revoked when the file changes, resets or the form unmounts.
  useEffect(() => {
    const u = video ? URL.createObjectURL(video) : undefined;
    setVideoUrl(u);
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [video]);
  useEffect(() => {
    const u = cover ? URL.createObjectURL(cover) : undefined;
    setCoverUrl(u);
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [cover]);

  const allowed = (p: string) => !!config && (config.preview || config.connected.includes(second ? p + '2' : p));
  // The second account only has Instagram; each switch resets the ticked destinations.
  useEffect(() => setPlatforms(second ? ['instagram'] : ['facebook']), [second]);
  const toggle = (p: string, on: boolean) => setPlatforms((c) => (on ? [...c, p] : c.filter((x) => x !== p)));
  const youtube = platforms.includes('youtube');
  const social = platforms.some((p) => p !== 'youtube');

  async function upload(file: File) {
    const known = keys.current.get(file);
    if (known) return known;
    setProgress(0);
    const key = await uploadFile(file, mimeFor(file), setProgress);
    keys.current.set(file, key);
    return key;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const when = new Date(scheduled);
    if (!platforms.length || !video || !(when > new Date()))
      return void toast.error(!video ? 'Choose a video.' : 'Choose a destination and a future publish time.');
    setBusy(true);
    try {
      const v = await upload(video);
      const c = cover ? await upload(cover) : null;
      await api('/api/posts', 'POST', { id: id.current, platforms: platforms.map((p) => (second ? p + '2' : p)), scheduled: when.toISOString(), title, caption, description, tags, video: v, cover: c, dm: dmOn && !second && platforms.includes('instagram') ? dm : undefined });
      id.current = crypto.randomUUID();
      toast.success('Post added to the calendar');
      setVideo(null); setCover(null); setTitle(''); setCaption(''); setDescription(''); setTags('');
      setDmOn(false); setDm({ keyword: '', replies: '', message: '', link: '', gate: false });
      setPlatforms(second ? ['instagram'] : ['facebook']); setScheduled(inOneHour());
      onScheduled(when);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const pick = (f?: File) => f && setVideo(f);

  return (
    <Card>
      <CardHeader><CardTitle>Schedule a reel</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-5">
          <fieldset disabled={busy} className="space-y-5">
            <div className="space-y-2">
              <Label>Destinations</Label>
              <div className="grid gap-2 sm:grid-cols-3">
                {Object.entries(platformNames).filter(([p]) => !p.endsWith('2') && (!second || p !== 'youtube')).map(([p, name]) => {
                  const ok = allowed(p);
                  return (
                    <motion.label
                      key={p}
                      whileHover={ok ? { scale: 1.02 } : undefined}
                      whileTap={ok ? { scale: 0.97 } : undefined}
                      className={`flex items-center gap-2 rounded-lg border p-3 text-sm ${ok ? 'cursor-pointer' : 'opacity-50'} ${platforms.includes(p) ? 'border-primary' : ''}`}
                    >
                      <Checkbox checked={platforms.includes(p)} disabled={!ok} onCheckedChange={(v) => toggle(p, v === true)} />
                      <PlatformIcon platform={p} className="size-5" />
                      <span>{p === 'instagram' ? 'Instagram' : name}{!ok && <small className="block text-xs text-muted-foreground">Not connected</small>}</span>
                    </motion.label>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <Label>Video (MP4 or MOV)</Label>
              <input ref={videoInput} type="file" hidden accept="video/mp4,video/quicktime,.mov" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
              {video ? (
                <div className="flex items-center gap-3 rounded-lg border p-3 text-sm">
                  <Film className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{video.name}</span>
                  <span className="text-muted-foreground">{size(video.size)}</span>
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove video" onClick={() => setVideo(null)}><X /></Button>
                </div>
              ) : (
                <motion.button
                  type="button"
                  animate={{ scale: drag ? 1.02 : 1 }}
                  onClick={() => videoInput.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}
                  className={`w-full rounded-lg border border-dashed p-8 text-sm text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring ${drag ? 'border-primary' : ''}`}
                >
                  Drop a video here or click to choose
                </motion.button>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="cover">Cover (optional, JPG or PNG up to 2 MiB)</Label>
              <Input
                id="cover" type="file" accept="image/jpeg,image/png" className="py-1.5"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  if (f && f.size > 2 * 1024 ** 2) { toast.error('Cover must be 2 MiB or smaller.'); e.target.value = ''; return setCover(null); }
                  setCover(f);
                }}
              />
            </div>

            {(videoUrl || coverUrl) && (
              <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} className="flex items-start gap-3">
                {videoUrl && <video key={videoUrl} src={videoUrl} controls preload="metadata" className="max-h-64 min-w-0 rounded-lg bg-black" />}
                {coverUrl && <img src={coverUrl} alt="Chosen cover" className="max-h-64 min-w-0 rounded-lg" />}
              </motion.div>
            )}

            <div className="space-y-2">
              <Label htmlFor="title">Title <span className="text-muted-foreground">{title.length}/100</span></Label>
              <Input id="title" required maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>

            {social && (
              <div className="space-y-2">
                <Label htmlFor="caption">Caption <span className="text-muted-foreground">{caption.length}/2200</span></Label>
                <Textarea id="caption" maxLength={2200} value={caption} onChange={(e) => setCaption(e.target.value)} />
              </div>
            )}

            {youtube && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="description">YouTube description <span className="text-muted-foreground">{description.length}/5000</span></Label>
                  <Textarea id="description" maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="tags">YouTube tags <span className="text-muted-foreground">{tags.length}/450</span></Label>
                  <Input id="tags" maxLength={450} value={tags} onChange={(e) => setTags(e.target.value)} />
                </div>
              </>
            )}

            {!second && platforms.includes('instagram') && (config?.autodm || config?.preview) && (
              <div className="space-y-3 rounded-lg border p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={dmOn} onCheckedChange={(v) => setDmOn(v === true)} />
                  Auto-DM people who comment
                </label>
                {dmOn && (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="dm-keyword">Trigger word <span className="text-muted-foreground">(blank = any comment)</span></Label>
                      <Input id="dm-keyword" maxLength={30} value={dm.keyword} onChange={(e) => setField('keyword', e.target.value)} placeholder="PORT" />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="dm-message">DM message</Label>
                      <Textarea id="dm-message" required maxLength={600} value={dm.message} onChange={(e) => setField('message', e.target.value)} placeholder="Here's the repo you asked for" />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="dm-link">Link (https)</Label>
                      <Input id="dm-link" type="url" value={dm.link} onChange={(e) => setField('link', e.target.value)} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="dm-replies">Public replies <span className="text-muted-foreground">(one per line, one is picked at random)</span></Label>
                      <Textarea id="dm-replies" value={dm.replies} onChange={(e) => setField('replies', e.target.value)} placeholder={'Sent, check your DMs 📩\nDM on the way 🚀'} />
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox checked={dm.gate} onCheckedChange={(v) => setField('gate', v === true)} />
                      Ask people to follow first (skipped if they already follow)
                    </label>
                  </>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="when">Publish at <span className="text-muted-foreground">({zone})</span></Label>
              <Input id="when" type="datetime-local" required value={scheduled} onChange={(e) => setScheduled(e.target.value)} />
            </div>
          </fieldset>

          {progress !== null && (
            <div className="space-y-1">
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <motion.div className="h-full bg-primary" initial={false} animate={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">Uploading {Math.round(progress * 100)}%</p>
            </div>
          )}

          <Button type="submit" disabled={busy} className="w-full">
            {busy && <Loader2 className="animate-spin" />}
            {busy ? 'Scheduling…' : 'Schedule post'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
