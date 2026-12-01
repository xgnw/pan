/* ============================================================
   百度网盘 · 文件列表  —  Cloudflare Worker 后端
   与 server/server.js（Node 版）保持同一套 API 契约。

   部署方式（Wrangler）：
     wrangler deploy
   依赖：
     - KV 命名空间（binding: BAIDU_KV）存储配置与令牌
     - 静态资源绑定（[assets] directory = "./public"）托管前端
       /api/* 无对应静态文件，会自动落入本 Worker 处理

   配置与 Node 版同样通过网页向导生成（首次访问自动弹出）。
   ============================================================ */

const UA = 'pan.baidu.com';
const OAUTH_BASE = 'https://openapi.baidu.com/oauth/2.0';
const API_BASE = 'https://pan.baidu.com';
const MAX_TEXT_BYTES = 1024 * 1024;

const CFG_KEY = 'app_config';
const REFRESH_LOCK_KEY = 'refresh_lock';

/* ---------- KV 存取 ---------- */
async function getConfig(env) {
  const raw = await env.BAIDU_KV.get(CFG_KEY);
  return raw ? JSON.parse(raw) : {};
}

async function saveConfig(env, cfg) {
  await env.BAIDU_KV.put(CFG_KEY, JSON.stringify(cfg));
}

/* ---------- 错误 ---------- */
class ApiError extends Error {
  constructor(status, msg) {
    super(msg);
    this.name = 'ApiError';
    this.httpStatus = status;
  }
}

/* ---------- 令牌管理（refresh_token 单次有效，需整体替换） ---------- */
async function refreshTokens(env, cfg) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: cfg.tokens.refresh_token,
    client_id: cfg.app_key,
    client_secret: cfg.secret_key,
    scope: 'basic,netdisk'
  });
  const r = await fetch(OAUTH_BASE + '/token', { method: 'POST', body });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) {
    cfg.tokens = null;
    await saveConfig(env, cfg);
    throw new ApiError(401, '刷新令牌失败：' + (j.error_description || j.error || '未知错误') + '，请重新授权');
  }
  cfg.tokens = {
    access_token: j.access_token,
    refresh_token: j.refresh_token || cfg.tokens.refresh_token,
    expires_at: Date.now() + (j.expires_in || 2592000) * 1000
  };
  await saveConfig(env, cfg);
  return cfg.tokens.access_token;
}

async function getAccessToken(env) {
  const cfg = await getConfig(env);
  if (!cfg.app_key || !cfg.secret_key) {
    throw new ApiError(428, '尚未配置应用凭证，请先完成设置向导');
  }
  if (!cfg.tokens || !cfg.tokens.refresh_token) {
    throw new ApiError(401, '尚未授权，请点击「一键授权」');
  }
  if (cfg.tokens.access_token && cfg.tokens.expires_at &&
      Date.now() < cfg.tokens.expires_at - 60000) {
    return { token: cfg.tokens.access_token, cfg };
  }
  // 并发刷新保护：利用 KV 短时锁，避免 refresh_token 单次使用被并发消费
  const lock = await env.BAIDU_KV.get(REFRESH_LOCK_KEY);
  if (lock && Date.now() - Number(lock) < 15000) {
    // 已有刷新在进行：等待后重新读取配置
    await new Promise((r) => setTimeout(r, 1200));
    const cfg2 = await getConfig(env);
    if (cfg2.tokens && cfg2.tokens.access_token &&
        Date.now() < cfg2.tokens.expires_at - 60000) {
      return { token: cfg2.tokens.access_token, cfg: cfg2 };
    }
  }
  await env.BAIDU_KV.put(REFRESH_LOCK_KEY, String(Date.now()), { expirationTtl: 20 });
  try {
    const token = await refreshTokens(env, cfg);
    return { token, cfg };
  } finally {
    await env.BAIDU_KV.delete(REFRESH_LOCK_KEY);
  }
}

/* ---------- 百度 API ---------- */
async function baiduGet(pathname, params, token) {
  const u = new URL(API_BASE + pathname);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  u.searchParams.set('access_token', token);
  const r = await fetch(u, { headers: { 'User-Agent': UA } });
  const text = await r.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { /* ignore */ }
  if (!j) throw new ApiError(r.status, '百度接口返回了非 JSON 内容（HTTP ' + r.status + '）');
  return j;
}

/* 浏览范围：all=整个网盘（默认），app=仅应用目录。
   /apps/<产品名称>/ 是官方对“上传/写入”的限制，不等于读取限制。 */
function normalizeReadScope(v) {
  return v === 'app' ? 'app' : 'all';
}

function rootPath(cfg) {
  const name = (cfg.app_name || '').trim();
  return normalizeReadScope(cfg.read_scope) === 'app' && name
    ? '/apps/' + name
    : '/';
}

/* UI 目录 → 百度 API 目录 */
function apiDir(cfg, uiDir) {
  let d = uiDir || '/';
  if (!d.startsWith('/')) d = '/' + d;
  d = d.replace(/\/{2,}/g, '/');
  const root = rootPath(cfg);
  return root === '/' ? d : (root + (d === '/' ? '' : d)).replace(/\/{2,}/g, '/');
}

