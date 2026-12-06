const minute = 60000;
const chunk = 16 * 1024 ** 2;
const keys = {
  instagram: ['META_PAGE_TOKEN', 'INSTAGRAM_ID', 'MEDIA_BASE_URL'],
  facebook: ['META_PAGE_TOKEN', 'FACEBOOK_PAGE_ID'],
  youtube: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'YOUTUBE_REFRESH_TOKEN'],
};
// instagram2 and facebook2 are the vivek_l99 accounts: same API, own token and IDs.
export function account(env, platform) {
  if (platform === 'instagram2') return { ...env, META_PAGE_TOKEN: env.META_PAGE_TOKEN2, INSTAGRAM_ID: env.INSTAGRAM_ID2 };
  if (platform === 'facebook2') return { ...env, META_PAGE_TOKEN: env.META_PAGE_TOKEN2, FACEBOOK_PAGE_ID: env.FACEBOOK_PAGE_ID2 };
  return env;
}
export function configured(env, platform) {
  const e = account(env, platform);
  return keys[platform.replace(/2$/, '')].every((key) => Boolean(e[key]));
}

async function json(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) {
    // Provider error text can contain credentials, media URLs or upload sessions.
    const code = body.error?.code ?? response.status;
    const reason = body.error?.errors?.[0]?.reason || body.error?.error_subcode || '';
    throw new Error('Provider returned ' + code + (reason ? ' (' + reason + ')' : '') + '.');
  }
  return body;
}
function progress(stage, state, delay = 0) {
  return { stage, state, at: Date.now() + delay };
}

export async function uploadFacebookReel(env, key, uploadUrl) {
  if (new URL(uploadUrl).origin !== 'https://rupload.facebook.com')
    throw new Error('Facebook could not verify the Reel upload destination.');
  const video = await env.MEDIA.get(key);
  if (!video) throw new Error('Facebook could not find the Reel video in storage.');
  const response = await fetch(uploadUrl, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: 'OAuth ' + env.META_PAGE_TOKEN,
      'Content-Type': 'application/octet-stream',
      offset: '0',
      file_size: String(video.size),
    },
    body: video.body,
  }).catch(() => {
    throw new Error('Facebook could not connect to the Reel upload service.');
  });
  if (response.status >= 300 && response.status < 400)
    throw new Error(
      'Facebook could not upload the Reel because the upload service redirected the request.',
    );
  const uploaded = await json(response);
  if (!uploaded.success) throw new Error('Facebook could not upload the Reel.');
}

async function meta(p, env, state) {
  const graph = 'https://graph.facebook.com/' + (env.META_VERSION || 'v27.0') + '/';
  const headers = {
    Authorization: 'Bearer ' + env.META_PAGE_TOKEN,
  };
  const media = (key) => env.MEDIA_BASE_URL.replace(/\/$/, '') + '/' + key;
  const post = async (path, body) =>
    json(await fetch(graph + path, { method: 'POST', headers, body }));
  const get = async (path) => json(await fetch(graph + path, { headers }));
  if (p.platform.replace(/2$/, '') === 'facebook') {
    const endpoint = env.FACEBOOK_PAGE_ID + '/video_reels';
    if (!state.id) {
      const result = await post(endpoint, new URLSearchParams({ upload_phase: 'start' }));
      const url = new URL(result.upload_url);
      if (!result.video_id || url.origin !== 'https://rupload.facebook.com')
        throw new Error('Facebook could not initialize the Reel.');
      return progress('uploading', { id: result.video_id, uploadUrl: url.href });
    }
    if (p.stage === 'uploading' && state.uploadUrl) {
      await uploadFacebookReel(env, p.video, state.uploadUrl);
      return progress('finishing', { id: state.id });
    }
    if (p.stage === 'finishing') {
      const result = await post(
        endpoint,
        new URLSearchParams({
          upload_phase: 'finish',
          video_id: state.id,
          video_state: 'PUBLISHED',
          description: p.caption,
          title: p.title,
        }),
      );
      if (!result.success) throw new Error('Facebook could not finish the Reel.');
      return progress('processing', state, minute);
    }
    const info = await get(state.id + '?fields=status,published');
    if (
      info.status?.publishing_phase?.publish_status === 'published' ||
      (info.published && info.status?.video_status === 'ready')
    )
      return progress('published', state);
    if (
      ['error', 'expired', 'upload_failed'].includes(info.status?.video_status) ||
      info.status?.publishing_phase?.publish_status === 'error'
    )
      throw new Error('Facebook could not process this video.');
    return progress('processing', state, 5 * minute);
  }
  if (!state.id) {
    const body = new URLSearchParams({
      media_type: 'REELS',
      video_url: media(p.video),
      caption: p.caption,
    });
    if (p.cover) body.set('cover_url', media(p.cover));
    // Trial reels go to non-followers first; MANUAL = graduate in the app, SS_PERFORMANCE = Instagram decides.
    if (p.trial) body.set('trial_params', JSON.stringify({ graduation_strategy: p.trial }));
    const result = await post(env.INSTAGRAM_ID + '/media', body);
    if (!result.id) throw new Error('Instagram did not return a container ID.');
    return progress('processing', { id: result.id }, minute);
  }
  const info = await get(state.id + '?fields=status_code');
  if (info.status_code === 'PUBLISHED') return progress('published', state);
  if (info.status_code === 'IN_PROGRESS') return progress('processing', state, minute);
  if (info.status_code !== 'FINISHED')
    throw new Error('Instagram container status: ' + info.status_code);
  const published = await post(
    env.INSTAGRAM_ID + '/media_publish',
    new URLSearchParams({ creation_id: state.id }),
  );
  if (!published.id) throw new Error('Check Instagram for the submitted reel.');
  const link = (await get(published.id + '?fields=permalink').catch(() => ({}))).permalink;
  return progress('published', { id: published.id, link });
}

