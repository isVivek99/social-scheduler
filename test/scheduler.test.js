import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/worker.js';
import { runQueue } from '../src/publish.js';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_queue.sql', '0004_trial_reels.sql'])
    sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
  const prepare = (sql, params = []) => ({
    bind: (...args) => prepare(sql, args),
    first: () => sqlite.prepare(sql).get(...params),
    all: () => ({ results: sqlite.prepare(sql).all(...params) }),
    run: () => ({ meta: sqlite.prepare(sql).run(...params) }),
  });
  return {
    prepare,
    batch(statements) {
      sqlite.exec('BEGIN');
      try {
        statements.forEach((s) => s.run());
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
const origin = 'http://127.0.0.1:8787';
const request = (url, method = 'GET', body) =>
  new Request(origin + url, { method, body: JSON.stringify(body), headers: { origin } });
function fixture() {
  const removed = [];
  const env = {
    DB: database(),
    LOCAL_PREVIEW: '1',
    MEDIA: {
      head: async () => ({ size: 164 * 1024 ** 2, httpMetadata: { contentType: 'video/mp4' } }),
      delete: async (keys) => removed.push(...keys),
    },
  };
  const post = {
    id: crypto.randomUUID(),
    title: 'Launch',
    caption: 'Caption',
    description: 'Description',
    tags: 'tech',
    platforms: ['instagram', 'facebook', 'youtube'],
    scheduled: new Date(Date.now() + 3600000).toISOString(),
    video: 'media/' + crypto.randomUUID() + '.mp4',
    cover: null,
  };
  return { env, post, removed };
}
test('Access and same-origin checks protect the API', async () => {
  assert.equal((await worker.fetch(request('/api/posts'), {})).status, 403);
  assert.equal(
    (
      await worker.fetch(new Request(origin + '/api/posts', { method: 'POST' }), {
        LOCAL_PREVIEW: '1',
      })
    ).status,
    403,
  );
});
test('schedule retries create one post and independently timed deliveries', async () => {
  const { env, post } = fixture();
  for (let i = 0; i < 2; i++)
    assert.equal((await worker.fetch(request('/api/posts', 'POST', post), env)).status, 200);
  const rows = await (await worker.fetch(request('/api/posts'), env)).json();
  assert.equal(rows.length, 3);
  const { results } = env.DB.prepare('SELECT platform,next_run FROM deliveries').all();
  assert.ok(results.find((x) => x.platform === 'youtube').next_run < Date.parse(post.scheduled));
  assert.equal(
    results.find((x) => x.platform === 'instagram').next_run,
    Date.parse(post.scheduled),
  );
  await worker.scheduled(null, env);
  assert.ok(
    (await (await worker.fetch(request('/api/posts'), env)).json()).every(
      (x) => x.stage === 'queued',
    ),
  );
});
test('Instagram waits for processing and releases media after confirmed publication', async (t) => {
  const { env, post, removed } = fixture();
  post.platforms = ['instagram'];
  await worker.fetch(request('/api/posts', 'POST', post), env);
  Object.assign(env, {
    META_PAGE_TOKEN: 'test',
    INSTAGRAM_ID: 'ig',
    MEDIA_BASE_URL: 'https://media.example.com',
  });
  const replies = [
    { id: 'container' },
    { status_code: 'IN_PROGRESS' },
    { status_code: 'FINISHED' },
    { id: 'reel' },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()));
  for (const stage of ['processing', 'processing', 'published']) {
    env.DB.prepare('UPDATE deliveries SET next_run=0').run();
    await runQueue(env);
    assert.equal(env.DB.prepare('SELECT stage FROM deliveries').first().stage, stage);
  }
  assert.deepEqual(removed, [post.video]);
  assert.equal(replies.length, 0);
});
test('YouTube continues from provider offset and confirms public visibility', async (t) => {
  const { env, post, removed } = fixture();
  post.platforms = ['youtube'];
  await worker.fetch(request('/api/posts', 'POST', post), env);
  Object.assign(env, {
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
    YOUTUBE_REFRESH_TOKEN: 'token',
  });
  const total = 164 * 1024 ** 2;
  const offset = total - 1024;
  env.MEDIA.get = async (key, { range }) => {
    assert.deepEqual(range, { offset, length: 1024 });
    return { body: new Uint8Array(1024) };
  };
  let sent = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('oauth2.')) return Response.json({ access_token: 'test' });
    if (url.includes('uploadType=resumable')) {
      assert.equal(JSON.parse(init.body).status.publishAt, post.scheduled);
      return new Response(null, { headers: { location: 'https://www.googleapis.com/session' } });
    }
    if (url.endsWith('session')) {
      if (init.headers['Content-Range'].startsWith('bytes */'))
        return new Response(null, { status: 308, headers: { Range: 'bytes=0-' + (offset - 1) } });
      assert.equal(
        init.headers['Content-Range'],
        'bytes ' + offset + '-' + (total - 1) + '/' + total,
      );
      sent = true;
      return Response.json({ id: 'yt' });
    }
    return Response.json({
      items: [{ status: { uploadStatus: 'processed', privacyStatus: 'public' } }],
    });
  });
  for (const stage of ['uploading', 'youtube_scheduled', 'published']) {
    env.DB.prepare('UPDATE deliveries SET next_run=0').run();
    await runQueue(env);
    assert.equal(env.DB.prepare('SELECT stage FROM deliveries').first().stage, stage);
  }
  assert.ok(sent);
  assert.deepEqual(removed, [post.video]);
});

