const API_CONFIG = 'https://api.github.com/repos/KeWangFX/director-review/contents/current.json?ref=entry-state';
const API_HEAD = 'https://api.github.com/repos/KeWangFX/director-review/git/ref/heads/entry-state';
const CONFIG_LIMIT = 16 * 1024;

export function validateConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || value.service !== 'fireworks-team-gateway') throw new Error('CONFIG_INVALID');
  if (value.status !== 'READY') throw new Error('SERVICE_NOT_READY');
  if (typeof value.url !== 'string' || value.url !== value.url.trim() || value.url.length > 250) throw new Error('DESTINATION_INVALID');
  let target;
  try { target = new URL(value.url); } catch { throw new Error('DESTINATION_INVALID'); }
  // The public JSON is never a general redirect: lock it to the existing HTTPS
  // Quick Tunnel login center, with no credentials, alternate port, query or hash.
  if (!/^https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com\/team\/projects$/.test(value.url)
    || target.protocol !== 'https:' || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com$/.test(target.hostname)
    || target.port || target.username || target.password || target.pathname !== '/team/projects'
    || target.search || target.hash || /[\\\u0000-\u0020\u007f]/.test(value.url)) throw new Error('DESTINATION_INVALID');
  if (typeof value.publishedAt !== 'string' || !Number.isFinite(Date.parse(value.publishedAt))) throw new Error('PUBLISHED_DATE_INVALID');
  return { url: target.href, publishedAt: new Date(value.publishedAt).toISOString(), status: 'READY' };
}

async function boundedJson(response, limit) {
  if (!response.ok) throw new Error(response.status >= 500 ? 'SOURCE_TRANSIENT' : 'CONFIG_UNAVAILABLE');
  if (Number(response.headers.get('content-length') || 0) > limit) throw new Error('CONFIG_TOO_LARGE');
  const reader = response.body.getReader(), parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('CONFIG_TOO_LARGE'); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

async function getJson(url, limit, fetchImpl) {
  const requestUrl = new URL(url);
  requestUrl.searchParams.set('_', `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 10_000);
  try {
    let response;
    try {
      response = await fetchImpl(requestUrl.href, { cache: 'no-store', credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: abort.signal, headers: { Accept: 'application/vnd.github+json, application/json' } });
    } catch { throw new Error('SOURCE_TRANSIENT'); }
    return await boundedJson(response, limit);
  } finally { clearTimeout(timeout); }
}

export async function loadPublishedConfig(fetchImpl = fetch) {
  let envelope;
  try { envelope = await getJson(API_CONFIG, 64 * 1024, fetchImpl); }
  catch (error) {
    // Revocation, missing file, rate limits and invalid data are not permission to
    // use a stale READY. Only transport errors permit independent head resolution.
    if (error.message !== 'SOURCE_TRANSIENT') throw error;
    const head = await getJson(API_HEAD, 16 * 1024, fetchImpl);
    if (head?.ref !== 'refs/heads/entry-state' || head.object?.type !== 'commit'
      || !/^[a-f0-9]{40}$/.test(head.object.sha)) throw new Error('BRANCH_HEAD_UNCONFIRMED');
    const pinned = `https://raw.githubusercontent.com/KeWangFX/director-review/${head.object.sha}/current.json`;
    return { config: validateConfig(await getJson(pinned, CONFIG_LIMIT, fetchImpl)), source: 'GitHub 已核对的提交' };
  }
  if (envelope?.type !== 'file' || envelope.encoding !== 'base64' || typeof envelope.content !== 'string'
    || envelope.content.length > 32 * 1024) throw new Error('CONFIG_INVALID');
  let binary;
  try { binary = atob(envelope.content.replace(/\s/g, '')); } catch { throw new Error('CONFIG_INVALID'); }
  if (binary.length > CONFIG_LIMIT) throw new Error('CONFIG_TOO_LARGE');
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0))));
  return { config: validateConfig(value), source: 'GitHub 最新发布记录' };
}

function startPage() {
  const stay = new URLSearchParams(window.location.search).get('stay') === '1';
  const status = document.getElementById('status-box');
  const title = document.getElementById('status-title'), detail = document.getElementById('status-detail');
  const panel = document.getElementById('destination-panel'), destination = document.getElementById('destination');
  const open = document.getElementById('open-button'), retry = document.getElementById('retry-button');
  let running = false, offline = false, timer, retries = 0;
  function cancelRetry() { window.clearTimeout(timer); timer = undefined; }
  function scheduleRetry() {
    cancelRetry();
    if (offline && !document.hidden && retries < 4) {
      // 2 min then at most once per 3 min. Stop after four automatic retries;
      // a manual retry is always available and hidden tabs never spend quota.
      timer = window.setTimeout(() => { if (!document.hidden) { retries++; void refresh(); } }, retries ? 180_000 : 120_000);
    }
  }
  async function refresh() {
    if (running) return;
    cancelRetry(); offline = false; running = true; retry.disabled = true; retry.textContent = '正在获取…';
    panel.hidden = true; open.hidden = true; open.removeAttribute('href'); destination.removeAttribute('href');
    status.dataset.state = 'loading'; title.textContent = '正在获取当前发布地址'; detail.textContent = '读取最新入口记录，请稍候。';
    try {
      const { config, source } = await loadPublishedConfig();
      // No imported strings become HTML. Only the validated URL becomes an href.
      destination.textContent = config.url; destination.href = config.url; open.href = config.url;
      document.getElementById('record-status').textContent = 'READY · 发布配置校验通过';
      document.getElementById('published-at').textContent = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZoneName: undefined }).format(new Date(config.publishedAt));
      document.getElementById('published-at').title = config.publishedAt;
      document.getElementById('config-source').textContent = source;
      panel.hidden = false; open.hidden = false; status.dataset.state = 'ready';
      title.textContent = stay ? '当前发布地址已载入' : '正在前往登录审核台';
      detail.textContent = stay ? '检查模式：不自动跳转。可使用下方按钮打开审核台。' : '仅核对了发布记录；是否在线以审核台实际响应为准。';
      if (!stay) window.location.replace(config.url);
    } catch (error) {
      offline = error.message === 'SERVICE_NOT_READY';
      status.dataset.state = 'error'; title.textContent = offline ? '审核台暂时离线' : '暂时无法获取有效入口';
      detail.textContent = offline && retries < 4 ? '不会打开旧地址。本页保持可见时会在 2–3 分钟后再检查，也可以手动重试。' : '未跳转到旧地址。可点「重新获取入口」，或联系管理员检查服务。';
    } finally { running = false; retry.disabled = false; retry.textContent = '重新获取入口'; }
    scheduleRetry();
  }
  retry.addEventListener('click', () => { retries = 0; void refresh(); });
  document.addEventListener('visibilitychange', scheduleRetry);
  window.addEventListener('pagehide', cancelRetry);
  void refresh();
}

if (typeof document !== 'undefined') startPage();