async function youtube(p, env, state) {
  const token = await json(
    await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: env.YOUTUBE_REFRESH_TOKEN,
        grant_type: 'refresh_token',
      }),
    }),
  );
  const auth = { Authorization: 'Bearer ' + token.access_token };
  const base = 'https://www.googleapis.com/upload/youtube/v3/';
  if (state.id) {
    const endpoint =
      'https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=' +
      encodeURIComponent(state.id);
    const detail = (await json(await fetch(endpoint, { headers: auth }))).items?.[0];
    if (!detail || ['failed', 'rejected', 'deleted'].includes(detail.status.uploadStatus))
      throw new Error('Check this upload in YouTube Studio.');
    if (p.cover && !state.thumbnail && detail.status.uploadStatus === 'processed') {
      const cover = await env.MEDIA.get(p.cover);
      await json(
        await fetch(
          base + 'thumbnails/set?uploadType=media&videoId=' + encodeURIComponent(state.id),
          {
            method: 'POST',
            headers: { ...auth, 'Content-Type': cover.httpMetadata.contentType },
            body: cover.body,
          },
        ),
      );
      state.thumbnail = true;
    }
    if (detail.status.privacyStatus === 'public' && (!p.cover || state.thumbnail))
      return progress('published', state);
    if (
      detail.status.uploadStatus === 'processed' &&
      !detail.status.publishAt &&
      detail.status.privacyStatus === 'private' &&
      Date.now() > Date.parse(p.scheduled) + 10 * minute
    )
      throw new Error('Video is still private. Check the publish time in YouTube Studio.');
    const delay =
      !p.cover || state.thumbnail
        ? Math.max(5 * minute, Date.parse(p.scheduled) - Date.now())
        : minute;
    return progress('youtube_scheduled', state, delay);
  }
  if (!state.session) {
    const video = await env.MEDIA.head(p.video);
    const response = await fetch(base + 'videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        ...auth,
        'Content-Type': 'application/json',
        'X-Upload-Content-Length': String(video.size),
        'X-Upload-Content-Type': video.httpMetadata.contentType,
      },
      body: JSON.stringify({
        snippet: {
          title: p.title,
          description: p.description,
          categoryId: '22',
          tags: p.tags
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
        },
        status: { privacyStatus: 'private', publishAt: p.scheduled },
      }),
    });
    if (!response.ok) await json(response);
    const session = response.headers.get('Location');
    if (!session || new URL(session).origin !== 'https://www.googleapis.com')
      throw new Error('Unexpected YouTube upload session.');
    return progress('uploading', {
      session,
      size: video.size,
      type: video.httpMetadata.contentType,
    });
  }
  const put = (range, body) =>
    fetch(state.session, {
      method: 'PUT',
      redirect: 'manual',
      headers: {
        ...auth,
        'Content-Range': range,
        'Content-Type': state.type,
      },
      body,
    });
  const completed = async (response) => {
    const result = await json(response);
    if (!result.id) throw new Error('Check YouTube Studio for the completed upload.');
    return progress('youtube_scheduled', { id: result.id }, minute);
  };
  // Ask Google which bytes it persisted, including after an interrupted request.
  const status = await put('bytes */' + state.size, null);
  if (status.status !== 308) return completed(status);
  const range = status.headers.get('Range');
  const offset = range ? Number(range.split('-')[1]) + 1 : 0;
  const length = Math.min(chunk, state.size - offset);
  const part = await env.MEDIA.get(p.video, { range: { offset, length } });
  const response = await put(
    'bytes ' + offset + '-' + (offset + length - 1) + '/' + state.size,
    part.body,
  );
  if (response.status === 308) return progress('uploading', state);
  return completed(response);
}

