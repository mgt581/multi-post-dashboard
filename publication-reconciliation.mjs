import { evaluateFacebookVideoReadiness } from './facebook-video-readiness.mjs';
import { evaluateTikTokPublishStatus } from './tiktok-publish-status.mjs';

const graphBase = 'https://graph.facebook.com/v18.0';
const tiktokBase = env => String(env.TIKTOK_API_BASE_URL || 'https://open.tiktokapis.com').replace(/\/+$/, '');

async function tiktokStatus(env, fetcher, token, publishId) {
  const response = await fetcher(`${tiktokBase(env)}/v2/post/publish/status/fetch/`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ publish_id: publishId })
  });
  const result = await response.json().catch(() => ({}));
  const code = String(result?.error?.code || '');
  if (response.ok && (!code || code === 'ok')) return { data: result.data || result };
  return { error: code || `http_${response.status}`, expired: code === 'access_token_invalid' || response.status === 401 };
}

/**
 * TikTok access tokens last 24 hours, so the one saved with an upload stops working
 * long before the 7-day re-check window ends. Use the workspace's current token,
 * refreshing it when it has expired too. Returns '' when the account was disconnected.
 */
async function currentTikTokToken(env, fetcher, item, now) {
  const account = await env.DB.prepare(`SELECT id, access_token, refresh_token, expires_at, tiktok_open_id FROM accounts
    WHERE folder_id = ? AND user_id = ? AND platform = 'tiktok' ORDER BY id DESC LIMIT 1`).bind(item.folder_id, item.user_id).first();
  if (!account?.access_token) return '';
  if (account.access_token !== item.access_token && Number(account.expires_at || 0) > (now + 60) * 1000) return account.access_token;
  const key = env.TIKTOK_PUBLISH_CLIENT_KEY || env.TIKTOK_CLIENT_KEY;
  const secret = env.TIKTOK_PUBLISH_CLIENT_SECRET || env.TIKTOK_CLIENT_SECRET;
  if (!account.refresh_token || !key || !secret) return '';
  const response = await fetcher(`${tiktokBase(env)}/v2/oauth/token/`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: key, client_secret: secret, grant_type: 'refresh_token', refresh_token: account.refresh_token })
  });
  const json = await response.json().catch(() => ({}));
  const fresh = json?.data || json || {};
  if (!response.ok || json?.error || !fresh.access_token) throw new Error('TikTok token refresh failed');
  if (account.tiktok_open_id && fresh.open_id && fresh.open_id !== account.tiktok_open_id) throw new Error('TikTok refresh returned a different account');
  const expiresAt = (now + Number(fresh.expires_in || 3600)) * 1000;
  const refreshToken = fresh.refresh_token || account.refresh_token;
  // Only replace the token we refreshed: never overwrite a newer sign-in or revive a removed account.
  await env.DB.prepare(`UPDATE accounts SET access_token = ?, refresh_token = ?, expires_at = ?
    WHERE id = ? AND platform = 'tiktok' AND access_token = ?`).bind(fresh.access_token, refreshToken, expiresAt, account.id, account.access_token).run();
  await env.DB.prepare(`UPDATE tokens SET access_token = ?, refresh_token = ?, expires_at = ?
    WHERE folder_id = ? AND platform = 'tiktok' AND access_token = ?`).bind(fresh.access_token, refreshToken, expiresAt, item.folder_id, account.access_token).run();
  return fresh.access_token;
}

