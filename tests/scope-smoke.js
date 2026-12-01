/* 浏览范围回归测试：验证 all/app 两种模式与 listall 请求参数 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'server', 'config.json');
const PORT = 3199;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-scope-test-'));
const preload = path.join(tmpDir, 'preload.js');
const requestLog = path.join(tmpDir, 'requests.log');
const backup = fs.existsSync(CONFIG) ? fs.readFileSync(CONFIG) : null;

fs.writeFileSync(preload, `
const fs = require('fs');
const realFetch = global.fetch;
global.fetch = async (input, init) => {
  const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (u.hostname === 'pan.baidu.com') {
    fs.appendFileSync(${JSON.stringify(requestLog)}, JSON.stringify({ url: u.toString(), headers: (init && init.headers) || {} }) + '\\n');
    return new Response(JSON.stringify({ errno: 0, list: [] }), {
      status: 200, headers: { 'content-type': 'application/json' }
    });
  }
  return realFetch(input, init);
};
`);

function assert(cond, msg) {
  if (!cond) throw new Error('❌ ' + msg);
  console.log('✅ ' + msg);
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-r', preload, 'server/server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    const timer = setTimeout(() => reject(new Error('服务器启动超时')), 8000);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('已启动')) { clearTimeout(timer); resolve(child); }
    });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('服务器提前退出：' + code + '\n' + out));
    });
  });
}

async function req(p, opts) {
  const r = await fetch('http://127.0.0.1:' + PORT + p, opts);
  const ct = r.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await r.json() : await r.text();
  return { status: r.status, body };
}

function lastBaiduRequest() {
  const lines = fs.readFileSync(requestLog, 'utf8').trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]).url;
}

(async () => {
  let child = null;
  try {
    fs.writeFileSync(CONFIG, JSON.stringify({
      app_key: 'TEST_KEY', secret_key: 'TEST_SECRET', app_name: '测试应用',
      read_scope: 'all', tokens: { access_token: 'TEST_TOKEN', refresh_token: 'TEST_REFRESH', expires_at: Date.now() + 3600000 }
    }));
    child = await startServer();

    let r = await req('/api/status');
    assert(r.status === 200 && r.body.read_scope === 'all' && r.body.root_path === '/', '默认 read_scope=all，根路径为 /');

    r = await req('/api/list?dir=/&order=name&desc=0&start=0&limit=100&web=1');
    assert(r.status === 200 && r.body.errno === 0, '/api/list 全盘模式返回成功');
    let u = new URL(lastBaiduRequest());
    assert(u.pathname === '/rest/2.0/xpan/multimedia' && u.searchParams.get('method') === 'listall', '列表使用 multimedia?method=listall');
    assert(u.searchParams.get('path') === '/' && u.searchParams.get('recursion') === '0', '全盘模式请求 path=/ 且单层 recursion=0');

    r = await req('/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_key: 'TEST_KEY', app_name: '测试应用', read_scope: 'app' })
    });
    assert(r.status === 200 && r.body.ok, '保存仅应用目录配置成功');
    r = await req('/api/status');
    assert(r.body.read_scope === 'app' && r.body.root_path === '/apps/测试应用', '应用目录模式根路径正确');

    await req('/api/list?dir=/');
    u = new URL(lastBaiduRequest());
    assert(u.searchParams.get('path') === '/apps/测试应用', '应用目录模式正确映射 path=/apps/测试应用');

    r = await req('/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_key: 'TEST_KEY', app_name: '', read_scope: 'app' })
    });
    assert(r.status === 400, '应用目录模式缺少产品名称时返回 400');

    r = await req('/api/config', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_key: 'TEST_KEY', app_name: '', read_scope: 'all' })
    });
    assert(r.status === 200 && r.body.ok, '全盘模式允许产品名称为空');

    console.log('\n🎉 浏览范围回归测试全部通过');
  } finally {
    if (child) child.kill();
    if (backup) fs.writeFileSync(CONFIG, backup);
    else if (fs.existsSync(CONFIG)) fs.unlinkSync(CONFIG);
    for (const f of [preload, requestLog]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    fs.rmdirSync(tmpDir);
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