export async function runQueue(env) {
  const now = Date.now();
  // A lost lease during a non-idempotent submission requires checking the destination.
  await env.DB.prepare(
    `UPDATE deliveries SET stage='attention',error='Interrupted during submission. Check the destination before scheduling again.',lease=NULL
    WHERE lease_until < ? AND lease IS NOT NULL AND platform != 'youtube'`,
  )
    .bind(now)
    .run();
  const due = await env.DB.prepare(
    `SELECT p.*,d.platform,d.stage,d.state FROM deliveries d JOIN posts p ON p.id=d.post_id
    WHERE stage NOT IN ('published','attention') AND next_run<=? AND (lease IS NULL OR lease_until<?) ORDER BY next_run LIMIT 3`,
  )
    .bind(now, now)
    .all();
  for (const p of due.results) {
    const lease = crypto.randomUUID();
    const claimed = await env.DB.prepare(
      `UPDATE deliveries SET lease=?,lease_until=? WHERE post_id=? AND platform=? AND stage=?
      AND next_run<=? AND (lease IS NULL OR lease_until<?)`,
    )
      .bind(lease, now + 16 * minute, p.id, p.platform, p.stage, now, now)
      .run();
    if (!claimed.meta.changes) continue;
    const state = JSON.parse(p.state);
    let next,
      error = null;
    try {
      if (!configured(env, p.platform)) throw new Error('Missing destination credentials.');
      next = await (p.platform === 'youtube' ? youtube : meta)(p, account(env, p.platform), state);
      next.state.failures = 0;
    } catch (e) {
      error =
        e.message.startsWith('Provider returned') ||
        /^(Missing|Instagram container|Interrupted|Video is still|Check |Facebook could)/.test(
          e.message,
        )
          ? e.message
          : 'Transfer interrupted. Check the destination and its credentials.';
      state.failures = (state.failures || 0) + 1;
      const retry = p.platform === 'youtube' && state.failures <= 4;
      next = progress(retry ? p.stage : 'attention', state, 2 ** state.failures * minute);
    }
    await env.DB.prepare(
      `UPDATE deliveries SET stage=?,state=?,next_run=?,lease=NULL,lease_until=NULL,error=?
      WHERE post_id=? AND platform=? AND lease=?`,
    )
      .bind(next.stage, JSON.stringify(next.state), next.at, error, p.id, p.platform, lease)
      .run();
  }
  // Instagram posts published before links were stored: fetch the permalink once ('' = Instagram has none).
  const unlinked = await env.DB.prepare(
    `SELECT post_id,platform,json_extract(state,'$.id') AS ref FROM deliveries
    WHERE platform IN ('instagram','instagram2') AND stage='published' AND json_extract(state,'$.link') IS NULL LIMIT 3`,
  ).all();
  for (const d of unlinked.results) {
    const e = account(env, d.platform);
    try {
      const graph = 'https://graph.facebook.com/' + (env.META_VERSION || 'v27.0') + '/';
      const r = await (await fetch(graph + d.ref + '?fields=permalink', { headers: { Authorization: 'Bearer ' + e.META_PAGE_TOKEN } })).json();
      await env.DB.prepare(`UPDATE deliveries SET state=json_set(state,'$.link',?) WHERE post_id=? AND platform=?`)
        .bind(r.permalink ?? '', d.post_id, d.platform)
        .run();
    } catch {} // network trouble: try again next minute
  }
  const done = await env.DB.prepare(
    `SELECT id,video,cover FROM posts WHERE cleaned=0 AND NOT EXISTS
    (SELECT 1 FROM deliveries WHERE post_id=posts.id AND stage!='published') LIMIT 4`,
  ).all();
  for (const p of done.results) {
    await env.MEDIA.delete([p.video, p.cover].filter(Boolean));
    await env.DB.prepare('UPDATE posts SET cleaned=1 WHERE id=?').bind(p.id).run();
  }
}
