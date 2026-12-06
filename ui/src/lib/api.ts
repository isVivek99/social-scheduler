export type Row = { id: string; title: string; caption: string; media: number; cover: number; scheduled: string; trial: string | null; platform: string; stage: string; error: string | null; ref: string | null; link: string | null };
export type Account = { platform: string; username: string | null; picture: string | null };
export type Config = { preview: boolean; connected: string[] };
export type Post = {
  id: string;
  title: string;
  caption: string;
  media: number;
  cover: number;
  scheduled: string;
  trial: string | null;
  deliveries: { platform: string; stage: string; error: string | null; url: string | null }[];
};

export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const binary = body instanceof Blob;
  const response = await fetch(url, {
    method,
    headers: body && !binary ? { 'Content-Type': 'application/json' } : {},
    body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
  });
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Could not reach the scheduler. Check your sign-in and connection.');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data as T;
}

// Where the published post can be opened; null until it is published.
const postUrl = (r: Row) =>
  r.stage !== 'published' ? null
  : r.platform === 'youtube' && r.ref ? 'https://www.youtube.com/shorts/' + r.ref
  : r.platform.replace(/2$/, '') === 'facebook' && r.ref ? 'https://www.facebook.com/reel/' + r.ref
  : r.link || null;

export const groupPosts = (rows: Row[]): Post[] => {
  const posts = new Map<string, Post>();
  for (const r of rows) {
    const p = posts.get(r.id) ?? { id: r.id, title: r.title, caption: r.caption, media: r.media, cover: r.cover, scheduled: r.scheduled, trial: r.trial, deliveries: [] };
    p.deliveries.push({ platform: r.platform, stage: r.stage, error: r.error, url: postUrl(r) });
    posts.set(r.id, p);
  }
  return [...posts.values()].sort((a, b) => a.scheduled.localeCompare(b.scheduled));
};

const part = 16 * 1024 ** 2;
// Multipart upload to R2 through the Worker; aborts the upload on any failure.
export async function uploadFile(file: File, type: string, onProgress: (fraction: number) => void) {
  const { key, uploadId } = await api<{ key: string; uploadId: string }>('/api/uploads', 'POST', {
    size: file.size,
    type: file.type || type,
  });
  const query = new URLSearchParams({ id: uploadId, key });
  const parts: unknown[] = [];
  try {
    for (let pos = 0; pos < file.size; pos += part) {
      onProgress(pos / file.size);
      parts.push(await api('/api/uploads/part?' + query + '&part=' + (parts.length + 1), 'PUT', file.slice(pos, pos + part)));
    }
    await api('/api/uploads/finish?' + query, 'POST', { parts });
    onProgress(1);
    return key;
  } catch (e) {
    await api('/api/uploads?' + query, 'DELETE').catch(() => {});
    throw e;
  }
}

export const mimeFor = (file: File) =>
  file.type ||
  (/\.mov$/i.test(file.name) ? 'video/quicktime' : /\.png$/i.test(file.name) ? 'image/png' : /\.jpe?g$/i.test(file.name) ? 'image/jpeg' : 'video/mp4');

export const platformNames: Record<string, string> = { instagram: 'Instagram (skipthesub)', facebook: 'Facebook', youtube: 'YouTube', instagram2: 'Instagram (vivek_l99)', facebook2: 'Facebook (vivek_l99)' };

// Instagram deliveries of a trial post say so on their own badge.
export const isTrial = (post: Post, platform: string) => !!post.trial && platform.startsWith('instagram');

type Info = { label: string; tone: 'neutral' | 'active' | 'success' | 'danger' };
export const stageInfo = (stage: string): Info =>
  (<Record<string, Info>>{
    queued: { label: 'Scheduled', tone: 'neutral' },
    youtube_scheduled: { label: 'Scheduled on YouTube', tone: 'neutral' },
    uploading: { label: 'Uploading', tone: 'active' },
    finishing: { label: 'Finishing', tone: 'active' },
    processing: { label: 'Processing', tone: 'active' },
    published: { label: 'Published', tone: 'success' },
    attention: { label: 'Needs attention', tone: 'danger' },
  })[stage] ?? { label: stage.replaceAll('_', ' '), tone: 'neutral' };
