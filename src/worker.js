import { createRemoteJWKSet, jwtVerify } from 'jose';
import { runQueue, configured, account } from './publish.js';

const chunk = 16 * 1024 * 1024;
const platforms = ['instagram', 'facebook', 'youtube', 'instagram2', 'facebook2'];
const formats = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
const uuid = '[a-f0-9-]{36}';
const asset = new RegExp('^media/' + uuid + '\\.(mp4|mov|jpg|png)$');

function check(value, message) {
  if (!value) throw new TypeError(message);
}
async function authorized(request, env) {
  const url = new URL(request.url);
  if (env.LOCAL_PREVIEW === '1' && ['127.0.0.1', 'localhost'].includes(url.hostname)) return true;
  if (!env.ACCESS_ISSUER || !env.ACCESS_AUD) return false;
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return false;
  try {
    const issuer = env.ACCESS_ISSUER.replace(/\/$/, '');
    await jwtVerify(token, createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs')), {
      audience: env.ACCESS_AUD,
      issuer,
      algorithms: ['RS256'],
    });
    return true;
  } catch {
    return false;
  }
}

async function uploads(request, env, path, query) {
  if (path === '/api/uploads' && request.method === 'POST') {
    const { type, size } = await request.json();
    check(Object.hasOwn(formats, type), 'Choose an MP4, MOV, JPEG or PNG file.');
    const limit = type.startsWith('image/') ? 2 * 1024 ** 2 : 4 * 1024 ** 3;
    check(
      Number.isSafeInteger(size) && size > 0 && size <= limit,
      'Video limit is 4 GiB. Cover limit is 2 MiB.',
    );
    const key = 'media/' + crypto.randomUUID() + '.' + formats[type];
    const upload = await env.MEDIA.createMultipartUpload(key, {
      httpMetadata: { contentType: type },
    });
    return { key, uploadId: upload.uploadId };
  }
  const key = query.get('key');
  check(asset.test(key) && query.get('id'), 'Invalid upload.');
  const upload = env.MEDIA.resumeMultipartUpload(key, query.get('id'));
  if (path === '/api/uploads/part' && request.method === 'PUT') {
    const part = Number(query.get('part'));
    const bytes = Number(request.headers.get('content-length'));
    check(
      Number.isInteger(part) && part >= 1 && part <= 256 && bytes > 0 && bytes <= chunk,
      'Invalid file chunk.',
    );
    return upload.uploadPart(part, request.body);
  }
  if (path === '/api/uploads/finish' && request.method === 'POST') {
    const { parts } = await request.json();
    check(Array.isArray(parts) && parts.length && parts.length <= 256, 'Invalid parts.');
    await upload.complete(parts);
    return { key };
  }
  if (path === '/api/uploads' && request.method === 'DELETE') {
    await upload.abort();
    return { aborted: true };
  }
  throw new TypeError('Unknown upload operation.');
}

// Username and profile picture for the account switcher; any failure just means no picture.
async function accounts(env) {
  return Promise.all(
    ['instagram', 'instagram2'].map(async (platform) => {
      const out = { platform, username: null, picture: null };
      if (env.LOCAL_PREVIEW === '1' || !configured(env, platform)) return out;
      const e = account(env, platform);
      try {
        const r = await fetch(
          'https://graph.facebook.com/' + (env.META_VERSION || 'v27.0') + '/' + e.INSTAGRAM_ID +
            '?fields=username,profile_picture_url',
          { headers: { Authorization: 'Bearer ' + e.META_PAGE_TOKEN } },
        );
        const b = await r.json();
        if (r.ok) Object.assign(out, { username: b.username, picture: b.profile_picture_url });
      } catch {}
      return out;
    }),
  );
}