test('multipart routes accept chunk receipts and complete the matching R2 upload', async () => {
  const { env } = fixture();
  let opened, finished;
  env.MEDIA.createMultipartUpload = async (key, metadata) => {
    assert.equal(metadata.httpMetadata.contentType, 'video/mp4');
    opened = key;
    return { uploadId: 'test-session' };
  };
  env.MEDIA.resumeMultipartUpload = (key, id) => {
    assert.equal(key, opened);
    assert.equal(id, 'test-session');
    return {
      async uploadPart(part, body) {
        assert.equal(await new Response(body).text(), 'data');
        return { partNumber: part, etag: 'receipt' };
      },
      async complete(parts) {
        finished = parts;
      },
    };
  };
  const start = await worker.fetch(
    request('/api/uploads', 'POST', { type: 'video/mp4', size: 4 }),
    env,
  );
  assert.equal(start.status, 200);
  const { key, uploadId } = await start.json();
  const params = new URLSearchParams({ key, id: uploadId });
  const part = await worker.fetch(
    new Request(origin + '/api/uploads/part?' + params + '&part=1', {
      method: 'PUT',
      body: 'data',
      headers: { origin, 'content-length': '4' },
    }),
    env,
  );
  assert.equal(part.status, 200);
  const receipt = await part.json();
  const end = await worker.fetch(
    request('/api/uploads/finish?' + params, 'POST', { parts: [receipt] }),
    env,
  );
  assert.equal(end.status, 200);
  assert.deepEqual(finished, [{ partNumber: 1, etag: 'receipt' }]);
});

test('Facebook uses the Reel upload flow and waits for publication', async (t) => {
  const { env, post, removed } = fixture();
  post.platforms = ['facebook'];
  post.cover = 'media/' + crypto.randomUUID() + '.jpg';
  const head = env.MEDIA.head;
  env.MEDIA.head = (key) => (key === post.cover ? { size: 3 } : head(key));
  env.MEDIA.get = async () => ({ body: new Blob(['video']).stream(), size: 5 });
  assert.equal((await worker.fetch(request('/api/posts', 'POST', post), env)).status, 200);
  Object.assign(env, {
    META_PAGE_TOKEN: 'test',
    FACEBOOK_PAGE_ID: 'page',
    MEDIA_BASE_URL: 'https://media.example.com',
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://rupload.facebook.com/video-upload/fb') {
      assert.equal(init.redirect, 'manual');
      assert.equal(init.headers.file_size, '5');
      assert.equal(init.headers.offset, '0');
      assert.equal(await new Response(init.body).text(), 'video');
      assert.equal(init.headers.Authorization, 'OAuth test');
      return Response.json({ success: true });
    }
    if (init.method === 'POST') {
      assert.ok(url.endsWith('/page/video_reels'));
      if (init.body.get('upload_phase') === 'start')
        return Response.json({
          video_id: 'fb',
          upload_url: 'https://rupload.facebook.com/video-upload/fb',
        });
      assert.equal(init.body.get('video_state'), 'PUBLISHED');
      assert.equal(init.body.get('video_id'), 'fb');
      return Response.json({ success: true });
    }
    return Response.json({ status: { publishing_phase: { publish_status: 'published' } } });
  });
  for (const stage of ['uploading', 'finishing', 'processing', 'published']) {
    env.DB.prepare('UPDATE deliveries SET next_run=0').run();
    await runQueue(env);
    assert.equal(env.DB.prepare('SELECT stage FROM deliveries').first().stage, stage);
  }
  assert.deepEqual(removed, [post.video, post.cover]);
});

