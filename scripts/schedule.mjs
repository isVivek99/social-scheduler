#!/usr/bin/env node
// Schedule a post straight into the live R2 + D1 (uses your wrangler login; same rules as src/worker.js).
// Usage: node scripts/schedule.mjs --video f.mp4 [--cover c.png] --post-file youtube-post.txt|--title T --caption C \
//        --when 2026-11-26T19:00:00+05:30 [--platforms facebook,instagram] [--trial auto|manual] [--dry]
// shortcut: bypasses the Worker API, so keep these checks in sync with schedule() in src/worker.js.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';

const a = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].replace(/^--/, '');
  a[k] = k === 'dry' ? true : process.argv[++i];
}
const die = (m) => { console.error('ERROR: ' + m); process.exit(1); };
const types = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.png': 'image/png', '.jpg': 'image/jpeg' };

let { title, caption = '', description, tags = '' } = a;
if (a['post-file']) {
  const t = readFileSync(a['post-file'], 'utf8');
  title ??= t.match(/^TITLE\s*\n(.+)/m)?.[1].trim();
  caption = a.caption ?? t.match(/^DESCRIPTION\s*\n([\s\S]+)/m)?.[1].trim() ?? '';
}
description ??= caption;
const platforms = (a.platforms ?? 'facebook').split(',');
const when = Date.parse(a.when);
const trial = a.trial ? { auto: 'SS_PERFORMANCE', manual: 'MANUAL' }[a.trial] : null;
if (a.trial && !trial) die('--trial must be auto or manual');
if (trial && !platforms.some((p) => p.startsWith('instagram'))) die('--trial needs instagram');

if (!platforms.every((p) => ['instagram', 'facebook', 'youtube', 'instagram2', 'facebook2'].includes(p))) die('bad platforms');
if (!Number.isFinite(when) || when < Date.now() - 60000) die('--when must be a future ISO time with offset, e.g. 2026-11-26T19:00:00+05:30');
if (!title?.trim() || title.length > 100) die('title missing or over 100 chars');
if (caption.length > 2200 || description.length > 5000 || tags.length > 450) die('caption/description/tags too long');
if (!/\.(mp4|mov)$/.test(a.video ?? '')) die('--video must be .mp4/.mov');
if (a.cover && !/\.(png|jpg)$/.test(a.cover)) die('--cover must be .png/.jpg');
if (a.cover && statSync(a.cover).size > 2 * 1024 ** 2) die('cover over 2 MB');
statSync(a.video);

const id = randomUUID();
const vkey = `media/${randomUUID()}${extname(a.video)}`;
const ckey = a.cover ? `media/${randomUUID()}${extname(a.cover)}` : null;
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
const sql =
  `INSERT INTO posts(id,title,caption,description,tags,video,cover,scheduled,trial) VALUES(${[id, title.trim(), caption, description, tags, vkey, ckey, new Date(when).toISOString(), trial].map((v) => (v === null ? 'NULL' : q(v))).join(',')});` +
  platforms.map((p) => `INSERT INTO deliveries(post_id,platform,next_run) VALUES(${q(id)},${q(p)},${p === 'youtube' ? Date.now() : when});`).join('');

if (a.dry) { console.log({ id, title, platforms, trial, scheduled: new Date(when).toISOString(), vkey, ckey, caption: caption.slice(0, 80) }); process.exit(0); }

const w = (args) => execFileSync('pnpm', ['exec', 'wrangler', ...args], { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
const put = (key, file) => w(['r2', 'object', 'put', `social-scheduler-media/${key}`, '--file', file, '--content-type', types[extname(file)], '--remote']);
put(vkey, a.video);
if (ckey) put(ckey, a.cover);
w(['d1', 'execute', 'social-scheduler', '--remote', '--command', sql]);
console.log(`Scheduled "${title}" for ${new Date(when).toISOString()} on ${platforms.join(', ')} (id ${id})`);
