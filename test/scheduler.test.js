import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/worker.js';
import { createHmac } from 'node:crypto';
import { runQueue } from '../src/publish.js';
import { matches, runDMs } from '../src/autodm.js';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_queue.sql', '0002_autodm.sql', '0003_webhook_log.sql'])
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

test('auto-DM matches whole words only', () => {
  assert.ok(matches('port', 'Port please!'));
  assert.ok(matches('PORT', 'send me the port'));
  assert.ok(!matches('port', 'support'));
  assert.ok(matches('', 'anything'));
});
async function dmFixture(gate) {
  const { env, post } = fixture();
  Object.assign(env, {
    META_IG_USER_TOKEN: 't',
    INSTAGRAM_ID: 'IG1',
    META_APP_SECRET: 's',
    META_WEBHOOK_TOKEN: 'v',
  });
  post.platforms = ['instagram'];
  post.dm = { keyword: 'port', replies: 'Sent!', message: 'Here', link: 'https://example.com/x', gate };
  assert.equal((await worker.fetch(request('/api/posts', 'POST', post), env)).status, 200);
  env.DB.prepare("UPDATE deliveries SET stage='published',state='{\"id\":\"M1\"}'").run();
  const hook = (body, secret = 's') => {
    const raw = JSON.stringify(body);
    return worker.fetch(
      new Request(origin + '/webhook/instagram', {
        method: 'POST',
        body: raw,
        headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') },
      }),
      env,
      { waitUntil: (p) => p },
    );
  };
  const comment = (id, from, text = 'PORT', extra = {}) => ({
    entry: [{ changes: [{ field: 'comments', value: { id, from: { id: from }, media: { id: 'M1' }, text, ...extra } }] }],
  });
  return { env, hook, comment };
}
function graph(follow) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body && JSON.parse(init.body) });
    return Response.json(String(url).includes('is_user_follow_business') ? { is_user_follow_business: follow } : { id: 'x' });
  };
  return calls;
}
test('webhook rejects bad signatures and ignores non-matching, own and reply comments', async () => {
  const { env, hook, comment } = await dmFixture(false);
  assert.equal((await hook(comment('c0', 'U1'), 'wrong')).status, 403);
  await hook(comment('c1', 'U1', 'nice reel'));
  await hook(comment('c2', 'IG1'));
  await hook(comment('c3', 'U2', 'PORT', { parent_id: 'c1' }));
  assert.equal(env.DB.prepare('SELECT * FROM dm_jobs').all().results.length, 0);
  const notes = env.DB.prepare('SELECT note FROM webhook_log').all().results.map((x) => x.note).join('|');
  assert.match(notes, /bad signature/);
  assert.match(notes, /keyword not found/);
  assert.match(notes, /our own account/);
  assert.match(notes, /reply to a comment/);
});
test('one DM per person, sent privately, then a public reply', async () => {
  const { env, hook, comment } = await dmFixture(false);
  await hook(comment('c1', 'U1'));
  await hook(comment('c2', 'U1', 'port again'));
  assert.equal(env.DB.prepare('SELECT * FROM dm_jobs').all().results.length, 1);
  const calls = graph(null);
  await runDMs(env);
  await runDMs(env);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body, { recipient: { comment_id: 'c1' }, message: { text: 'Here\nhttps://example.com/x' } });
  assert.ok(calls[1].url.endsWith('/c1/replies'));
  assert.equal(env.DB.prepare('SELECT stage FROM dm_jobs').first().stage, 'sent');
});
test('follow gate holds every commenter until they tap, then checks the follow', async () => {
  const { env, hook, comment } = await dmFixture(true);
  await hook(comment('c2', 'U2'));
  graph(false);
  await runDMs(env);
  assert.equal(env.DB.prepare("SELECT stage FROM dm_jobs WHERE comment_id='c2'").first().stage, 'gated');
  const tap = { entry: [{ messaging: [{ sender: { id: 'U2' }, postback: { payload: 'follow:c2' } }] }] };
  await hook(tap);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(env.DB.prepare("SELECT stage FROM dm_jobs WHERE comment_id='c2'").first().stage, 'gated'); // still not following
  graph(true);
  await hook(tap);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(env.DB.prepare("SELECT stage FROM dm_jobs WHERE comment_id='c2'").first().stage, 'sent');
});

test('the privacy page is public but the API is not', async () => {
  const env = { ASSETS: { fetch: async () => new Response('policy') } };
  assert.equal((await worker.fetch(new Request(origin + '/privacy'), env)).status, 200);
  assert.equal((await worker.fetch(new Request(origin + '/api/posts'), env)).status, 403);
});
