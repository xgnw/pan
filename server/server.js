#!/usr/bin/env node
/* ============================================================
   百度网盘 · 文件列表  —  本地 Node.js 服务器
   零第三方依赖（Node >= 18，使用内置 fetch）

   职责：
   1. 托管 public/ 静态前端
   2. 百度 OAuth2.0 授权（授权码模式）与令牌自动刷新
   3. 代理百度网盘开放平台 API（文件列表 / 搜索 / 元信息 / 容量 / 用户）
   4. 下载与在线预览的流媒体中转（Range 支持）

   配置持久化：server/config.json（首次通过网页向导生成）
   ============================================================ */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { Readable } = require('stream');

/* ---------- 常量 ---------- */
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = path.join(__dirname, '..', 'public');
const CONFIG_FILE = path.join(__dirname, 'config.json');
const UA = 'pan.baidu.com';
const OAUTH_BASE = 'https://openapi.baidu.com/oauth/2.0';
const API_BASE = 'https://pan.baidu.com';
const MAX_TEXT_BYTES = 1024 * 1024; // 文本预览最多读取 1MB

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

/* ---------- 错误类型 ---------- */
class ApiError extends Error {
  constructor(status, msg) {
    super(msg);
    this.name = 'ApiError';
    this.httpStatus = status;
  }
}

/* ---------- 配置存储 ---------- */
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}

function saveConfig(cfg) {
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, CONFIG_FILE);
}

/* ---------- 令牌管理 ----------
   注意：百度 refresh_token 为单次有效，每次刷新都会返回新的
   refresh_token，必须整体替换存储；刷新失败时旧 token 作废，
   需要用户重新授权。
----------------------------------------------- */
let refreshInflight = null;

async function doRefresh(cfg) {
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
    // 刷新失败：旧 refresh_token 已失效，清除等待重新授权
    cfg.tokens = null;
    saveConfig(cfg);
    throw new ApiError(401, '刷新令牌失败：' + (j.error_description || j.error || '未知错误') + '，请重新授权');
  }
  cfg.tokens = {
    access_token: j.access_token,
    refresh_token: j.refresh_token || cfg.tokens.refresh_token,
    expires_at: Date.now() + (j.expires_in || 2592000) * 1000
  };
  saveConfig(cfg);
  return cfg.tokens.access_token;
}

function refreshTokens(cfg) {
  if (!refreshInflight) {
    refreshInflight = doRefresh(cfg).finally(() => { refreshInflight = null; });
  }
  return refreshInflight;
}

async function getAccessToken() {
  const cfg = loadConfig();
  if (!cfg.app_key || !cfg.secret_key) {
    throw new ApiError(428, '尚未配置应用凭证，请先完成设置向导');
  }
  if (!cfg.tokens || !cfg.tokens.refresh_token) {
    throw new ApiError(401, '尚未授权，请点击「一键授权」');
  }
  if (cfg.tokens.access_token && cfg.tokens.expires_at &&
      Date.now() < cfg.tokens.expires_at - 60000) {
    return cfg.tokens.access_token;
  }
  return refreshTokens(cfg);
}

/* ---------- 百度 API 封装 ---------- */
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
  if (!j) {
    throw new ApiError(r.status, '百度接口返回了非 JSON 内容（HTTP ' + r.status + '）');
  }
  return j;
}

/* 浏览范围：all=整个网盘（默认），app=仅应用目录。
   注意：/apps/<产品名称>/ 是官方对“上传/写入”的限制，
   并不等于“读取/列表”只能访问该目录。 */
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

