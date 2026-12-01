/* ============================================================
   百度网盘 · 文件列表  —  前端逻辑
   依赖：无（原生 JS）。数据来源：/api/* 后端代理
   ============================================================ */
(function () {
  'use strict';

  /* ---------- DOM 工具 ---------- */
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  /* ---------- 常量 ---------- */
  const PAGE_LIMIT = 1000; // 每页拉取数量（百度 API 建议最大 1000）

  const EXT_ICONS = {
    // 图片
    jpg: '🖼️', jpeg: '🖼️', png: '🖼️', gif: '🖼️', webp: '🖼️', bmp: '🖼️', svg: '🖼️', ico: '🖼️', tiff: '🖼️',
    // 视频
    mp4: '🎬', mkv: '🎬', avi: '🎬', mov: '🎬', flv: '🎬', wmv: '🎬', webm: '🎬', rmvb: '🎬', m4v: '🎬', '3gp': '🎬', ts: '🎬', mpg: '🎬', mpeg: '🎬', m2ts: '🎬',
    // 音频
    mp3: '🎵', flac: '🎵', wav: '🎵', aac: '🎵', ogg: '🎵', wma: '🎵', m4a: '🎵', ape: '🎵', opus: '🎵',
    // 文档
    doc: '📘', docx: '📘', rtf: '📘',
    pdf: '📕',
    xls: '📊', xlsx: '📊', csv: '📊',
    ppt: '📙', pptx: '📙',
    txt: '📝', md: '📝', markdown: '📝',
    zip: '📦', rar: '📦', '7z': '📦', tar: '📦', gz: '📦', tgz: '📦', bz2: '📦', xz: '📦',
    torrent: '🧲',
    exe: '⚙️', msi: '⚙️', apk: '📱', dmg: '💿', iso: '💿',
    js: '💻', ts: '💻', jsx: '💻', tsx: '💻', html: '💻', htm: '💻', css: '💻', scss: '💻', json: '💻',
    py: '💻', java: '💻', c: '💻', cpp: '💻', h: '💻', go: '💻', rs: '💻', php: '💻', sh: '💻',
    sql: '💻', xml: '💻', yml: '💻', yaml: '💻', toml: '💻', ini: '💻', conf: '💻', vue: '💻',
    log: '📋', gitignore: '📋', env: '📋'
  };

  const CATEGORY_ICONS = { 1: '🎬', 2: '🎵', 3: '🖼️', 4: '📄', 5: '⚙️', 6: '📄', 7: '🧲' };

  const TEXT_EXTS = new Set(['txt', 'log', 'json', 'js', 'ts', 'jsx', 'tsx', 'html', 'htm', 'css', 'scss',
    'xml', 'yml', 'yaml', 'csv', 'ini', 'conf', 'sh', 'py', 'java', 'c', 'cpp', 'h', 'go', 'rs',
    'php', 'sql', 'vue', 'gitignore', 'env', 'properties', 'toml']);
  const MD_EXTS = new Set(['md', 'markdown']);
  const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tiff']);
  const VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'flv', 'wmv', 'webm', 'rmvb', 'm4v', '3gp', 'ts', 'mpg', 'mpeg', 'm2ts']);
  const AUDIO_EXTS = new Set(['mp3', 'flac', 'wav', 'aac', 'ogg', 'wma', 'm4a', 'ape', 'opus']);
  const PDF_EXTS = new Set(['pdf']);

  // 百度 API 业务错误码 → 友好提示
  const ERRNO_MSG = {
    '-6': '没有权限访问该目录（请确认授权范围与应用目录）',
    '-7': '文件或目录无权访问',
    '-9': '文件或目录不存在',
    '2': '参数错误',
    '111': 'access_token 无效或已过期，请重新授权',
    '31034': '接口调用频率超限，请稍后再试',
    '31216': '接口调用次数已达当日上限',
    '-1': '服务端错误，请稍后重试'
  };

  /* ---------- 状态 ---------- */
  const state = {
    dir: '/',                 // 当前 UI 路径（根 = 配置的浏览根目录）
    prevDir: '/',             // 搜索前所在目录
    search: null,             // 搜索关键词
    files: [],                // 当前目录 / 搜索结果
    allLoaded: false,         // 是否已加载全部（不足一页）
    loading: false,
    sort: localStorage.getItem('bp-sort') || 'name',
    desc: localStorage.getItem('bp-desc') === '1',
    view: localStorage.getItem('bp-view') || 'list',
    theme: localStorage.getItem('bp-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
    status: null,             // /api/status 结果
    previewIdx: -1            // 预览中的文件索引（相对 state.files）
  };

  /* ---------- 基础工具 ---------- */
  const fmtSize = (n) => {
    if (n == null) return '-';
    n = Number(n);
    if (n === 0) return '-';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let i = 0, v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    const s = v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
    return s + ' ' + u[i];
  };

  const fmtTime = (t) => {
    if (!t) return '-';
    const d = new Date(t * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  };

  const extOf = (name) => {
    const i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i + 1).toLowerCase() : '';
  };

  const iconOf = (item) => {
    if (item.isdir) return '📁';
    return EXT_ICONS[extOf(item.server_filename)] || CATEGORY_ICONS[item.category] || '📄';
  };

  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  let toastTimer = null;
  function toast(msg, ms) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { el.hidden = true; }, 250);
    }, ms || 2800);
  }

  /* ---------- API ---------- */
  async function api(path, opts) {
    let r;
    try {
      r = await fetch(path, opts);
    } catch (e) {
      throw new Error('网络请求失败：' + (e && e.message ? e.message : e));
    }
    let data = null;
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await r.json().catch(() => null);
    }
    if (!r.ok) {
      const msg = (data && (data.error || data.show_msg)) || ('HTTP ' + r.status);
      const err = new Error(msg);
      err.status = r.status;
      throw err;
    }
    return data;
  }

  const errnoMsg = (j) => (j && (ERRNO_MSG[String(j.errno)] || j.show_msg)) || '未知错误';

  /* ---------- 主题 ---------- */
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    localStorage.setItem('bp-theme', state.theme);
  }

  /* ---------- 视图 ---------- */
  function applyView() {
    const isGrid = state.view === 'grid';
    $('#file-grid').hidden = !isGrid;
    $('#file-table').hidden = isGrid;
    $('#view-btn').textContent = isGrid ? '☰' : '▦';
    $('#view-btn').title = isGrid ? '切换为列表视图' : '切换为网格视图';
    localStorage.setItem('bp-view', state.view);
  }

  /* ---------- 状态区 ---------- */
  function showState(text) {
    $('#empty').hidden = true;
    const st = $('#state');
    st.hidden = false;
    st.querySelector('.state-text').textContent = text || '加载中…';
  }
  function hideState() { $('#state').hidden = true; }
  function showEmpty(text) {
    hideState();
    $('#empty').hidden = false;
    $('#empty').querySelector('.empty-text').textContent = text || '这个目录是空的';
  }

  /* ============================================================
     启动流程
     ============================================================ */
  async function boot() {
    applyTheme();
    applyView();
    bindEvents();
    $('#setup-callback-url').textContent = location.origin + '/api/auth/callback';

    // URL 参数：授权回调结果
    const q = new URLSearchParams(location.search);
    if (q.get('auth') === 'ok') {
      toast('✅ 授权成功，正在加载网盘文件…');
      history.replaceState(null, '', location.pathname);
    } else if (q.get('error')) {
      toast('⚠️ ' + decodeURIComponent(q.get('error')));
      history.replaceState(null, '', location.pathname);
    }

    await checkStatus();
  }

  async function checkStatus() {
    showState('正在连接服务…');
    try {
      state.status = await api('/api/status');
    } catch (e) {
      showState('无法连接后端服务（' + e.message + '），请确认服务器已启动后刷新重试。');
      return;
    }

    // 未配置 → 配置向导
    if (!state.status.configured) {
      hideState();
      $('#setup-modal').hidden = false;
      $('#auth-banner').hidden = true;
      return;
    }

    // 未授权 → 授权横幅
    if (!state.status.authorized) {
      hideState();
      $('#auth-banner').hidden = false;
      showEmpty('授权后即可浏览网盘文件');
      return;
    }

    $('#auth-banner').hidden = true;
    if (state.status.root_path) {
      const full = fullPath(state.dir);
      $('#path-hint').textContent = '网盘路径：' + full;
      $('#path-hint').title = '网盘实际路径：' + full;
    }
    loadQuota();
    loadDir(state.dir, true);
  }

  /* ============================================================
     目录加载与渲染
     ============================================================ */
  async function loadDir(dir, reset) {
    if (state.loading) return;
    state.loading = true;
    state.dir = dir;
    state.search = null;
    if (reset) {
      state.files = [];
      state.allLoaded = false;
      showState('加载中…');
    }
    try {
      const params = new URLSearchParams({
        dir: dir,
        order: state.sort,
        desc: state.desc ? '1' : '0',
        start: String(state.files.length),
        limit: String(PAGE_LIMIT),
        web: '1'
      });
      const j = await api('/api/list?' + params);
      if (j.errno !== 0) {
        hideState();
        toast('加载失败：' + errnoMsg(j));
        return;
      }
      const list = (j.list || []).map(normalizeItem);
      state.files = state.files.concat(list);
      state.allLoaded = list.length < PAGE_LIMIT;
      renderAll();
    } catch (e) {
      hideState();
      toast('加载失败：' + e.message);
    } finally {
      state.loading = false;
    }
  }

  // 统一字段名（百度返回 server_filename，前端统一用 name）
  function normalizeItem(it) {
    return {
      fs_id: it.fs_id,
      name: it.server_filename,
      path: it.path,
      isdir: Number(it.isdir) === 1,
      size: Number(it.size) || 0,
      mtime: Number(it.server_mtime) || Number(it.local_mtime) || 0,
      category: it.category,
      thumbs: it.thumbs || null,
      md5: it.md5 || null
    };
  }

  function renderAll() {
    hideState();
    renderBreadcrumb();
    renderToolbar();
    if (!state.files.length) {
      $('#file-table').hidden = true;
      $('#file-grid').hidden = true;
      $('#load-more-wrap').hidden = true;
      showEmpty(state.search ? '没有找到相关文件' : '这个目录是空的');
      return;
    }
    $('#empty').hidden = true;
    $('#load-more-wrap').hidden = state.allLoaded;
    applyView();
    renderTable();
    renderGrid();
  }

  function renderBreadcrumb() {
    const bc = $('#breadcrumb');
    bc.innerHTML = '';
    const add = (label, path, current) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'crumb' + (current ? ' current' : '');
      b.textContent = label;
      if (!current) b.addEventListener('click', () => loadDir(path, true));
      bc.appendChild(b);
    };
    add('🏠 根目录', '/', state.dir === '/' && !state.search);
    if (state.search) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '/';
      bc.appendChild(sep);
      add('搜索“' + state.search + '”', null, true);
      return;
    }
    const parts = state.dir.split('/').filter(Boolean);
    let acc = '';
    parts.forEach((p, i) => {
      acc += '/' + p;
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '/';
      bc.appendChild(sep);
      add(p, acc, i === parts.length - 1);
    });
  }

  function renderToolbar() {
    $('#btn-up').disabled = state.dir === '/' && !state.search;
    $('#btn-up').style.opacity = $('#btn-up').disabled ? '0.45' : '';
    $('#sort-select').value = state.sort;
    $('#sort-dir-btn').textContent = state.desc ? '↓' : '↑';
    $('#sort-dir-btn').title = state.desc ? '当前降序，点击切换升序' : '当前升序，点击切换降序';
    if (state.status && state.status.root_path) {
      const p = state.search ? '（搜索模式）' : fullPath(state.dir);
      $('#path-hint').textContent = '网盘路径：' + p;
    }
  }

  function renderTable() {
    const body = $('#file-table-body');
    body.innerHTML = '';
    const frag = document.createDocumentFragment();
    state.files.forEach((f, i) => {
      const row = document.createElement('div');
      row.className = 'file-row' + (f.isdir ? ' is-dir' : '');
      row.style.animationDelay = Math.min(i * 12, 300) + 'ms';
      row.title = f.name;
      row.innerHTML =
        '<span class="file-name">' +
          '<span class="file-ico">' + iconOf(f) + '</span>' +
          '<span class="file-name-text">' + escHtml(f.name) + '</span>' +
          (state.search ? '<span class="file-sub">' + escHtml(parentPath(f.path)) + '</span>' : '') +
        '</span>' +
        '<span class="file-meta">' + (f.isdir ? '-' : fmtSize(f.size)) + '</span>' +
        '<span class="file-meta">' + fmtTime(f.mtime) + '</span>' +
        '<span class="file-actions">' +
          '<button class="act-btn" data-act="copy" title="复制下载链接">🔗</button>' +
          '<button class="act-btn" data-act="download" title="下载">⬇</button>' +
        '</span>';
      row.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-act]');
        if (btn) {
          ev.stopPropagation();
          const act = btn.getAttribute('data-act');
          if (act === 'download') downloadFile(f);
          else if (act === 'copy') copyLink(f);
          return;
        }
        openItem(f, i);
      });
      frag.appendChild(row);
    });
    body.appendChild(frag);
    $('#file-table').hidden = state.view !== 'list';
  }

  function renderGrid() {
    const grid = $('#file-grid');
    grid.innerHTML = '';
    const frag = document.createDocumentFragment();
    state.files.forEach((f, i) => {
      const card = document.createElement('div');
      card.className = 'grid-card' + (f.isdir ? ' is-dir' : '');
      card.style.animationDelay = Math.min(i * 12, 300) + 'ms';
      card.title = f.name;
      const thumb = f.thumbs && f.thumbs.url3;
      const media = thumb
        ? '<img class="grid-thumb" loading="lazy" src="' + escHtml(thumb) + '" alt="' + escHtml(f.name) + '">'
        : '<span class="grid-ico">' + iconOf(f) + '</span>';
      card.innerHTML = media +
        '<span class="grid-name">' + escHtml(f.name) + '</span>' +
        '<span class="grid-size">' + (f.isdir ? '文件夹' : fmtSize(f.size)) + '</span>';
      card.addEventListener('click', () => openItem(f, i));
      frag.appendChild(card);
    });
    grid.appendChild(frag);
    $('#file-grid').hidden = state.view !== 'grid';
  }

  const parentPath = (p) => {
    const i = p.lastIndexOf('/');
    return i <= 0 ? '/' : p.slice(0, i);
  };

  // 配置的浏览根目录 + UI 子路径 → 网盘实际路径
  function fullPath(uiDir) {
    const root = (state.status && state.status.root_path) || '/';
    if (root === '/') return uiDir || '/';
    return root + ((uiDir || '/') === '/' ? '' : uiDir);
  }

  /* ============================================================
     打开文件 / 目录
     ============================================================ */
  function openItem(f, i) {
    if (f.isdir) {
      let dir;
      if (state.search) {
        dir = uiPathFromApi(f.path);
      } else {
        dir = state.dir === '/' ? '/' + f.name : state.dir + '/' + f.name;
      }
      loadDir(dir, true);
      return;
    }
    openPreview(i);
  }

  // API 路径 → UI 路径（仅应用目录模式去掉 /apps/<应用名> 前缀）
  function uiPathFromApi(apiPath) {
    const root = (state.status && state.status.root_path) || '/';
    if (root !== '/' && apiPath.startsWith(root)) {
      const rest = apiPath.slice(root.length);
      return rest || '/';
    }
    return apiPath || '/';
  }

  /* ============================================================
     下载 / 复制链接
     ============================================================ */
  function downloadFile(f) {
    const url = '/api/download?fsid=' + encodeURIComponent(f.fs_id);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('开始下载：' + f.name);
  }

  async function copyLink(f) {
    const url = location.origin + '/api/download?fsid=' + encodeURIComponent(f.fs_id);
    try {
      await navigator.clipboard.writeText(url);
      toast('🔗 下载链接已复制（经本程序中转，长期有效）');
    } catch (e) {
      // 降级：弹窗展示
      window.prompt('复制以下链接：', url);
    }
  }

  /* ============================================================
     预览
     ============================================================ */
  function openPreview(idx) {
    if (idx < 0 || idx >= state.files.length) return;
    state.previewIdx = idx;
    renderPreview();
    $('#preview-modal').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closePreview() {
    $('#preview-modal').hidden = true;
    document.body.style.overflow = '';
    // 停止播放中的媒体
    $('#preview-body').innerHTML = '';
    state.previewIdx = -1;
  }

  function stepPreview(delta) {
    const n = state.files.length;
    if (!n) return;
    state.previewIdx = (state.previewIdx + delta + n) % n;
    renderPreview();
  }

  async function renderPreview() {
    const f = state.files[state.previewIdx];
    if (!f) return;
    const body = $('#preview-body');
    $('#preview-title').textContent = f.name;
    $('#preview-prev').disabled = state.files.length < 2;
    $('#preview-next').disabled = state.files.length < 2;
    body.innerHTML = '<div class="preview-loading"><div class="spinner"></div><span>加载中…</span></div>';

    const ext = extOf(f.name);

    // 图片：先展示缩略图，再加载原图
    if (IMAGE_EXTS.has(ext)) {
      const img = document.createElement('img');
      img.alt = f.name;
      if (f.thumbs && f.thumbs.url3) img.src = f.thumbs.url3;
      body.innerHTML = '';
      body.appendChild(img);
      const full = new Image();
      full.onload = () => { img.src = full.src; };
      full.onerror = () => { /* 原图加载失败则保留缩略图 */ };
      full.src = '/api/stream?fsid=' + encodeURIComponent(f.fs_id);
      return;
    }

    // 视频 / 音频
    if (VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
      try {
        const j = await api('/api/filemetas?fsids=' + encodeURIComponent('[' + f.fs_id + ']'));
        const meta = j && j.list && j.list[0];
        if (j.errno === 0 && meta && meta.dlink) {
          const el = document.createElement(VIDEO_EXTS.has(ext) ? 'video' : 'audio');
          el.controls = true;
          el.autoplay = true;
          el.src = '/api/stream?fsid=' + encodeURIComponent(f.fs_id);
          el.style.width = '100%';
          body.innerHTML = '';
          body.appendChild(el);
          return;
        }
        throw new Error(errnoMsg(j));
      } catch (e) {
        showPreviewFallback(f, '媒体文件加载失败：' + e.message +
          '<br>部分视频需要文件所在账号具备相应权限，可尝试下载后播放。');
        return;
      }
    }

    // PDF
    if (PDF_EXTS.has(ext)) {
      const iframe = document.createElement('iframe');
      iframe.src = '/api/stream?fsid=' + encodeURIComponent(f.fs_id);
      body.innerHTML = '';
      body.appendChild(iframe);
      return;
    }

    // Markdown
    if (MD_EXTS.has(ext)) {
      try {
        const j = await api('/api/text?fsid=' + encodeURIComponent(f.fs_id));
        if (!j.ok) throw new Error(j.error || '读取失败');
        const view = document.createElement('div');
        view.className = 'md-view';
        view.innerHTML = renderMarkdown(j.content);
        body.innerHTML = '';
        body.appendChild(view);
        if (j.truncated) toast('文件过大，仅预览前 ' + Math.round(j.content.length / 1024) + ' KB');
        return;
      } catch (e) {
        showPreviewFallback(f, '读取失败：' + escHtml(e.message));
        return;
      }
    }

    // 纯文本 / 代码
    if (TEXT_EXTS.has(ext)) {
      try {
        const j = await api('/api/text?fsid=' + encodeURIComponent(f.fs_id));
        if (!j.ok) throw new Error(j.error || '读取失败');
        const pre = document.createElement('pre');
        pre.textContent = j.content;
        body.innerHTML = '';
        body.appendChild(pre);
        if (j.truncated) toast('文件过大，仅预览前 ' + Math.round(j.content.length / 1024) + ' KB');
        return;
      } catch (e) {
        showPreviewFallback(f, '读取失败：' + escHtml(e.message));
        return;
      }
    }

    // 其他类型
    showPreviewFallback(f, '该文件类型暂不支持在线预览');
  }

  function showPreviewFallback(f, msg) {
    const body = $('#preview-body');
    body.innerHTML =
      '<div class="preview-unsupported">' +
        '<span class="emoji">' + iconOf(f) + '</span>' +
        '<div>' + msg + '</div>' +
        '<div style="margin-top:10px"><button class="btn primary" id="fallback-download">⬇ 下载文件（' + escHtml(fmtSize(f.size)) + '）</button></div>' +
      '</div>';
    const btn = $('#fallback-download');
    if (btn) btn.addEventListener('click', () => downloadFile(f));
  }

  /* ---------- 极简 Markdown 渲染 ---------- */
  function renderMarkdown(src) {
    let s = escHtml(src);
    const codeBlocks = [];
    // 代码块先抽离，避免被行内规则污染
    s = s.replace(/```(\w*)\n([\s\S]*?)```/g, (m, lang, code) => {
      codeBlocks.push('<pre><code>' + code.replace(/\n$/, '') + '</code></pre>');
      return '\u0000CB' + (codeBlocks.length - 1) + '\u0000';
    });
    s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    s = s.replace(/^######\s+(.*)$/gm, '<h6>$1</h6>')
      .replace(/^#####\s+(.*)$/gm, '<h5>$1</h5>')
      .replace(/^####\s+(.*)$/gm, '<h4>$1</h4>')
      .replace(/^###\s+(.*)$/gm, '<h3>$1</h3>')
      .replace(/^##\s+(.*)$/gm, '<h2>$1</h2>')
      .replace(/^#\s+(.*)$/gm, '<h1>$1</h1>');
    s = s.replace(/^&gt;\s?(.*)$/gm, '<blockquote>$1</blockquote>');
    s = s.replace(/^\s*[-*]\s+(.*)$/gm, '<li>$1</li>');
    s = s.replace(/^\s*\d+\.\s+(.*)$/gm, '<li>$1</li>');
    s = s.replace(/(<li>[\s\S]*?<\/li>)(?!\s*(<li>|<ul>|<ol>))/g, '<ul>$1</ul>');
    s = s.replace(/^\s*(-{3,}|\*{3,})\s*$/gm, '<hr>');
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    // 段落
    s = s.split(/\n{2,}/).map((block) => {
      block = block.trim();
      if (!block) return '';
      if (/^<(h\d|ul|ol|pre|blockquote|hr)/.test(block)) return block;
      return '<p>' + block.replace(/\n/g, '<br>') + '</p>';
    }).join('\n');
    // 还原代码块
    s = s.replace(/\u0000CB(\d+)\u0000/g, (m, i) => codeBlocks[Number(i)]);
    return s;
  }

  /* ============================================================
     搜索
     ============================================================ */
  async function doSearch(key) {
    key = (key || '').trim();
    if (!key) return;
    state.loading = true;
    state.search = key;
    state.files = [];
    state.allLoaded = true;
    showState('搜索中…');
    try {
      const j = await api('/api/search?key=' + encodeURIComponent(key));
      if (j.errno !== 0) {
        hideState();
        toast('搜索失败：' + errnoMsg(j));
        return;
      }
      state.files = (j.list || []).map(normalizeItem);
      renderAll();
    } catch (e) {
      hideState();
      toast('搜索失败：' + e.message);
    } finally {
      state.loading = false;
    }
  }

  function clearSearch() {
    state.search = null;
    loadDir(state.prevDir, true);
  }

  /* ============================================================
     容量 / 用户信息
     ============================================================ */
  async function loadQuota() {
    try {
      const j = await api('/api/quota');
      if (j.errno !== 0) return;
      const chip = $('#quota-chip');
      chip.hidden = false;
      chip.textContent = '已用 ' + fmtSize(j.used) + ' / ' + fmtSize(j.total);
      chip.title = '总容量：' + fmtSize(j.total) + '，已用：' + fmtSize(j.used) + '，剩余：' + fmtSize(j.free) + '\n点击查看详情';
      chip.onclick = () => toast('💾 总容量 ' + fmtSize(j.total) + ' · 已用 ' + fmtSize(j.used) + ' · 剩余 ' + fmtSize(j.free));
    } catch (e) { /* 容量获取失败不打扰 */ }
  }

  async function loadUserInfo() {
    try {
      const j = await api('/api/uinfo');
      const box = $('#settings-user');
      if (j.errno !== 0 || !j.list || !j.list.length) {
        box.innerHTML = '<span style="color:var(--text-3)">无法获取账号信息</span>';
        return;
      }
      const u = j.list[0];
      box.innerHTML =
        (u.avatar_url ? '<img src="' + escHtml(u.avatar_url) + '" alt="avatar">' : '<span style="font-size:34px">👤</span>') +
        '<div><div class="su-name">' + escHtml(u.baidu_name || u.netdisk_name || '百度用户') + '</div>' +
        '<div class="su-sub">' + (u.vip_type ? '会员用户' : '普通用户') + '</div></div>';
    } catch (e) {
      $('#settings-user').innerHTML = '<span style="color:var(--text-3)">无法获取账号信息</span>';
    }
  }

  /* ============================================================
     配置 / 授权
     ============================================================ */
  async function saveConfig(getData, errorSelector) {
    const errEl = $(errorSelector || '#setup-error');
    const sErrEl = $('#settings-error');
    errEl.hidden = true; sErrEl.hidden = true;
    const body = getData();
    if (!body.app_key) {
      errEl.textContent = '请填写 AppKey';
      errEl.hidden = false;
      return false;
    }
    if (body.read_scope === 'app' && !body.app_name) {
      errEl.textContent = '选择“仅应用目录”时必须填写产品名称';
      errEl.hidden = false;
      return false;
    }
    try {
      const j = await api('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!j.ok) throw new Error(j.error || '保存失败');
      return true;
    } catch (e) {
      errEl.textContent = e.message;
      errEl.hidden = false;
      return false;
    }
  }

  /* ============================================================
     事件绑定
     ============================================================ */
  function bindEvents() {
    // 主题
    $('#theme-btn').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
    });

    // 品牌 → 根目录
    $('#brand-home').addEventListener('click', (e) => {
      e.preventDefault();
      if (state.search) clearSearch();
      else loadDir('/', true);
    });

    // 上一级
    $('#btn-up').addEventListener('click', () => {
      if (state.search) { clearSearch(); return; }
      if (state.dir === '/') return;
      const parent = state.dir.split('/').slice(0, -1).join('/') || '/';
      loadDir(parent, true);
    });

    // 排序
    $('#sort-select').addEventListener('change', (e) => {
      state.sort = e.target.value;
      localStorage.setItem('bp-sort', state.sort);
      loadDir(state.dir, true);
    });
    $('#sort-dir-btn').addEventListener('click', () => {
      state.desc = !state.desc;
      localStorage.setItem('bp-desc', state.desc ? '1' : '0');
      loadDir(state.dir, true);
    });

    // 视图
    $('#view-btn').addEventListener('click', () => {
      state.view = state.view === 'list' ? 'grid' : 'list';
      applyView();
    });

    // 刷新
    $('#refresh-btn').addEventListener('click', () => {
      if (state.search) doSearch(state.search);
      else loadDir(state.dir, true);
    });

    // 搜索
    $('#search-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#search-input').value.trim();
      if (v) {
        state.prevDir = state.dir;
        doSearch(v);
      }
    });

    // 加载更多
    $('#load-more-btn').addEventListener('click', () => loadDir(state.dir, false));

    // 授权
    $('#auth-btn').addEventListener('click', () => {
      location.href = '/api/auth/login';
    });

    // 浏览范围提示
    $('#setup-scope').addEventListener('change', (e) => {
      $('#setup-scope-tip').textContent = e.target.value === 'app'
        ? '仅应用目录模式会映射到 /apps/产品名称/，需要填写产品名称。'
        : '整个网盘模式通过官方 listall 接口读取根目录 /，可浏览网盘全部文件夹。';
    });

    // ---- 配置向导 ----
    $('#setup-save-btn').addEventListener('click', async () => {
      const ok = await saveConfig(() => ({
        app_key: $('#setup-appkey').value.trim(),
        secret_key: $('#setup-secret').value.trim(),
        app_name: $('#setup-appname').value.trim(),
        read_scope: $('#setup-scope').value
      }));
      if (!ok) return;
      toast('配置已保存');
      $('#setup-modal').hidden = true;
      await checkStatus();
    });

    // ---- 设置弹窗 ----
    $('#settings-btn').addEventListener('click', () => {
      if (!state.status || !state.status.configured) {
        $('#setup-modal').hidden = false;
        return;
      }
      $('#settings-appkey').value = state.status.app_key || '';
      $('#settings-secret').value = '';
      $('#settings-scope').value = state.status.read_scope || 'all';
      $('#settings-appname').value = state.status.app_name || '';
      $('#settings-redirect').value = state.status.redirect_uri || '';
      loadUserInfo();
      $('#settings-modal').hidden = false;
    });
    $('#settings-close').addEventListener('click', () => { $('#settings-modal').hidden = true; });

    $('#settings-reauth').addEventListener('click', () => {
      location.href = '/api/auth/login';
    });

    $('#settings-logout').addEventListener('click', async () => {
      if (!confirm('确定解除授权吗？之后需要重新一键授权。')) return;
      try {
        await api('/api/auth/logout', { method: 'POST' });
        toast('已解除授权');
        location.reload();
      } catch (e) { toast('操作失败：' + e.message); }
    });

    $('#settings-save').addEventListener('click', async () => {
      const body = {
        app_key: $('#settings-appkey').value.trim(),
        secret_key: $('#settings-secret').value.trim(),
        app_name: $('#settings-appname').value.trim(),
        read_scope: $('#settings-scope').value,
        redirect_uri: $('#settings-redirect').value.trim()
      };
      const keyChanged = body.app_key !== (state.status.app_key || '');
      const ok = await saveConfig(() => body, '#settings-error');
      if (!ok) return;
      toast('配置已保存');
      if (keyChanged || !state.status.authorized) {
        location.href = '/api/auth/login';
        return;
      }
      // 仅调整浏览范围：无需重新授权，直接回到新的根目录
      state.status = await api('/api/status');
      state.dir = '/';
      state.search = null;
      $('#settings-modal').hidden = true;
      loadQuota();
      loadDir('/', true);
    });

    // ---- 预览弹窗 ----
    $('#preview-close').addEventListener('click', closePreview);
    $('#preview-prev').addEventListener('click', () => stepPreview(-1));
    $('#preview-next').addEventListener('click', () => stepPreview(1));
    $('#preview-download').addEventListener('click', () => {
      const f = state.files[state.previewIdx];
      if (f) downloadFile(f);
    });
    $('#preview-modal').addEventListener('click', (e) => {
      if (e.target === $('#preview-modal')) closePreview();
    });

    // 点击遮罩关闭其他弹窗
    $('#setup-modal').addEventListener('click', (e) => {
      if (e.target === $('#setup-modal') && state.status && state.status.configured) {
        $('#setup-modal').hidden = true;
      }
    });
    $('#settings-modal').addEventListener('click', (e) => {
      if (e.target === $('#settings-modal')) $('#settings-modal').hidden = true;
    });

    // 键盘
    document.addEventListener('keydown', (e) => {
      const previewOpen = !$('#preview-modal').hidden;
      if (e.key === 'Escape') {
        if (previewOpen) closePreview();
        else if (!$('#settings-modal').hidden) $('#settings-modal').hidden = true;
        return;
      }
      if (previewOpen) {
        if (e.key === 'ArrowLeft') stepPreview(-1);
        else if (e.key === 'ArrowRight') stepPreview(1);
      }
    });
  }

  /* ---------- 启动 ---------- */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
