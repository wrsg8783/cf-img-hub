/* ============================================================
 * 拾光相册 · cf-picture-hub 前端（零依赖原生 JS SPA）
 * 分区：工具 / 状态与API / 登录 / 壳与路由 / 浏览9模式 / 灯箱 / 管理页
 * ============================================================ */
'use strict';

/* ---------------- 工具 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function fmtSize(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}
function ymLabel(ym) { return ym.slice(0, 4) + '年' + Number(ym.slice(4)) + '月'; }
function weekdayOf(dateStr) { return new Date(dateStr + 'T00:00:00').getDay(); }

/* 与后端 util.ts 保持一致的日期识别 / 文件名规则 */
const DATE_PATTERNS = [
  /(20\d{2})[-_.](\d{1,2})[-_.](\d{1,2})/,
  /(20\d{2})年(\d{1,2})月(\d{1,2})日?/,
  /(?<!\d)(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/,
];
function validDate(y, m, d) {
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
function parseDateFromFilename(name) {
  for (const re of DATE_PATTERNS) {
    const m = name.match(re);
    if (m) { const d = validDate(+m[1], +m[2], +m[3]); if (d) return d; }
  }
  return null;
}
const sanitizeName = (name) => String(name ?? '').replace(/[^\p{L}\p{N}\-_.+]/gu, '').replace(/\.{2,}/g, '.').slice(0, 120);
const extOf = (name) => { const m = String(name).match(/\.[A-Za-z0-9]{2,5}$/); return m ? m[0].toLowerCase() : '.jpg'; };
const stripExt = (name) => String(name).replace(/\.[A-Za-z0-9]{2,5}$/, '');
const shortDate = (date) => date.slice(2, 4) + '-' + date.slice(5, 7) + '-' + date.slice(8, 10);
function randomTag(len = 5) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => chars[b % chars.length]).join('');
}
function buildFilename(date, child, base, ext) {
  const parts = [shortDate(date)];
  if (child) parts.push(child);
  parts.push(base || randomTag());
  return sanitizeName(parts.join('-') + ext);
}

/* ---------------- 状态与 API ---------------- */
const S = {
  me: null,
  children: [],
  months: [],
  filters: { ym: '', child: '', day: '', q: '' },
  mode: localStorage.getItem('phub.mode') || 'grid',
  interval: Math.min(60, Math.max(1, +localStorage.getItem('phub.interval') || 5)),
  photos: [], total: 0, page: 1, loading: false,
  manageTab: 'capture',
  disposers: [],
};
const PAGE_MODES = ['grid', 'masonry', 'timeline']; // 支持无限滚动分页的模式

async function api(path, opts = {}) {
  const headers = {};
  if (opts.body && !(opts.body instanceof FormData)) headers['content-type'] = 'application/json';
  const res = await fetch(path, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    S.me = null;
    renderLogin();
    throw new Error('登录已过期，请重新登录');
  }
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => el.remove(), 3000);
}

function openModal(html) {
  const mask = document.createElement('div');
  mask.className = 'modal-mask';
  mask.innerHTML = `<div class="modal">${html}</div>`;
  $('#overlays').appendChild(mask);
  const close = () => mask.remove();
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  return { el: mask, close };
}

function confirmDialog(msg, { title = '请确认', danger = false, okText = '确定' } = {}) {
  return new Promise((resolve) => {
    const { el, close } = openModal(`
      <h3>${esc(title)}</h3>
      <div class="msg ${danger ? 'strong' : ''}">${esc(msg)}</div>
      <div class="actions">
        <button class="btn" data-act="no">取消</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-act="ok">${esc(okText)}</button>
      </div>`);
    el.querySelector('[data-act="no"]').onclick = () => { close(); resolve(false); };
    el.querySelector('[data-act="ok"]').onclick = () => { close(); resolve(true); };
  });
}

function promptDialog(title, label, { type = 'text', value = '', okText = '保存' } = {}) {
  return new Promise((resolve) => {
    const { el, close } = openModal(`
      <h3>${esc(title)}</h3>
      <div class="msg">${esc(label)}</div>
      <input class="field" type="${type}" value="${esc(value)}">
      <div class="actions">
        <button class="btn" data-act="no">取消</button>
        <button class="btn primary" data-act="ok">${esc(okText)}</button>
      </div>`);
    const input = el.querySelector('input');
    input.focus();
    const done = (ok) => { const v = input.value; close(); resolve(ok ? v : null); };
    el.querySelector('[data-act="no"]').onclick = () => done(false);
    el.querySelector('[data-act="ok"]').onclick = () => done(true);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); });
  });
}

/* 浏览器端生成 WebP 缩略图（原图不动；HEIC 等解码失败时返回 null，列表回退原图） */
async function makeThumb(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.82));
    return blob && blob.size > 0 && blob.size < file.size ? blob : null;
  } catch { return null; }
}

function dispose() {
  for (const fn of S.disposers) { try { fn(); } catch { /* ignore */ } }
  S.disposers = [];
}

/* ---------------- 登录 ---------------- */
function renderLogin() {
  dispose();
  $('#overlays').innerHTML = '';
  $('#app').innerHTML = `
  <div class="login-wrap">
    <div class="login-card">
      <img class="logo" src="/icon.svg" alt="">
      <h1>拾光相册</h1>
      <p class="sub">家庭照片 · 私有空间</p>
      <input class="field" id="login-user" placeholder="用户名（普通用户填写，访客/管理员留空）" autocomplete="username">
      <input class="field" id="login-pass" type="password" placeholder="密码" autocomplete="current-password">
      <div class="login-error" id="login-err"></div>
      <button class="btn primary" id="login-btn">进入相册</button>
      <div class="hint">访客密码 → 浏览照片<br>用户账号 → 浏览 + 拍照 / 上传<br>管理员密码 → 全部权限</div>
    </div>
  </div>`;
  const submit = async () => {
    const btn = $('#login-btn');
    btn.disabled = true;
    $('#login-err').textContent = '';
    try {
      const me = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: $('#login-user').value.trim(), password: $('#login-pass').value }),
      });
      S.me = me;
      await initApp();
    } catch (e) {
      $('#login-err').textContent = e.message;
      btn.disabled = false;
    }
  };
  $('#login-btn').onclick = submit;
  $('#login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  $('#login-user').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#login-pass').focus(); });
}

/* ---------------- 壳与路由 ---------------- */
const ROLE_NAME = { guest: '访客', user: '用户', admin: '管理员' };