/* ---------- 响应工具 ---------- */
function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

/* ---------- 流媒体中转 ---------- */
async function proxyStream(request, env, fsid, disposition) {
  const { token } = await getAccessToken(env);
  const metas = await baiduGet('/rest/2.0/xpan/multimedia', {
    method: 'filemetas', fsids: '[' + fsid + ']', dlink: '1'
  }, token);
  const f = metas && metas.list && metas.list[0];
  if (!f || !f.dlink) {
    throw new ApiError(404, '无法获取下载地址（文件可能超过当前应用权限或大小限制）');
  }
  const dlink = new URL(f.dlink);
  dlink.searchParams.set('access_token', token);
  const headers = { 'User-Agent': UA };
  if (request.headers.get('Range')) headers.Range = request.headers.get('Range');

  const up = await fetch(dlink, { headers, redirect: 'follow' });
  if (up.status >= 400) {
    let detail = '';
    try { detail = (await up.text()).slice(0, 200); } catch (e) { /* ignore */ }
    throw new ApiError(up.status, '上游返回 ' + up.status + (detail ? '：' + detail : ''));
  }
  const outHeaders = new Headers();
  outHeaders.set('Content-Type', up.headers.get('content-type') || 'application/octet-stream');
  outHeaders.set('Accept-Ranges', 'bytes');
  outHeaders.set('Cache-Control', 'no-store');
  outHeaders.set('Content-Disposition', disposition + "; filename*=UTF-8''" +
    encodeURIComponent(f.server_filename || 'download'));
  const cl = up.headers.get('content-length');
  if (cl) outHeaders.set('Content-Length', cl);
  const cr = up.headers.get('content-range');
  if (cr) outHeaders.set('Content-Range', cr);

  return new Response(up.body, { status: up.status, headers: outHeaders });
}

/* ---------- 文本预览 ---------- */
async function proxyText(env, fsid) {
  const { token } = await getAccessToken(env);
  const metas = await baiduGet('/rest/2.0/xpan/multimedia', {
    method: 'filemetas', fsids: '[' + fsid + ']', dlink: '1'
  }, token);
  const f = metas && metas.list && metas.list[0];
  if (!f || !f.dlink) throw new ApiError(404, '无法获取文件内容地址');
  const dlink = new URL(f.dlink);
  dlink.searchParams.set('access_token', token);
  const up = await fetch(dlink, { headers: { 'User-Agent': UA } });
  if (!up.ok) throw new ApiError(up.status, '上游返回 ' + up.status);

  const reader = up.body.getReader();
  const chunks = [];
  let received = 0;
  let truncated = false;
  while (received < MAX_TEXT_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (received >= MAX_TEXT_BYTES) { truncated = true; break; }
  }
  reader.cancel().catch(() => {});

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
  let text = new TextDecoder('utf-8').decode(merged);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return json({ ok: true, content: text, truncated: truncated });
}

/* ============================================================
   API 路由
   ============================================================ */
