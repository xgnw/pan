/* DOM 桩冒烟测试：在 Node 中运行 app.js，验证无运行时错误 */
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function makeEl() {
  const el = {
    hidden: false, textContent: '', value: '', title: '', disabled: false, innerHTML: '',
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, removeEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    remove() {}, click() {},
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    closest() { return null; }
  };
  return el;
}

const els = {};
const documentStub = {
  readyState: 'complete',
  documentElement: makeEl(),
  body: makeEl(),
  querySelector(sel) { if (!els[sel]) els[sel] = makeEl(); return els[sel]; },
  querySelectorAll() { return []; },
  createElement() { return makeEl(); },
  addEventListener() {}
};

const sandbox = {
  document: documentStub,
  localStorage: { _s: {}, getItem(k) { return this._s[k] ?? null; }, setItem(k, v) { this._s[k] = String(v); } },
  location: { origin: 'http://localhost:3000', search: '', pathname: '/', href: '' },
  history: { replaceState() {} },
  navigator: {},
  fetch: (url, opts) => fetch('http://localhost:3000' + url, opts),
  requestAnimationFrame: (cb) => cb(),
  setTimeout, clearTimeout, setInterval, clearInterval,
  console, URLSearchParams, URL, Date, Math, JSON, String, Number, Array, Object,
  encodeURIComponent, decodeURIComponent, isNaN, parseInt, parseFloat, RegExp, Error, TextDecoder, Buffer
};
sandbox.window = {
  matchMedia: () => ({ matches: false }),
  location: sandbox.location,
  prompt() {}
};
sandbox.globalThis = sandbox;

process.on('uncaughtException', (e) => { console.error('❌ 运行时错误:', e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('❌ 未处理的 Promise 拒绝:', e); process.exit(1); });

const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'app.js'), 'utf8');
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
console.log('✅ app.js 已在 DOM 桩环境中加载，boot() 执行中…');

setTimeout(() => {
  console.log('✅ DOM 桩冒烟测试完成：无运行时错误');
  process.exit(0);
}, 2000);