async function schedule(request, env) {
  const p = await request.json();
  check(new RegExp('^' + uuid + '$').test(p.id), 'Missing post ID.');
  if (await env.DB.prepare('SELECT id FROM posts WHERE id=?').bind(p.id).first())
    return { id: p.id };
  check(
    Array.isArray(p.platforms) &&
      p.platforms.length &&
      p.platforms.every((x) => platforms.includes(x)),
    'Select a destination.',
  );
  const when = Date.parse(p.scheduled);
  check(Number.isFinite(when) && when >= Date.now() - 60000, 'Choose a future publish time.');
  check(asset.test(p.video) && /\.(mp4|mov)$/.test(p.video), 'Upload a video.');
  check(
    !p.cover || (asset.test(p.cover) && /\.(png|jpg)$/.test(p.cover)),
    'Upload a JPEG or PNG cover.',
  );
  check(
    typeof p.title === 'string' && p.title.trim() && p.title.length <= 100,
    'Enter a title of up to 100 characters.',
  );
  for (const [field, limit] of [
    ['caption', 2200],
    ['description', 5000],
    ['tags', 450],
  ]) {
    check(
      typeof p[field] === 'string' && p[field].length <= limit,
      'Check the length of ' + field + '.',
    );
  }
  const trial = p.trial ?? null;
  check(trial === null || ['MANUAL', 'SS_PERFORMANCE'].includes(trial), 'Choose how the trial reel is shared.');
  check(!trial || p.platforms.some((x) => x.startsWith('instagram')), 'Trial reels need Instagram as a destination.');
  const video = await env.MEDIA.head(p.video);
  check(video && video.size <= 4 * 1024 ** 3, 'Video is missing or too large.');
  if (p.cover) {
    const cover = await env.MEDIA.head(p.cover);
    check(cover && cover.size <= 2 * 1024 ** 2, 'Cover is missing or too large.');
  }
  const selected = [...new Set(p.platforms)];
  check(
    env.LOCAL_PREVIEW === '1' || selected.every((x) => configured(env, x)),
    'Connect each selected destination before scheduling.',
  );
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO posts(id,title,caption,description,tags,video,cover,scheduled,trial) VALUES(?,?,?,?,?,?,?,?,?)',
    ).bind(
      p.id,
      p.title.trim(),
      p.caption,
      p.description,
      p.tags,
      p.video,
      p.cover || null,
      new Date(when).toISOString(),
      trial,
    ),
    ...selected.map((x) =>
      env.DB.prepare('INSERT INTO deliveries(post_id,platform,next_run) VALUES(?,?,?)').bind(
        p.id,
        x,
        x === 'youtube' ? Date.now() : when,
      ),
    ),
  ]);
  return { id: p.id };
}