/* ---------- HTTP 工具 ---------- */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) {
        reject(new ApiError(413, '请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch (e) { reject(new ApiError(400, '请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function originOf(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || ('localhost:' + PORT);
  return proto + '://' + host;
}

function redirectUriOf(req, cfg) {
  return (cfg.redirect_uri && cfg.redirect_uri.trim()) || (originOf(req) + '/api/auth/callback');
}

/* ---------- 流媒体中转（下载 / 预览共用） ---------- */
async function proxyStream(req, res, fsid, disposition) {
  const token = await getAccessToken();
  const metas = await baiduGet('/rest/2.0/xpan/multimedia', {
    method: 'filemetas',
    fsids: '[' + fsid + ']',
    dlink: '1'
  }, token);
  const f = metas && metas.list && metas.list[0];
  if (!f || !f.dlink) {
    throw new ApiError(404, '无法获取下载地址（文件可能超过当前应用权限或大小限制）');
  }

  const dlink = new URL(f.dlink);
  dlink.searchParams.set('access_token', token);

  const headers = { 'User-Agent': UA };
  if (req.headers.range) headers.Range = req.headers.range;

  const up = await fetch(dlink, { headers, redirect: 'follow' });
  if (up.status >= 400) {
    let detail = '';
    try { detail = (await up.text()).slice(0, 200); } catch (e) { /* ignore */ }
    throw new ApiError(up.status, '上游返回 ' + up.status + (detail ? '：' + detail : ''));
  }

  const outHeaders = {
    'Content-Type': up.headers.get('content-type') || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': disposition + "; filename*=UTF-8''" +
      encodeURIComponent(f.server_filename || 'download')
  };
  const cl = up.headers.get('content-length');
  if (cl) outHeaders['Content-Length'] = cl;
  const cr = up.headers.get('content-range');
  if (cr) outHeaders['Content-Range'] = cr;

  res.writeHead(up.status, outHeaders);
  if (up.body) {
    Readable.fromWeb(up.body).pipe(res);
  } else {
    res.end();
  }
}

/* ---------- 文本预览 ---------- */
async function proxyText(req, res, fsid) {
  const token = await getAccessToken();
  const metas = await baiduGet('/rest/2.0/xpan/multimedia', {
    method: 'filemetas',
    fsids: '[' + fsid + ']',
    dlink: '1'
  }, token);
  const f = metas && metas.list && metas.list[0];
  if (!f || !f.dlink) {
    throw new ApiError(404, '无法获取文件内容地址');
  }
  const dlink = new URL(f.dlink);
  dlink.searchParams.set('access_token', token);
  const up = await fetch(dlink, { headers: { 'User-Agent': UA } });
  if (!up.ok) {
    throw new ApiError(up.status, '上游返回 ' + up.status);
  }

  const reader = up.body.getReader();
  const chunks = [];
  let received = 0;
  let truncated = false;
  while (received < MAX_TEXT_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    received += value.byteLength;
    if (received >= MAX_TEXT_BYTES) { truncated = true; break; }
  }
  reader.cancel().catch(() => {});

  const merged = Buffer.concat(chunks);
  let text = merged.toString('utf8');
  if (merged.length >= 3 && merged[0] === 0xef && merged[1] === 0xbb && merged[2] === 0xbf) {
    text = text.slice(1); // 去 BOM
  }
  sendJson(res, 200, { ok: true, content: text, truncated: truncated });
}

/* ============================================================
   路由
   ============================================================ */
async function route(req, res, url) {
  const p = url.pathname;
  const method = req.method || 'GET';
  const q = url.searchParams;

  /* ---- 状态 ---- */
  if (p === '/api/status' && method === 'GET') {
    const cfg = loadConfig();
    sendJson(res, 200, {
      ok: true,
      configured: !!(cfg.app_key && cfg.secret_key),
      authorized: !!(cfg.tokens && cfg.tokens.refresh_token),
      app_key: cfg.app_key || '',
      app_name: cfg.app_name || '',
      redirect_uri: cfg.redirect_uri || '',
      read_scope: normalizeReadScope(cfg.read_scope),
      root_path: rootPath(cfg)
    });
    return;
  }

  /* ---- 保存配置 ---- */
  if (p === '/api/config' && method === 'POST') {
    const body = await readJsonBody(req);
    const cfg = loadConfig();
    const oldKey = cfg.app_key || '';
    cfg.app_key = String(body.app_key || '').trim();
    cfg.app_name = String(body.app_name || '').trim();
    cfg.redirect_uri = String(body.redirect_uri || '').trim();
    cfg.read_scope = normalizeReadScope(body.read_scope === undefined ? cfg.read_scope : body.read_scope);
    if (body.secret_key) cfg.secret_key = String(body.secret_key).trim();
    if (!cfg.app_key || !cfg.secret_key) {
      throw new ApiError(400, 'AppKey 与 SecretKey 不能为空');
    }
    if (cfg.read_scope === 'app' && !cfg.app_name) {
      throw new ApiError(400, '选择“仅应用目录”时必须填写产品名称');
    }
    if (oldKey && oldKey !== cfg.app_key) {
      cfg.tokens = null; // AppKey 变更 → 旧授权失效
    }
    saveConfig(cfg);
    sendJson(res, 200, { ok: true });
    return;
  }

  /* ---- OAuth：跳转授权 ---- */
  if (p === '/api/auth/login' && method === 'GET') {
    const cfg = loadConfig();
    if (!cfg.app_key) {
      throw new ApiError(428, '尚未配置应用凭证');
    }
    const state = crypto.randomBytes(16).toString('hex');
    cfg.oauth_state = state;
    saveConfig(cfg);
    const u = new URL(OAUTH_BASE + '/authorize');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', cfg.app_key);
    u.searchParams.set('redirect_uri', redirectUriOf(req, cfg));
    u.searchParams.set('scope', 'basic,netdisk');
    u.searchParams.set('display', 'page');
    u.searchParams.set('state', state);
    res.writeHead(302, { Location: u.toString() });
    res.end();
    return;
  }

  /* ---- OAuth：回调 ---- */
  if (p === '/api/auth/callback' && method === 'GET') {
    const cfg = loadConfig();
    const fail = (msg) => {
      res.writeHead(302, { Location: '/?error=' + encodeURIComponent(msg) });
      res.end();
    };
    const code = q.get('code');
    const state = q.get('state');
    if (q.get('error')) {
      return fail('授权被拒绝：' + (q.get('error_description') || q.get('error')));
    }
    if (!code) return fail('授权失败：未获取到授权码');
    if (cfg.oauth_state && state !== cfg.oauth_state) {
      return fail('授权状态校验失败，请重新授权');
    }
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: code,
      client_id: cfg.app_key,
      client_secret: cfg.secret_key,
      redirect_uri: redirectUriOf(req, cfg)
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
    saveConfig(cfg);
    res.writeHead(302, { Location: '/?auth=ok' });
    res.end();
    return;
  }

  /* ---- 解除授权 ---- */
  if (p === '/api/auth/logout' && method === 'POST') {
    const cfg = loadConfig();
    cfg.tokens = null;
    saveConfig(cfg);
    sendJson(res, 200, { ok: true });
    return;
  }

  /* ---- 文件列表 ---- */
  if (p === '/api/list' && method === 'GET') {
    const token = await getAccessToken();
    const cfg = loadConfig();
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
    sendJson(res, 200, j);
    return;
  }

  /* ---- 搜索 ---- */
  if (p === '/api/search' && method === 'GET') {
    const token = await getAccessToken();
    const cfg = loadConfig();
    const key = (q.get('key') || '').trim();
    if (!key) throw new ApiError(400, '缺少搜索关键词');
    const j = await baiduGet('/rest/2.0/xpan/file', {
      method: 'search',
      key: key,
      dir: apiDir(cfg, q.get('dir') || '/')
    }, token);
    sendJson(res, 200, j);
    return;
  }

  /* ---- 文件元信息（含 dlink） ---- */
  if (p === '/api/filemetas' && method === 'GET') {
    const token = await getAccessToken();
    const fsids = (q.get('fsids') || '').trim();
    if (!fsids) throw new ApiError(400, '缺少 fsids 参数');
    const j = await baiduGet('/rest/2.0/xpan/multimedia', {
      method: 'filemetas',
      fsids: fsids,
      dlink: '1',
      thumb: '1',
      extra: '1',
      needmedia: '1',
      detail: '1'
    }, token);
    sendJson(res, 200, j);
    return;
  }

  /* ---- 容量 ---- */
  if (p === '/api/quota' && method === 'GET') {
    const token = await getAccessToken();
    const j = await baiduGet('/api/quota', {
      checkfree: '1',
      checkexpire: '1'
    }, token);
    sendJson(res, 200, j);
    return;
  }

  /* ---- 用户信息 ---- */
  if (p === '/api/uinfo' && method === 'GET') {
    const token = await getAccessToken();
    const j = await baiduGet('/rest/2.0/xpan/nas', { method: 'uinfo' }, token);
    // uinfo 为平铺结构，统一包装为 list，方便前端渲染
    if (j && (j.baidu_name || j.netdisk_name || j.avatar_url)) {
      j.list = [j];
    }
    sendJson(res, 200, j);
    return;
  }

  /* ---- 下载（附件） ---- */
  if (p === '/api/download' && method === 'GET') {
    const fsid = (q.get('fsid') || '').trim();
    if (!fsid) throw new ApiError(400, '缺少 fsid 参数');
    await proxyStream(req, res, fsid, 'attachment');
    return;
  }

  /* ---- 流媒体（预览） ---- */
  if (p === '/api/stream' && method === 'GET') {
    const fsid = (q.get('fsid') || '').trim();
    if (!fsid) throw new ApiError(400, '缺少 fsid 参数');
    await proxyStream(req, res, fsid, 'inline');
    return;
  }

  /* ---- 文本预览 ---- */
  if (p === '/api/text' && method === 'GET') {
    const fsid = (q.get('fsid') || '').trim();
    if (!fsid) throw new ApiError(400, '缺少 fsid 参数');
    await proxyText(req, res, fsid);
    return;
  }

  throw new ApiError(404, '接口不存在：' + p);
}

/* ---------- 静态文件 ---------- */
function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    res.writeHead(400); res.end('Bad Request'); return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.normalize(path.join(ROOT_DIR, pathname));
  if (!file.startsWith(ROOT_DIR + path.sep) && file !== path.join(ROOT_DIR, 'index.html')) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
}

/* ============================================================
   服务器入口
   ============================================================ */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  try {
    if (url.pathname.startsWith('/api/')) {
      await route(req, res, url).catch((e) => {
        if (!res.headersSent) {
          sendJson(res, e && e.httpStatus ? e.httpStatus : 500, {
            ok: false, error: e && e.message ? e.message : String(e)
          });
        } else {
          try { res.end(); } catch (_) { /* ignore */ }
        }
      });
    } else {
      serveStatic(req, res, url);
    }
  } catch (e) {
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: e && e.message ? e.message : String(e) });
    }
  }
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log('==============================================');
  console.log('  百度网盘 · 文件列表程序已启动');
  console.log('  访问地址：http://' + shown + ':' + PORT);
  console.log('  配置文件：' + CONFIG_FILE);
  console.log('  按 Ctrl+C 停止服务');
  console.log('==============================================');
});