test('media route streams full and ranged video and hides cleaned or malformed ids', async () => {
  const { env, post } = fixture();
  const bytes = new TextEncoder().encode('0123456789');
  env.MEDIA.get = async (key, { range }) => {
    assert.equal(key, post.video);
    const m = /bytes=(\d+)-(\d+)/.exec(range.get('range') || '');
    const [offset, end] = m ? [+m[1], +m[2]] : [0, bytes.length - 1];
    return {
      size: bytes.length,
      httpMetadata: { contentType: 'video/mp4' },
      range: { offset, length: end - offset + 1 },
      body: new Blob([bytes.slice(offset, end + 1)]).stream(),
    };
  };
  await worker.fetch(request('/api/posts', 'POST', post), env);
  const full = await worker.fetch(request(`/api/media/${post.id}/video`), env);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('cache-control'), 'private, no-store');
  assert.equal(await full.text(), '0123456789');
  const part = await worker.fetch(
    new Request(origin + `/api/media/${post.id}/video`, { headers: { range: 'bytes=2-4' } }),
    env,
  );
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 2-4/10');
  assert.equal(part.headers.get('content-length'), '3');
  assert.equal(await part.text(), '234');
  assert.equal((await worker.fetch(request(`/api/media/${post.id}/cover`), env)).status, 404);
  assert.equal((await worker.fetch(request('/api/media/not-an-id/video'), env)).status, 404);
  env.DB.prepare('UPDATE posts SET cleaned=1 WHERE id=?').bind(post.id).run();
  assert.equal((await worker.fetch(request(`/api/media/${post.id}/video`), env)).status, 404);
  const [row] = await (await worker.fetch(request('/api/posts'), env)).json();
  assert.equal(row.media, 0);
  assert.equal(row.caption, 'Caption');
});
test('retry, reschedule and cancel only touch the right deliveries', async () => {
  const { env, post, removed } = fixture();
  post.cover = 'media/' + crypto.randomUUID() + '.png';
  env.MEDIA.head = async (key) => ({ size: key.endsWith('.png') ? 1024 : 1024 ** 2 });
  await worker.fetch(request('/api/posts', 'POST', post), env);
  const url = '/api/posts/' + post.id;
  const stages = () =>
    env.DB.prepare('SELECT platform,stage,error,lease FROM deliveries ORDER BY platform').all()
      .results;
  // retry resets only attention rows
  env.DB.prepare(
    "UPDATE deliveries SET stage='attention',error='x',lease='l',state='{\"id\":1}' WHERE platform='facebook'",
  ).run();
  env.DB.prepare("UPDATE deliveries SET stage='processing' WHERE platform='youtube'").run();
  assert.equal((await worker.fetch(request(url + '/retry', 'POST'), env)).status, 200);
  const [fb, , yt] = stages();
  assert.deepEqual([fb.stage, fb.error, fb.lease], ['queued', null, null]);
  assert.equal(yt.stage, 'processing');
  assert.equal(
    env.DB.prepare("SELECT state FROM deliveries WHERE platform='facebook'").first().state,
    '{}',
  );
  assert.equal((await worker.fetch(request(url + '/retry', 'GET'), env)).status, 404);
  // refused while any delivery has started
  const next = new Date(Date.now() + 7200000).toISOString();
  assert.equal((await worker.fetch(request(url, 'PATCH', { scheduled: next }), env)).status, 400);
  assert.equal((await worker.fetch(request(url, 'DELETE'), env)).status, 400);
  assert.equal(removed.length, 0);
  env.DB.prepare("UPDATE deliveries SET stage='queued'").run();
  // patch validates, then moves the post and non-YouTube runs
  assert.equal((await worker.fetch(request(url, 'PATCH', { scheduled: 'nope' }), env)).status, 400);
  assert.equal(
    (await worker.fetch(request(url, 'PATCH', { scheduled: '2020-01-01T00:00:00Z' }), env)).status,
    400,
  );
  assert.equal((await worker.fetch(request(url, 'PATCH', { scheduled: next }), env)).status, 200);
  assert.equal(env.DB.prepare('SELECT scheduled FROM posts').first().scheduled, next);
  assert.equal(
    env.DB.prepare("SELECT next_run FROM deliveries WHERE platform='instagram'").first().next_run,
    Date.parse(next),
  );
  // delete removes rows and media
  assert.equal((await worker.fetch(request(url, 'DELETE'), env)).status, 200);
  assert.equal(env.DB.prepare('SELECT count(*) n FROM posts').first().n, 0);
  assert.equal(env.DB.prepare('SELECT count(*) n FROM deliveries').first().n, 0);
  assert.deepEqual(removed, [post.video, post.cover]);
  assert.equal((await worker.fetch(request(url, 'DELETE'), env)).status, 400);
});