function renderShell() {
  const canUpload = S.me.role !== 'guest';
  $('#app').innerHTML = `
  <header class="topbar">
    <div class="brand" data-nav="browse"><img src="/icon.svg" alt=""><span>拾光相册</span></div>
    <nav class="topnav">
      <button data-nav="browse" id="nav-browse">浏览</button>
      ${canUpload ? '<button data-nav="manage" id="nav-manage">管理</button>' : ''}
    </nav>
    <div class="spacer"></div>
    <div class="userbox">
      <span class="role-badge ${S.me.role === 'admin' ? 'admin' : ''}">${ROLE_NAME[S.me.role]}</span>
      <button class="userbtn" id="userbtn">${esc(S.me.username)} ▾</button>
      <div class="usermenu" id="usermenu" hidden>
        ${S.me.role === 'user' ? '<button id="menu-pw">修改密码</button>' : ''}
        <button id="menu-logout">退出登录</button>
      </div>
    </div>
  </header>
  <main id="page"></main>`;

  $$('.topbar [data-nav]').forEach((b) => { b.onclick = () => { location.hash = b.dataset.nav; }; });
  $('#userbtn').onclick = (e) => { e.stopPropagation(); $('#usermenu').hidden = !$('#usermenu').hidden; };
  document.addEventListener('click', () => { const m = $('#usermenu'); if (m) m.hidden = true; });
  $('#menu-logout').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    S.me = null;
    renderLogin();
  };
  const pwBtn = $('#menu-pw');
  if (pwBtn) pwBtn.onclick = changePasswordDialog;
}

async function changePasswordDialog() {
  const { el, close } = openModal(`
    <h3>修改密码</h3>
    <input class="field" type="password" id="pw-old" placeholder="原密码" autocomplete="current-password">
    <input class="field" type="password" id="pw-new" placeholder="新密码（8-128 位）" autocomplete="new-password">
    <input class="field" type="password" id="pw-new2" placeholder="再次输入新密码" autocomplete="new-password">
    <div class="actions">
      <button class="btn" data-act="no">取消</button>
      <button class="btn primary" data-act="ok">保存</button>
    </div>`);
  el.querySelector('[data-act="no"]').onclick = close;
  el.querySelector('[data-act="ok"]').onclick = async () => {
    const oldPassword = $('#pw-old', el).value;
    const newPassword = $('#pw-new', el).value;
    if (newPassword !== $('#pw-new2', el).value) { toast('两次输入的新密码不一致', 'error'); return; }
    try {
      await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
      close();
      toast('密码已修改，其他设备需重新登录', 'ok');
    } catch (e) { toast(e.message, 'error'); }
  };
}

function route() {
  if (!S.me) return;
  dispose();
  $('#overlays').innerHTML = '';
  const hash = location.hash.replace('#', '') || 'browse';
  const manage = hash === 'manage' && S.me.role !== 'guest';
  $('#nav-browse').classList.toggle('active', !manage);
  const nm = $('#nav-manage');
  if (nm) nm.classList.toggle('active', manage);
  if (manage) renderManage();
  else renderBrowse();
}

async function refreshMeta() {
  const [children, months] = await Promise.all([
    api('/api/children'), api('/api/photos/months'),
  ]);
  S.children = children.names;
  S.months = months.months;
}

let hashBound = false;
async function initApp() {
  renderShell();
  try { await refreshMeta(); } catch (e) { toast(e.message, 'error'); }
  if (!hashBound) { window.addEventListener('hashchange', route); hashBound = true; }
  route();
}

/* ---------------- 浏览页 ---------------- */
const MODES = [
  { id: 'grid', name: '照片墙' },
  { id: 'masonry', name: '瀑布流' },
  { id: 'calendar', name: '日历' },
  { id: 'timeline', name: '时间轴' },
  { id: 'slide', name: '滑动' },
  { id: 'fade', name: '淡入淡出' },
  { id: 'focus', name: '焦点墙' },
  { id: 'random', name: '随机' },
  { id: 'slideshow', name: '全屏幻灯片' },
];

function childOptions(selected, { all = false } = {}) {
  let html = all
    ? `<option value="">全部孩子</option><option value="__none__" ${selected === '__none__' ? 'selected' : ''}>未标记</option>`
    : `<option value="">不标记</option>`;
  for (const n of S.children) html += `<option value="${esc(n)}" ${selected === n ? 'selected' : ''}>${esc(n)}</option>`;
  return html;
}

function renderBrowse() {
  const f = S.filters;
  $('#page').innerHTML = `
  <div class="toolbar">
    <div class="mode-switch" id="modes">
      ${MODES.map((m) => `<button data-mode="${m.id}" class="${S.mode === m.id ? 'active' : ''}">${m.name}</button>`).join('')}
    </div>
    <select class="field" id="f-month">
      <option value="">全部月份</option>
      ${S.months.map((m) => `<option value="${m.ym}" ${f.ym === m.ym ? 'selected' : ''}>${ymLabel(m.ym)} · ${m.count}</option>`).join('')}
    </select>
    <select class="field" id="f-child">${childOptions(f.child, { all: true })}</select>
    <input class="field" id="f-q" placeholder="搜索文件名" value="${esc(f.q)}">
    <span class="count" id="count"></span>
  </div>
  <div id="day-chip-wrap"></div>
  <div id="view"></div>
  <div id="sentinel"></div>`;

  $$('#modes button').forEach((b) => {
    b.onclick = () => {
      S.mode = b.dataset.mode;
      localStorage.setItem('phub.mode', S.mode);
      $$('#modes button').forEach((x) => x.classList.toggle('active', x === b));
      loadPhotos(true);
    };
  });
  $('#f-month').onchange = (e) => { f.ym = e.target.value; f.day = ''; loadPhotos(true); };
  $('#f-child').onchange = (e) => { f.child = e.target.value; loadPhotos(true); };
  let qTimer = null;
  $('#f-q').addEventListener('input', (e) => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { f.q = e.target.value.trim(); loadPhotos(true); }, 400);
  });
  renderDayChip();
  loadPhotos(true);
}

function renderDayChip() {
  const wrap = $('#day-chip-wrap');
  if (!wrap) return;
  wrap.innerHTML = S.filters.day
    ? `<span class="day-chip">${esc(S.filters.day)} 的照片 <button id="clear-day" title="清除日期筛选">✕</button></span>`
    : '';
  const btn = $('#clear-day');
  if (btn) btn.onclick = () => { S.filters.day = ''; renderDayChip(); loadPhotos(true); };
}

function photoQuery(page, pageSize) {
  const f = S.filters;
  const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (f.ym) p.set('ym', f.ym);
  if (f.day) p.set('day', f.day);
  if (f.child) p.set('child', f.child);
  if (f.q) p.set('q', f.q);
  return '/api/photos?' + p.toString();
}

async function loadPhotos(reset) {
  if (S.loading) return;
  S.loading = true;
  const view = $('#view');
  if (!view) { S.loading = false; return; }
  dispose();
  if (reset) { S.page = 1; S.photos = []; view.innerHTML = '<div class="loading-line">加载中…</div>'; }
  const pageSize = PAGE_MODES.includes(S.mode) ? 60 : 200;
  try {
    const data = await api(photoQuery(S.page, pageSize));
    if (reset) S.photos = data.items;
    else S.photos.push(...data.items);
    S.total = data.total;
    const count = $('#count');
    if (count) count.textContent = `共 ${S.total} 张`;
    renderView(reset, reset ? S.photos : data.items);
  } catch (e) {
    view.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  } finally {
    S.loading = false;
  }
}