async function handleApi(request, env, url) {
  const p = url.pathname;
  const method = request.method;
  const q = url.searchParams;

  if (p === '/api/status' && method === 'GET') {
    const cfg = await getConfig(env);
    return json({
      ok: true,
      configured: !!(cfg.app_key && cfg.secret_key),
      authorized: !!(cfg.tokens && cfg.tokens.refresh_token),
      app_key: cfg.app_key || '',
      app_name: cfg.app_name || '',
      redirect_uri: cfg.redirect_uri || '',
      read_scope: normalizeReadScope(cfg.read_scope),
      root_path: rootPath(cfg)
    });
  }

  if (p === '/api/config' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const cfg = await getConfig(env);
    const oldKey = cfg.app_key || '';
    cfg.app_key = String(body.app_key || '').trim();
    cfg.app_name = String(body.app_name || '').trim();
    cfg.redirect_uri = String(body.redirect_uri || '').trim();
    cfg.read_scope = normalizeReadScope(body.read_scope === undefined ? cfg.read_scope : body.read_scope);
    if (body.secret_key) cfg.secret_key = String(body.secret_key).trim();
    if (!cfg.app_key || !cfg.secret_key) {
      return json({ ok: false, error: 'AppKey 与 SecretKey 不能为空' }, 400);
    }
    if (cfg.read_scope === 'app' && !cfg.app_name) {
      return json({ ok: false, error: '选择“仅应用目录”时必须填写产品名称' }, 400);
    }
    if (oldKey && oldKey !== cfg.app_key) cfg.tokens = null;
    await saveConfig(env, cfg);
    return json({ ok: true });
  }

  if (p === '/api/auth/login' && method === 'GET') {
    const cfg = await getConfig(env);
    if (!cfg.app_key) throw new ApiError(428, '尚未配置应用凭证');
    const state = crypto.randomUUID();
    cfg.oauth_state = state;
    await saveConfig(env, cfg);
    const redirectUri = (cfg.redirect_uri && cfg.redirect_uri.trim()) || (url.origin + '/api/auth/callback');
    const u = new URL(OAUTH_BASE + '/authorize');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', cfg.app_key);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('scope', 'basic,netdisk');
    u.searchParams.set('display', 'page');
    u.searchParams.set('state', state);
    return Response.redirect(u.toString(), 302);
  }

  if (p === '/api/auth/callback' && method === 'GET') {
    const cfg = await getConfig(env);
    const fail = (msg) => Response.redirect(url.origin + '/?error=' + encodeURIComponent(msg), 302);
    if (q.get('error')) {
      return fail('授权被拒绝：' + (q.get('error_description') || q.get('error')));
    }
    const code = q.get('code');
    const state = q.get('state');
    if (!code) return fail('授权失败：未获取到授权码');
    if (cfg.oauth_state && state !== cfg.oauth_state) {
      return fail('授权状态校验失败，请重新授权');
    }
    const redirectUri = (cfg.redirect_uri && cfg.redirect_uri.trim()) || (url.origin + '/api/auth/callback');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: code,
      client_id: cfg.app_key,
      client_secret: cfg.secret_key,
      redirect_uri: redirectUri
    });
    const r = await fetch(OAUTH_BASE + '/token', { method: 'POST', body });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) {
      return fail('换取令牌失败：' + (j.error_description || j.error || '未知错误'));
    }
    cfg.tokens = {
      access_token: j.access_token,
      refresh_token: j.refresh_token,
      expires_at: Date.now() + (j.expires_in || 2592000) * 1000
    };
    cfg.oauth_state = '';
    await saveConfig(env, cfg);
    return Response.redirect(url.origin + '/?auth=ok', 302);
  }

  if (p === '/api/auth/logout' && method === 'POST') {
    const cfg = await getConfig(env);
    cfg.tokens = null;
    await saveConfig(env, cfg);
    return json({ ok: true });
  }

  if (p === '/api/list' && method === 'GET') {
    const { token, cfg } = await getAccessToken(env);
    const j = await baiduGet('/rest/2.0/xpan/multimedia', {
      method: 'listall',
      path: apiDir(cfg, q.get('dir') || '/'),
      order: q.get('order') || 'name',
      desc: q.get('desc') || '0',
      start: q.get('start') || '0',
      limit: q.get('limit') || '1000',
      web: '1',
      recursion: '0'
    }, token);
    return json(j);
  }

  if (p === '/api/search' && method === 'GET') {
    const { token, cfg } = await getAccessToken(env);
    const key = (q.get('key') || '').trim();
    if (!key) throw new ApiError(400, '缺少搜索关键词');
    const j = await baiduGet('/rest/2.0/xpan/file', {
      method: 'search',
      key: key,
      dir: apiDir(cfg, q.get('dir') || '/')
    }, token);
    return json(j);
  }

  if (p === '/api/filemetas' && method === 'GET') {
    const { token } = await getAccessToken(env);
    const fsids = (q.get('fsids') || '').trim();
    if (!fsids) throw new ApiError(400, '缺少 fsids 参数');
    const j = await baiduGet('/rest/2.0/xpan/multimedia', {
      method: 'filemetas',
      fsids: fsids,
      dlink: '1', thumb: '1', extra: '1', needmedia: '1', detail: '1'
    }, token);
    return json(j);
  }

  if (p === '/api/quota' && method === 'GET') {
    const { token } = await getAccessToken(env);
    const j = await baiduGet('/api/quota', { checkfree: '1', checkexpire: '1' }, token);
    return json(j);
  }

  if (p === '/api/uinfo' && method === 'GET') {
    const { token } = await getAccessToken(env);
    const j = await baiduGet('/rest/2.0/xpan/nas', { method: 'uinfo' }, token);
    if (j && (j.baidu_name || j.netdisk_name || j.avatar_url)) j.list = [j];
    return json(j);
  }

  if (p === '/api/download' && method === 'GET') {
    const fsid = (q.get('fsid') || '').trim();
    if (!fsid) throw new ApiError(400, '缺少 fsid 参数');
    return proxyStream(request, env, fsid, 'attachment');
  }

  if (p === '/api/stream' && method === 'GET') {
    const fsid = (q.get('fsid') || '').trim();
    if (!fsid) throw new ApiError(400, '缺少 fsid 参数');
    return proxyStream(request, env, fsid, 'inline');
  }

  if (p === '/api/text' && method === 'GET') {
    const fsid = (q.get('fsid') || '').trim();
    if (!fsid) throw new ApiError(400, '缺少 fsid 参数');
    return proxyText(env, fsid);
  }

  throw new ApiError(404, '接口不存在：' + p);
}

/* ============================================================
   Worker 入口
   ============================================================ */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      // 静态资源：命中则直接返回，未命中（如 /api/*）已提前处理
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }
      return new Response('未绑定静态资源，请检查 wrangler.toml 的 [assets] 配置', { status: 500 });
    } catch (e) {
      const status = e && e.httpStatus ? e.httpStatus : 500;
      return json({ ok: false, error: e && e.message ? e.message : String(e) }, status);
    }
  }
};