test('remove failed drops only failed deliveries, and the post once nothing else is left', async () => {
  const { env, post, removed } = fixture();
  await worker.fetch(request('/api/posts', 'POST', post), env);
  const url = '/api/posts/' + post.id + '/failed';
  const count = (t) => env.DB.prepare('SELECT count(*) n FROM ' + t).first().n;
  const total = count('deliveries');
  env.DB.prepare("UPDATE deliveries SET stage='published' WHERE platform='youtube'").run();
  env.DB.prepare("UPDATE deliveries SET stage='attention' WHERE platform='facebook'").run();
  assert.equal((await worker.fetch(request(url, 'DELETE'), env)).status, 200);
  assert.deepEqual([count('posts'), count('deliveries'), removed.length], [1, total - 1, 0]);
  env.DB.prepare("UPDATE deliveries SET stage='attention'").run();
  assert.equal((await worker.fetch(request(url, 'DELETE'), env)).status, 200);
  assert.deepEqual([count('posts'), count('deliveries'), removed], [0, 0, [post.video]]);
  assert.equal((await worker.fetch(request(url, 'POST'), env)).status, 404);
});

test('trial reels: validated, and only trial posts send trial_params to Instagram', async (t) => {
  const bodies = [];
  for (const trial of ['MANUAL', undefined]) {
    const { env, post } = fixture();
    post.platforms = ['instagram'];
    post.trial = trial;
    assert.equal((await worker.fetch(request('/api/posts', 'POST', post), env)).status, 200);
    Object.assign(env, { META_PAGE_TOKEN: 'test', INSTAGRAM_ID: 'ig', MEDIA_BASE_URL: 'https://media.example.com' });
    t.mock.method(globalThis, 'fetch', async (_, init) => (bodies.push(String(init.body)), Response.json({ id: 'container' })));
    env.DB.prepare('UPDATE deliveries SET next_run=0').run();
    await runQueue(env);
  }
  assert.equal(new URLSearchParams(bodies[0]).get('trial_params'), '{"graduation_strategy":"MANUAL"}');
  assert.equal(new URLSearchParams(bodies[1]).get('trial_params'), null);
  const { env, post } = fixture();
  post.platforms = ['facebook'];
  post.trial = 'MANUAL';
  assert.equal((await worker.fetch(request('/api/posts', 'POST', post), env)).status, 400);
  post.platforms = ['instagram'];
  post.trial = 'SOMETIMES';
  assert.equal((await worker.fetch(request('/api/posts', 'POST', post), env)).status, 400);
});

test('posts with YouTube can be rescheduled or cancelled until they publish', async () => {
  const { env, post } = fixture();
  post.platforms = ['instagram', 'youtube'];
  await worker.fetch(request('/api/posts', 'POST', post), env);
  const url = '/api/posts/' + post.id;
  const next = new Date(Date.now() + 7200000).toISOString();
  // mid-upload: refused while a run holds it, then restarted with the new time
  env.DB.prepare("UPDATE deliveries SET stage='uploading',state='{\"session\":\"s\"}',lease='l',lease_until=? WHERE platform='youtube'").bind(Date.now() + 60000).run();
  assert.equal((await worker.fetch(request(url, 'PATCH', { scheduled: next }), env)).status, 400);
  env.DB.prepare("UPDATE deliveries SET lease=NULL,lease_until=NULL").run();
  const moved = await (await worker.fetch(request(url, 'PATCH', { scheduled: next }), env)).json();
  assert.equal(moved.studio, undefined);
  assert.deepEqual({ ...env.DB.prepare("SELECT stage,state FROM deliveries WHERE platform='youtube'").first() }, { stage: 'queued', state: '{}' });
  // uploaded: allowed, and the answer points to YouTube Studio
  env.DB.prepare("UPDATE deliveries SET stage='youtube_scheduled',state='{\"id\":\"VID\"}' WHERE platform='youtube'").run();
  const gone = await (await worker.fetch(request(url, 'DELETE'), env)).json();
  assert.equal(gone.studio, 'https://studio.youtube.com/video/VID/edit');
  assert.equal(env.DB.prepare('SELECT count(*) n FROM deliveries').first().n, 0);
});