function loadMore() {
  if (S.loading || S.photos.length >= S.total || !PAGE_MODES.includes(S.mode)) return;
  S.page++;
  loadPhotos(false);
}

function thumbSrc(p) { return `/img/${p.id}${p.hasThumb ? '?t=1' : ''}`; }
function photoCard(p, extra = '') {
  return `<figure class="ph ${extra}" data-id="${p.id}">
    <img loading="lazy" src="${thumbSrc(p)}" alt="${esc(p.filename)}">
    <figcaption>${p.child ? esc(p.child) + ' · ' : ''}${esc(p.takenDate)}</figcaption>
  </figure>`;
}
function emptyHtml() {
  const canUpload = S.me.role !== 'guest';
  return `<div class="empty"><div class="big">🏞️</div>还没有照片${canUpload ? '<br><br><button class="btn primary" id="go-upload">去上传第一张</button>' : '<br>等家人上传后就能在这里看到'}</div>`;
}
function bindEmpty() {
  const b = $('#go-upload');
  if (b) b.onclick = () => { location.hash = 'manage'; };
}
function bindCards(root) {
  root.addEventListener('click', (e) => {
    const fig = e.target.closest('.ph');
    if (fig && fig.dataset.id) openLightbox(+fig.dataset.id);
  });
}

function renderView(reset, newItems) {
  const view = $('#view');
  if (!view) return;
  if (S.mode === 'calendar') { renderCalendar(view); return; }
  if (S.photos.length === 0) { view.innerHTML = emptyHtml(); bindEmpty(); return; }

  switch (S.mode) {
    case 'grid': renderGrid(view, reset, newItems); break;
    case 'masonry': renderMasonry(view, reset, newItems); break;
    case 'timeline': renderTimeline(view); break;
    case 'slide': renderSlide(view); break;
    case 'fade': renderFade(view); break;
    case 'focus': renderFocus(view); break;
    case 'random': renderRandom(view); break;
    case 'slideshow': renderGrid(view, true); openSlideshow(); break;
  }
  setupSentinel();
}

function setupSentinel() {
  const sentinel = $('#sentinel');
  if (!sentinel || !PAGE_MODES.includes(S.mode)) return;
  const ob = new IntersectionObserver((entries) => {
    if (entries.some((x) => x.isIntersecting)) loadMore();
  }, { rootMargin: '600px' });
  ob.observe(sentinel);
  S.disposers.push(() => ob.disconnect());
}

/* --- 照片墙 / 瀑布流：分页追加 --- */
function renderGrid(view, reset, newItems) {
  let grid = $('.grid', view);
  if (reset || !grid) {
    view.innerHTML = `<div class="grid">${S.photos.map((p) => photoCard(p)).join('')}</div>`;
    grid = $('.grid', view);
    bindCards(grid);
  } else if (newItems && newItems.length) {
    grid.insertAdjacentHTML('beforeend', newItems.map((p) => photoCard(p)).join(''));
  }
}
function renderMasonry(view, reset, newItems) {
  let box = $('.masonry', view);
  if (reset || !box) {
    view.innerHTML = `<div class="masonry">${S.photos.map((p) => photoCard(p)).join('')}</div>`;
    box = $('.masonry', view);
    bindCards(box);
  } else if (newItems && newItems.length) {
    box.insertAdjacentHTML('beforeend', newItems.map((p) => photoCard(p)).join(''));
  }
}

/* --- 时间轴 --- */
function renderTimeline(view) {
  const groups = new Map();
  for (const p of S.photos) {
    if (!groups.has(p.takenDate)) groups.set(p.takenDate, []);
    groups.get(p.takenDate).push(p);
  }
  const week = ['日', '一', '二', '三', '四', '五', '六'];
  view.innerHTML = [...groups.entries()].map(([date, items]) => `
    <section class="timeline-group">
      <h3 class="timeline-date">${date} 周${week[weekdayOf(date)]}<span class="cnt">${items.length} 张</span></h3>
      <div class="grid">${items.map((p) => photoCard(p)).join('')}</div>
    </section>`).join('');
  bindCards(view);
}

/* --- 日历 --- */
async function renderCalendar(view) {
  const ym = S.filters.ym || (S.months[0] && S.months[0].ym);
  if (!ym) { view.innerHTML = emptyHtml(); bindEmpty(); return; }
  view.innerHTML = '<div class="loading-line">加载中…</div>';
  let days;
  try { days = (await api('/api/photos/days?ym=' + ym)).days; }
  catch (e) { if (view.isConnected) view.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!view.isConnected) return; // 加载期间用户已切换视图，放弃本次渲染

  const y = +ym.slice(0, 4), m = +ym.slice(4);
  const firstWeek = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const byDate = new Map(days.map((d) => [d.date, d]));
  const idx = S.months.findIndex((x) => x.ym === ym);
  const today = todayStr();

  let cells = '';
  for (let i = 0; i < firstWeek; i++) cells += '<div class="cal-cell blank"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${y}-${pad(m)}-${pad(d)}`;
    const info = byDate.get(date);
    const todayCls = date === today ? ' today' : '';
    if (info) {
      cells += `<div class="cal-cell has${todayCls}" data-date="${date}" title="${date} · ${info.count} 张">
        <img loading="lazy" src="/img/${info.coverId}?t=1" alt=""><span class="num">${d}</span><span class="cnt">${info.count}</span>
      </div>`;
    } else {
      cells += `<div class="cal-cell${todayCls}">${d}</div>`;
    }
  }
  view.innerHTML = `
  <div class="cal-head">
    <button class="btn sm" id="cal-prev" ${idx >= S.months.length - 1 ? 'disabled' : ''}>‹ 上月</button>
    <h2>${ymLabel(ym)}</h2>
    <button class="btn sm" id="cal-next" ${idx <= 0 ? 'disabled' : ''}>下月 ›</button>
    <button class="btn sm ghost" id="cal-all">查看整月照片墙</button>
  </div>
  <div class="cal-week">${['日', '一', '二', '三', '四', '五', '六'].map((w) => `<div>${w}</div>`).join('')}</div>
  <div class="cal-grid">${cells}</div>`;

  const goto = (i) => {
    S.filters.ym = S.months[i].ym;
    S.filters.day = '';
    const sel = $('#f-month');
    if (sel) sel.value = S.filters.ym;
    renderDayChip();
    renderCalendar(view);
  };
  $('#cal-prev').onclick = () => goto(idx + 1);
  $('#cal-next').onclick = () => goto(idx - 1);
  $('#cal-all').onclick = () => {
    S.filters.ym = ym; S.mode = 'grid';
    localStorage.setItem('phub.mode', 'grid');
    renderBrowse();
  };
  $$('.cal-cell.has', view).forEach((c) => {
    c.onclick = () => {
      S.filters.day = c.dataset.date;
      S.filters.ym = ym;
      S.mode = 'grid';
      localStorage.setItem('phub.mode', 'grid');
      renderBrowse();
    };
  });
}

