// Comment-to-DM: webhook -> dm_jobs queue -> paced sends from the minute cron.
const minute = 60000;
const keys = ['META_IG_USER_TOKEN', 'INSTAGRAM_ID', 'META_APP_SECRET', 'META_WEBHOOK_TOKEN'];
export const autodmConfigured = (env) => keys.every((k) => Boolean(env[k]));

const graph = (env) => 'https://graph.facebook.com/' + (env.META_VERSION || 'v27.0') + '/';
const auth = (env) => ({ Authorization: 'Bearer ' + env.META_IG_USER_TOKEN });

async function call(env, path, body) {
  const fail = async (result, status) => {
    // Meta's reason goes to the private debug log only; the UI keeps the short code.
    await log(env, 'meta refused ' + path.split('/').pop() + ': ' + JSON.stringify(result.error ?? result).slice(0, 600));
    throw new Error('Provider returned ' + (result.error?.code ?? status) + '.');
  };
  const response = await fetch(graph(env) + path, {
    method: 'POST',
    headers: { ...auth(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error) await fail(result, response.status);
  return result;
}

// true/false when Meta says, null when it will not tell us (the tap is then trusted).
async function follows(env, user) {
  try {
    const response = await fetch(graph(env) + user + '?fields=is_user_follow_business', {
      headers: auth(env),
    });
    const body = await response.json();
    return typeof body.is_user_follow_business === 'boolean' ? body.is_user_follow_business : null;
  } catch {
    return null;
  }
}

const gateMessage = (id, text) => ({
  attachment: {
    type: 'template',
    payload: {
      template_type: 'button',
      text,
      buttons: [{ type: 'postback', title: "I'm following", payload: 'follow:' + id }],
    },
  },
});

export function matches(keyword, text = '') {
  const k = keyword.trim().toLowerCase();
  if (!k) return true;
  const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[^\\p{L}\\p{N}])' + escaped + '($|[^\\p{L}\\p{N}])', 'u').test(
    String(text).toLowerCase(),
  );
}

// Validates the Compose payload; returns the autodm row fields or null.
export function validDM(dm) {
  if (!dm) return null;
  const bad = (m) => {
    throw new TypeError(m);
  };
  const keyword = String(dm.keyword ?? '').trim();
  const replies = String(dm.replies ?? '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
  const message = String(dm.message ?? '').trim();
  const link = String(dm.link ?? '').trim();
  if (keyword.length > 30) bad('Auto-DM keyword can be up to 30 characters.');
  if (replies.length > 10 || replies.some((x) => x.length > 100))
    bad('Use up to 10 public replies of up to 100 characters.');
  if (!message || message.length > 600) bad('Write an auto-DM message of up to 600 characters.');
  if (link) {
    let url;
    try {
      url = new URL(link);
    } catch {
      bad('Enter the auto-DM link as a full https:// address.');
    }
    if (url.protocol !== 'https:' || link.length > 300)
      bad('Enter the auto-DM link as a full https:// address.');
  }
  return { keyword, replies: replies.join('\n'), message, link, gate: dm.gate ? 1 : 0 };
}

async function signed(raw, header, secret) {
  const m = /^sha256=([a-f0-9]{64})$/.exec(header || '');
  if (!m) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const sig = Uint8Array.from(m[1].match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(raw));
}

async function log(env, note) {
  try {
    await env.DB.prepare('INSERT INTO webhook_log(ts,note) VALUES(?,?)').bind(Date.now(), note).run();
  } catch {} // debug aid only; never fail a webhook because of it
}

async function enqueue(env, c) {
  // Our own public replies come back as comments from the business account; replies to comments are skipped.
  if (!c?.id || !c.from?.id || !c.media?.id) return log(env, 'comment skipped: missing id, author or media');
  if (c.parent_id) return log(env, 'comment skipped: reply to a comment');
  if (c.from.id === env.INSTAGRAM_ID) return log(env, 'comment skipped: written by our own account');
  const rule = await env.DB.prepare(
    `SELECT a.post_id,a.keyword FROM autodm a JOIN deliveries d ON d.post_id=a.post_id AND d.platform='instagram'
    WHERE d.stage='published' AND json_extract(d.state,'$.id')=?`,
  )
    .bind(c.media.id)
    .first();
  if (!rule) return log(env, 'comment skipped: no auto-DM rule for media ' + c.media.id);
  if (!matches(rule.keyword, c.text)) return log(env, 'comment skipped: keyword not found');
  // One DM per person per post, even if they comment twice.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO dm_jobs(comment_id,post_id,user_id,next_run)
    SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM dm_jobs WHERE post_id=? AND user_id=?)`,
  )
    .bind(c.id, rule.post_id, c.from.id, Date.now(), rule.post_id, c.from.id)
    .run();
  await log(env, 'comment queued from ' + c.from.id);
}

// Claims the job from `from`, sends, records the outcome. `first` = reply to the comment, else message the user.
async function attempt(env, job, from, first) {
  const claimed = await env.DB.prepare(
    'UPDATE dm_jobs SET stage=?,next_run=? WHERE comment_id=? AND stage=?',
  )
    .bind('sending', Date.now() + 5 * minute, job.comment_id, from)
    .run();
  if (!claimed.meta.changes) return;
  let stage = 'sent';
  let error = null;
  try {
    // Meta only exposes follow status after the person messages or taps us, so a comment alone always gets the gate.
    const hold = job.gate && (first || (await follows(env, job.user_id)) === false);
    const text = [job.message, job.link].filter(Boolean).join('\n');
    await call(env, env.INSTAGRAM_ID + '/messages', {
      recipient: first ? { comment_id: job.comment_id } : { id: job.user_id },
      message: hold
        ? gateMessage(
            job.comment_id,
            first ? 'Follow me first, then tap below and I will send it.' : "I can't see the follow yet. Follow, then tap again.",
          )
        : { text },
    });
    if (hold) stage = 'gated';
    else if (first) {
      const lines = job.replies.split('\n').filter(Boolean);
      // The public reply is a courtesy; a failure must not turn a delivered DM into an error.
      if (lines.length)
        await call(env, job.comment_id + '/replies', {
          message: lines[Math.floor(Math.random() * lines.length)],
        }).catch(() => {});
    }
  } catch (e) {
    stage = 'attention';
    error = e.message.startsWith('Provider returned') ? e.message : 'Could not send the DM.';
  }
  await env.DB.prepare('UPDATE dm_jobs SET stage=?,error=? WHERE comment_id=?')
    .bind(stage, error, job.comment_id)
    .run();
}

const jobs = `SELECT j.*,a.replies,a.message,a.link,a.gate FROM dm_jobs j JOIN autodm a ON a.post_id=j.post_id`;

async function tap(env, user, payload) {
  const job = await env.DB.prepare(jobs + " WHERE j.comment_id=? AND j.user_id=? AND j.stage='gated'")
    .bind(payload.slice(7), user)
    .first();
  if (job) await attempt(env, job, 'gated', false);
}

export async function webhook(request, env, ctx) {
  if (!autodmConfigured(env)) return new Response('Not configured.', { status: 403 });
  if (request.method === 'GET') {
    const q = new URL(request.url).searchParams;
    return q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === env.META_WEBHOOK_TOKEN
      ? new Response(q.get('hub.challenge'))
      : new Response('Forbidden.', { status: 403 });
  }
  if (request.method !== 'POST') return new Response('Method not allowed.', { status: 405 });
  const raw = await request.text();
  if (!(await signed(raw, request.headers.get('x-hub-signature-256'), env.META_APP_SECRET))) {
    await log(env, 'rejected: bad signature');
    return new Response('Forbidden.', { status: 403 });
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response('Bad request.', { status: 400 });
  }
  await log(
    env,
    'received: ' +
      (body.entry || [])
        .flatMap((e) => [...(e.changes || []).map((c) => c.field), ...(e.messaging || []).map(() => 'messaging')])
        .join(',') || 'received: empty',
  );
  for (const entry of body.entry || []) {
    for (const change of entry.changes || [])
      if (change.field === 'comments') await enqueue(env, change.value);
    // Postbacks arrive as entry.messaging[] or as a messaging_postbacks change, depending on the login type.
    const taps = [
      ...(entry.messaging || []),
      ...(entry.changes || []).filter((c) => c.field === 'messaging_postbacks').map((c) => c.value),
    ];
    for (const m of taps) {
      const payload = m?.postback?.payload;
      if (m.sender?.id && typeof payload === 'string' && payload.startsWith('follow:'))
        ctx.waitUntil(tap(env, m.sender.id, payload).catch(() => {}));
    }
  }
  return new Response('ok');
}

// About 3 a minute (180 an hour) keeps a viral reel under Instagram's hourly DM ceiling.
export async function runDMs(env) {
  const now = Date.now();
  await env.DB.prepare('DELETE FROM webhook_log WHERE ts<?').bind(now - 7 * 86400000).run();
  await env.DB.prepare(
    "UPDATE dm_jobs SET stage='attention',error='Interrupted while sending. Check the DM thread.' WHERE stage='sending' AND next_run<?",
  )
    .bind(now)
    .run();
  const due = await env.DB.prepare(
    jobs + " WHERE j.stage='queued' AND j.next_run<=? ORDER BY j.next_run LIMIT 3",
  )
    .bind(now)
    .all();
  for (const job of due.results) await attempt(env, job, 'queued', true);
}

// Can we read DMs from people with no app role? Shows who wrote and the first 30 characters only.
async function inbox(env) {
  const get = async (path, token) => {
    const r = await fetch(graph(env) + path, { headers: { Authorization: 'Bearer ' + token } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  // Plain list first, then open each chat: Meta refuses the combined request as too much data.
  const look = async (id, token) => {
    const list = await get(id + '/conversations?platform=instagram&limit=5&fields=updated_time,participants', token);
    if (!list.body?.data) return { status: list.status, error: list.body?.error?.message };
    return Promise.all(
      list.body.data.map(async (c) => {
        const m = await get(c.id + '?fields=messages.limit(3){created_time,from,message}', token);
        return {
          updated: c.updated_time,
          people: (c.participants?.data || []).map((x) => x.id + '/' + (x.username || '')),
          messages: m.body?.messages?.data?.map((x) => `${x.created_time} ${x.from?.id}: ${String(x.message || '').slice(0, 30)}`) ?? m.body?.error?.message,
        };
      }),
    );
  };
  return {
    viaInstagramId: await look(env.INSTAGRAM_ID, env.META_IG_USER_TOKEN),
    viaPage: await look(env.FACEBOOK_PAGE_ID, env.META_PAGE_TOKEN),
  };
}

// One-off admin call: subscribes the Instagram account to the app's webhooks and shows Meta's answer.
export async function subscribe(env) {
  const url = graph(env) + env.INSTAGRAM_ID + '/subscribed_apps';
  const read = async (response) => ({ status: response.status, body: await response.json().catch(() => null) });
  const set = await fetch(url, {
    method: 'POST',
    headers: auth(env),
    body: new URLSearchParams({ subscribed_fields: 'comments,messages,messaging_postbacks' }),
  });
  const page = graph(env) + env.FACEBOOK_PAGE_ID + '/subscribed_apps';
  const pageSet = await fetch(page, {
    method: 'POST',
    headers: auth(env),
    body: new URLSearchParams({ subscribed_fields: 'feed,messages,messaging_postbacks' }),
  });
  const current = await read(await fetch(url, { headers: auth(env) }));
  // Asks Meta what our own token can do; never returns the token itself.
  const appId = current.body?.data?.[0]?.app_id;
  const inspect = async (token) => {
    if (!token) return 'not set';
    const r = await read(
      await fetch(
        graph(env) + 'debug_token?' +
          new URLSearchParams({ input_token: token, access_token: appId + '|' + env.META_APP_SECRET }),
      ),
    );
    const d = r.body?.data;
    return d
      ? { valid: d.is_valid, type: d.type, app_id: d.app_id, expires_at: d.expires_at, error: d.error?.message, scopes: d.scopes }
      : r;
  };
  return {
    subscribe: await read(set),
    current,
    page: await read(pageSet),
    pageCurrent: await read(await fetch(page, { headers: auth(env) })),
    inbox: await inbox(env),
    pageToken: await inspect(env.META_PAGE_TOKEN),
    igToken: await inspect(env.META_IG_USER_TOKEN),
  };
}
