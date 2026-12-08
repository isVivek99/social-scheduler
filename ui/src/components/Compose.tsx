import { PlatformIcon } from '@/components/PlatformIcon';
import { PlatformPreview } from '@/components/PlatformPreview';
import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Film, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, mimeFor, platformNames, uploadFile, type Account, type Config } from '@/lib/api';

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDate = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const at7 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 19);
// Posts usually go out at 7pm: today's if it is still ahead, else tomorrow's.
const next7 = () => { const d = at7(new Date()); return d > new Date() ? d : at7(new Date(Date.now() + 86400000)); };
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const read = <T,>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? '') ?? fallback; } catch { return fallback; } };
const destKey = (second: boolean) => (second ? 'destinations2' : 'destinations');
const destDefault = (second: boolean) => read<string[]>(destKey(second), second ? ['instagram'] : ['facebook']);
type Draft = { title: string; caption: string; description: string; tags: string; trial: '' | 'SS_PERFORMANCE' | 'MANUAL'; scheduled: string };
const blank = (): Draft => ({ title: '', caption: '', description: '', tags: '', trial: '', scheduled: localDate(next7()) });
const loadDraft = (): Draft => { const d = { ...blank(), ...read<Partial<Draft>>('draft', {}) }; return new Date(d.scheduled) > new Date() ? d : { ...d, scheduled: blank().scheduled }; };
const size = (n: number) => (n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB');

export function Compose({ config, second, onScheduled, day, taken, account }: { config: Config | null; second: boolean; onScheduled: (when: Date) => void; day: Date | null; taken: string[]; account?: Account }) {
  const draft = useRef(loadDraft()).current;
  const [platforms, setPlatforms] = useState(() => destDefault(second));
  const [video, setVideo] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [title, setTitle] = useState(draft.title);
  const [caption, setCaption] = useState(draft.caption);
  const [description, setDescription] = useState(draft.description);
  const [tags, setTags] = useState(draft.tags);
  const [trial, setTrial] = useState<Draft['trial']>(draft.trial);
  const [scheduled, setScheduled] = useState(draft.scheduled);
  // The text fields survive a refresh; the video has to be chosen again.
  useEffect(() => {
    localStorage.setItem('draft', JSON.stringify({ title, caption, description, tags, trial, scheduled }));
  }, [title, caption, description, tags, trial, scheduled]);
  useEffect(() => {
    if (!day) return;
    const d = at7(day); // 7pm that day; today or past falls back to the next 7pm
    setScheduled(localDate(d > new Date() ? d : next7()));
  }, [day]);
  const nextFree = () => {
    let d = next7();
    for (let i = 0; i < 366 && taken.some((t) => sameDay(new Date(t), d)); i++) d = at7(new Date(d.getTime() + 86400000));
    setScheduled(localDate(d));
  };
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
  // Each account remembers its own ticked destinations (saved on click, so a switch never overwrites them).
  useEffect(() => setPlatforms(destDefault(second)), [second]);
  const toggle = (p: string, on: boolean) => setPlatforms((c) => {
    const next = on ? [...c, p] : c.filter((x) => x !== p);
    localStorage.setItem(destKey(second), JSON.stringify(next));
    return next;
  });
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
      await api('/api/posts', 'POST', { id: id.current, platforms: platforms.map((p) => (second ? p + '2' : p)), scheduled: when.toISOString(), title, caption, description, tags, video: v, cover: c, trial: platforms.includes('instagram') && trial ? trial : undefined });
      id.current = crypto.randomUUID();
      toast.success('Post added to the calendar');
      const b = blank();
      setVideo(null); setCover(null); setTitle(b.title); setCaption(b.caption); setDescription(b.description); setTags(b.tags); setTrial(b.trial);
      setScheduled(b.scheduled);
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

            {platforms.includes('instagram') && (
              <div className="space-y-2 rounded-lg border p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <Checkbox checked={!!trial} onCheckedChange={(v) => setTrial(v === true ? 'SS_PERFORMANCE' : '')} />
                  Post as a trial reel <span className="font-normal text-muted-foreground">(shown to non-followers first)</span>
                </label>
                {trial && (
                  <div className="space-y-1">
                    <Label htmlFor="trial">Share with followers</Label>
                    <select id="trial" value={trial} onChange={(e) => setTrial(e.target.value as typeof trial)} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm">
                      <option value="SS_PERFORMANCE">Automatically, if it performs well</option>
                      <option value="MANUAL">Manually, from the Instagram app</option>
                    </select>
                  </div>
                )}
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

            {(videoUrl || coverUrl) && (
              <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}>
                <PlatformPreview platforms={platforms} video={videoUrl} cover={coverUrl} caption={caption} title={title} name={account?.username ?? (second ? 'vivek_l99' : 'skipthesub')} picture={account?.picture} />
              </motion.div>
            )}

            <div className="space-y-2">
              <Label htmlFor="when">Publish at <span className="text-muted-foreground">({zone})</span></Label>
              <div className="flex gap-2">
                <Input id="when" type="datetime-local" required value={scheduled} onChange={(e) => setScheduled(e.target.value)} />
                <Button type="button" variant="outline" onClick={nextFree} title="The next day with nothing scheduled on this account, at 7pm">Next free 7pm</Button>
              </div>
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