/* --- 滑动 --- */
function renderSlide(view) {
  view.innerHTML = `
  <div class="slide-stage">
    <div class="slide-track" id="slide-track">
      ${S.photos.map((p) => `<div class="slide-card" data-id="${p.id}">
        <img loading="lazy" src="${thumbSrc(p)}" alt="${esc(p.filename)}">
        <div class="cap">${p.child ? esc(p.child) + ' · ' : ''}${esc(p.takenDate)} · ${esc(p.filename)}</div>
      </div>`).join('')}
    </div>
    <div class="slide-nav">
      <button class="btn" id="sl-prev">‹ 上一张</button>
      <button class="btn" id="sl-next">下一张 ›</button>
    </div>
  </div>`;
  const track = $('#slide-track');
  const step = () => Math.min(track.clientWidth * 0.8, 740);
  $('#sl-prev').onclick = () => track.scrollBy({ left: -step(), behavior: 'smooth' });
  $('#sl-next').onclick = () => track.scrollBy({ left: step(), behavior: 'smooth' });
  track.addEventListener('click', (e) => {
    const card = e.target.closest('.slide-card');
    if (card) openLightbox(+card.dataset.id);
  });
}

/* --- 淡入淡出（自动轮播，可暂停） --- */
function renderFade(view) {
  view.innerHTML = `
  <div class="fade-stage" id="fade-stage">
    <img id="fa" alt=""><img id="fb" alt="">
    <div class="stage-cap" id="fade-cap"></div>
  </div>
  <div class="stage-controls">
    <button class="btn sm" id="fd-prev">‹</button>
    <button class="btn sm" id="fd-play">暂停</button>
    <button class="btn sm" id="fd-next">›</button>
    <span class="interval">间隔 <input class="field" type="number" id="fd-int" min="1" max="60" value="${S.interval}"> 秒</span>
    <span class="muted small" id="fd-pos"></span>
  </div>`;
  const imgs = [$('#fa'), $('#fb')];
  let idx = 0, front = 0, playing = true, timer = null;

  const show = (i) => {
    idx = (i + S.photos.length) % S.photos.length;
    const p = S.photos[idx];
    const back = imgs[1 - front];
    const swap = () => {
      back.classList.add('show');
      imgs[front].classList.remove('show');
      front = 1 - front;
    };
    back.onload = swap;
    back.onerror = swap; // 加载失败也切换，避免卡死
    back.src = thumbSrc(p);
    $('#fade-cap').textContent = `${p.child ? p.child + ' · ' : ''}${p.takenDate} · ${p.filename}`;
    $('#fd-pos').textContent = `${idx + 1} / ${S.photos.length}`;
  };
  const restart = () => {
    clearInterval(timer);
    if (playing) timer = setInterval(() => show(idx + 1), S.interval * 1000);
  };
  $('#fd-prev').onclick = () => { show(idx - 1); restart(); };
  $('#fd-next').onclick = () => { show(idx + 1); restart(); };
  $('#fd-play').onclick = (e) => {
    playing = !playing;
    e.target.textContent = playing ? '暂停' : '播放';
    restart();
  };
  $('#fd-int').onchange = (e) => {
    S.interval = Math.min(60, Math.max(1, +e.target.value || 5));
    localStorage.setItem('phub.interval', String(S.interval));
    restart();
  };
  $('#fade-stage').addEventListener('click', () => openLightbox(S.photos[idx].id));
  show(0);
  restart();
  S.disposers.push(() => clearInterval(timer));
}

/* --- 焦点墙 --- */
function renderFocus(view) {
  view.innerHTML = `
  <div class="focus-main" id="focus-main"><img id="focus-img" alt=""><div class="stage-cap" id="focus-cap"></div></div>
  <div class="filmstrip" id="filmstrip">
    ${S.photos.map((p, i) => `<figure class="ph ${i === 0 ? 'active' : ''}" data-i="${i}" data-id="${p.id}"><img loading="lazy" src="${thumbSrc(p)}" alt=""></figure>`).join('')}
  </div>`;
  let idx = 0;
  const setFocus = (i) => {
    idx = (i + S.photos.length) % S.photos.length;
    const p = S.photos[idx];
    $('#focus-img').src = thumbSrc(p);
    $('#focus-cap').textContent = `${p.child ? p.child + ' · ' : ''}${p.takenDate} · ${p.filename}`;
    $$('#filmstrip .ph').forEach((f) => f.classList.toggle('active', +f.dataset.i === idx));
    const active = $(`#filmstrip .ph[data-i="${idx}"]`);
    if (active) active.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  };
  $('#filmstrip').addEventListener('click', (e) => {
    const f = e.target.closest('.ph');
    if (f) setFocus(+f.dataset.i);
  });
  $('#focus-main').addEventListener('click', () => openLightbox(S.photos[idx].id));
  setFocus(0);
}

/* --- 随机 --- */
function renderRandom(view) {
  const shuffled = [...S.photos];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  view.innerHTML = `
  <div class="stage-controls" style="justify-content:flex-start;margin:0 0 12px">
    <button class="btn sm" id="reshuffle">🔀 换一批随机顺序</button>
    <span class="muted small">从当前筛选的 ${shuffled.length} 张中随机排列</span>
  </div>
  <div class="grid">${shuffled.map((p) => photoCard(p)).join('')}</div>`;
  $('#reshuffle').onclick = () => renderRandom(view);
  bindCards($('.grid', view));
}