async function manage(request, env, id, sub) {
  const post = await env.DB.prepare('SELECT video,cover FROM posts WHERE id=?').bind(id).first();
  check(post, 'Post not found.');
  const rows = (
    await env.DB.prepare(
      "SELECT platform,stage,lease,lease_until,json_extract(state,'$.id') AS ref FROM deliveries WHERE post_id=?",
    )
      .bind(id)
      .all()
  ).results;
  if (sub === '/failed') {
    // Drop only the failed deliveries; published ones stay, and the cron frees the media once the rest publish.
    await env.DB.prepare("DELETE FROM deliveries WHERE post_id=? AND stage='attention'").bind(id).run();
    if (rows.every((x) => x.stage === 'attention')) {
      await env.DB.prepare('DELETE FROM posts WHERE id=?').bind(id).run();
      await env.MEDIA.delete([post.video, post.cover].filter(Boolean));
    }
    return { id };
  }
  if (request.method === 'POST') {
    // Fresh start: a stale provider session or container could duplicate or never finish.
    await env.DB.prepare(
      `UPDATE deliveries SET stage='queued',state='{}',next_run=?,lease=NULL,lease_until=NULL,error=NULL
      WHERE post_id=? AND stage='attention'`,
    )
      .bind(Date.now(), id)
      .run();
    return { id };
  }
  // YouTube uploads ahead of time, so its uploading/scheduled stages still count as not published.
  const waiting = (x) =>
    x.stage === 'queued' || (x.platform === 'youtube' && ['uploading', 'youtube_scheduled'].includes(x.stage));
  check(
    rows.every((x) => waiting(x) && !(x.lease && x.lease_until > Date.now())),
    'Only posts that have not published yet can be changed. If one is uploading, try again in a minute.',
  );
  // An uploaded YouTube video keeps its own publish time; we can't change or delete it with the upload scope.
  const ref = rows.find((x) => x.platform === 'youtube' && x.ref)?.ref;
  const studio = ref ? 'https://studio.youtube.com/video/' + ref + '/edit' : undefined;
  if (request.method === 'PATCH') {
    const when = Date.parse((await request.json()).scheduled);
    check(Number.isFinite(when) && when >= Date.now() - 60000, 'Choose a future publish time.');
    await env.DB.batch([
      env.DB.prepare('UPDATE posts SET scheduled=? WHERE id=?').bind(new Date(when).toISOString(), id),
      env.DB.prepare(
        "UPDATE deliveries SET next_run=CASE platform WHEN 'youtube' THEN next_run ELSE ? END WHERE post_id=?",
      ).bind(when, id),
      // A half-finished YouTube upload already carries the old time: start it again with the new one.
      env.DB.prepare(
        "UPDATE deliveries SET stage='queued',state='{}',next_run=? WHERE post_id=? AND platform='youtube' AND stage='uploading'",
      ).bind(Date.now(), id),
    ]);
    return { id, studio };
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM deliveries WHERE post_id=?').bind(id),
    env.DB.prepare('DELETE FROM posts WHERE id=?').bind(id),
  ]);
  await env.MEDIA.delete([post.video, post.cover].filter(Boolean));
  return { id, studio };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!(await authorized(request, env)))
      return new Response('Sign in through Cloudflare Access.', { status: 403 });
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const options = { headers: { 'Cache-Control': 'no-store' } };
    if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('origin') !== url.origin)
      return new Response('Origin mismatch', { status: 403 });
    try {
      const m = url.pathname.match(new RegExp('^/api/media/(' + uuid + ')/(video|cover)$'));
      if (m && request.method === 'GET') {
        const post = await env.DB.prepare('SELECT video,cover,cleaned FROM posts WHERE id=?')
          .bind(m[1])
          .first();
        const key = post && !post.cleaned && post[m[2]];
        const object = key && (await env.MEDIA.get(key, { range: request.headers }));
        if (!object) return new Response('Not found', { status: 404 });
        const headers = new Headers({
          'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
          'Cache-Control': 'private, no-store',
          'Accept-Ranges': 'bytes',
        });
        const r = object.range;
        const partial = request.headers.has('range') && r?.offset !== undefined;
        if (partial) {
          const length = r.length ?? object.size - r.offset;
          headers.set('Content-Range', `bytes ${r.offset}-${r.offset + length - 1}/${object.size}`);
          headers.set('Content-Length', String(length));
        } else headers.set('Content-Length', String(object.size));
        return new Response(object.body, { status: partial ? 206 : 200, headers });
      }
      let data, m2;
      if (url.pathname === '/api/posts' && request.method === 'GET') {
        data = (
          await env.DB.prepare(
            'SELECT p.id,p.title,p.caption,p.cleaned=0 AS media,(p.cover IS NOT NULL AND p.cleaned=0) AS cover,p.scheduled,p.trial,d.platform,d.stage,d.error,json_extract(d.state,\'$.id\') AS ref,json_extract(d.state,\'$.link\') AS link FROM posts p JOIN deliveries d ON d.post_id=p.id ORDER BY p.scheduled DESC,d.platform',
          ).all()
        ).results;
      } else if (
        (m2 = url.pathname.match(new RegExp('^/api/posts/(' + uuid + ')(/retry|/failed)?$')))
      ) {
        const ok = m2[2] === '/retry' ? request.method === 'POST'
          : m2[2] === '/failed' ? request.method === 'DELETE'
          : ['PATCH', 'DELETE'].includes(request.method);
        if (!ok) return new Response('Unknown endpoint', { status: 404 });
        data = await manage(request, env, m2[1], m2[2]);
      } else if (url.pathname === '/api/config' && request.method === 'GET') {
        data = {
          preview: env.LOCAL_PREVIEW === '1',
          connected: platforms.filter((x) => configured(env, x)),
        };
      } else if (url.pathname === '/api/accounts' && request.method === 'GET') {
        data = await accounts(env);
      } else if (url.pathname === '/api/posts' && request.method === 'POST') {
        data = await schedule(request, env);
      } else if (url.pathname.startsWith('/api/uploads')) {
        data = await uploads(request, env, url.pathname, url.searchParams);
      } else return new Response('Unknown endpoint', { status: 404 });
      return Response.json(data, options);
    } catch (e) {
      const invalid = e instanceof TypeError || e instanceof SyntaxError;
      return Response.json(
        { error: invalid ? e.message : 'Could not save the change. Check storage and try again.' },
        { ...options, status: invalid ? 400 : 500 },
      );
    }
  },
  async scheduled(_, env) {
    if (env.LOCAL_PREVIEW !== '1') await runQueue(env);
  },
};