/** Reconcile only provider-confirmed outcomes. Unknown responses retain a place for review. */
export async function reconcilePendingPublications(env, fetcher = fetch, now = Math.floor(Date.now() / 1000)) {
  const { results = [] } = await env.DB.prepare(`SELECT s.id AS slot_id, s.user_id, s.platform,
      u.id AS session_id, u.video_id, u.access_token, u.page_id, u.title, u.folder_id, s.created_at
    FROM billing_publish_slots s
    JOIN billing_publish_sessions b ON b.slot_id = s.id
    JOIN upload_sessions u ON u.id = b.session_id
    WHERE s.status = 'pending' AND s.platform IN ('facebook', 'tiktok')
      AND u.video_id IS NOT NULL AND u.access_token IS NOT NULL
      AND s.created_at > ?
    ORDER BY COALESCE(s.reconciled_at, 0), s.created_at LIMIT 30`).bind(now - 7 * 86400).all();
  // After 7 days the providers no longer report status; leave those for manual review.
  let completed = 0;
  let failed = 0;
  for (const item of results) {
    try {
      let ready = false;
      let rejected = false;
      if (item.platform === 'facebook') {
        const params = new URLSearchParams({ access_token: item.access_token, fields: 'id,status,permalink_url,published' });
        if (env.FB_CLIENT_SECRET) {
          const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.FB_CLIENT_SECRET),
            { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(item.access_token));
          params.set('appsecret_proof', [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join(''));
        }
        const response = await fetcher(`${graphBase}/${encodeURIComponent(item.video_id)}?${params}`);
        if (!response.ok) throw new Error('Facebook status unavailable');
        const outcome = evaluateFacebookVideoReadiness(item.video_id, await response.json());
        ready = outcome.ready;
        rejected = outcome.failed;
      } else {
        let result = await tiktokStatus(env, fetcher, item.access_token, item.video_id);
        if (result.expired) {
          const token = await currentTikTokToken(env, fetcher, item, now);
          if (token) {
            await env.DB.prepare('UPDATE upload_sessions SET access_token = ? WHERE id = ?').bind(token, item.session_id).run();
            result = await tiktokStatus(env, fetcher, token, item.video_id);
          }
        }
        if (result.error) throw new Error(`TikTok status unavailable (${result.error})`);
        const outcome = evaluateTikTokPublishStatus(result.data);
        ready = outcome.publiclyAvailable || (outcome.complete && String(item.title || '').toUpperCase() !== 'PUBLIC_TO_EVERYONE');
        rejected = outcome.failed;
        // A day on, two answers are final even though TikTok gives no public post ID:
        // published (e.g. a private account, or never made public), and an upload that
        // never arrived (upload links only last an hour).
        if (!ready && !rejected && now - Number(item.created_at) > 86400) {
          console.warn('TikTok post still open after a day', item.slot_id, outcome.status || 'no status');
          if (outcome.complete) ready = true;
          else if (outcome.status === 'PROCESSING_UPLOAD') rejected = true;
        }
      }
      if (ready || rejected) {
        const status = ready ? 'completed' : 'failed';
        const changed = await env.DB.prepare(`UPDATE billing_publish_slots
          SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN ? ELSE completed_at END, reconciled_at = ?
          WHERE id = ? AND status = 'pending'`).bind(status, status, now, now, item.slot_id).run();
        if (Number(changed?.meta?.changes ?? changed?.changes ?? 0)) {
          if (ready) {
            completed++;
            await env.DB.prepare(`INSERT INTO billing_usage_events (user_id, event_type, platform, created_at)
              VALUES (?, 'publish_metered', ?, ?)`).bind(item.user_id, item.platform, now).run();
            // The session remains for an already-open page to observe the result.
          } else {
            failed++;
            await env.DB.prepare('DELETE FROM billing_publish_sessions WHERE session_id = ?').bind(item.session_id).run();
            await env.DB.prepare('DELETE FROM upload_sessions WHERE id = ?').bind(item.session_id).run();
          }
        }
      } else {
        await env.DB.prepare("UPDATE billing_publish_slots SET reconciled_at = ? WHERE id = ? AND status = 'pending'")
          .bind(now, item.slot_id).run();
      }
    } catch (error) {
      // A network or provider failure is not evidence of a failed publication.
      console.warn('Publication reconciliation pending', item.platform, item.slot_id, error?.message);
      await env.DB.prepare("UPDATE billing_publish_slots SET reconciled_at = ? WHERE id = ? AND status = 'pending'")
        .bind(now, item.slot_id).run();
    }
  }
  return { scanned: results.length, completed, failed };
}