/* --- 全屏幻灯片 --- */
function openSlideshow() {
  if (!S.photos.length) return;
  const box = document.createElement('div');
  box.className = 'slideshow';
  box.innerHTML = `
    <div class="ss-progress" id="ss-bar"></div>
    <img id="sa" alt=""><img id="sb" alt="">
    <div class="ss-cap" id="ss-cap"></div>
    <div class="ss-controls">
      <label>间隔</label><input type="number" id="ss-int" min="1" max="60" value="${S.interval}"><label>秒</label>
      <button class="lb-btn" id="ss-prev">‹</button>
      <button class="lb-btn" id="ss-play">暂停</button>
      <button class="lb-btn" id="ss-next">›</button>
      <button class="lb-btn" id="ss-exit">退出 ✕</button>
    </div>`;
  $('#overlays').appendChild(box);
  const imgs = [$('#sa', box), $('#sb', box)];
  let idx = 0, front = 0, playing = true, timer = null;

  const show = (i) => {
    idx = (i + S.photos.length) % S.photos.length;
    const p = S.photos[idx];
    const back = imgs[1 - front];
    const swap = () => {
      back.classList.add('show');
      imgs[front].classList.remove('show');
      front = 1 - front;
    };
    back.onload = swap;
    back.onerror = swap;
    back.src = `/img/${p.id}`;
    $('#ss-cap', box).textContent = `${p.child ? p.child + ' · ' : ''}${p.takenDate} · ${p.filename}`;
    const next = S.photos[(idx + 1) % S.photos.length];
    if (next) { const pre = new Image(); pre.src = `/img/${next.id}`; } // 预加载下一张原图
    animateBar();
  };
  const animateBar = () => {
    const bar = $('#ss-bar', box);
    bar.style.transition = 'none';
    bar.style.width = '0';
    if (!playing) return;
    requestAnimationFrame(() => {
      bar.style.transition = `width ${S.interval}s linear`;
      bar.style.width = '100%';
    });
  };
  const restart = () => {
    clearInterval(timer);
    if (playing) timer = setInterval(() => show(idx + 1), S.interval * 1000);
    animateBar();
  };
  const exit = () => {
    clearInterval(timer);
    document.removeEventListener('keydown', onKey);
    box.remove();
    if (S.mode === 'slideshow') {
      S.mode = 'grid';
      localStorage.setItem('phub.mode', 'grid');
      renderBrowse();
    }
  };
  const togglePlay = () => {
    playing = !playing;
    $('#ss-play', box).textContent = playing ? '暂停' : '播放';
    restart();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') exit();
    else if (e.key === 'ArrowLeft') { show(idx - 1); restart(); }
    else if (e.key === 'ArrowRight') { show(idx + 1); restart(); }
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  };
  $('#ss-prev', box).onclick = () => { show(idx - 1); restart(); };
  $('#ss-next', box).onclick = () => { show(idx + 1); restart(); };
  $('#ss-play', box).onclick = togglePlay;
  $('#ss-exit', box).onclick = exit;
  $('#ss-int', box).onchange = (e) => {
    S.interval = Math.min(60, Math.max(1, +e.target.value || 5));
    localStorage.setItem('phub.interval', String(S.interval));
    restart();
  };
  let touchX = null;
  box.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 50) { show(idx + (dx < 0 ? 1 : -1)); restart(); }
    touchX = null;
  }, { passive: true });
  document.addEventListener('keydown', onKey);
  S.disposers.push(() => { clearInterval(timer); document.removeEventListener('keydown', onKey); box.remove(); });
  show(0);
  restart();
}

/* ---------------- 灯箱 ---------------- */
function openLightbox(id) {
  const list = S.photos;
  let idx = list.findIndex((p) => p.id === id);
  if (idx < 0) idx = 0;
  const box = document.createElement('div');
  box.className = 'lightbox';
  $('#overlays').appendChild(box);
  const isAdmin = S.me.role === 'admin';

  const render = () => {
    const p = list[idx];
    box.innerHTML = `
    <div class="lb-top">
      <span class="name">${esc(p.filename)}</span>
      <a class="lb-btn" href="/img/${p.id}?download=1" download>下载原图</a>
      ${isAdmin ? '<button class="lb-btn" id="lb-edit">编辑</button><button class="lb-btn warn" id="lb-del">删除</button>' : ''}
      <button class="lb-btn" id="lb-close">关闭 ✕</button>
    </div>
    <div class="lb-stage">
      <button class="lb-arrow prev" id="lb-prev">‹</button>
      <img src="/img/${p.id}" alt="${esc(p.filename)}">
      <button class="lb-arrow next" id="lb-next">›</button>
    </div>
    <div class="lb-meta">${p.child ? esc(p.child) + ' · ' : ''}${esc(p.takenDate)} · ${fmtSize(p.size)} · ${idx + 1} / ${list.length} · 上传者 ${esc(p.uploadedBy)}</div>`;
    $('#lb-close', box).onclick = close;
    $('#lb-prev', box).onclick = () => { idx = (idx - 1 + list.length) % list.length; render(); };
    $('#lb-next', box).onclick = () => { idx = (idx + 1) % list.length; render(); };
    if (isAdmin) {
      $('#lb-edit', box).onclick = () => editPhotoDialog(list[idx], render);
      $('#lb-del', box).onclick = async () => {
        const p2 = list[idx];
        if (!(await confirmDialog(`将「${p2.filename}」移入回收站？可随时还原。`, { title: '删除照片', okText: '移入回收站' }))) return;
        try {
          await api('/api/photos', { method: 'DELETE', body: JSON.stringify({ ids: [p2.id] }) });
          list.splice(idx, 1);
          S.total--;
          toast('已移入回收站', 'ok');
          if (!list.length) { close(); loadPhotos(true); return; }
          idx = Math.min(idx, list.length - 1);
          render();
        } catch (e) { toast(e.message, 'error'); }
      };
    }
  };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    box.remove();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') $('#lb-prev', box)?.click();
    else if (e.key === 'ArrowRight') $('#lb-next', box)?.click();
  };
  let touchX = null;
  box.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 50) (dx < 0 ? $('#lb-next', box) : $('#lb-prev', box))?.click();
    touchX = null;
  }, { passive: true });
  document.addEventListener('keydown', onKey);
  render();
}

async function editPhotoDialog(p, onSaved) {
  const { el, close } = openModal(`
    <h3>编辑照片信息</h3>
    <div class="msg">${esc(p.filename)}</div>
    <div class="form-row"><label>孩子</label><select class="field" id="ed-child">${childOptions(p.child || '')}</select></div>
    <div class="form-row"><label>拍摄日期</label><input class="field" type="date" id="ed-date" value="${esc(p.takenDate)}"></div>
    <p class="small muted">修改日期或孩子名会同步重命名文件；跨月份会自动迁移存储目录。</p>
    <div class="actions">
      <button class="btn" data-act="no">取消</button>
      <button class="btn primary" data-act="ok">保存</button>
    </div>`);
  el.querySelector('[data-act="no"]').onclick = close;
  el.querySelector('[data-act="ok"]').onclick = async () => {
    try {
      const res = await api(`/api/photos/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ child: $('#ed-child', el).value, takenDate: $('#ed-date', el).value }),
      });
      Object.assign(p, { filename: res.filename, child: res.child, takenDate: res.takenDate, ym: res.ym });
      close();
      toast('已保存', 'ok');
      refreshMeta().catch(() => {});
      if (onSaved) onSaved();
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* ---------------- 管理页 ---------------- */
function renderManage() {
  const isAdmin = S.me.role === 'admin';
  const tabs = [
    { id: 'capture', name: '📷 拍照上传' },
    { id: 'upload', name: '🗂 文件上传' },
    ...(isAdmin ? [
      { id: 'users', name: '👥 用户管理' },
      { id: 'children', name: '🧒 孩子名单' },
      { id: 'trash', name: '🗑 回收站' },
    ] : []),
  ];
  if (!tabs.some((t) => t.id === S.manageTab)) S.manageTab = 'capture';
  $('#page').innerHTML = `
  <div class="tabs" id="mtabs">
    ${tabs.map((t) => `<button data-tab="${t.id}" class="${S.manageTab === t.id ? 'active' : ''}">${t.name}</button>`).join('')}
  </div>
  <div id="mpane"></div>`;
  $$('#mtabs button').forEach((b) => {
    b.onclick = () => {
      dispose();
      S.manageTab = b.dataset.tab;
      $$('#mtabs button').forEach((x) => x.classList.toggle('active', x === b));
      renderManagePane();
    };
  });
  renderManagePane();
}

function renderManagePane() {
  const pane = $('#mpane');
  switch (S.manageTab) {
    case 'capture': renderCapture(pane); break;
    case 'upload': renderUpload(pane); break;
    case 'users': renderUsers(pane); break;
    case 'children': renderChildren(pane); break;
    case 'trash': renderTrash(pane); break;
  }
}

/* --- 拍照直传 --- */
function renderCapture(pane) {
  const lastChild = localStorage.getItem('phub.lastChild') || '';
  pane.innerHTML = `
  <div class="panel" style="max-width:560px;margin:0 auto">
    <div class="form-row"><label>孩子</label><select class="field" id="cap-child">${childOptions(lastChild)}</select></div>
    <div class="form-row"><label>相片名</label><input class="field" id="cap-name" placeholder="留空自动生成随机名，如 abdbsf"></div>
    <div class="form-row"><label>日期</label><input class="field" type="date" id="cap-date" value="${todayStr()}"></div>
    <button class="shutter" id="cap-shoot">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.6"/></svg>
      拍照
    </button>
    <input type="file" id="cap-input" accept="image/*" capture="environment" hidden>
    <div class="cap-preview" id="cap-preview"></div>
    <p class="small muted" style="text-align:center">手机上点击「拍照」直接调起相机；电脑上会打开文件选择。原图上传，不压缩。</p>
  </div>`;
  const input = $('#cap-input');
  $('#cap-shoot').onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    if (!file) return;
    showCapPreview(file);
  };

  function currentMeta() {
    const child = $('#cap-child').value;
    const date = $('#cap-date').value || todayStr();
    const base = sanitizeName($('#cap-name').value) || randomTag();
    return { child, date, base };
  }
  function showCapPreview(file) {
    const { child, date, base } = currentMeta();
    const filename = buildFilename(date, child, base, extOf(file.name));
    const url = URL.createObjectURL(file);
    S.disposers.push(() => URL.revokeObjectURL(url));
    $('#cap-preview').innerHTML = `
      <img src="${url}" alt="">
      <div class="fname">${esc(filename)} · ${fmtSize(file.size)}</div>
      <button class="btn primary" id="cap-up">上传这张</button>
      <button class="btn" id="cap-retake">重拍</button>`;
    $('#cap-retake').onclick = () => { $('#cap-preview').innerHTML = ''; input.value = ''; input.click(); };
    $('#cap-up').onclick = async (e) => {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = '上传中…';
      try {
        const meta = currentMeta();
        const fname = buildFilename(meta.date, meta.child, meta.base, extOf(file.name));
        const fd = new FormData();
        fd.append('file', file, fname);
        const thumb = await makeThumb(file);
        if (thumb) fd.append('thumb', thumb, 'thumb.webp');
        fd.append('takenDate', meta.date);
        fd.append('child', meta.child);
        fd.append('base', meta.base);
        fd.append('filename', fname);
        await api('/api/photos/upload', { method: 'POST', body: fd });
        localStorage.setItem('phub.lastChild', meta.child);
        toast(`已上传：${fname}`, 'ok');
        $('#cap-preview').innerHTML = '';
        input.value = '';
        $('#cap-name').value = '';
        refreshMeta().catch(() => {});
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = '上传这张';
      }
    };
  }
}

/* --- 文件上传（单张/批量 + 日期识别 + 批量补日期） --- */
const UP = { rows: [], seq: 0 };

function renderUpload(pane) {
  pane.innerHTML = `
  <div class="dropzone" id="dz">
    把图片拖到这里，或 <button class="btn sm" id="pick">选择图片（可多选）</button>
    <div class="small" style="margin-top:6px">自动从文件名识别日期；识别不出的可批量补日期。支持 jpg / png / webp / heic 等，单张 ≤ 40MB。</div>
    <input type="file" id="up-input" accept="image/*" multiple hidden>
  </div>
  <div class="up-controls">
    <label class="muted small">孩子</label>
    <select class="field" id="up-child">${childOptions(localStorage.getItem('phub.lastChild') || '')}</select>
    <label class="muted small">批量日期</label>
    <input class="field" type="date" id="up-batch-date" value="${todayStr()}">
    <button class="btn sm" id="apply-missing">应用到未识别</button>
    <button class="btn sm" id="apply-all">应用到全部</button>
  </div>
  <div id="up-list"></div>
  <div class="up-footer">
    <button class="btn primary" id="up-all-btn">全部上传</button>
    <button class="btn" id="up-clear">清空列表</button>
    <span class="muted small" id="up-summary"></span>
  </div>`;

  const input = $('#up-input');
  const dz = $('#dz');
  $('#pick').onclick = () => input.click();
  input.onchange = () => { addFiles([...input.files]); input.value = ''; };
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('over');
    addFiles([...e.dataTransfer.files].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(f.name)));
  });
  $('#up-child').onchange = renderUpList;
  $('#apply-missing').onclick = () => applyBatchDate(true);
  $('#apply-all').onclick = () => applyBatchDate(false);
  $('#up-all-btn').onclick = uploadAll;
  $('#up-clear').onclick = () => {
    for (const r of UP.rows) URL.revokeObjectURL(r.url);
    UP.rows = [];
    renderUpList();
  };
  renderUpList();
}

function addFiles(files) {
  let rejected = 0;
  for (const f of files) {
    if (f.size > 40 * 1024 * 1024 || f.size === 0) { rejected++; continue; }
    UP.rows.push({
      key: ++UP.seq, file: f, url: URL.createObjectURL(f),
      date: parseDateFromFilename(f.name) || '',
      status: 'pending', progress: 0, error: '',
    });
  }
  if (rejected) toast(`${rejected} 个文件被跳过（空文件或超过 40MB）`, 'error');
  renderUpList();
}

function rowFilename(r) {
  const child = $('#up-child') ? $('#up-child').value : '';
  if (!r.date) return '（待补日期）';
  return buildFilename(r.date, child, sanitizeName(stripExt(r.file.name)), extOf(r.file.name));
}

function renderUpList() {
  const list = $('#up-list');
  if (!list) return;
  list.innerHTML = UP.rows.map((r) => `
  <div class="up-row" data-key="${r.key}">
    <img class="thumb" src="${r.url}" alt="">
    <div class="info">
      <div class="orig">原名：${esc(r.file.name)} · ${fmtSize(r.file.size)}${r.date ? '' : ' · <b style="color:var(--danger)">未识别日期</b>'}</div>
      <div class="final">${esc(rowFilename(r))}</div>
      <div class="bar"><i style="width:${r.progress}%"></i></div>
    </div>
    <input class="field ${r.date ? '' : 'invalid'}" type="date" value="${r.date}" data-role="date" ${r.status === 'done' || r.status === 'uploading' ? 'disabled' : ''}>
    <span class="status ${r.status}">${{ pending: '待上传', uploading: r.progress + '%', done: '✓ 完成', error: '失败' }[r.status]}</span>
    <button class="rm" data-role="rm" title="移除" ${r.status === 'uploading' ? 'disabled' : ''}>✕</button>
  </div>`).join('');
  $$('.up-row', list).forEach((rowEl) => {
    const key = +rowEl.dataset.key;
    const r = UP.rows.find((x) => x.key === key);
    rowEl.querySelector('[data-role="date"]').onchange = (e) => {
      r.date = e.target.value;
      renderUpList();
    };
    rowEl.querySelector('[data-role="rm"]').onclick = () => {
      URL.revokeObjectURL(r.url);
      UP.rows = UP.rows.filter((x) => x.key !== key);
      renderUpList();
    };
  });
  const missing = UP.rows.filter((r) => !r.date && r.status !== 'done').length;
  const pending = UP.rows.filter((r) => r.status === 'pending' || r.status === 'error').length;
  $('#up-summary').textContent = UP.rows.length
    ? `共 ${UP.rows.length} 张 · 待上传 ${pending} 张${missing ? ` · ${missing} 张缺日期` : ''}`
    : '';
}

function applyBatchDate(onlyMissing) {
  const date = $('#up-batch-date').value;
  if (!date) { toast('请先选择批量日期', 'error'); return; }
  let n = 0;
  for (const r of UP.rows) {
    if (r.status === 'done' || r.status === 'uploading') continue;
    if (onlyMissing && r.date) continue;
    r.date = date;
    n++;
  }
  toast(n ? `已为 ${n} 张设置日期 ${date}` : '没有需要设置的照片', n ? 'ok' : '');
  renderUpList();
}

function xhrUpload(fd, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/photos/upload');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => {
      let data = null;
      try { data = JSON.parse(x.responseText); } catch { /* ignore */ }
      if (x.status >= 200 && x.status < 300) resolve(data);
      else if (x.status === 401) { S.me = null; renderLogin(); reject(new Error('登录已过期')); }
      else reject(new Error(data?.error || `上传失败（${x.status}）`));
    };
    x.onerror = () => reject(new Error('网络错误'));
    x.send(fd);
  });
}

async function uploadAll() {
  const rows = UP.rows.filter((r) => r.status === 'pending' || r.status === 'error');
  if (!rows.length) { toast('没有待上传的照片'); return; }
  const missing = rows.filter((r) => !r.date);
  if (missing.length) {
    toast(`还有 ${missing.length} 张未设置日期，请先补日期（可用「批量日期」）`, 'error');
    renderUpList();
    return;
  }
  const child = $('#up-child').value;
  const btn = $('#up-all-btn');
  btn.disabled = true;
  let done = 0, failed = 0;

  const worker = async (queue) => {
    for (const r of queue) {
      r.status = 'uploading';
      r.progress = 0;
      renderUpList();
      try {
        const base = sanitizeName(stripExt(r.file.name));
        const fname = buildFilename(r.date, child, base, extOf(r.file.name));
        const fd = new FormData();
        fd.append('file', r.file, fname);
        const thumb = await makeThumb(r.file);
        if (thumb) fd.append('thumb', thumb, 'thumb.webp');
        fd.append('takenDate', r.date);
        fd.append('child', child);
        fd.append('base', base);
        fd.append('filename', fname);
        await xhrUpload(fd, (p) => {
          r.progress = p;
          const rowEl = $(`.up-row[data-key="${r.key}"]`);
          if (rowEl) {
            rowEl.querySelector('.bar i').style.width = p + '%';
            rowEl.querySelector('.status').textContent = p + '%';
          }
        });
        r.status = 'done';
        r.progress = 100;
        done++;
      } catch (e) {
        r.status = 'error';
        r.error = e.message;
        failed++;
        toast(`${r.file.name}：${e.message}`, 'error');
      }
      renderUpList();
    }
  };
  // 并发 2，避免移动网络下大文件互相挤占
  const q1 = rows.filter((_, i) => i % 2 === 0);
  const q2 = rows.filter((_, i) => i % 2 === 1);
  await Promise.all([worker(q1), worker(q2)]);
  btn.disabled = false;
  localStorage.setItem('phub.lastChild', child);
  toast(`上传完成：成功 ${done} 张${failed ? `，失败 ${failed} 张（可重试）` : ''}`, failed ? 'error' : 'ok');
  refreshMeta().catch(() => {});
}

/* --- 用户管理（管理员） --- */
async function renderUsers(pane) {
  pane.innerHTML = '<div class="loading-line">加载中…</div>';
  let users;
  try { users = (await api('/api/users')).users; }
  catch (e) { pane.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  pane.innerHTML = `
  <div class="panel" style="max-width:760px">
    <h3 style="margin-top:0">新建用户</h3>
    <div class="form-row">
      <input class="field" id="nu-name" placeholder="用户名（2-32 位）">
      <input class="field" id="nu-pass" type="password" placeholder="初始密码（8-128 位）" autocomplete="new-password">
      <button class="btn primary" id="nu-btn">创建</button>
    </div>
    <p class="small muted">普通用户可浏览与上传，不能删除照片；密码以 PBKDF2 加盐哈希存储，无法被还原。</p>
    <table class="table">
      <thead><tr><th>用户名</th><th>创建时间</th><th class="ops">操作</th></tr></thead>
      <tbody>
        ${users.map((u) => `<tr data-id="${u.id}">
          <td>${esc(u.username)}</td><td class="muted">${esc(u.created_at)} UTC</td>
          <td class="ops">
            <button class="btn sm" data-act="pw">重置密码</button>
            <button class="btn sm danger" data-act="del">注销</button>
          </td>
        </tr>`).join('') || '<tr><td colspan="3" class="muted">还没有普通用户</td></tr>'}
      </tbody>
    </table>
  </div>`;
  $('#nu-btn').onclick = async () => {
    try {
      await api('/api/users', { method: 'POST', body: JSON.stringify({ username: $('#nu-name').value.trim(), password: $('#nu-pass').value }) });
      toast('用户已创建', 'ok');
      renderUsers(pane);
    } catch (e) { toast(e.message, 'error'); }
  };
  $$('tbody tr[data-id]', pane).forEach((tr) => {
    const id = +tr.dataset.id;
    const name = tr.querySelector('td').textContent;
    tr.querySelector('[data-act="pw"]').onclick = async () => {
      const pw = await promptDialog(`重置「${name}」的密码`, '新密码（8-128 位），重置后该用户所有设备需重新登录', { type: 'password' });
      if (pw === null) return;
      try {
        await api(`/api/users/${id}/password`, { method: 'POST', body: JSON.stringify({ password: pw }) });
        toast('密码已重置', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    };
    tr.querySelector('[data-act="del"]').onclick = async () => {
      if (!(await confirmDialog(`确定注销用户「${name}」？该用户立即无法登录，其上传的照片会保留。`, { title: '注销用户', danger: true, okText: '注销' }))) return;
      try {
        await api(`/api/users/${id}`, { method: 'DELETE' });
        toast('用户已注销', 'ok');
        renderUsers(pane);
      } catch (e) { toast(e.message, 'error'); }
    };
  });
}

/* --- 孩子名单（管理员） --- */
function renderChildren(pane) {
  let names = [...S.children];
  const draw = () => {
    pane.innerHTML = `
    <div class="panel" style="max-width:560px">
      <h3 style="margin-top:0">孩子名单</h3>
      <p class="small muted">拍照 / 上传时可从名单中选择孩子，名字会写进文件名。修改名单不影响已上传照片的标记。</p>
      <div class="chips" id="chips">
        ${names.map((n, i) => `<span class="chip">${esc(n)}<button data-i="${i}" title="移除">✕</button></span>`).join('') || '<span class="muted small">名单为空，先添加一个名字吧</span>'}
      </div>
      <div class="form-row">
        <input class="field" id="ch-input" placeholder="输入名字，如：燕" maxlength="20">
        <button class="btn" id="ch-add">添加</button>
      </div>
      <button class="btn primary" id="ch-save">保存名单</button>
    </div>`;
    $$('#chips button', pane).forEach((b) => {
      b.onclick = () => { names.splice(+b.dataset.i, 1); draw(); };
    });
    const add = () => {
      const v = sanitizeName($('#ch-input', pane).value);
      if (!v) { toast('名字不能为空或含非法字符', 'error'); return; }
      if (names.includes(v)) { toast('名字已在名单中'); return; }
      names.push(v);
      draw();
    };
    $('#ch-add', pane).onclick = add;
    $('#ch-input', pane).addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    $('#ch-save', pane).onclick = async () => {
      try {
        await api('/api/children', { method: 'PUT', body: JSON.stringify({ names }) });
        S.children = names;
        toast('名单已保存', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    };
  };
  draw();
}

/* --- 回收站（管理员） --- */
const TRASH = { page: 1, pageSize: 60, total: 0, items: [], selected: new Set() };

async function renderTrash(pane) {
  pane.innerHTML = '<div class="loading-line">加载中…</div>';
  try {
    const data = await api(`/api/trash?page=${TRASH.page}&pageSize=${TRASH.pageSize}`);
    TRASH.items = data.items;
    TRASH.total = data.total;
  } catch (e) { pane.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  TRASH.selected = new Set([...TRASH.selected].filter((id) => TRASH.items.some((x) => x.id === id)));

  const pages = Math.max(1, Math.ceil(TRASH.total / TRASH.pageSize));
  pane.innerHTML = `
  <div class="trash-toolbar">
    <button class="btn sm" id="tr-all">${TRASH.items.length && TRASH.selected.size === TRASH.items.length ? '取消全选' : '全选本页'}</button>
    <span class="muted small">已选 ${TRASH.selected.size} 张 · 回收站共 ${TRASH.total} 张</span>
    <span style="flex:1"></span>
    <button class="btn sm" id="tr-restore" ${TRASH.selected.size ? '' : 'disabled'}>还原</button>
    <button class="btn sm danger" id="tr-purge" ${TRASH.selected.size ? '' : 'disabled'}>彻底删除</button>
  </div>
  ${TRASH.items.length ? `<div class="grid trash-grid" id="tr-grid">
    ${TRASH.items.map((p) => `<figure class="ph ${TRASH.selected.has(p.id) ? 'selected' : ''}" data-id="${p.id}">
      <span class="check">${TRASH.selected.has(p.id) ? '✓' : ''}</span>
      <img loading="lazy" src="/img/${p.id}${p.hasThumb ? '?t=1' : ''}" alt="">
      <figcaption style="opacity:1">${esc(p.filename)}</figcaption>
    </figure>`).join('')}
  </div>
  <div class="pager">
    <button class="btn sm" id="tr-prev" ${TRASH.page <= 1 ? 'disabled' : ''}>上一页</button>
    第 ${TRASH.page} / ${pages} 页
    <button class="btn sm" id="tr-next" ${TRASH.page >= pages ? 'disabled' : ''}>下一页</button>
  </div>` : '<div class="empty"><div class="big">🗑</div>回收站是空的<br><span class="small">删除的照片会先来这里，可随时还原</span></div>'}`;

  const refreshToolbar = () => {
    $('#tr-restore').disabled = !TRASH.selected.size;
    $('#tr-purge').disabled = !TRASH.selected.size;
    $$('#tr-grid .ph').forEach((f) => {
      const on = TRASH.selected.has(+f.dataset.id);
      f.classList.toggle('selected', on);
      f.querySelector('.check').textContent = on ? '✓' : '';
    });
    const info = $('.trash-toolbar .muted');
    if (info) info.textContent = `已选 ${TRASH.selected.size} 张 · 回收站共 ${TRASH.total} 张`;
  };
  const grid = $('#tr-grid');
  if (grid) grid.addEventListener('click', (e) => {
    const f = e.target.closest('.ph');
    if (!f) return;
    const id = +f.dataset.id;
    if (TRASH.selected.has(id)) TRASH.selected.delete(id);
    else TRASH.selected.add(id);
    refreshToolbar();
  });
  $('#tr-all').onclick = () => {
    if (TRASH.selected.size === TRASH.items.length) TRASH.selected.clear();
    else TRASH.items.forEach((x) => TRASH.selected.add(x.id));
    renderTrash(pane);
  };
  const prev = $('#tr-prev'), next = $('#tr-next');
  if (prev) prev.onclick = () => { TRASH.page--; renderTrash(pane); };
  if (next) next.onclick = () => { TRASH.page++; renderTrash(pane); };

  $('#tr-restore').onclick = async () => {
    const ids = [...TRASH.selected];
    try {
      await api('/api/trash/restore', { method: 'POST', body: JSON.stringify({ ids }) });
      toast(`已还原 ${ids.length} 张`, 'ok');
      TRASH.selected.clear();
      refreshMeta().catch(() => {});
      renderTrash(pane);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#tr-purge').onclick = async () => {
    const ids = [...TRASH.selected];
    if (!(await confirmDialog(`将彻底删除 ${ids.length} 张照片（含 S3 原图与缩略图），此操作不可恢复！`, { title: '彻底删除', danger: true, okText: '永久删除' }))) return;
    try {
      const res = await api('/api/trash/purge', { method: 'POST', body: JSON.stringify({ ids }) });
      TRASH.selected.clear();
      if (res.failed?.length) toast(`已删除 ${res.purged} 张，${res.failed.length} 张失败（可重试）`, 'error');
      else toast(`已彻底删除 ${res.purged} 张`, 'ok');
      renderTrash(pane);
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* ---------------- 启动 ---------------- */
(async function boot() {
  try {
    const me = await api('/api/auth/me');
    if (me.authenticated) {
      S.me = me;
      await initApp();
    } else {
      renderLogin();
    }
  } catch {
    renderLogin();
  }
})();