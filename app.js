'use strict';

/* ============================================================
   MidKCoin — giao diện (dữ liệu từ store.js, đồng bộ Google Sheet)
   ============================================================ */

const S = {
  unlocked: false,
  pin: '',
  route: 'home',          // home | txns | budget | more | wallets | recurring | debts | goals | categories | settings
  month: TODAY.slice(0, 7),
  filter: 'all',
  q: '',
  debtTab: 'lend',
  auth: { mode: 'pin', err: '', busy: false, msg: '' }, // pin | login | setup | noconfig | message
  hiddenAt: 0,
  sheet: null,
  form: null,
};

const SUBS = {
  wallets: 'Ví & tài khoản', recurring: 'Khoản định kỳ', debts: 'Vay & nợ',
  goals: 'Mục tiêu tiết kiệm', categories: 'Danh mục', settings: 'Cài đặt',
};
const TITLES = { home: 'Tổng quan', txns: 'Giao dịch', budget: 'Ngân sách', more: 'Thêm', ...SUBS };

// ---------- Helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('vi-VN');
const vnd = (n) => nf.format(Math.round(n)) + ' ₫';
function money(n, cur = 'VND') {
  if (cur === 'USD') return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return vnd(n);
}
function short(n) {
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e9) return s + (a / 1e9).toFixed(1).replace('.0', '').replace('.', ',') + ' tỷ';
  if (a >= 1e6) return s + String(Number((a / 1e6).toFixed(a >= 1e7 ? 1 : 2))).replace('.', ',') + 'tr';
  if (a >= 1e3) return s + Math.round(a / 1e3) + 'k';
  return s + a;
}
const walletOf = (id) => WALLETS.find((w) => w.id === id);
const toVND = (amount, walletId) => amount * RATES[walletOf(walletId)?.currency || 'VND'];
function cat(id) {
  for (const p of CATEGORIES) {
    if (p.id === id) return { parent: p, child: null, name: p.name, icon: p.icon };
    const c = p.children.find((x) => x.id === id);
    if (c) return { parent: p, child: c, name: c.name, icon: c.icon || p.icon };
  }
  return { parent: null, child: null, name: 'Chưa phân loại', icon: '❔' };
}
const parentId = (id) => cat(id).parent?.id;
const pd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return iso(d); };
const daysBetween = (a, b) => Math.round((pd(b) - pd(a)) / 864e5);
const DOW = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
function dayLabel(s) {
  if (s === TODAY) return 'Hôm nay';
  if (s === addDays(TODAY, -1)) return 'Hôm qua';
  const d = pd(s);
  return `${DOW[d.getDay()]}, ${d.getDate()}/${d.getMonth() + 1}`;
}
const dm = (s) => { const d = pd(s); return `${d.getDate()}/${d.getMonth() + 1}`; };
const monthLabel = (m) => { const [y, mo] = m.split('-'); return `Tháng ${Number(mo)}/${y}`; };
function shiftMonth(m, n) { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return iso(d).slice(0, 7); }
const daysInMonth = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo, 0).getDate(); };

// ---------- Calculations ----------
function balance(wid) {
  const w = walletOf(wid);
  let b = w.initial;
  for (const t of TX) {
    if (t.type === 'income' && t.wallet === wid) b += t.amount;
    if (t.type === 'expense' && t.wallet === wid) b -= t.amount;
    if (t.type === 'expense' && t.to === wid) b += toVND(t.amount, t.wallet) / RATES[w.currency]; // chi từ ví mình vào ví giữ hộ
    if (t.type === 'debt' && t.wallet === wid) b += (t.goalDir === 'in' ? 1 : -1) * t.amount; // vay/cho vay: chỉ đổi số dư, không tính Thu/Chi
    if (t.type === 'transfer') {
      if (t.wallet === wid) b -= t.amount;
      if (t.to === wid) b += toVND(t.amount, t.wallet) / RATES[w.currency];
    }
  }
  return b;
}
const isSaving = (wid) => walletOf(wid)?.kind === 'saving';
// Ví giữ hộ: tiền của người khác, không tính vào tài sản hay Thu/Chi của mình
// kind 'held' = ví giữ hộ đứng riêng; 'held:<id ví>' = khoản cầm hộ nằm bên trong ví đó
const kindHeld = (k) => k === 'held' || String(k || '').startsWith('held:');
const hostOf = (w) => w && String(w.kind || '').startsWith('held:') ? w.kind.slice(5) : '';
const isHeld = (wid) => kindHeld(walletOf(wid)?.kind);
const hostedIn = (wid) => WALLETS.filter((w) => hostOf(w) === wid);
// Tổng tiền thật trong ví = phần của mình + các khoản cầm hộ nằm trong ví
const physBalance = (wid) => balance(wid) + hostedIn(wid).reduce((s, h) => s + balance(h.id), 0);
const counts = (t) => !isHeld(t.wallet);
const SPEND_WALLETS = () => WALLETS.filter((w) => w.kind !== 'saving' && !kindHeld(w.kind));
const SAVING_WALLETS = () => WALLETS.filter((w) => w.kind === 'saving');
const HELD_WALLETS = () => WALLETS.filter((w) => kindHeld(w.kind));
const netWorth = () => WALLETS.filter((w) => !kindHeld(w.kind)).reduce((s, w) => s + balance(w.id) * RATES[w.currency], 0);
const heldTotal = () => HELD_WALLETS().reduce((s, w) => s + balance(w.id) * RATES[w.currency], 0);
// Ví chi tiêu trước, rồi ví tiết kiệm, ví giữ hộ cuối; mỗi nhóm theo thứ tự người dùng kéo
const ORDERED_WALLETS = () => [...SPEND_WALLETS(), ...SAVING_WALLETS(), ...HELD_WALLETS()];
// Chuyển từ ví của mình sang ví giữ hộ = một khoản chi
const givesHeld = (f) => f.type === 'transfer' && isHeld(f.to) && !isHeld(f.wallet);
const spendable = () => SPEND_WALLETS().reduce((s, w) => s + balance(w.id) * RATES[w.currency], 0);
const savedTotal = () => SAVING_WALLETS().reduce((s, w) => s + balance(w.id), 0);
const goalOf = (id) => GOALS.find((g) => g.id === id);
// Số đã góp = số ban đầu + các lần góp ('in') − các lần rút/tiêu ('out')
function goalSaved(g) {
  return TX.reduce((s, t) => t.goal === g.id ? s + (t.goalDir === 'in' ? 1 : -1) * t.amount : s, g.initial);
}
function unallocated(wid) {
  return balance(wid) - GOALS.filter((g) => g.wallet === wid).reduce((s, g) => s + goalSaved(g), 0);
}
function goalInThisMonth() {
  const m = TODAY.slice(0, 7);
  return TX.filter((t) => t.goal && t.date.startsWith(m) && t.type === 'transfer' && t.wallet !== t.to)
    .reduce((s, t) => s + (t.goalDir === 'in' ? 1 : -1) * t.amount, 0);
}
const inMonth = (m) => TX.filter((t) => t.date.startsWith(m));
function totals(m) {
  let inc = 0, exp = 0;
  for (const t of inMonth(m)) {
    if (!counts(t)) continue;
    if (t.type === 'income') inc += toVND(t.amount, t.wallet);
    if (t.type === 'expense') exp += toVND(t.amount, t.wallet);
  }
  return { inc, exp, net: inc - exp };
}
function spentByParent(m) {
  const r = {};
  for (const t of inMonth(m)) if (t.type === 'expense' && counts(t)) {
    const p = parentId(t.cat);
    r[p] = (r[p] || 0) + toVND(t.amount, t.wallet);
  }
  return r;
}
function budgetState(spent, limit) {
  const pct = limit ? spent / limit : spent > 0 ? 1 : 0;
  return { pct, cls: spent > limit ? 'over' : pct >= 0.8 ? 'warn' : '' };
}
const EXP_PARENTS = () => CATEGORIES.filter((c) => c.type === 'expense');
const budgetOf = (pid) => BUDGETS[pid] || 0;
// Hạn mức của một tháng. Tháng cũ không có bản lưu thì lấy bản gần nhất sau nó (from = nguồn đang mượn).
function limitsOf(m) {
  const now = TODAY.slice(0, 7);
  if (m >= now) return { of: budgetOf, from: '' };
  const key = Object.keys(SETTINGS).filter((k) => /^budget-\d{4}-\d{2}$/.test(k) && k >= snapKey(m)).sort()[0];
  let map = BUDGETS, from = now;
  if (key) try { map = JSON.parse(SETTINGS[key]) || {}; from = key === snapKey(m) ? '' : key.slice(7); } catch { /* bản lưu hỏng: dùng hạn mức hiện tại */ }
  return { of: (pid) => Number(map[pid]) || 0, from };
}
const budgetMonth = () => (S.route === 'budget' && S.bMonth) || TODAY.slice(0, 7);
function overBudgetList(m = TODAY.slice(0, 7)) {
  const spent = spentByParent(m), lim = limitsOf(m);
  return EXP_PARENTS().filter((p) => (spent[p.id] || 0) > lim.of(p.id));
}
function nextDate(day) {
  const [y, m, d] = TODAY.split('-').map(Number);
  return day > d ? iso(new Date(y, m - 1, day)) : iso(new Date(y, m, day));
}

// ---------- Icons ----------
const I = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>',
  left: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  bell: '<svg viewBox="0 0 24 24"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg>',
};

// ---------- Lock screen / đăng nhập ----------
function keypadHtml() {
  const len = LS.get('pinLen', 0);
  const n = Math.max(4, len || S.pin.length);
  const dots = Array.from({ length: n }, (_, i) => `<span class="${i < S.pin.length ? 'on' : ''}"></span>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']
    .map((k) => k === '' ? (!len && S.pin.length >= 4 ? '<button class="ghost ok-key" data-act="pin" data-k="ok">Mở</button>' : '<span></span>')
      : `<button class="${k === '⌫' ? 'ghost' : ''}" data-act="pin" data-k="${k}" aria-label="${k === '⌫' ? 'Xóa' : k}">${k}</button>`).join('');
  return `<div class="pin-dots" id="dots">${dots}</div><div class="keypad">${keys}</div>`;
}
function renderLock() {
  const a = S.auth;
  let body;
  if (a.mode === 'noconfig') {
    body = `<p class="lock-sub">Chưa cấu hình địa chỉ Apps Script (API_URL trong config.js).</p>`;
  } else if (a.mode === 'message') {
    body = `<p class="lock-sub" style="max-width:300px;text-align:center">${a.msg}</p><button class="btn" style="max-width:240px" data-act="auth-retry">Thử lại</button>`;
  } else if (a.mode === 'setup') {
    body = `
      <p class="lock-sub">Cài đặt lần đầu</p>
      <div class="setup-form">
        <label class="field-label">Mã PIN mới (4–6 số)</label>
        <input id="su-pin" class="input" type="password" inputmode="numeric" autocomplete="new-password" maxlength="6">
        <label class="field-label">Nhập lại mã PIN</label>
        <input id="su-pin2" class="input" type="password" inputmode="numeric" autocomplete="new-password" maxlength="6">
        ${a.err ? `<p class="note-box exp">${esc(a.err)}</p>` : ''}
        <button class="btn" data-act="setup-go" ${a.busy ? 'disabled' : ''}>${a.busy ? 'Đang lưu…' : 'Bắt đầu'}</button>
      </div>`;
  } else {
    const sub = a.err ? `<span class="exp">${esc(a.err)}</span>` : a.busy ? 'Đang kiểm tra…' : a.mode === 'login' ? 'Nhập mã PIN để đăng nhập' : 'Nhập mã PIN để mở';
    body = `<p class="lock-sub">${sub}</p>${keypadHtml()}
      ${a.mode === 'pin' ? '<button class="lock-hint link" data-act="forget">Quên PIN? Đăng nhập lại</button>' : ''}`;
  }
  // Logo và tên giữ nguyên, chỉ thay phần dưới để logo không nháy khi bấm PIN.
  const lock = $('#lock');
  if (!$('#lock-body')) lock.innerHTML = `<img class="lock-logo" src="icons/icon-180.png" alt=""><p class="lock-title">MidK<span class="brand-coin">Coin</span></p><div id="lock-body" style="display:contents"></div>`;
  $('#lock-body').innerHTML = body;
}
// Bấm số: chỉ cập nhật chấm PIN (và nút "Mở" nếu cần), không vẽ lại cả bàn phím.
function updatePinUI() {
  const dots = $('#dots'), slot = $('#lock .keypad > :nth-child(10)');
  if (!dots || !slot || S.auth.err || S.auth.busy) return renderLock();
  const len = LS.get('pinLen', 0);
  const n = Math.max(4, len || S.pin.length);
  dots.classList.remove('shake');
  dots.innerHTML = Array.from({ length: n }, (_, i) => `<span class="${i < S.pin.length ? 'on' : ''}"></span>`).join('');
  const wantOk = !len && S.pin.length >= 4;
  if (wantOk !== slot.classList.contains('ok-key')) renderLock();
}
async function pressPin(k) {
  if (S.auth.busy) return;
  const len = LS.get('pinLen', 0);
  if (k === '⌫') S.pin = S.pin.slice(0, -1);
  else if (k !== 'ok' && S.pin.length < 6) S.pin += k;
  if (S.auth.err) { S.auth.err = ''; renderLock(); } else updatePinUI();
  if (!(k === 'ok' || (len && S.pin.length === len))) return;
  const pin = S.pin;
  if (S.auth.mode === 'pin') {
    if (await checkLocalPin(pin)) return unlock();
    S.auth.fails = (S.auth.fails || 0) + 1;
    if (S.auth.fails >= 5) { AUTH.token = ''; LS.del('pinCheck'); S.auth = { mode: 'login', err: 'Sai 5 lần, hãy đăng nhập lại' }; S.pin = ''; return renderLock(); }
    return wrongPin(`Sai mã PIN (còn ${5 - S.auth.fails} lần)`);
  }
  // login online
  S.auth.busy = true; renderLock();
  try {
    const r = await api('login', { pin });
    S.auth.busy = false;
    if (!r.ok) { if (r.needSetup) return startAuth(); return wrongPin(r.error); }
    AUTH.token = r.token;
    await rememberPin(pin);
    unlock(true);
  } catch (e) {
    S.auth.busy = false;
    wrongPin(navigator.onLine ? 'Không kết nối được máy chủ' : 'Cần có mạng để đăng nhập lần đầu');
  }
}
function wrongPin(msg) {
  S.auth.err = msg; S.pin = '';
  renderLock();
  $('#dots')?.classList.add('shake');
}
async function setupGo() {
  const pin = $('#su-pin').value.trim(), pin2 = $('#su-pin2').value.trim();
  if (!/^\d{4,6}$/.test(pin)) { S.auth.err = 'PIN phải gồm 4–6 chữ số'; return renderLock(); }
  if (pin !== pin2) { S.auth.err = 'Hai lần nhập PIN không khớp'; return renderLock(); }
  S.auth.busy = true; S.auth.err = ''; renderLock();
  try {
    const r = await api('setup', { pin });
    if (!r.ok) throw new Error(r.error);
    AUTH.token = r.token;
    await rememberPin(pin);
    unlock(true);
  } catch (e) {
    S.auth.busy = false; S.auth.err = e.message; renderLock();
  }
}
async function startAuth() {
  S.unlocked = false; S.pin = '';
  $('#lock').hidden = false; $('#shell').hidden = true;
  if (!API_URL) { S.auth = { mode: 'noconfig' }; return renderLock(); }
  if (AUTH.token && LS.get('pinCheck', '')) { S.auth = { mode: 'pin', err: '' }; return renderLock(); }
  S.auth = { mode: 'login', err: '', busy: true }; renderLock();
  try {
    const st = await api('status');
    if (!st.configured) S.auth = st.setupOpen ? { mode: 'setup', err: '' } : { mode: 'message', msg: 'Máy chủ chưa sẵn sàng. Hãy chạy hàm <b>setup</b> trong Apps Script một lần, rồi bấm Thử lại.' };
    else { S.auth = { mode: 'login', err: '' }; if (st.pinLen) LS.set('pinLen', st.pinLen); }
  } catch (e) {
    S.auth = { mode: 'message', msg: navigator.onLine ? 'Không kết nối được máy chủ Apps Script.' : 'Cần có mạng để đăng nhập lần đầu.' };
  }
  renderLock();
}
function unlock(fresh) {
  S.unlocked = true; S.pin = ''; S.auth = { mode: 'pin', err: '' };
  $('#lock').hidden = true; $('#shell').hidden = false;
  TODAY = localISO();
  render();
  if (S.wantNotices) { S.wantNotices = false; openNotices(); }
  pull().then((ok) => { if (ok && fresh) toast('Đã tải dữ liệu từ Google Sheet'); });
}
function lockNow() {
  closeSheet();
  S.unlocked = false; S.route = 'home';
  startAuth();
}
onSyncChange = (pulled) => { if (!S.unlocked) return; if (pulled && !S.sheet) render(); else renderTop(); };
onAuthExpired = () => { AUTH.token = ''; LS.del('pinCheck'); toast('Phiên đăng nhập hết hạn, hãy đăng nhập lại'); lockNow(); };

// ---------- Header ----------
function renderTop() {
  const isSub = !!SUBS[S.route];
  const p = pendingCount();
  let pill;
  if (SYNC.state === 'syncing') pill = `<button class="sync-pill syncing pending"><i></i>Đang đồng bộ…</button>`;
  else if (!navigator.onLine) pill = `<button class="sync-pill offline" data-act="sync"><i></i>Ngoại tuyến${p ? ` · ${p} chờ` : ''}</button>`;
  else if (SYNC.state === 'error') pill = `<button class="sync-pill error" data-act="sync"><i></i>Lỗi đồng bộ${p ? ` · ${p} chờ` : ''}</button>`;
  else if (p) pill = `<button class="sync-pill pending" data-act="sync"><i></i>${p} chờ đồng bộ</button>`;
  else pill = `<button class="sync-pill" data-act="sync" aria-label="Đã đồng bộ"><i></i>${isSub ? '' : 'Đã đồng bộ'}</button>`;
  const unread = unreadNotices().length;
  $('#top').innerHTML = `
    ${isSub ? `<button class="icon-btn" data-act="back" aria-label="Quay lại">${I.back}</button>` : ''}
    <h1>${TITLES[S.route]}</h1>
    ${pill}
    <button class="icon-btn bell" data-act="notices" aria-label="Thông báo${unread ? `, ${unread} tin mới` : ''}">${I.bell}${unread ? `<span class="badge">${unread > 9 ? '9+' : unread}</span>` : ''}</button>`;
  document.querySelectorAll('.tab').forEach((t) => {
    const r = t.dataset.r;
    t.classList.toggle('active', r === S.route || (isSub && r === (S.backTo || 'more')));
  });
  const over = overBudgetList().length, badge = $('#budget-badge');
  badge.hidden = !over;
  badge.textContent = over;
  badge.parentElement.setAttribute('aria-label', over ? `Ngân sách, ${over} danh mục vượt` : 'Ngân sách');
  const short_ = balanceInfo().net < 0, hb = $('#home-badge');
  if (hb) { hb.hidden = !short_; hb.textContent = '!'; }
  setIconBadge(over + (short_ ? 1 : 0));
}

// ---------- Chuông thông báo ----------
// Danh sách được tính lại từ dữ liệu mỗi lần xem (không lưu thêm gì lên Sheet): trả nợ xong thì tin tự mất.
// Mỗi tin có id cố định theo mốc, máy này chỉ nhớ các id đã đọc.
// Nội dung gửi ra ngoài app do máy chủ soạn riêng (pushLines_ trong backend/Code.js): đổi mốc nhắc thì sửa cả hai nơi.
const NOTICE_DAYS = 30;  // tin cũ hơn số ngày này thì bỏ
const DUE_SOON = 2;      // nhắc trước bao nhiêu ngày
// Ngày chạy của khoản định kỳ trong một tháng (tháng ngắn thì lấy ngày cuối)
const recDate = (r, m) => `${m}-${String(Math.min(r.day, daysInMonth(m))).padStart(2, '0')}`;
function notices() {
  const out = [], now = TODAY.slice(0, 7), next = shiftMonth(now, 1), since = addDays(TODAY, -NOTICE_DAYS);
  const add = (id, date, icon, title, sub, act, data = '') => { if (date >= since) out.push({ id, date, icon, title, sub, act, data }); };
  const dueText = (n) => n > 0 ? `Còn ${n} ngày nữa tới hạn` : n === 0 ? 'Hạn là hôm nay' : `Quá hạn ${-n} ngày`;

  // Cho vay, đi vay: trước hạn 2 ngày, đúng hạn, quá hạn (rồi mỗi tháng nhắc lại). Chưa hẹn ngày: mỗi tháng một lần
  for (const d of DEBTS) {
    const left = d.amount - d.paid;
    if (left <= 0) continue;
    const lend = d.kind === 'lend', icon = lend ? '🤝' : '🧾';
    const title = lend ? `${d.person} còn nợ bạn ${vnd(left)}` : `Bạn còn nợ ${d.person} ${vnd(left)}`;
    const put = (stage, date, sub) => add(`debt:${d.id}:${stage}`, date, icon, title, sub, 'debt-pay', d.id);
    if (!d.due) { put(now, now + '-01', 'Chưa hẹn ngày trả'); continue; }
    const n = daysBetween(TODAY, d.due);
    if (n > DUE_SOON) continue;
    if (n > 0) put(`soon:${d.due}`, addDays(d.due, -DUE_SOON), dueText(n));
    else if (n === 0) put(`today:${d.due}`, TODAY, dueText(n));
    else { const late = addDays(d.due, 1), m1 = now + '-01'; put(`late:${d.due}:${now}`, late > m1 ? late : m1, dueText(n)); }
  }

  // Khoản định kỳ app đã tự ghi (máy chủ đặt id giao dịch bắt đầu bằng "auto-")
  for (const t of TX) if (t.id.startsWith('auto-') && t.date >= since && t.date <= TODAY) {
    const sign = t.type === 'income' ? '+' : t.type === 'transfer' ? '⇄ ' : '−';
    add(t.id, t.date, '🔁', `Đã tự ghi: ${t.note || cat(t.cat).name}`, `${sign}${money(t.amount, walletOf(t.wallet)?.currency)} · ${walletName(t.wallet)}`, 'tx', t.id);
  }

  // Khoản "chỉ nhắc" tới hạn mà chưa thấy ghi; khoản "tự ghi" sắp tới mà ví không đủ tiền
  const need = {};
  for (const r of RECURRING) for (const m of [now, next]) {
    const date = recDate(r, m), n = daysBetween(TODAY, date);
    if (n > DUE_SOON || n < -3 || r.lastRun === m) continue;
    if (r.mode === 'remind') {
      const from = addDays(date, -5);
      if (TX.some((t) => t.type === r.type && t.note === r.name && t.date >= from)) continue;
      add(`rec:${r.id}:${m}`, addDays(date, -DUE_SOON), recIcon(r), `Nhớ ghi: ${r.name}`, `${dueText(n)} · khoảng ${money(r.amount, walletOf(r.wallet)?.currency)}`, 'rec-now', r.id);
    } else if (r.type !== 'income' && n >= 0 && walletOf(r.wallet)) (need[r.wallet] ||= []).push({ r, date });
  }
  for (const [wid, list] of Object.entries(need)) {
    const w = walletOf(wid), sum = list.reduce((a, x) => a + x.r.amount, 0), have = balance(wid);
    if (have >= sum) continue;
    const first = list.map((x) => x.date).sort()[0];
    add(`low:${wid}:${first}`, addDays(first, -DUE_SOON), '⚠️', `${w.name} không đủ tiền`, `${list.map((x) => x.r.name).join(', ')} sắp tự ghi ${money(sum, w.currency)}, ví còn ${money(have, w.currency)}`, 'notice-wallets');
  }

  // Ngân sách tháng này: ngày chạm 80% hoặc ngày vượt, tính theo ngày của giao dịch
  const month = inMonth(now).filter((t) => t.type === 'expense' && counts(t)).sort((a, b) => a.date.localeCompare(b.date));
  for (const p of EXP_PARENTS()) {
    const limit = budgetOf(p.id);
    let sum = 0, warn = '', over = '';
    for (const t of month) if (parentId(t.cat) === p.id) {
      sum += toVND(t.amount, t.wallet);
      if (!warn && sum >= limit * 0.8) warn = t.date;
      if (!over && sum > limit) over = t.date;
    }
    const sub = `Đã chi ${vnd(sum)} / ${vnd(limit)}`;
    if (over) add(`bud:${now}:${p.id}:over`, over, p.icon, `${p.name} vượt ngân sách ${vnd(sum - limit)}`, sub, 'notice-budget', p.id);
    else if (warn) add(`bud:${now}:${p.id}:80`, warn, p.icon, `${p.name} đã dùng ${Math.round(sum / limit * 100)}% ngân sách`, sub, 'notice-budget', p.id);
  }

  // Tổng kết tuần trước, tháng trước
  const sumUp = (list) => {
    const s = (type) => list.filter((t) => t.type === type && counts(t)).reduce((a, t) => a + toVND(t.amount, t.wallet), 0);
    return `Chi ${vnd(s('expense'))} · Thu ${vnd(s('income'))}`;
  };
  const mon = addDays(TODAY, -((pd(TODAY).getDay() + 6) % 7)), w1 = addDays(mon, -7), w2 = addDays(mon, -1), prev = shiftMonth(now, -1);
  const week = TX.filter((t) => t.date >= w1 && t.date <= w2), last = inMonth(prev);
  if (week.length) add(`week:${w1}`, mon, '📊', `Tổng kết tuần ${dm(w1)} – ${dm(w2)}`, sumUp(week), 'notice-week', w2.slice(0, 7));
  if (last.length) add(`month:${prev}`, now + '-01', '📅', `Tổng kết ${monthLabel(prev).toLowerCase()}`, sumUp(last), 'notice-month', prev);

  return out.sort((a, b) => b.date.localeCompare(a.date));
}
const readNotices = () => new Set(LS.get('noticeRead', []));
function unreadNotices() { const seen = readNotices(); return notices().filter((n) => !seen.has(n.id)); }
function openNotices() {
  const list = notices(), seen = readNotices();
  LS.set('noticeRead', list.map((n) => n.id)); // chỉ giữ id còn hiện, danh sách không phình ra
  openSheet({ kind: 'notices', list, fresh: new Set(list.filter((n) => !seen.has(n.id)).map((n) => n.id)) });
  renderTop();
}
function sheetNotices() {
  const { list, fresh } = S.sheet;
  let day = '';
  const rows = list.map((n) => {
    const head = n.date !== day ? `${day ? '</div>' : ''}<div class="nt-day">${dayLabel(day = n.date)}</div><div class="card list">` : '';
    return `${head}<button class="row nt${fresh.has(n.id) ? ' new' : ''}" data-act="${n.act}" data-id="${esc(n.data)}"><span class="ico">${n.icon}</span><span class="row-main"><div class="row-title">${esc(n.title)}</div><div class="row-sub">${esc(n.sub)}</div></span>${fresh.has(n.id) ? '<i class="nt-dot" aria-label="Mới"></i>' : ''}</button>`;
  }).join('');
  return `
    <div class="sheet-head"><h3>Thông báo</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    ${META.push && pushState() === 'default' ? `<button class="card row nt-ask" data-act="push-toggle"><span class="ico">🔔</span><span class="row-main"><div class="row-title">Nhận thông báo ngoài app</div><div class="row-sub">Báo lên điện thoại cả khi không mở app</div></span><span class="chev">›</span></button>` : ''}
    ${rows ? rows + '</div>' : '<div class="empty"><div>🔔</div>Chưa có thông báo nào</div>'}`;
}

// ---------- Thông báo ngoài app (Web Push) ----------
// Máy chủ giữ khóa và gửi; iPhone chỉ nhận khi mở app từ icon màn hình chính (iOS 16.4+).
function pushState() {
  if (!('PushManager' in window) || !('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && LS.get('pushOn', false) ? 'on' : 'default';
}
const keyBytes = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function pushEnable() {
  // Hỏi quyền trước tiên: iPhone chỉ cho hỏi ngay lúc người dùng chạm
  if (await Notification.requestPermission() !== 'granted') return 'Chưa được cho phép thông báo';
  if (!navigator.onLine) return 'Cần có mạng';
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return 'Hãy đóng hẳn app rồi mở lại, sau đó thử lần nữa';
  let sub = await reg.pushManager.getSubscription();
  if (sub && LS.get('pushKey', '') !== META.push) { await sub.unsubscribe(); sub = null; } // máy chủ đã đổi khóa
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(META.push) });
  const r = await api('pushOn', { endpoint: sub.endpoint });
  if (!r.ok) return r.error;
  LS.set('pushKey', META.push); LS.set('pushOn', true);
}
async function pushDisable() {
  const reg = await navigator.serviceWorker.getRegistration(), sub = await reg?.pushManager.getSubscription();
  if (sub) {
    const r = await api('pushOff', { endpoint: sub.endpoint });
    if (!r.ok) return r.error;
    await sub.unsubscribe();
  }
  LS.del('pushOn');
}
function pushRows() {
  if (!META.push) return ''; // máy chủ bản cũ chưa có
  const st = pushState(), on = st === 'on';
  const sub = S.pushBusy ? 'Đang lưu…' : {
    unsupported: 'Cần mở app từ icon trên màn hình chính (iPhone iOS 16.4 trở lên)',
    denied: 'Đã bị chặn. Bật lại: Cài đặt iPhone → Thông báo → MidKCoin',
    default: 'Báo nợ tới hạn, khoản tự ghi, ngân sách…',
    on: 'Mỗi sáng khoảng 6–7h, khi có điều cần báo',
  }[st];
  return `<button class="row" data-act="push-toggle" role="switch" aria-checked="${on}" ${S.pushBusy ? 'disabled' : ''}><span class="row-main"><div class="row-title">Thông báo ngoài app</div><div class="row-sub wrap">${sub}</div></span><span class="toggle ${on ? 'on' : ''}"></span></button>
    ${on ? '<button class="row" data-act="push-test"><span class="row-main"><div class="row-title">Gửi thử thông báo</div><div class="row-sub">Bấm rồi khóa màn hình để xem</div></span><span class="chev">›</span></button>' : ''}`;
}

// ---------- Chấm đỏ trên icon app (màn hình chính) ----------
// iPhone chỉ hiện khi app đã thêm ra màn hình chính (iOS 16.4+) và được cho phép thông báo.
// Số được đặt mỗi khi mở app; đóng app thì giữ nguyên tới lần mở sau.
let lastIconBadge = null;
const iconBadgeSupported = () => 'setAppBadge' in navigator;
function iconBadgeState() {
  if (!iconBadgeSupported() || !('Notification' in window)) return 'unsupported';
  return Notification.permission; // granted | denied | default
}
function setIconBadge(n) {
  if (!iconBadgeSupported() || n === lastIconBadge) return;
  lastIconBadge = n;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => { lastIconBadge = null; });
}

// ---------- Shared pieces ----------
function txRow(t) {
  const w = walletOf(t.wallet);
  let icon, title, sub, amt, cls;
  if (t.type === 'transfer') {
    const g = goalOf(t.goal);
    icon = g ? g.icon : '⇄';
    title = t.note || (g ? `${t.goalDir === 'in' ? 'Góp' : 'Rút'}: ${g.name}` : 'Chuyển tiền');
    sub = t.wallet === t.to ? `Phân bổ trong ${w.name}` : `${w.name} → ${walletOf(t.to).name}`;
    amt = money(t.amount, w.currency); cls = 'muted';
  } else if (t.type === 'debt') {
    icon = '🤝'; title = t.note || 'Vay nợ';
    sub = `Vay nợ · ${w.name}`;
    amt = (t.goalDir === 'in' ? '+' : '−') + money(t.amount, w.currency); cls = t.goalDir === 'in' ? 'inc' : 'exp';
  } else {
    const c = cat(t.cat);
    icon = c.icon; title = t.note || c.name;
    sub = t.to ? `${c.name} · ${w.name} → ${walletOf(t.to).name}` : `${c.name} · ${w.name}`;
    amt = (t.type === 'income' ? '+' : '−') + money(t.amount, w.currency);
    cls = !counts(t) ? 'muted' : t.type === 'income' ? 'inc' : 'exp';
  }
  const conv = w.currency !== 'VND' ? `<small>≈ ${vnd(toVND(t.amount, t.wallet))}</small>` : '';
  return `<button class="row" data-act="tx" data-id="${t.id}">
    <span class="ico">${icon}</span>
    <span class="row-main"><div class="row-title">${esc(title)}${isPending(t.id) ? '<span class="pend-dot" title="Chờ đồng bộ"></span>' : ''}</div><div class="row-sub">${esc(sub)}</div></span>
    <span class="row-end num ${cls}">${amt}${conv}</span>
  </button>`;
}
function budgetRow(pid, spent, limit, past) {
  const p = CATEGORIES.find((c) => c.id === pid);
  const st = budgetState(spent, limit);
  const tag = st.cls === 'over' ? `<span class="tag over">Vượt ${short(spent - limit)}</span>`
    : st.cls === 'warn' ? `<span class="tag warn">${Math.round(st.pct * 100)}%</span>` : '';
  return `<div class="budget-row" role="button" tabindex="0" data-act="budget-detail" data-cat="${pid}">
    <div class="budget-top"><span class="ico">${p.icon}</span><span class="budget-name">${p.name}${limit > 0 ? `<span class="tag gray limit-tag num">${nf.format(Math.round(limit))}</span>` : ''}</span>${tag}${past ? '' : `<button class="edit-btn" data-act="budget-edit" data-cat="${pid}">Sửa</button>`}</div>
    <div class="bar ${st.cls}"><i style="width:${Math.min(100, st.pct * 100)}%"></i></div>
    <div class="budget-meta num"><span>Đã chi ${vnd(spent)}</span>${limit - spent >= 0 ? `<span class="left">${past ? 'Dư' : 'Còn'} ${vnd(limit - spent)}</span>` : `<span>Hạn mức ${vnd(limit)}</span>`}</div>
  </div>`;
}

// ---------- Views ----------
function viewHome() {
  const m = TODAY.slice(0, 7);
  const t = totals(m);
  const spent = spentByParent(m);
  const totalBudget = Object.values(BUDGETS).reduce((a, b) => a + b, 0);
  const daysLeft = daysInMonth(m) - Number(TODAY.slice(8)) + 1;
  const used = Object.keys(BUDGETS).reduce((s, k) => s + (spent[k] || 0), 0);
  const left = totalBudget - used;
  const pct = Math.min(100, (used / totalBudget) * 100);

  const bal = balanceInfo();

  const watch = EXP_PARENTS()
    .map((p) => ({ pid: p.id, s: spent[p.id] || 0, l: budgetOf(p.id) }))
    .sort((a, b) => budgetState(b.s, b.l).pct - budgetState(a.s, a.l).pct).slice(0, 3)
    .map((b) => budgetRow(b.pid, b.s, b.l)).join('');

  const upcoming = [
    ...RECURRING.map((r) => ({ date: nextDate(r.day), icon: recIcon(r), title: r.name, sub: r.type === 'transfer' ? 'Tự chuyển sang ví tiết kiệm' : r.mode === 'auto' ? 'Tự ghi' : 'Nhắc qua email', amt: (r.type === 'income' ? '+' : r.type === 'transfer' ? '⇄ ' : '−') + vnd(r.amount), cls: r.type === 'income' ? 'inc' : '' })),
    ...DEBTS.filter((d) => d.paid < d.amount).map((d) => ({ date: d.due, icon: d.kind === 'lend' ? '🤝' : '🧾', title: d.kind === 'lend' ? `${d.person} trả tiền` : `Trả ${d.person}`, sub: d.kind === 'lend' ? 'Cho vay' : 'Đi vay', amt: vnd(d.amount - d.paid), cls: d.kind === 'lend' ? 'inc' : '' })),
  ].filter((u) => daysBetween(TODAY, u.date) <= 14).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 4)
    .map((u) => {
      const n = daysBetween(TODAY, u.date);
      const when = n < 0 ? `<span class="tag over">Quá hạn ${-n} ngày</span>` : n === 0 ? 'Hôm nay' : `${dm(u.date)} · còn ${n} ngày`;
      return `<div class="row"><span class="ico">${u.icon}</span><span class="row-main"><div class="row-title">${esc(u.title)}</div><div class="row-sub">${u.sub}</div></span><span class="row-end num ${u.cls}">${u.amt}<small>${when}</small></span></div>`;
    }).join('');

  const recent = [...TX].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, undefined, { numeric: true })).slice(0, 5).map(txRow).join('');

  return `
    <section class="section">
      <div class="section-head"><h2>Ví · tổng ${short(netWorth())}</h2><button class="link" data-act="sub" data-r="wallets">Chi tiết</button></div>
      <div class="stat-grid">
        <button class="stat-btn big" data-act="sub" data-r="wallets"><small>Có thể chi</small><b class="num">${vnd(spendable())}</b><span class="stat-sub">${SPEND_WALLETS().length} ví chi tiêu</span></button>
        <button class="stat-btn big ${bal.net < 0 ? 'alert' : ''}" data-act="balance"><small>Cân đối</small><b class="num ${bal.net < 0 ? 'exp' : 'inc'}">${bal.net < 0 ? '−' : bal.net > 0 ? '+' : ''}${vnd(Math.abs(bal.net))}</b><span class="stat-sub">${bal.net < 0 ? 'Đang thiếu · chạm để bù' : 'Dư sau ngân sách'}</span></button>
      </div>
      <div class="stat-grid ${HELD_WALLETS().length ? 'three' : ''}">
        <button class="stat-btn" data-act="sub" data-r="goals"><small>Tiết kiệm</small><b class="num">${HELD_WALLETS().length ? short(savedTotal()) : vnd(savedTotal())}</b><span class="stat-sub">${GOALS.length} mục tiêu</span></button>
        ${debtStat(!!HELD_WALLETS().length)}
        ${HELD_WALLETS().length ? `<button class="stat-btn" data-act="sub" data-r="wallets"><small>Cầm hộ</small><b class="num held">${short(heldTotal())}</b><span class="stat-sub">${HELD_WALLETS().length} khoản</span></button>` : ''}
      </div>
    </section>

    <section class="section">
      <div class="section-head"><h2>Ngân sách cần để ý</h2><button class="link" data-act="go" data-r="budget">Tất cả</button></div>
      <div class="card list">${watch}</div>
    </section>

    <section class="section">
      <div class="section-head"><h2>Sắp tới</h2><button class="link" data-act="sub" data-r="recurring">Định kỳ</button></div>
      <div class="card list">${upcoming || '<div class="empty">Không có khoản nào trong 14 ngày tới</div>'}</div>
    </section>

    <section class="section">
      <div class="section-head"><h2>Gần đây</h2><button class="link" data-act="go" data-r="txns">Xem tất cả</button></div>
      <div class="card list">${recent}</div>
    </section>`;
}

function filteredTx() {
  const q = S.q.trim().toLowerCase();
  return inMonth(S.month).filter((t) => {
    if (S.filter !== 'all' && t.type !== S.filter) return false;
    if (!q) return true;
    const hay = [t.note, cat(t.cat).name, cat(t.cat).parent?.name, walletOf(t.wallet).name, String(t.amount)].join(' ').toLowerCase();
    return hay.includes(q);
  }).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, undefined, { numeric: true }));
}
function txListHtml() {
  const list = filteredTx();
  if (!list.length) return `<div class="empty"><div>🔍</div>Không có giao dịch nào</div>`;
  const groups = {};
  for (const t of list) (groups[t.date] ||= []).push(t);
  return Object.entries(groups).map(([d, items]) => {
    const net = items.reduce((s, t) => s + (!counts(t) ? 0 : t.type === 'income' ? 1 : t.type === 'expense' ? -1 : 0) * toVND(t.amount, t.wallet), 0);
    return `<div class="day-head"><span>${dayLabel(d)}</span><span class="num ${net > 0 ? 'inc' : net < 0 ? 'exp' : ''}">${net > 0 ? '+' : net < 0 ? '−' : ''}${vnd(Math.abs(net))}</span></div>
      <div class="card list">${items.map(txRow).join('')}</div>`;
  }).join('');
}
function viewTxns() {
  const t = totals(S.month);
  const chips = [['all', 'Tất cả'], ['expense', 'Chi'], ['income', 'Thu'], ['transfer', 'Chuyển ví']]
    .map(([k, l]) => `<button class="chip ${S.filter === k ? 'on' : ''}" data-act="filter" data-f="${k}">${l}</button>`).join('');
  const canNext = S.month < TODAY.slice(0, 7);
  return `
    <div class="month-nav">
      <button class="icon-btn" data-act="month" data-dir="-1" aria-label="Tháng trước">${I.left}</button>
      <b>${monthLabel(S.month)}</b>
      <button class="icon-btn" data-act="month" data-dir="1" aria-label="Tháng sau" ${canNext ? '' : 'style="visibility:hidden"'}>${I.right}</button>
    </div>
    <div class="card sum-row num">
      <div><small>Thu</small><b class="inc">+${short(t.inc)}</b></div>
      <div><small>Chi</small><b class="exp">−${short(t.exp)}</b></div>
      <div><small>Còn lại</small><b>${short(t.net)}</b></div>
    </div>
    <div class="search" style="margin-top:12px">${I.search}<input id="search" type="search" placeholder="Tìm: cafe, Grab, 45000…" value="${esc(S.q)}" autocomplete="off"></div>
    <div class="chips" style="margin-top:10px">${chips}</div>
    <div id="txlist">${txListHtml()}</div>`;
}

function viewBudget() {
  const now = TODAY.slice(0, 7), m = budgetMonth(), past = m < now, lim = limitsOf(m);
  const first = TX.reduce((a, t) => (t.date && t.date.slice(0, 7) < a ? t.date.slice(0, 7) : a), now);
  const spent = spentByParent(m);
  const parents = EXP_PARENTS();
  const total = parents.reduce((s, p) => s + lim.of(p.id), 0);
  const used = parents.reduce((s, p) => s + (spent[p.id] || 0), 0);
  const daysLeft = daysInMonth(m) - Number(TODAY.slice(8)) + 1;
  const st = budgetState(used, total);
  const over = overBudgetList(m);
  const rows = parents.map((p) => budgetRow(p.id, spent[p.id] || 0, lim.of(p.id), past)).join('');
  const alert = over.length ? `
    <div class="alert-card">
      <b>${over.length} danh mục ${past ? 'đã' : 'đang'} vượt ngân sách</b>
      <span>${over.map((p) => `${p.icon} ${p.name} (+${short((spent[p.id] || 0) - lim.of(p.id))})`).join(' · ')}</span>
      ${past ? '' : '<span class="alert-hint">Bấm "Sửa" ở danh mục để tăng hạn mức, có thể lấy bù từ danh mục còn dư.</span>'}
    </div>` : '';
  return `
    <div class="month-nav">
      <button class="icon-btn" data-act="b-month" data-dir="-1" aria-label="Tháng trước" ${m > first ? '' : 'style="visibility:hidden"'}>${I.left}</button>
      <b>${monthLabel(m)}</b>
      <button class="icon-btn" data-act="b-month" data-dir="1" aria-label="Tháng sau" ${past ? '' : 'style="visibility:hidden"'}>${I.right}</button>
    </div>
    ${alert}
    <div class="card pad">
      <div class="muted" style="font-size:13px">${past ? 'Cả tháng đã chi' : `Tháng này · còn ${daysLeft} ngày`}</div>
      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:4px">
        <b class="num" style="font-size:24px">${vnd(used)}</b><span class="muted num">/ ${vnd(total)}</span>
      </div>
      <div class="bar ${st.cls}"><i style="width:${Math.min(100, st.pct * 100)}%"></i></div>
      <div class="budget-meta num"><span>${Math.round(st.pct * 100)}% đã dùng</span><span>${past ? (total >= used ? `Dư ${short(total - used)}` : `Vượt ${short(used - total)}`) : total - used >= 0 ? `≈ ${short((total - used) / daysLeft)}/ngày` : 'Đã vượt tổng'}</span></div>
    </div>
    ${used ? `<button class="card row wi-open-btn" data-act="what-if"><span class="split-ico">🧮</span><span class="row-main"><div class="row-title">Giả lập bớt chi</div><div class="row-sub">Xem bỏ khoản nào thì dư bao nhiêu</div></span><span class="chev">›</span></button>` : ''}
    <div class="section"><div class="section-head"><h2>Theo danh mục</h2><span class="muted" style="font-size:12px">Chạm để xem chi tiết</span></div>
      <div class="card list">${rows}</div></div>
    ${!past ? '<p class="note-box">Mọi danh mục chi đều có ngân sách. Khi một danh mục chạm 80% hoặc vượt hạn mức, bạn sẽ nhận email cảnh báo (bật/tắt trong Cài đặt).</p>'
    : lim.from ? `<p class="note-box">Hạn mức của tháng này chưa được lưu lại, đang so với hạn mức ${lim.from === now ? 'hiện tại' : `của ${monthLabel(lim.from).toLowerCase()}`}. Số đã chi vẫn đúng.</p>` : ''}`;
}

// Cân đối: tiền đang có để chi trừ phần ngân sách tháng này chưa tiêu. Âm = không đủ tiền cho ngân sách.
function balanceInfo() {
  const spent = spentByParent(TODAY.slice(0, 7));
  const items = EXP_PARENTS().map((p) => ({ p, limit: budgetOf(p.id), spent: spent[p.id] || 0, left: Math.max(0, budgetOf(p.id) - (spent[p.id] || 0)) }));
  const have = spendable(), need = items.reduce((x, i) => x + i.left, 0);
  return { have, need, items: items.filter((i) => i.left > 0).sort((a, b) => b.left - a.left), net: Math.round(have - need) };
}
// Giảm đều: chia phần thiếu theo tỉ lệ phần ngân sách còn lại của từng danh mục
function evenCut(deficit) {
  const { items, need } = balanceInfo();
  if (!need) return [];
  let rest = Math.min(deficit, need);
  const cuts = items.map((i) => ({ ...i, cut: Math.min(i.left, Math.ceil((deficit * i.left / need) / 1000) * 1000) }));
  let sum = cuts.reduce((x, c) => x + c.cut, 0);
  for (const c of cuts) { if (sum <= rest) break; const d = Math.min(c.cut, sum - rest); c.cut -= d; sum -= d; }
  return cuts.filter((c) => c.cut > 0);
}
function sheetBalance() {
  const b = balanceInfo(), m = TODAY.slice(0, 7);
  const line = (l, v, cls = '') => `<div><span>${l}</span><span class="num ${cls}">${v}</span></div>`;
  const head = `<div class="card list kv">
      ${line('Có thể chi', vnd(b.have))}
      ${line('− Ngân sách còn phải chi', vnd(b.need))}
      ${line('<b>= Cân đối</b>', `<b>${b.net < 0 ? '−' : b.net > 0 ? '+' : ''}${vnd(Math.abs(b.net))}</b>`, b.net < 0 ? 'exp' : 'inc')}
    </div>
    ${b.items.length ? `<p class="muted" style="font-size:12.5px;margin:6px 2px 0">${b.items.map((i) => `${i.p.icon} ${esc(i.p.name)} ${short(i.left)}`).join(' · ')}</p>` : ''}`;
  const goals = GOALS.map((g) => ({ g, saved: goalSaved(g) }));
  let body;
  if (b.net > 0) {
    const rows = goals.map(({ g, saved }) => `<button class="row" data-act="bal-goal" data-id="${g.id}" data-mode="in"><span class="ico">${g.icon}</span><span class="row-main"><div class="row-title">${esc(g.name)}</div><div class="row-sub">${short(saved)} / ${short(g.target)}${g.target > saved ? ` · còn thiếu ${short(g.target - saved)}` : ' · đã đạt'}</div></span><span class="tag ok">Góp</span></button>`).join('');
    const sw = SAVING_WALLETS().map((w) => `<button class="row" data-act="bal-wallet" data-id="${w.id}" data-mode="in"><span class="ico">${w.icon}</span><span class="row-main"><div class="row-title">${esc(w.name)}</div><div class="row-sub">Chuyển vào ví tiết kiệm, chưa gán mục tiêu</div></span><span class="tag ok">Chuyển</span></button>`).join('');
    body = `<div class="section-head" style="margin-top:16px"><h2>Để dành phần dư</h2></div>
      <div class="card list">${rows}${sw || '<div class="row"><span class="row-main"><div class="row-sub">Chưa có ví tiết kiệm</div></span></div>'}</div>
      <p class="note-box">Mặc định chuyển đúng ${vnd(b.net)}, bạn sửa được số tiền trước khi lưu. Tổng tài sản không đổi.</p>`;
  } else if (b.net < 0) {
    const def = -b.net;
    const rows = goals.filter((x) => x.saved > 0).map(({ g, saved }) => `<button class="row" data-act="bal-goal" data-id="${g.id}" data-mode="out"><span class="ico">${g.icon}</span><span class="row-main"><div class="row-title">${esc(g.name)}</div><div class="row-sub">Đang có ${short(saved)}</div></span><span class="tag warn">Rút</span></button>`).join('');
    const sw = SAVING_WALLETS().filter((w) => unallocated(w.id) > 0).map((w) => `<button class="row" data-act="bal-wallet" data-id="${w.id}" data-mode="out"><span class="ico">${w.icon}</span><span class="row-main"><div class="row-title">${esc(w.name)}</div><div class="row-sub">Chưa phân bổ ${short(unallocated(w.id))}</div></span><span class="tag warn">Rút</span></button>`).join('');
    const cats = b.items.map((i) => `<button class="row" data-act="bal-cut" data-cat="${i.p.id}"><span class="ico">${i.p.icon}</span><span class="row-main"><div class="row-title">${esc(i.p.name)}</div><div class="row-sub">Còn ${short(i.left)} chưa tiêu / hạn mức ${short(i.limit)}</div></span><span class="tag warn">Giảm</span></button>`).join('');
    const cuts = evenCut(def);
    body = `<div class="alert-card" style="margin-top:14px"><b>Đang thiếu ${vnd(def)}</b><span>Tiền đang có không đủ cho phần ngân sách còn lại. Bù bằng một trong hai cách, hoặc kết hợp.</span></div>
      <div class="section-head"><h2>1. Rút từ tiết kiệm</h2></div>
      <div class="card list">${rows + sw || '<div class="row"><span class="row-main"><div class="row-sub">Không có khoản tiết kiệm nào để rút</div></span></div>'}</div>
      <div class="section-head" style="margin-top:16px"><h2>2. Giảm ngân sách</h2></div>
      <div class="card list">${cats || '<div class="row"><span class="row-main"><div class="row-sub">Không còn ngân sách nào để giảm</div></span></div>'}</div>
      ${cuts.length ? `<div class="card list kv preview" style="margin-top:10px">${cuts.map((c) => `<div><span>${c.p.icon} ${esc(c.p.name)}</span><span class="num">${short(c.limit)} → <b>${short(c.limit - c.cut)}</b></span></div>`).join('')}</div>
      <button class="btn ghost-btn" data-act="bal-even">Giảm đều cho đủ ${short(Math.min(def, b.need))}</button>` : ''}`;
  } else {
    body = `<p class="note-box" style="margin-top:12px">Vừa khít: tiền đang có đúng bằng phần ngân sách còn lại.</p>`;
  }
  return `
    <div class="sheet-head"><h3>Cân đối ${monthLabel(m).toLowerCase()}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    ${head}${body}`;
}

// Vay nợ ròng: người khác còn nợ mình trừ mình còn nợ người khác
function debtLeft(kind) { return DEBTS.filter((d) => d.kind === kind).reduce((s, d) => s + Math.max(0, d.amount - d.paid), 0); }
function debtStat(compact) {
  const lend = debtLeft('lend'), borrow = debtLeft('borrow'), net = lend - borrow;
  const cls = net > 0 ? 'inc' : net < 0 ? 'exp' : '';
  return `<button class="stat-btn" data-act="sub" data-r="debts"><small>Vay nợ</small><b class="num ${cls}">${net > 0 ? '+' : net < 0 ? '−' : ''}${compact ? short(Math.abs(net)) : vnd(Math.abs(net))}</b><span class="stat-sub num ${compact ? 'wrap' : ''}">Cho ${short(lend)}${compact ? '<br>' : ' · '}Vay ${short(borrow)}</span></button>`;
}

function viewMore() {
  const item = (r, icon, sub) => `<button class="row" data-act="sub" data-r="${r}"><span class="ico">${icon}</span><span class="row-main"><div class="row-title">${SUBS[r]}</div><div class="row-sub">${sub}</div></span><span class="chev">›</span></button>`;
  const lendLeft = debtLeft('lend'), borrowLeft = debtLeft('borrow');
  return `
    <div class="card list menu">
      ${item('wallets', '👛', `${WALLETS.length} ví · tổng ${short(netWorth())}`)}
      ${item('recurring', '🔁', `${RECURRING.length} khoản hằng tháng`)}
      ${item('debts', '🤝', `Người khác nợ ${short(lendLeft)} · bạn nợ ${short(borrowLeft)}`)}
      ${item('goals', '🎯', `${GOALS.length} mục tiêu · đang để dành ${short(savedTotal())}`)}
    </div>
    <div class="card list menu" style="margin-top:12px">
      ${item('categories', '🗂️', 'Danh mục 2 cấp, sửa được')}
      ${item('settings', '⚙️', 'PIN, email, tỷ giá, đồng bộ')}
    </div>
    <p class="note-box" style="text-align:center">${META.lastSync ? 'Đồng bộ lần cuối ' + new Date(META.lastSync).toLocaleString('vi-VN') : 'Chưa đồng bộ lần nào'}</p>`;
}

function walletRow(w) {
  const b = kindHeld(w.kind) ? balance(w.id) : physBalance(w.id);
  return `<button class="row" data-act="wallet-edit" data-id="${w.id}"><span class="ico">${w.icon}</span><span class="row-main"><div class="row-title">${w.name}</div><div class="row-sub">${w.kind === 'saving' ? 'Ví tiết kiệm' : kindHeld(w.kind) ? (hostOf(w) ? `Trong ${walletOf(hostOf(w))?.name || 'ví'}` : 'Ví riêng') : w.currency === 'VND' ? 'VNĐ' : `${w.currency} · 1 ${w.currency} = ${vnd(RATES[w.currency])}`}</div></span>
    <span class="row-end num">${money(b, w.currency)}${w.currency !== 'VND' ? `<small>≈ ${vnd(b * RATES[w.currency])}</small>` : ''}</span>${DRAG_ICON}</button>`;
}
const DRAG_ICON = '<span class="drag-h" aria-label="Kéo để đổi thứ tự"><svg viewBox="0 0 24 24"><path d="M5 8h14M5 12h14M5 16h14"/></svg></span>';
// Dòng con dưới ví: phần của bạn + từng khoản cầm hộ nằm trong ví (chạm để sửa khoản đó)
function heldSubRows(w) {
  const hs = hostedIn(w.id);
  if (!hs.length) return '';
  return `<button class="row sub-row held-sub" data-act="wallet-own" data-id="${w.id}"><span class="mini-ico">👤</span><span class="row-main">Của bạn</span><span class="num">${money(balance(w.id), w.currency)}</span></button>`
    + hs.map((h) => `<button class="row sub-row held-sub" data-act="wallet-edit" data-id="${h.id}"><span class="mini-ico">${h.icon}</span><span class="row-main">${esc(h.name)} <span class="tag held-tag">cầm hộ</span></span><span class="num">${money(balance(h.id), w.currency)}</span></button>`).join('');
}
function viewWallets() {
  const savings = SAVING_WALLETS().map((w) => {
    const parts = GOALS.filter((g) => g.wallet === w.id).map((g) => `<div class="row sub-row"><span class="mini-ico">${g.icon}</span><span class="row-main">${esc(g.name)}</span><span class="num">${vnd(goalSaved(g))}</span></div>`).join('');
    const un = unallocated(w.id);
    return `<div class="wgroup" data-id="${w.id}">` + walletRow(w) + heldSubRows(w) + parts + `<div class="row sub-row"><span class="mini-ico">◌</span><span class="row-main muted">Chưa phân bổ</span><span class="num muted">${vnd(un)}</span></div></div>`;
  }).join('');
  return `
    <div class="card pad"><div class="muted" style="font-size:13px">Tổng tài sản (quy đổi VNĐ)</div><b class="num" style="font-size:26px">${vnd(netWorth())}</b>
      <div class="split-stat flat">
        <div><small>Có thể chi</small><b class="num">${vnd(spendable())}</b></div>
        <div><small>Đang để dành</small><b class="num">${vnd(savedTotal())}</b></div>
      </div>
      ${HELD_WALLETS().length ? `<div class="note-box" style="padding:8px 0 0">🤲 Đang giữ hộ <b class="num">${vnd(heldTotal())}</b> · không tính vào tổng</div>` : ''}
      <div class="note-box" style="padding:8px 0 0">1 USD = ${vnd(RATES.USD)}${RATE_UPDATED ? ' · cập nhật ' + RATE_UPDATED : ''} · chạm vào ví để sửa</div></div>
    <div class="section"><div class="section-head"><h2>Ví chi tiêu</h2></div>
      <div class="card list wsort">${SPEND_WALLETS().map((w) => `<div class="wgroup" data-id="${w.id}">${walletRow(w)}${heldSubRows(w)}</div>`).join('')}</div>
      <p class="hint-line">Giữ ☰ rồi kéo để đổi thứ tự. Ví trên cùng được chọn sẵn khi thêm giao dịch.</p></div>
    <div class="section"><div class="section-head"><h2>Ví tiết kiệm</h2><button class="link" data-act="sub" data-r="goals">Mục tiêu</button></div>
      <div class="card list wsort">${savings || '<div class="empty">Chưa có ví tiết kiệm</div>'}</div></div>
    ${HELD_WALLETS().length ? `<div class="section"><div class="section-head"><h2>Ví giữ hộ</h2><span class="muted num" style="font-size:13px">${vnd(heldTotal())}</span></div>
      <div class="card list wsort">${HELD_WALLETS().map((w) => `<div class="wgroup" data-id="${w.id}">${walletRow(w)}</div>`).join('')}</div></div>` : ''}
    ${HELD_WALLETS().length ? `<p class="hint-line">🤲 Tiền cầm hộ là tiền của người khác: không tính vào tài sản và Thu/Chi. Chuyển từ ví của bạn vào khoản cầm hộ tính là một khoản chi.</p>` : ''}
    <div class="btn-row" style="margin-top:14px">
      <button class="btn secondary" data-act="wallet-new">+ Thêm ví</button>
      <button class="btn" data-act="add" data-type="transfer">⇄ Chuyển tiền</button>
    </div>`;
}

const recIcon = (r) => r.type === 'transfer' ? (goalOf(r.goal)?.icon || '⇄') : cat(r.cat).icon;
const walletName = (id) => walletOf(id)?.name || '?';
function viewRecurring() {
  const rows = RECURRING.map((r) => {
    const nd = nextDate(r.day);
    return `<div class="row"><span class="ico">${recIcon(r)}</span>
      <span class="row-main" data-act="rec-edit" data-id="${r.id}" role="button"><div class="row-title">${esc(r.name)}</div><div class="row-sub">Ngày ${r.day} hằng tháng · ${walletName(r.wallet)}${r.type === 'transfer' ? ' → ' + walletName(r.to) : ''}</div>
        <div style="margin-top:4px"><span class="tag ${r.mode === 'auto' ? 'ok' : 'gray'}">${r.mode === 'auto' ? 'Tự ghi' : 'Chỉ nhắc'}</span> <span class="muted" style="font-size:12px">Lần tới ${dm(nd)}</span></div></span>
      <span class="row-end"><div class="num ${r.type === 'income' ? 'inc' : ''}">${r.type === 'income' ? '+' : r.type === 'transfer' ? '⇄ ' : '−'}${short(r.amount)}</div>
        <button class="btn sm secondary" style="margin-top:6px" data-act="rec-now" data-id="${r.id}">Ghi ngay</button></span></div>`;
  }).join('');
  return `<div class="card list">${rows || '<div class="empty">Chưa có khoản định kỳ nào</div>'}</div>
    <button class="btn secondary" data-act="rec-new">+ Thêm khoản định kỳ</button>
    <p class="note-box">"Tự ghi": Apps Script tự tạo giao dịch lúc 6h sáng đúng ngày. "Chỉ nhắc": gửi email nhắc trước 2 ngày để bạn nhập số tiền thực tế (ví dụ tiền điện).</p>`;
}

function viewDebts() {
  const lend = DEBTS.filter((d) => d.kind === 'lend'), borrow = DEBTS.filter((d) => d.kind === 'borrow');
  const left = (arr) => arr.reduce((s, d) => s + d.amount - d.paid, 0);
  const list = (S.debtTab === 'lend' ? lend : borrow).map((d) => {
    const n = daysBetween(TODAY, d.due), done = d.paid >= d.amount;
    const st = done ? '<span class="tag ok">Đã xong</span>' : !d.due ? '' : n < 0 ? `<span class="tag over">Quá hạn ${-n} ngày</span>` : `<span class="tag gray">Hạn ${dm(d.due)}</span>`;
    return `<div class="goal-card">
      <div class="goal-top"><span class="ico">${d.kind === 'lend' ? '🤝' : '🧾'}</span>
        <div class="row-main" data-act="debt-edit" data-id="${d.id}" role="button"><div class="row-title">${esc(d.person)}</div><div class="row-sub">${esc(d.note) || 'Chạm để sửa'}</div></div>${st}</div>
      <div class="bar"><i style="width:${d.amount ? (d.paid / d.amount) * 100 : 0}%"></i></div>
      <div class="goal-nums num"><span>Đã trả ${vnd(d.paid)}</span><span>Còn ${vnd(d.amount - d.paid)}</span></div>
      ${done ? '' : `<div class="goal-actions"><span class="muted" style="font-size:12px">Tổng ${vnd(d.amount)}</span><button class="btn sm" data-act="debt-pay" data-id="${d.id}">${d.kind === 'lend' ? 'Ghi nhận trả' : 'Trả bớt'}</button></div>`}
    </div>`;
  }).join('');
  return `
    <div class="debt-sum">
      <div class="card"><small>Người khác nợ bạn</small><b class="num inc">${vnd(left(lend))}</b></div>
      <div class="card"><small>Bạn đang nợ</small><b class="num exp">${vnd(left(borrow))}</b></div>
    </div>
    <div class="seg" style="grid-template-columns:1fr 1fr">
      <button class="${S.debtTab === 'lend' ? 'on' : ''}" data-act="debt-tab" data-t="lend">Cho vay (${lend.length})</button>
      <button class="${S.debtTab === 'borrow' ? 'on' : ''}" data-act="debt-tab" data-t="borrow">Đi vay (${borrow.length})</button>
    </div>
    <div class="card list">${list || '<div class="empty">Chưa có khoản nào</div>'}</div>
    <button class="btn secondary" data-act="debt-new">+ Thêm khoản vay / nợ</button>`;
}

function viewGoals() {
  const cards = GOALS.map((g) => {
    const saved = goalSaved(g);
    const pct = g.target ? Math.min(100, (saved / g.target) * 100) : 0, done = g.target > 0 && saved >= g.target;
    let hint = '';
    if (done) hint = 'Đã đạt mục tiêu 🎉';
    else if (g.deadline) {
      const [y, m] = g.deadline.split('-').map(Number), [ty, tm] = TODAY.split('-').map(Number);
      const months = Math.max(1, (y - ty) * 12 + (m - tm));
      hint = `Cần ≈ ${short((g.target - saved) / months)}/tháng để kịp ${m}/${y}`;
    } else hint = 'Không đặt hạn';
    const rec = RECURRING.find((r) => r.goal === g.id);
    return `<div class="card goal-card">
      <div class="goal-top"><span class="ico">${g.icon}</span><div class="row-main" data-act="goal-edit" data-id="${g.id}" role="button"><div class="row-title">${esc(g.name)}</div><div class="row-sub">${hint}</div></div><b class="num">${Math.round(pct)}%</b></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="goal-nums num"><span>${vnd(saved)}</span><span>${vnd(g.target)}</span></div>
      <div class="goal-meta">${walletOf(g.wallet)?.icon || ''} ${walletName(g.wallet)}${rec ? ` · tự góp ${short(rec.amount)} ngày ${rec.day}` : ''}</div>
      <div class="goal-actions">
        <button class="btn sm secondary" data-act="goal-move" data-id="${g.id}" data-mode="out" ${saved > 0 ? '' : 'disabled'}>Rút ra</button>
        ${done ? `<button class="btn sm" data-act="goal-use" data-id="${g.id}">Dùng tiền</button>` : `<button class="btn sm" data-act="goal-move" data-id="${g.id}" data-mode="in">+ Góp thêm</button>`}
      </div>
    </div>`;
  }).join('');
  const sw = SAVING_WALLETS()[0];
  if (!sw) return `<div class="card pad"><b>Chưa có ví tiết kiệm</b><p class="note-box">Mục tiêu cần nằm trong một ví loại "Tiết kiệm" (ví dụ tài khoản tiết kiệm ngân hàng).</p><button class="btn" data-act="wallet-new" data-kind="saving">+ Tạo ví tiết kiệm</button></div>`;
  const un = unallocated(sw.id), month = goalInThisMonth();
  return `
    <div class="card pad">
      <div class="muted" style="font-size:13px">Đang để dành trong ${sw.icon} ${sw.name}</div>
      <b class="num" style="font-size:26px">${vnd(balance(sw.id))}</b>
      <div class="split-stat flat">
        <div><small>Góp ròng tháng này</small><b class="num ${month >= 0 ? 'inc' : 'exp'}">${month >= 0 ? '+' : '−'}${vnd(Math.abs(month))}</b></div>
        <div><small>Chưa phân bổ</small><b class="num">${vnd(un)}</b></div>
      </div>
      <p class="note-box" style="padding:8px 0 0">Góp thêm = chuyển tiền từ ví chi tiêu sang ví tiết kiệm. Tổng tài sản không đổi, "Có thể chi" giảm tương ứng, và không bị tính là khoản chi.</p>
    </div>
    <div class="stack" style="margin-top:12px">${cards}</div>
    ${cards ? '' : '<div class="empty"><div>🎯</div>Chưa có mục tiêu nào</div>'}
    <button class="btn secondary" data-act="goal-new">+ Mục tiêu mới</button>`;
}

function viewCategories() {
  const block = (type) => CATEGORIES.filter((c) => c.type === type).map((c) => `
    <div class="cat-block"><button class="cat-block-top" data-act="cat-edit" data-id="${c.id}"><span class="ico" style="width:34px;height:34px;flex-basis:34px;font-size:16px">${c.icon}</span>${esc(c.name)}</button>
      <div class="chips">${c.children.map((x) => `<button class="chip" data-act="cat-edit" data-id="${x.id}">${x.icon ? x.icon + ' ' : ''}${esc(x.name)}</button>`).join('')}<button class="chip" data-act="cat-new" data-parent="${c.id}" style="color:var(--accent)">+ Mục con</button></div></div>`).join('');
  return `
    <div class="section-head" style="margin-top:4px"><h2>Khoản chi</h2><span class="muted" style="font-size:12px">Chạm để sửa</span></div><div class="card list">${block('expense')}</div>
    <div class="section"><div class="section-head"><h2>Khoản thu</h2></div><div class="card list">${block('income')}</div></div>
    <div class="btn-row" style="margin-top:14px">
      <button class="btn secondary" data-act="cat-new" data-type="expense">+ Danh mục chi</button>
      <button class="btn secondary" data-act="cat-new" data-type="income">+ Danh mục thu</button>
    </div>`;
}

function iconBadgeRow() {
  const st = iconBadgeState();
  const sub = {
    unsupported: 'Cần mở app từ icon trên màn hình chính (iPhone iOS 16.4 trở lên)',
    granted: 'Hiện số danh mục đang vượt ngân sách, cập nhật mỗi lần mở app',
    denied: 'Đã bị chặn. Bật lại: Cài đặt iPhone → Thông báo → MidKCoin',
    default: 'Hiện số danh mục đang vượt ngân sách. Chạm để cho phép',
  }[st];
  const end = st === 'granted' ? '<span class="tag ok">Đang bật</span>' : st === 'default' ? '<span class="chev">›</span>' : '<span class="tag warn">Chưa bật</span>';
  return `<button class="row" data-act="badge-enable"><span class="row-main"><div class="row-title">Chấm đỏ trên icon app</div><div class="row-sub">${sub}</div></span>${end}</button>`;
}

// Nhắc ghi chi tiêu hằng ngày, gửi bằng thông báo ngoài app. Máy chủ bản cũ chưa có thì ẩn.
function reminderRows() {
  const r = META.reminder;
  if (!r || pushState() !== 'on') return '';
  return `<button class="row" data-act="remind-toggle" role="switch" aria-checked="${r.on}" ${S.remindBusy ? 'disabled' : ''}><span class="row-main"><div class="row-title">Nhắc ghi chi tiêu</div><div class="row-sub">${S.remindBusy ? 'Đang lưu…' : r.on ? 'Mỗi ngày, có thể lệch khoảng 15 phút' : 'Đang tắt'}</div></span><span class="toggle ${r.on ? 'on' : ''}"></span></button>
    <button class="row" data-act="remind-time"><span class="row-main"><div class="row-title">Giờ nhắc</div><div class="row-sub">Chạm để đổi</div></span><span class="row-end num">${esc(r.time)}</span></button>`;
}
async function saveReminder(on, time) {
  if (!navigator.onLine) return 'Cần có mạng';
  const r = await api('setReminder', { on, time });
  if (!r.ok) return r.error;
  META.reminder = r.reminder; persist();
}

function viewSettings() {
  const tg = (key, title, sub) => `<button class="row" data-act="setting" data-k="${key}"><span class="row-main"><div class="row-title">${title}</div><div class="row-sub">${sub}</div></span><span class="toggle ${setOn(key) ? 'on' : ''}"></span></button>`;
  const link = (act, title, sub, end = '<span class="chev">›</span>') => `<button class="row" data-act="${act}"><span class="row-main"><div class="row-title">${title}</div><div class="row-sub">${sub}</div></span>${end}</button>`;
  const p = pendingCount();
  return `
    <div class="section-head" style="margin-top:4px"><h2>Bảo mật</h2></div>
    <div class="card list">
      ${link('pin-change', 'Đổi mã PIN', 'Cần có mạng')}
      ${link('lock', 'Khóa ngay', 'Tự khóa sau 5 phút không dùng')}
      ${link('forget', 'Đăng xuất khỏi máy này', 'Xóa dữ liệu lưu trên máy, dữ liệu trên Sheet vẫn còn')}
    </div>
    <div class="section"><div class="section-head"><h2>Thông báo</h2></div>
      <div class="card list">${pushRows()}${reminderRows()}${iconBadgeRow()}</div></div>
    <div class="section"><div class="section-head"><h2>Email</h2></div>
      <div class="card list">
        ${link('email-edit', 'Địa chỉ nhận', esc(META.email) || 'Chưa có')}
        ${tg('alertBudget', 'Cảnh báo ngân sách', 'Khi danh mục chạm 80% hoặc vượt')}
        ${tg('alertDue', 'Nhắc khoản đến hạn', 'Định kỳ "chỉ nhắc", nợ, cho vay')}
        ${tg('weekly', 'Tổng kết tuần', 'Sáng thứ Hai, 7:00')}
        ${tg('monthly', 'Tổng kết tháng', 'Ngày 1 hằng tháng, 7:00')}
        ${link('email-test', 'Gửi email thử', 'Kiểm tra hộp thư')}
      </div></div>
    <div class="section"><div class="section-head"><h2>Dữ liệu & đồng bộ</h2></div>
      <div class="card list">
        ${META.sheetUrl ? `<a class="row" href="${esc(META.sheetUrl)}" target="_blank" rel="noopener"><span class="row-main"><div class="row-title">Mở Google Sheet</div><div class="row-sub">Xem, sửa trực tiếp dữ liệu</div></span><span class="chev">↗</span></a>` : ''}
        ${link('sync', 'Đồng bộ ngay', `${p ? p + ' thay đổi đang chờ · ' : ''}${META.lastSync ? 'lần cuối ' + new Date(META.lastSync).toLocaleString('vi-VN') : 'chưa đồng bộ'}${SYNC.error ? ' · lỗi: ' + esc(SYNC.error) : ''}`)}
        <div class="row"><span class="row-main"><div class="row-title">Tỷ giá USD</div><div class="row-sub">GOOGLEFINANCE${RATE_UPDATED ? ' · ' + RATE_UPDATED : ''}</div></span><span class="row-end num">${vnd(RATES.USD)}</span></div>
      </div></div>
    <p class="note-box">Sửa trực tiếp trên Google Sheet thì mở lại web (hoặc bấm Đồng bộ ngay) để thấy thay đổi.</p>`;
}

const VIEWS = { home: viewHome, txns: viewTxns, budget: viewBudget, more: viewMore, wallets: viewWallets, recurring: viewRecurring, debts: viewDebts, goals: viewGoals, categories: viewCategories, settings: viewSettings };

function render() {
  renderTop();
  $('#view').innerHTML = VIEWS[S.route]();
}

// ---------- Sheets ----------
function openSheet(sheet) { S.sheet = sheet; renderSheet(true); }
function closeSheet() {
  noteClose();
  const bd = $('.backdrop');
  if (!bd) return;
  bd.classList.remove('in');
  setTimeout(() => { $('#sheet-root').innerHTML = ''; }, 220);
  S.sheet = null; S.form = null;
}
function sizeAmount(el) {
  if (el) el.style.width = Math.max(1, el.value.length || 1) * 0.62 + 0.3 + 'em';
}
function renderSheet(animate) {
  const s = S.sheet;
  if (!s) return;
  const body = s.kind === 'add' ? sheetAdd() : s.kind === 'tx' ? sheetTx() : s.kind === 'budget' ? sheetBudget() : s.kind === 'catDetail' ? sheetCatDetail() : s.kind === 'whatIf' ? sheetWhatIf() : s.kind === 'notices' ? sheetNotices() : s.kind === 'balance' ? sheetBalance() : s.kind === 'goal' ? sheetGoal() : s.kind === 'form' ? sheetForm() : s.kind === 'catMove' ? sheetCatMove() : s.kind === 'walletMove' ? sheetWalletMove() : sheetAmount();
  const prevScroll = $('.sheet')?.scrollTop || 0;
  $('#sheet-root').innerHTML = `<div class="backdrop ${animate ? '' : 'in'}" data-act="close-sheet"><div class="sheet" role="dialog" aria-modal="true"><div class="handle"></div>${body}</div></div>`;
  if (!animate) $('.sheet').scrollTop = prevScroll;
  sizeAmount($('#f-amount')); sizeAmount($('#amt-input'));
  if (animate) requestAnimationFrame(() => requestAnimationFrame(() => $('.backdrop')?.classList.add('in')));
}

// --- Add / edit transaction ---
// Ví mặc định: ưu tiên id quen thuộc, không có thì lấy ví chi tiêu đầu tiên
function defWallet(kind) {
  const spend = SPEND_WALLETS();
  const pick = kind === 'bank'
    ? WALLETS.find((w) => w.id === 'bank') || spend.find((w) => w.currency === 'VND' && w.id !== 'cash')
    : WALLETS.find((w) => w.id === 'cash') || spend.find((w) => w.currency === 'VND');
  return (pick || spend[0] || WALLETS[0] || {}).id;
}
function newForm(type = 'expense') {
  return { type, amount: 0, cat: null, parent: null, wallet: SPEND_WALLETS()[0]?.id || defWallet(type === 'income' ? 'bank' : 'cash'), to: defWallet('cash'), goal: null, date: TODAY, note: '', editId: null };
}
function openAdd(type, preset) {
  S.form = { ...newForm(type), ...(preset || {}) };
  if (S.form.type === 'transfer' && S.form.wallet === S.form.to) { S.form.wallet = defWallet('bank'); S.form.to = defWallet('cash'); }
  if (S.form.type === 'transfer' && S.form.wallet === S.form.to) S.form.to = (WALLETS.find((w) => w.id !== S.form.wallet) || {}).id;
  openSheet({ kind: 'add' });
}
const curOf = (wid) => walletOf(wid).currency;
function fmtInput(n, cur) {
  if (!n) return '';
  return cur === 'VND' ? nf.format(n) : String(n);
}
function transferGoalWallet(f) {
  if (f.type !== 'transfer' || f.wallet === f.to) return null;
  if (isSaving(f.to)) return { wid: f.to, dir: 'in' };
  if (isSaving(f.wallet)) return { wid: f.wallet, dir: 'out' };
  return null;
}
function goalChipsHtml(f) {
  const tg = transferGoalWallet(f);
  if (!tg) return '';
  const goals = GOALS.filter((g) => g.wallet === tg.wid);
  const chip = (id, label) => `<button class="chip accent ${(f.goal || '') === id ? 'on' : ''}" data-act="f-goal" data-id="${id}">${label}</button>`;
  return `<div class="field-label">${tg.dir === 'in' ? 'Góp vào mục tiêu' : 'Rút từ mục tiêu'}</div>
    <div class="chips" style="flex-wrap:wrap">${chip('', '◌ Chưa phân bổ')}${goals.map((g) => chip(g.id, `${g.icon} ${esc(g.name)}`)).join('')}</div>`;
}
function sheetAdd() {
  const f = S.form;
  const cur = curOf(f.wallet);
  const parents = CATEGORIES.filter((c) => c.type === f.type);
  const selParent = f.parent ? CATEGORIES.find((c) => c.id === f.parent) : null;
  const walletChips = (key) => ORDERED_WALLETS().map((w) => `<button class="chip accent ${f[key] === w.id ? 'on' : ''}" data-act="f-${key}" data-id="${w.id}">${w.icon} ${w.name}</button>`).join('');
  const quick = cur === 'VND' ? [20000, 50000, 100000, 200000, 500000] : [5, 10, 20, 50];

  return `
    <div class="sheet-head"><h3>${f.editId ? 'Sửa giao dịch' : 'Thêm giao dịch'}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <div class="seg">
      ${[['expense', 'Chi'], ['income', 'Thu'], ['transfer', 'Chuyển ví']].map(([k, l]) => `<button class="${f.type === k ? 'on' : ''}" data-act="f-type" data-t="${k}">${l}</button>`).join('')}
    </div>

    <div class="amount-box ${f.flash ? 'flash' : ''}">
      <div class="amt-wrap"><input id="f-amount" class="num ${f.type === 'expense' ? 'exp' : f.type === 'income' ? 'inc' : ''}" inputmode="none" readonly placeholder="0" value="${fmtInput(f.amount, cur)}" autocomplete="off"><span class="cur">${cur === 'VND' ? '₫' : cur}</span></div>
      <div class="quick">${quick.map((q) => `<button data-act="f-quick" data-v="${q}">${cur === 'VND' ? short(q) : '$' + q}</button>`).join('')}</div>
    </div>

    <button type="button" class="note-row" data-act="f-note"><span class="ico">📝</span><span class="${f.note ? '' : 'ph'}">${f.note ? esc(f.note) : 'Ghi chú · gợi ý khoản đã từng điền'}</span>${I.right}</button>

    ${f.type === 'transfer' ? `
      <div class="field-label">Từ ví</div><div class="chips wallet-chips">${walletChips('wallet')}</div>
      <div class="field-label">Sang ví</div><div class="chips wallet-chips">${walletChips('to')}</div>
      ${curOf(f.wallet) !== curOf(f.to) && f.amount ? `<p class="note-box num">Quy đổi: ${money(f.amount, curOf(f.wallet))} ≈ ${money(toVND(f.amount, f.wallet) / RATES[curOf(f.to)], curOf(f.to))}</p>` : ''}
      ${goalChipsHtml(f)}
      ${givesHeld(f) ? `<p class="note-box">🤲 Chuyển vào ví giữ hộ tính là <b>một khoản chi</b> của bạn. Chọn danh mục:</p>
      ${catPickHtml(f, CATEGORIES.filter((c) => c.type === 'expense'))}` : ''}
    ` : `
      <div class="field-label">Danh mục</div>
      ${catPickHtml(f, parents)}
      <div class="field-label">Ví</div><div class="chips wallet-chips">${walletChips('wallet')}</div>
      ${isHeld(f.wallet) ? `<p class="note-box">🤲 Ví giữ hộ: khoản này chỉ đổi số dư ví, không tính vào Thu/Chi và ngân sách của bạn.</p>` : ''}
      ${f.goal && f.type === 'expense' ? `<p class="note-box">Trừ vào mục tiêu ${goalOf(f.goal).icon} ${esc(goalOf(f.goal).name)}</p>` : ''}
    `}

    <div class="field-label">Ngày</div>
    <input id="f-date" class="input" type="date" value="${f.date}" max="${TODAY}">
    <button class="btn" data-act="save">${f.editId ? 'Lưu thay đổi' : 'Lưu'}</button>`;
}

function catPickHtml(f, parents) {
  const selParent = f.parent ? CATEGORIES.find((c) => c.id === f.parent) : null;
  return `<div class="cat-grid">${parents.map((p) => `<button class="cat-btn ${f.parent === p.id ? 'on' : ''}" data-act="f-parent" data-id="${p.id}"><span>${p.icon}</span><span>${p.name}</span></button>`).join('')}</div>
      ${selParent && selParent.children.length ? `<div class="chips sub-chips">${selParent.children.map((c) => `<button class="chip accent ${f.cat === c.id ? 'on' : ''}" data-act="f-cat" data-id="${c.id}">${c.icon ? c.icon + ' ' : ''}${c.name}</button>`).join('')}</div>` : ''}`;
}
// ---------- Ghi chú kèm gợi ý từ các khoản đã từng điền ----------
// Chạm một gợi ý → điền luôn ghi chú, danh mục, ví và số tiền lần gần nhất; sau đó chỉ cần sửa số.
const NOTE = { el: null, open: false, list: [] };
const deaccent = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/\s+/g, ' ').trim();
const hasCat = (id) => CATEGORIES.some((p) => p.id === id || p.children.some((c) => c.id === id));
// Gộp các khoản cùng ghi chú + danh mục (chuyển ví: cùng ghi chú + cặp ví), giữ lần gần nhất
function noteHistory(transfer) {
  const map = new Map();
  for (const t of TX) {
    const note = String(t.note || '').trim();
    const isMove = t.type === 'transfer' || (t.type === 'expense' && !!t.to);
    if (!note || t.id === S.form.editId || t.type === 'debt' || isMove !== transfer) continue;
    if (!walletOf(t.wallet) || (isMove && (!walletOf(t.to) || t.to === t.wallet))) continue;
    if (t.type !== 'transfer' && !hasCat(t.cat)) continue;
    const key = [t.type, deaccent(note), t.cat || '', isMove ? t.wallet + '>' + t.to : ''].join('|');
    const at = `${t.date}|${t.createdAt || ''}`, x = map.get(key);
    if (!x) map.set(key, { t, note, at, n: 1 });
    else { x.n++; if (at >= x.at) Object.assign(x, { t, note, at }); }
  }
  return [...map.values()];
}
function noteMatches(q) {
  const f = S.form, move = f.type === 'transfer', raw = q.toLowerCase().trim(), nq = deaccent(q), words = nq.split(' ').filter(Boolean);
  const newest = (a, b) => b.at < a.at ? -1 : b.at > a.at ? 1 : 0;
  const all = noteHistory(move);
  if (!words.length) return all.filter((x) => move || x.t.type === f.type).sort(newest).slice(0, 30);
  return all.map((x) => {
    const plain = ' ' + deaccent(x.note);
    if (!words.every((w) => plain.includes(w))) return null;
    // Đúng dấu > khớp từ đầu ghi chú > khớp đầu một từ > nằm giữa từ
    const score = (x.note.toLowerCase().includes(raw) ? 4 : 0) + (plain.startsWith(' ' + nq) ? 2 : 0) + (words.every((w) => plain.includes(' ' + w)) ? 2 : 0) + (move || x.t.type === f.type ? 1 : 0);
    return { ...x, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score || newest(a, b)).slice(0, 30);
}
function noteRender() {
  const q = NOTE.el.querySelector('input').value;
  // Đã gõ sẵn số tiền: dưới mỗi khoản cũ thêm một dòng y hệt nhưng giữ số vừa gõ ("giá mới")
  const f = S.form, typed = !f.editId && f.amount > 0 && !f.suggested;
  NOTE.list = noteMatches(q).flatMap((x) => {
    const isMove = x.t.type === 'transfer' || !!x.t.to, sameCur = curOf(x.t.wallet) === curOf(f.wallet);
    if (!typed || (isMove && !sameCur) || (sameCur && x.t.amount === f.amount)) return [x];
    return [x, { ...x, keep: true, wid: isMove || (!f.walletSet && sameCur) ? x.t.wallet : f.wallet }];
  });
  NOTE.el.querySelector('.ne-list').innerHTML = NOTE.list.length
    ? `<div class="field-label">${q.trim() ? 'Đã từng điền' : 'Gần đây'}</div><div class="card list">${NOTE.list.map((x, i) => {
      const t = x.t, w = walletOf(x.keep ? x.wid : t.wallet), amount = x.keep ? f.amount : t.amount, c = t.type === 'transfer' ? null : cat(t.cat);
      const place = t.to ? `${w.name} → ${walletOf(t.to).name}` : w.name;
      return `<button type="button" class="row" data-i="${i}"><span class="ico">${c ? c.icon : '⇄'}</span><span class="row-main"><div class="row-title">${esc(x.note)}</div><div class="row-sub">${esc(c ? `${c.name} · ${place}` : place)}${!x.keep && x.n > 1 ? ` · ${x.n} lần` : ''}</div></span><span class="row-end num ${t.type === 'income' ? 'inc' : t.type === 'expense' ? 'exp' : 'muted'}">${t.type === 'income' ? '+' : t.type === 'expense' ? '−' : ''}${money(amount, w.currency)}${x.keep ? '<span class="tag ok new-price">giá mới</span>' : ''}</span></button>`;
    }).join('')}</div>`
    : `<p class="note-box">${q.trim() ? 'Chưa có khoản nào giống vậy. Bấm Xong để dùng ghi chú này.' : 'Chưa có ghi chú cũ nào để gợi ý.'}</p>`;
}
// Bàn phím điện thoại che mất đáy màn hình: co khung lại đúng phần còn thấy
function noteFit() {
  const v = window.visualViewport;
  if (NOTE.open && v) { NOTE.el.style.height = v.height + 'px'; NOTE.el.style.top = v.offsetTop + 'px'; }
}
function noteOpen() {
  if (!NOTE.el) {
    NOTE.el = document.createElement('div');
    NOTE.el.id = 'note-ed';
    NOTE.el.innerHTML = `
      <div class="ae-top"><button type="button" class="icon-btn" data-k="done" aria-label="Quay lại">${I.back}</button><h3>Ghi chú</h3><button type="button" class="ne-done" data-k="done">Xong</button></div>
      <div class="ne-in"><input class="input" placeholder="Gõ vài chữ, ví dụ: cafe, xăng" autocomplete="off" autocorrect="off" enterkeyhint="done" aria-label="Ghi chú"></div>
      <div class="ne-list"></div>`;
    NOTE.el.addEventListener('click', (e) => {
      e.stopPropagation();
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.i !== undefined) { const x = NOTE.list[Number(b.dataset.i)]; return notePick(x.t, x.keep ? x.wid : ''); }
      noteClose(); renderSheet(false);
    });
    NOTE.el.addEventListener('input', (e) => { e.stopPropagation(); if (S.form) S.form.note = e.target.value; noteRender(); });
    NOTE.el.addEventListener('keydown', (e) => { e.stopPropagation(); if ((e.key === 'Enter' && !e.isComposing) || e.key === 'Escape') { e.preventDefault(); noteClose(); renderSheet(false); } });
    window.visualViewport?.addEventListener('resize', noteFit);
    window.visualViewport?.addEventListener('scroll', noteFit);
    document.body.appendChild(NOTE.el);
  }
  const inp = NOTE.el.querySelector('input');
  inp.value = S.form.note;
  NOTE.open = true;
  NOTE.el.classList.add('show');
  noteRender();
  NOTE.el.querySelector('.ne-list').scrollTop = 0;
  inp.focus(); // phải gọi ngay trong lúc chạm thì iPhone mới bật bàn phím
  noteFit();
}
function noteClose() {
  if (!NOTE.open) return;
  NOTE.open = false;
  NOTE.el.querySelector('input').blur();
  NOTE.el.classList.remove('show');
}
// keepIn: giữ số tiền đã gõ, ghi vào ví này (rỗng = lấy số tiền của khoản cũ)
function notePick(t, keepIn) {
  const f = S.form, move = t.type === 'transfer' || !!t.to;
  f.note = String(t.note).trim();
  f.type = move ? 'transfer' : t.type;
  f.cat = t.cat && hasCat(t.cat) ? t.cat : null;
  f.parent = f.cat ? parentId(f.cat) : null;
  // Đang sửa khoản cũ: giữ số tiền và ví của khoản đó
  if (!f.editId) {
    if (!keepIn) f.amount = t.amount;
    // Ví đã tự chọn thì giữ, trừ khi khác loại tiền (số tiền sẽ sai)
    if (keepIn) f.wallet = keepIn;
    else if (move || !f.walletSet || curOf(f.wallet) !== curOf(t.wallet)) f.wallet = t.wallet;
    if (move) f.to = t.to;
    if (move) f.goal = t.goal && goalOf(t.goal) ? t.goal : null;
    else if (f.type !== 'expense') f.goal = null;
    f.flash = true;
    f.suggested = !keepIn;
    setTimeout(() => { if (S.form) S.form.flash = false; }, 1000);
  }
  noteClose(); renderSheet(false);
}

function saveForm() {
  const f = S.form;
  if (!f.amount || f.amount <= 0) return toast('Nhập số tiền trước nhé');
  const give = givesHeld(f);
  if (f.type === 'transfer') {
    if (f.wallet === f.to) return toast('Ví gửi và ví nhận phải khác nhau');
    if (give && (!f.cat || cat(f.cat).parent?.type !== 'expense')) return toast('Chọn danh mục chi');
  } else if (!f.cat) return toast('Chọn danh mục');

  const tg = transferGoalWallet(f);
  let goal = null, goalDir = null;
  if (tg && f.goal) { goal = f.goal; goalDir = tg.dir; }
  if (f.type === 'expense' && f.goal) { goal = f.goal; goalDir = 'out'; }
  if (goalDir === 'out') {
    const old = f.editId ? TX.find((t) => t.id === f.editId) : null;
    const back = old && old.goal === goal ? (old.goalDir === 'out' ? old.amount : -old.amount) : 0;
    const avail = goalSaved(goalOf(goal)) + back;
    if (f.amount > avail) return toast(`Mục tiêu chỉ có ${vnd(avail)}`);
  }
  const data = give
    ? { date: f.date || TODAY, type: 'expense', amount: f.amount, wallet: f.wallet, cat: f.cat, note: f.note.trim(), to: f.to, goal: '', goalDir: '' }
    : { date: f.date || TODAY, type: f.type, amount: f.amount, wallet: f.wallet, cat: f.type === 'transfer' ? '' : f.cat, note: f.note.trim(), to: f.type === 'transfer' ? f.to : '', goal: goal || '', goalDir: goalDir || '' };
  const prev = f.editId ? TX.find((t) => t.id === f.editId) : null;
  saveRow('Transactions', { ...(prev || {}), ...data, id: f.editId || uid() });
  closeSheet();
  if (!navigator.onLine) {
    toast('Đã lưu trên máy · sẽ đồng bộ khi có mạng');
    render();
  } else {
    render();
    const pid = parentId(data.cat);
    if (data.type === 'expense' && data.date.startsWith(TODAY.slice(0, 7))) {
      const sp = spentByParent(TODAY.slice(0, 7))[pid] || 0, lim = budgetOf(pid);
      const p = CATEGORIES.find((c) => c.id === pid);
      if (sp > lim) return toast(`Đã lưu · ${p.name} vượt ngân sách ${short(sp - lim)}`);
      if (lim && sp / lim >= 0.8) return toast(`Đã lưu · ${p.name} đã dùng ${Math.round((sp / lim) * 100)}% ngân sách`);
    }
    toast(f.editId ? 'Đã cập nhật' : 'Đã lưu');
  }
}

// --- Transaction detail ---
function sheetTx() {
  const t = TX.find((x) => x.id === S.sheet.id);
  const w = walletOf(t.wallet);
  const c = cat(t.cat);
  const isT = t.type === 'transfer';
  if (t.type === 'debt') return `
    <div class="sheet-head"><h3>Chi tiết</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <div class="detail-amt"><div class="ico">🤝</div>
      <b class="num ${t.goalDir === 'in' ? 'inc' : 'exp'}">${t.goalDir === 'in' ? '+' : '−'}${money(t.amount, w.currency)}</b></div>
    <div class="card list kv">
      <div><span>Loại</span><span>Vay nợ · ${t.goalDir === 'in' ? 'tiền vào ví' : 'tiền ra khỏi ví'}</span></div>
      <div><span>Ví</span><span>${w.icon} ${w.name}</span></div>
      <div><span>Ngày</span><span>${dayLabel(t.date)}</span></div>
      <div><span>Ghi chú</span><span>${esc(t.note) || '—'}</span></div>
      <div><span>Trạng thái</span><span>${isPending(t.id) ? '<span class="tag warn">Chờ đồng bộ</span>' : '<span class="tag ok">Đã lưu vào Sheet</span>'}</span></div>
    </div>
    <p class="note-box">Không tính vào Thu/Chi tháng. Xóa giao dịch này chỉ hoàn lại số dư ví; số đã trả của khoản nợ sửa trong Vay & nợ.</p>
    <button class="btn danger" style="margin-top:12px" data-act="tx-del" data-id="${t.id}">${S.sheet.confirmDel ? 'Chạm lần nữa để xóa' : 'Xóa'}</button>`;
  return `
    <div class="sheet-head"><h3>Chi tiết</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <div class="detail-amt"><div class="ico">${goalOf(t.goal)?.icon || (isT ? '⇄' : c.icon)}</div>
      <b class="num ${t.type === 'income' ? 'inc' : t.type === 'expense' ? 'exp' : ''}">${t.type === 'income' ? '+' : t.type === 'expense' ? '−' : ''}${money(t.amount, w.currency)}</b>
      ${w.currency !== 'VND' ? `<div class="muted num">≈ ${vnd(toVND(t.amount, t.wallet))}</div>` : ''}</div>
    <div class="card list kv">
      <div><span>Loại</span><span>${isT ? 'Chuyển ví' : t.type === 'income' ? 'Thu' : 'Chi'}</span></div>
      ${isT ? `<div><span>Từ → sang</span><span>${w.name} → ${walletOf(t.to).name}</span></div>`
        : `<div><span>Danh mục</span><span>${c.parent ? c.parent.name : ''}${c.child ? ' › ' + c.child.name : ''}</span></div><div><span>Ví</span><span>${w.icon} ${w.name}${t.to ? ' → ' + walletOf(t.to).icon + ' ' + walletOf(t.to).name : ''}</span></div>`}
      <div><span>Ngày</span><span>${dayLabel(t.date)}${t.date !== TODAY && t.date !== addDays(TODAY, -1) ? '' : ' · ' + dm(t.date)}</span></div>
      ${goalOf(t.goal) ? `<div><span>Mục tiêu</span><span>${goalOf(t.goal).icon} ${esc(goalOf(t.goal).name)} · ${t.goalDir === 'in' ? 'góp vào' : 'rút ra'}</span></div>` : ''}
      <div><span>Ghi chú</span><span>${esc(t.note) || '—'}</span></div>
      <div><span>Trạng thái</span><span>${isPending(t.id) ? '<span class="tag warn">Chờ đồng bộ</span>' : '<span class="tag ok">Đã lưu vào Sheet</span>'}</span></div>
    </div>
    ${!counts(t) && t.type !== 'transfer' ? '<p class="note-box">🤲 Khoản trong ví giữ hộ: không tính vào Thu/Chi và ngân sách của bạn.</p>' : t.type === 'expense' && t.to ? '<p class="note-box">🤲 Chuyển vào ví giữ hộ, tính là khoản chi của bạn.</p>' : ''}
    <div class="btn-row" style="margin-top:16px">
      <button class="btn danger" data-act="tx-del" data-id="${t.id}">${S.sheet.confirmDel ? 'Chạm lần nữa để xóa' : 'Xóa'}</button>
      <button class="btn" data-act="tx-edit" data-id="${t.id}">Sửa</button>
    </div>`;
}

// --- Generic amount sheet (budget, goal, debt) ---
function sheetAmount() {
  const s = S.sheet;
  return `
    <div class="sheet-head"><h3>${esc(s.title)}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    ${s.sub ? `<p class="muted" style="margin:0 0 8px;font-size:13.5px">${s.sub}</p>` : ''}
    <div class="amount-box"><div class="amt-wrap"><input id="amt-input" class="num" inputmode="none" readonly placeholder="0" value="${fmtInput(s.value, 'VND')}" autocomplete="off"><span class="cur">₫</span></div></div>
    <button class="btn" data-act="amt-save">${s.cta || 'Lưu'}</button>
`;
}

// --- Chi tiết một danh mục: tiền đã chi trong tháng đến từ đâu ---
// ---------- Giả lập: bỏ bớt khoản nào thì tiết kiệm được bao nhiêu ----------
// Chỉ tính trên màn hình (S.sheet.off = id các giao dịch coi như không chi), không sửa dữ liệu.
const wiSum = (items) => items.reduce((x, t) => x + toVND(t.amount, t.wallet), 0);
function wiTree(m) {
  const all = inMonth(m).filter((t) => t.type === 'expense' && counts(t)).sort((a, b) => b.date.localeCompare(a.date));
  const node = (key, name, icon, items, kids) => ({ key, name, icon, items, kids, sum: wiSum(items) });
  const bySum = (a, b) => b.sum - a.sum;
  const parents = EXP_PARENTS().map((p) => {
    const items = all.filter((t) => parentId(t.cat) === p.id);
    const kids = p.children.map((c) => node(`c:${c.id}`, c.name, c.icon || p.icon, items.filter((t) => cat(t.cat).child?.id === c.id)));
    kids.push(node(`c:_${p.id}`, 'Chung', p.icon, items.filter((t) => !cat(t.cat).child)));
    const used = kids.filter((k) => k.items.length).sort(bySum);
    return node(`p:${p.id}`, p.name, p.icon, items, used.length > 1 || used[0]?.name !== 'Chung' ? used : null);
  }).filter((n) => n.items.length).sort(bySum);
  return { parents, items: parents.flatMap((n) => n.items) };
}
function wiFind(key) {
  for (const p of wiTree(S.sheet.month).parents) { const hit = [p, ...(p.kids || [])].find((n) => n.key === key); if (hit) return hit.items; }
  return [];
}
function sheetWhatIf() {
  const s = S.sheet, { parents, items } = wiTree(s.month), past = s.month < TODAY.slice(0, 7);
  const total = wiSum(items), saved = wiSum(items.filter((t) => s.off[t.id]));
  const box = (n) => {
    const k = n.items.filter((t) => s.off[t.id]).length, st = !k ? 'false' : k === n.items.length ? 'true' : 'mixed';
    return `<button class="wi-tick" role="checkbox" aria-checked="${st}" aria-label="Bỏ ${esc(n.name)}" data-act="wi-tick" data-k="${n.key}"><i></i></button>`;
  };
  const txs = (list) => list.map((t) => `<button class="row wi-row wi-tx${s.off[t.id] ? ' off' : ''}" role="checkbox" aria-checked="${!!s.off[t.id]}" data-act="wi-tx" data-id="${t.id}"><span class="wi-tick"><i></i></span><span class="row-main"><div class="row-title">${esc(t.note || cat(t.cat).name)}</div><div class="row-sub">${dayLabel(t.date)}</div></span><span class="row-end num">${vnd(toVND(t.amount, t.wallet))}</span></button>`).join('');
  const line = (n, cls) => {
    const cut = wiSum(n.items.filter((t) => s.off[t.id])), open = !!s.open[n.key];
    return `<div class="row wi-row ${cls}${cut === n.sum ? ' off' : ''}">${box(n)}<button class="wi-main" data-act="wi-open" data-k="${n.key}" aria-expanded="${open}"><span class="split-ico">${n.icon}</span><span class="row-main"><div class="row-title">${esc(n.name)}</div>${cut && cut < n.sum ? `<div class="row-sub">Bỏ ${vnd(cut)}</div>` : ''}</span><span class="row-end num">${vnd(n.sum)}</span><span class="chev${open ? ' open' : ''}">›</span></button></div>`;
  };
  const rows = parents.map((p) => `<div class="card list wi-card">${line(p, '')}${!s.open[p.key] ? '' : p.kids ? p.kids.map((k) => line(k, 'wi-kid') + (s.open[k.key] ? txs(k.items) : '')).join('') : txs(p.items)}</div>`).join('');
  return `
    <div class="sheet-head"><h3>Giả lập bớt chi</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <div class="wi-sum"><div class="card pad" aria-live="polite">
      <div class="muted" style="font-size:13px">${monthLabel(s.month)}${past ? '' : ' (tới hôm nay)'} · tiết kiệm được</div>
      <b class="num wi-save">${vnd(saved)}</b>
      <div class="budget-meta num"><span>Chi ${vnd(total)} → <b>${vnd(total - saved)}</b></span>${saved ? `<span>−${Math.round(saved / total * 100)}%</span>` : ''}</div>
      ${past && saved ? `<div class="wi-year num">Tháng nào cũng bớt như vậy: ≈ ${short(saved * 12)}/năm</div>` : ''}
    </div></div>
    <div class="cd-bar" style="margin-top:4px"><span>Chọn khoản muốn bỏ</span>${saved ? '<button data-act="wi-clear">Bỏ chọn hết</button>' : ''}</div>
    ${rows || '<div class="empty"><div>🧾</div>Chưa có khoản chi nào trong tháng</div>'}
    <p class="note-box">Chỉ tính thử, không đổi giao dịch hay ngân sách của bạn. Chạm tên danh mục để chọn từng mục con, từng khoản.</p>`;
}

function sheetCatDetail() {
  const s = S.sheet, p = CATEGORIES.find((c) => c.id === s.cat), now = TODAY.slice(0, 7), m = s.month || now;
  const items = inMonth(m).filter((t) => t.type === 'expense' && counts(t) && parentId(t.cat) === p.id)
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const spent = items.reduce((x, t) => x + toVND(t.amount, t.wallet), 0), limit = limitsOf(m).of(p.id);
  // Liệt kê mọi mục con (kể cả chưa chi = 0 ₫), mục đã chi xếp trước.
  const byChild = {};
  for (const t of items) { const k = cat(t.cat).child?.id || ''; byChild[k] = (byChild[k] || 0) + toVND(t.amount, t.wallet); }
  const parts = p.children.map((c) => ({ id: c.id, n: c.name, icon: c.icon || p.icon, v: byChild[c.id] || 0 }));
  if (byChild['']) parts.push({ id: '_', n: 'Chung', icon: p.icon, v: byChild[''] });
  parts.sort((a, b) => b.v - a.v);
  // Chạm một mục con để chỉ xem giao dịch của mục đó, chạm lại để bỏ lọc
  const pick = parts.length > 1 ? parts.find((x) => x.id === s.child) : null;
  const shown = pick ? items.filter((t) => (cat(t.cat).child?.id || '_') === pick.id) : items;
  const split = parts.length > 1 ? `<div class="card list">${parts.map((x) => `<button class="row split-row${x.v ? '' : ' zero'}${pick === x ? ' on' : ''}" data-act="cd-filter" data-id="${x.id}" aria-pressed="${pick === x}"><span class="split-ico">${x.icon}</span><span class="row-main"><div class="row-title">${esc(x.n)}</div></span><span class="row-end num">${vnd(x.v)}</span></button>`).join('')}</div>` : '';
  const groups = {};
  for (const t of shown) (groups[t.date] ||= []).push(t);
  const list = shown.length ? Object.entries(groups).map(([d, g]) => `<div class="day-head"><span>${dayLabel(d)}</span><span class="num exp">−${vnd(g.reduce((x, t) => x + toVND(t.amount, t.wallet), 0))}</span></div>
      <div class="card list">${g.map(txRow).join('')}</div>`).join('') : `<div class="empty"><div>🧾</div>Chưa có khoản ${pick ? `“${esc(pick.n)}”` : 'chi'} nào trong tháng</div>`;
  return `
    <div class="sheet-head"><h3>${p.icon} ${esc(p.name)}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <p class="muted num" style="margin:0 0 12px;font-size:13.5px">${monthLabel(m)} · đã chi ${vnd(spent)} / ${vnd(limit)} · ${items.length} giao dịch</p>
    ${split}
    ${pick ? `<div class="cd-bar"><span>${pick.icon} ${esc(pick.n)} · ${shown.length} giao dịch</span><button data-act="cd-filter" data-id="">Xem tất cả</button></div>` : ''}
    ${list}
    ${m < now ? '' : `<button class="btn" style="margin-top:14px" data-act="budget-edit" data-cat="${p.id}">Sửa ngân sách</button>`}`;
}

// --- Goal: góp thêm / rút ra ---
function goalCalc() {
  const s = S.sheet, g = goalOf(s.goal), saved = goalSaved(g), v = s.value;
  const sw = walletOf(g.wallet), un = unallocated(g.wallet);
  let error = null, flow = '';
  if (s.mode === 'in') {
    if (s.src === 'unalloc') {
      if (v > un) error = `Chỉ còn ${vnd(un)} chưa phân bổ`;
      flow = `Gán ${short(v)} tiền chưa phân bổ trong ${sw.name} cho mục tiêu. Không ví nào thay đổi số dư.`;
    } else {
      const w = walletOf(s.src), b = balance(s.src);
      if (v > b) error = `${w.name} chỉ còn ${vnd(b)}`;
      flow = `Chuyển ${short(v)}: ${w.name} → ${sw.name}. Tổng tài sản không đổi, "Có thể chi" giảm ${short(v)}.`;
    }
  } else {
    if (v > saved) error = `Mục tiêu chỉ có ${vnd(saved)}`;
    flow = s.src === 'unalloc' ? `Bỏ ${short(v)} khỏi mục tiêu, tiền vẫn nằm trong ${sw.name} (chưa phân bổ).`
      : `Chuyển ${short(v)}: ${sw.name} → ${walletOf(s.src).name}. "Có thể chi" tăng ${short(v)}.`;
  }
  return { g, saved, sw, un, error, flow };
}
function goalPreview() {
  const s = S.sheet, r = goalCalc();
  if (!s.value) return '<p class="note-box">Nhập số tiền.</p>';
  const after = r.saved + (s.mode === 'in' ? 1 : -1) * s.value;
  return `<div class="card list kv preview">
      <div><span>${r.g.icon} ${esc(r.g.name)}</span><span class="num">${short(r.saved)} → <b>${short(Math.max(0, after))}</b> / ${short(r.g.target)}</span></div>
    </div>
    <p class="note-box ${r.error ? 'exp' : ''}">${r.error || r.flow}</p>`;
}
function sheetGoal() {
  const s = S.sheet, r = goalCalc();
  const chip = (id, label) => `<button class="chip accent ${s.src === id ? 'on' : ''}" data-act="g-src" data-id="${id}">${label}</button>`;
  const spendChips = SPEND_WALLETS().filter((w) => w.currency === 'VND').map((w) => chip(w.id, `${w.icon} ${w.name} · ${short(balance(w.id))}`)).join('');
  const unChip = s.mode === 'in' ? (r.un > 0 ? chip('unalloc', `◌ Chưa phân bổ · ${short(r.un)}`) : '') : chip('unalloc', '◌ Để lại trong ví tiết kiệm');
  return `
    <div class="sheet-head"><h3>${s.mode === 'in' ? 'Góp vào' : 'Rút từ'} "${esc(r.g.name)}"</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <p class="muted num" style="margin:0 0 8px;font-size:13.5px">Đã có ${vnd(r.saved)} / ${vnd(r.g.target)} · nằm trong ${r.sw.icon} ${r.sw.name}</p>
    <div class="amount-box"><div class="amt-wrap"><input id="amt-input" class="num" inputmode="none" readonly placeholder="0" value="${fmtInput(s.value, 'VND')}" autocomplete="off"><span class="cur">₫</span></div></div>
    <div class="field-label">${s.mode === 'in' ? 'Lấy tiền từ' : 'Chuyển tiền về'}</div>
    <div class="chips" style="flex-wrap:wrap">${spendChips}${unChip}</div>
    <div id="goal-preview" style="margin-top:14px">${goalPreview()}</div>
    <button class="btn" data-act="goal-save">${s.mode === 'in' ? 'Góp thêm' : 'Rút ra'}</button>`;
}

// --- Form chung: ví, mục tiêu, định kỳ, nợ, danh mục, cài đặt ---
function openForm(cfg) { openSheet({ kind: 'form', values: {}, ...cfg }); }
function fieldHtml(fd, v, s) {
  const id = `ff-${fd.key}`;
  const label = `<div class="field-label">${fd.label}</div>`;
  if (fd.type === 'chips') {
    return label + `<div class="chips" style="flex-wrap:wrap">${fd.options(s.values).map((o) => `<button class="chip accent ${String(v ?? '') === String(o.v) ? 'on' : ''}" data-act="ff-chip" data-k="${fd.key}" data-v="${esc(o.v)}">${o.l}</button>`).join('')}</div>`;
  }
  const isMoney = fd.type === 'money';
  const usd = isMoney && s.values.currency === 'USD';
  const val = isMoney ? (usd ? (v || v === 0 ? String(v) : '') : (v ? nf.format(v) : v === 0 && fd.zero ? '0' : '')) : (v ?? '');
  const type = { date: 'date', month: 'month', time: 'time', password: 'password', pin: 'password' }[fd.type] || 'text';
  const mode = isMoney ? 'none' : fd.type === 'pin' || fd.type === 'number' ? 'numeric' : 'text';
  if (isMoney) {
    const shown = val === '' ? '0' : val;
    return label + `<button type="button" class="money-show ${val === '' ? 'empty' : ''}" data-for="${id}"><span class="num">${esc(shown)}</span><span class="cur">${usd ? '$' : '₫'}</span><span class="pen">Sửa</span></button><input id="${id}" class="ff-input" data-k="${fd.key}" type="hidden" value="${esc(val)}">${fd.hint ? `<p class="note-box">${fd.hint}</p>` : ''}`;
  }
  return label + `<input id="${id}" class="input ff-input" data-k="${fd.key}" type="${type}" inputmode="${mode}" value="${esc(val)}" placeholder="${esc(fd.ph || '')}" autocomplete="off" ${fd.max ? `maxlength="${fd.max}"` : ''}>${fd.hint ? `<p class="note-box">${fd.hint}</p>` : ''}`;
}
function sheetForm() {
  const s = S.sheet;
  const fields = s.fields.filter((fd) => !fd.show || fd.show(s.values)).map((fd) => fieldHtml(fd, s.values[fd.key], s)).join('');
  return `
    <div class="sheet-head"><h3>${esc(s.title)}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    ${s.intro ? `<p class="muted" style="margin:0 0 4px;font-size:13.5px">${s.intro}</p>` : ''}
    ${fields}
    <button class="btn" data-act="form-save" ${s.busy ? 'disabled' : ''}>${s.busy ? 'Đang lưu…' : s.cta || 'Lưu'}</button>
    ${s.onDelete ? `<button class="btn danger" data-act="form-del">${s.confirmDel ? 'Chạm lần nữa để xóa' : s.deleteLabel || 'Xóa'}</button>` : ''}`;
}
const leafCats = (type) => CATEGORIES.filter((c) => c.type === type).flatMap((p) => p.children.length ? p.children.map((c) => ({ v: c.id, l: `${c.icon || p.icon} ${esc(c.name)}` })) : [{ v: p.id, l: `${p.icon} ${esc(p.name)}` }]);
const walletOpts = (filter = () => true) => () => ORDERED_WALLETS().filter(filter).map((w) => ({ v: w.id, l: `${w.icon} ${esc(w.name)}` }));

// Chỉ sửa phần của mình trong ví có chứa tiền cầm hộ
function walletOwnForm(w) {
  const cur = balance(w.id), held = physBalance(w.id) - cur;
  openForm({
    title: `Của bạn trong ${w.name}`,
    values: { currency: w.currency, current: cur },
    fields: [{ key: 'current', label: 'Số tiền của bạn', type: 'money', zero: true, signed: true, hint: `Chỉ sửa phần của bạn. Tiền cầm hộ (${money(held, w.currency)}) giữ nguyên, tổng ${esc(w.name)} thay đổi theo.` }],
    onSave: (v) => { saveRow('Wallets', { ...w, initial: w.initial + (Number(v.current) || 0) - cur }); },
  });
}
function walletForm(w, preset = {}) {
  // Ví chứa tiền cầm hộ: số dư ở đây là cả ví; tiền cầm hộ giữ nguyên, phần chênh tính vào phần của mình
  const hosted = w ? hostedIn(w.id) : [];
  const cur = w ? (hosted.length ? physBalance(w.id) : balance(w.id)) : 0;
  const used = w && (TX.some((t) => t.wallet === w.id || t.to === w.id));
  openForm({
    title: w ? `Sửa ví ${w.name}` : 'Thêm ví',
    values: w ? { name: w.name, icon: w.icon, currency: w.currency, kind: kindHeld(w.kind) ? 'held' : w.kind || 'spend', host: hostOf(w), current: cur } : { icon: '👛', currency: 'VND', kind: 'spend', host: '', current: 0, ...preset },
    fields: [
      { key: 'name', label: 'Tên ví', ph: 'Ví dụ: Techcombank' },
      { key: 'icon', label: 'Biểu tượng (emoji)', max: 4 },
      { key: 'kind', label: 'Loại ví', type: 'chips', options: () => [{ v: 'spend', l: 'Chi tiêu' }, { v: 'saving', l: '🐷 Tiết kiệm' }, { v: 'held', l: '🤲 Giữ hộ' }] },
      { key: 'host', label: 'Tiền này nằm ở đâu', type: 'chips', show: (v) => v.kind === 'held', options: () => [{ v: '', l: '👛 Ví riêng' }, ...WALLETS.filter((x) => !kindHeld(x.kind) && x.id !== w?.id).map((x) => ({ v: x.id, l: `${x.icon} Trong ${esc(x.name)}` }))] },
      { key: 'currency', label: 'Tiền tệ', type: 'chips', options: () => [{ v: 'VND', l: 'VNĐ' }, { v: 'USD', l: 'USD' }], show: (v) => !used && !(v.kind === 'held' && v.host) },
      { key: 'current', label: hosted.length ? `Số dư hiện tại (cả ví)` : 'Số dư hiện tại', type: 'money', zero: true, signed: true, hint: hosted.length ? `Tổng tiền thật trong ví, gồm cả tiền cầm hộ (${money(cur - balance(w.id), w.currency)}). Tiền cầm hộ giữ nguyên, phần "Của bạn" tự tính lại.` : w ? 'Sửa số này để khớp với số dư thật, app tự điều chỉnh số dư ban đầu.' : 'Số tiền đang có trong ví lúc bắt đầu dùng app.' },
    ],
    onSave: (v) => {
      if (!v.name?.trim()) return 'Nhập tên ví';
      if (w && hostedIn(w.id).length && v.kind === 'held') return 'Ví đang chứa khoản cầm hộ, không đổi thành ví giữ hộ được';
      const kind = v.kind === 'held' ? (v.host ? 'held:' + v.host : 'held') : v.kind === 'saving' ? 'saving' : 'spend';
      if (v.kind === 'held' && v.host) v.currency = walletOf(v.host).currency; // khoản cầm hộ dùng tiền tệ của ví chứa nó
      if (w) {
        const initial = w.initial + (Number(v.current) || 0) - cur;
        saveRow('Wallets', { ...w, name: v.name.trim(), icon: v.icon || '👛', currency: v.currency, kind, initial });
      } else {
        saveRow('Wallets', { id: uid().slice(0, 8), name: v.name.trim(), icon: v.icon || '👛', currency: v.currency, kind, initial: Number(v.current) || 0, order: WALLETS.length + 1 });
      }
    },
    onDelete: w ? () => {
      if (hostedIn(w.id).length) return 'Ví đang chứa khoản cầm hộ, xóa hoặc chuyển khoản đó trước';
      if (used || GOALS.some((g) => g.wallet === w.id) || RECURRING.some((r) => r.wallet === w.id || r.to === w.id) || balance(w.id)) {
        if (!walletMoveTargets(w).length) return GOALS.some((g) => g.wallet === w.id) ? 'Cần một ví tiết kiệm khác cùng tiền tệ để nhận mục tiêu' : 'Cần một ví khác cùng tiền tệ để gộp vào';
        return { next: () => openSheet({ kind: 'walletMove', id: w.id, target: null }) };
      }
      removeRow('Wallets', w.id);
    } : null,
  });
}
function goalForm(g) {
  const savingW = SAVING_WALLETS();
  if (!savingW.length) return walletForm(null, { kind: 'saving', icon: '🐷', name: 'Tiết kiệm' });
  openForm({
    title: g ? 'Sửa mục tiêu' : 'Mục tiêu mới',
    values: g ? { ...g } : { icon: '🎯', wallet: savingW[0].id, initial: 0 },
    fields: [
      { key: 'name', label: 'Tên mục tiêu', ph: 'Ví dụ: Mua xe máy' },
      { key: 'icon', label: 'Biểu tượng (emoji)', max: 4 },
      { key: 'target', label: 'Số tiền cần', type: 'money' },
      { key: 'wallet', label: 'Nằm trong ví tiết kiệm', type: 'chips', options: walletOpts((w) => w.kind === 'saving') },
      { key: 'initial', label: 'Đã có sẵn', type: 'money', zero: true, hint: 'Phần tiền đã nằm trong ví tiết kiệm dành cho mục tiêu này (lấy từ phần chưa phân bổ).', show: () => !g },
      { key: 'deadline', label: 'Hạn (không bắt buộc)', type: 'month' },
    ],
    onSave: (v) => {
      if (!v.name?.trim()) return 'Nhập tên mục tiêu';
      if (!(v.target > 0)) return 'Nhập số tiền cần';
      if (!g && v.initial > unallocated(v.wallet)) return `Ví chỉ còn ${vnd(unallocated(v.wallet))} chưa phân bổ`;
      saveRow('Goals', { id: g ? g.id : uid().slice(0, 8), name: v.name.trim(), icon: v.icon || '🎯', target: v.target, wallet: v.wallet, initial: g ? g.initial : v.initial || 0, deadline: v.deadline || '' });
    },
    onDelete: g ? () => {
      removeRow('Goals', g.id);
    } : null,
  });
}
function recForm(r) {
  const thisMonth = TODAY.slice(0, 7), today = Number(TODAY.slice(8));
  openForm({
    title: r ? 'Sửa khoản định kỳ' : 'Khoản định kỳ mới',
    values: r ? { ...r } : { type: 'expense', mode: 'auto', wallet: defWallet('bank'), to: SAVING_WALLETS()[0]?.id || defWallet('cash'), day: 1, goal: '' },
    fields: [
      { key: 'name', label: 'Tên', ph: 'Ví dụ: Tiền nhà' },
      { key: 'type', label: 'Loại', type: 'chips', options: () => [{ v: 'expense', l: 'Chi' }, { v: 'income', l: 'Thu' }, { v: 'transfer', l: 'Chuyển ví / góp tiết kiệm' }] },
      { key: 'amount', label: 'Số tiền', type: 'money' },
      { key: 'cat', label: 'Danh mục', type: 'chips', options: (v) => leafCats(v.type), show: (v) => v.type !== 'transfer' },
      { key: 'wallet', label: 'Ví', type: 'chips', options: walletOpts() },
      { key: 'to', label: 'Sang ví', type: 'chips', options: walletOpts(), show: (v) => v.type === 'transfer' },
      { key: 'goal', label: 'Góp vào mục tiêu', type: 'chips', options: (v) => [{ v: '', l: '◌ Không gắn' }, ...GOALS.filter((g) => g.wallet === v.to).map((g) => ({ v: g.id, l: `${g.icon} ${esc(g.name)}` }))], show: (v) => v.type === 'transfer' && isSaving(v.to) },
      { key: 'day', label: 'Ngày trong tháng (1–31)', type: 'number', hint: 'Tháng nào ít ngày hơn thì chạy vào ngày cuối tháng.' },
      { key: 'mode', label: 'Cách chạy', type: 'chips', options: () => [{ v: 'auto', l: 'Tự ghi lúc 6h sáng' }, { v: 'remind', l: 'Chỉ nhắc qua email' }] },
    ],
    onSave: (v) => {
      if (!v.name?.trim()) return 'Nhập tên';
      if (!(v.amount > 0)) return 'Nhập số tiền';
      const day = Math.round(Number(v.day));
      if (!(day >= 1 && day <= 31)) return 'Ngày phải từ 1 đến 31';
      if (v.type === 'transfer' && v.wallet === v.to) return 'Ví gửi và ví nhận phải khác nhau';
      if (v.type !== 'transfer' && leafCats(v.type).every((o) => o.v !== v.cat)) return 'Chọn danh mục';
      saveRow('Recurring', {
        id: r ? r.id : uid().slice(0, 8), name: v.name.trim(), type: v.type, amount: v.amount, wallet: v.wallet,
        to: v.type === 'transfer' ? v.to : '', cat: v.type === 'transfer' ? '' : v.cat,
        goal: v.type === 'transfer' && isSaving(v.to) ? v.goal || '' : '', day, mode: v.mode,
        // không tự ghi bù cho tháng này nếu ngày đã qua lúc tạo
        lastRun: r ? r.lastRun : (day <= today ? thisMonth : ''),
      });
    },
    onDelete: r ? () => { removeRow('Recurring', r.id); } : null,
  });
}
// Ví dùng cho vay nợ: ví VNĐ theo thứ tự đã xếp, thêm lựa chọn không ghi vào ví
const debtWalletOpts = () => [...ORDERED_WALLETS().filter((w) => w.currency === 'VND').map((w) => ({ v: w.id, l: `${w.icon} ${esc(w.name)} · ${short(balance(w.id))}` })), { v: 'none', l: '◌ Không ghi vào ví' }];
const debtDefWallet = () => (SPEND_WALLETS().find((w) => w.currency === 'VND') || {}).id || 'none';
function debtTx(debtId, dir, amount, wallet, note) {
  saveRow('Transactions', { id: uid(), date: TODAY, type: 'debt', amount, wallet, to: '', cat: '', goal: 'debt:' + debtId, goalDir: dir, note });
}
function debtForm(d) {
  openForm({
    title: d ? `Sửa: ${d.person}` : 'Khoản vay / nợ mới',
    values: d ? { ...d } : { kind: S.debtTab, paid: 0, wallet: debtDefWallet() },
    fields: [
      { key: 'kind', label: 'Loại', type: 'chips', options: () => [{ v: 'lend', l: '🤝 Mình cho vay' }, { v: 'borrow', l: '🧾 Mình đi vay' }] },
      { key: 'person', label: 'Người', ph: 'Tên người' },
      { key: 'amount', label: 'Số tiền', type: 'money' },
      { key: 'paid', label: 'Đã trả', type: 'money', zero: true, show: () => !!d },
      { key: 'wallet', label: 'Tiền đi từ ví / về ví nào?', type: 'chips', options: debtWalletOpts, show: () => !d },
      { key: 'due', label: 'Hạn trả (không bắt buộc)', type: 'date' },
      { key: 'note', label: 'Ghi chú', ph: 'Ví dụ: mượn sửa xe' },
    ],
    onSave: (v) => {
      if (!v.person?.trim()) return 'Nhập tên người';
      if (!(v.amount > 0)) return 'Nhập số tiền';
      const id = d ? d.id : uid().slice(0, 8), person = v.person.trim();
      saveRow('Debts', { id, kind: v.kind, person, amount: v.amount, paid: Math.min(v.amount, v.paid || 0), due: v.due || '', note: (v.note || '').trim() });
      if (!d && v.wallet && v.wallet !== 'none') debtTx(id, v.kind === 'lend' ? 'out' : 'in', v.amount, v.wallet, v.kind === 'lend' ? `Cho ${person} vay` : `Vay ${person}`);
      S.debtTab = v.kind;
    },
    onDelete: d ? () => { removeRow('Debts', d.id); } : null,
  });
}
function catForm(c, parentIdArg, typeArg) {
  const row = c ? CAT_ROWS.find((x) => x.id === c) : null;
  const parent = row ? row.parent : parentIdArg || '';
  const isParent = !parent;
  const pRow = parent ? CAT_ROWS.find((x) => x.id === parent) : null;
  openForm({
    title: row ? 'Sửa danh mục' : isParent ? 'Danh mục mới' : `Mục con của ${pRow?.name}`,
    values: row ? { name: row.name, icon: row.icon } : { icon: isParent ? '📦' : '' },
    intro: !isParent ? `Biểu tượng để trống thì app tự chọn theo tên (hoặc dùng ${pRow?.icon || ''} của ${esc(pRow?.name || '')}).` : '',
    fields: [
      { key: 'name', label: 'Tên' },
      { key: 'icon', label: 'Biểu tượng (emoji)', max: 4, ph: isParent ? '' : (guessIcon(row?.name) || pRow?.icon) },
    ],
    onSave: (v) => {
      if (!v.name?.trim()) return 'Nhập tên';
      const icon = (v.icon || '').trim() || (isParent ? '📦' : '');
      if (row) { saveRow('Categories', { ...row, name: v.name.trim(), icon }); return; }
      const type = isParent ? typeArg : pRow.type;
      const siblings = CAT_ROWS.filter((x) => x.parent === parent);
      saveRow('Categories', { id: uid().slice(0, 8), parent, name: v.name.trim(), icon, type, order: siblings.length + 1 });
    },
    onDelete: row ? () => {
      if (CAT_ROWS.some((x) => x.parent === row.id)) return 'Xóa các mục con trước';
      if (TX.some((t) => t.cat === row.id) || RECURRING.some((r) => r.cat === row.id)) return { next: () => openSheet({ kind: 'catMove', id: row.id, target: null, newName: '', newIcon: '' }) };
      removeRow('Categories', row.id);
    } : null,
  });
}

// --- Xóa danh mục đang có giao dịch: chuyển giao dịch sang mục khác (hoặc mục con mới) rồi xóa ---
// --- Xóa ví đã dùng: gộp giao dịch, định kỳ, mục tiêu và số dư sang ví khác ---
function walletMoveTargets(w) {
  const needSaving = GOALS.some((g) => g.wallet === w.id);
  return ORDERED_WALLETS().filter((x) => x.id !== w.id && x.currency === w.currency && hostOf(x) !== w.id && (!needSaving || x.kind === 'saving'));
}
function sheetWalletMove() {
  const s = S.sheet, w = walletOf(s.id);
  if (!w) return '';
  const nTx = TX.filter((t) => t.wallet === w.id || t.to === w.id).length;
  const nRec = RECURRING.filter((r) => r.wallet === w.id || r.to === w.id).length;
  const nGoal = GOALS.filter((g) => g.wallet === w.id).length;
  const b = balance(w.id);
  const parts = [nTx && `${nTx} giao dịch`, nRec && `${nRec} khoản định kỳ`, nGoal && `${nGoal} mục tiêu`].filter(Boolean).join(', ');
  const tg = s.target ? walletOf(s.target) : null;
  const chip = (x) => `<button class="chip accent ${s.target === x.id ? 'on' : ''}" data-act="wm-pick" data-v="${x.id}">${x.icon} ${esc(x.name)} · ${short(kindHeld(x.kind) ? balance(x.id) : physBalance(x.id))}</button>`;
  return `
    <div class="sheet-head"><h3>Xóa ${w.icon} ${esc(w.name)}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <p class="muted" style="margin:0 0 4px;font-size:13.5px">Ví đang có ${parts || 'số dư'}${b ? ` và số dư <b class="num">${money(b, w.currency)}</b>` : ''}. Chọn ví để gộp vào, lịch sử Thu/Chi giữ nguyên.</p>
    <div class="field-label">Gộp vào ví</div>
    <div class="chips" style="flex-wrap:wrap">${walletMoveTargets(w).map(chip).join('')}</div>
    ${tg ? `<p class="note-box">Sau khi gộp: ${tg.icon} ${esc(tg.name)} thêm ${money(b, w.currency)}${isHeld(w.id) && !isHeld(tg.id) ? '. Lưu ý: tiền cầm hộ gộp vào ví của bạn sẽ được tính là tiền của bạn.' : ''}</p>` : ''}
    <button class="btn danger" style="margin-top:16px" data-act="wm-save" ${s.target ? '' : 'disabled'}>Gộp ${tg ? 'vào ' + esc(tg.name) : ''} và xóa ${esc(w.name)}</button>`;
}
function walletMoveSave() {
  const s = S.sheet, w = walletOf(s.id), tg = walletOf(s.target);
  if (!w || !tg) return;
  const b = balance(w.id);
  let n = 0;
  for (const t of TX.filter((x) => x.wallet === w.id || x.to === w.id)) {
    const nt = { ...t, wallet: t.wallet === w.id ? tg.id : t.wallet, to: t.to === w.id ? tg.id : t.to };
    // Chuyển qua lại giữa 2 ví vừa gộp thì thành vô nghĩa: xóa (trừ phân bổ mục tiêu trong ví tiết kiệm)
    if (nt.type === 'transfer' && nt.wallet === nt.to && !nt.goal) { removeRow('Transactions', t.id); continue; }
    saveRow('Transactions', nt); n++;
  }
  for (const r of RECURRING.filter((x) => x.wallet === w.id || x.to === w.id)) saveRow('Recurring', { ...r, wallet: r.wallet === w.id ? tg.id : r.wallet, to: r.to === w.id ? tg.id : r.to });
  for (const g of GOALS.filter((x) => x.wallet === w.id)) saveRow('Goals', { ...g, wallet: tg.id });
  saveRow('Wallets', { ...tg, initial: Number(tg.initial || 0) + Number(w.initial || 0) });
  removeRow('Wallets', w.id);
  closeSheet(); render();
  toast(`Đã gộp ${w.name} vào ${tg.name}${b ? ' · +' + short(b) : ''}`);
}
function sheetCatMove() {
  const s = S.sheet, row = CAT_ROWS.find((x) => x.id === s.id);
  if (!row) return '';
  const nTx = TX.filter((t) => t.cat === row.id).length, nRec = RECURRING.filter((r) => r.cat === row.id).length;
  const parent = row.parent;
  const opts = leafCats(row.type).filter((o) => o.v !== row.id);
  if (parent) { // mục con: thêm lựa chọn "Chung" (danh mục cha) và đưa các mục cùng cha lên đầu
    const pr = CATEGORIES.find((c) => c.id === parent);
    const sib = pr.children.map((c) => c.id);
    opts.sort((a, b) => sib.includes(b.v) - sib.includes(a.v));
    opts.unshift({ v: parent, l: `${pr.icon} Chung · ${esc(pr.name)}` });
  }
  const chip = (o) => `<button class="chip accent ${s.target === o.v ? 'on' : ''}" data-act="cm-pick" data-v="${esc(o.v)}">${o.l}</button>`;
  const newChip = parent ? `<button class="chip ${s.target === '__new' ? 'on' : ''}" data-act="cm-pick" data-v="__new" style="${s.target === '__new' ? '' : 'color:var(--accent)'}">+ Mục con mới</button>` : '';
  const newBox = s.target === '__new' ? `<div class="two" style="margin-top:10px;grid-template-columns:64px 1fr">
      <input id="cm-icon" class="input" placeholder="${esc(cat(parent).icon)}" maxlength="4" value="${esc(s.newIcon)}" autocomplete="off" style="text-align:center">
      <input id="cm-name" class="input" placeholder="Tên mục con mới" value="${esc(s.newName)}" autocomplete="off"></div>` : '';
  const what = `${nTx} giao dịch${nRec ? ` và ${nRec} khoản định kỳ` : ''}`;
  return `
    <div class="sheet-head"><h3>Xóa ${esc(row.icon || cat(row.id).icon)} ${esc(row.name)}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <p class="muted" style="margin:0 0 4px;font-size:13.5px">Đang có ${what} dùng mục này. Chọn nơi chuyển sang trước khi xóa.</p>
    <div class="field-label">Chuyển sang</div>
    <div class="chips" style="flex-wrap:wrap">${opts.map(chip).join('')}${newChip}</div>
    ${newBox}
    <button class="btn danger" style="margin-top:16px" data-act="cm-save" ${s.target ? '' : 'disabled'}>Chuyển ${what} và xóa</button>`;
}

// --- Budget editor: bù trừ với nhiều danh mục, mỗi mục tăng hoặc giảm tùy ý ---
// S.sheet.offsets = {catId: mức thay đổi của mục đó (âm = bớt, dương = thêm)}; S.sheet.manual = [catId đã tự chỉnh]
// Hạn mức mục đang sửa = hạn mức cũ − tổng thay đổi các mục (tổng ngân sách giữ nguyên)
const OFF_STEP = 100000;
function budgetDelta() { return S.sheet.value - budgetOf(S.sheet.cat); }
function offsetIds() { return Object.keys(S.sheet.offsets || {}); }
function offSum() { return offsetIds().reduce((a, id) => a + (S.sheet.offsets[id] || 0), 0); }
// Sửa hạn mức chính → chia phần chênh cho các mục chưa tự chỉnh (chia đều; bớt thì không quá hạn mức của mục)
function offsetSpread() {
  const s = S.sheet, ids = offsetIds();
  const manual = ids.filter((id) => (s.manual || []).includes(id));
  const auto0 = ids.filter((id) => !manual.includes(id));
  auto0.forEach((id) => { s.offsets[id] = 0; });
  const target = -budgetDelta() - manual.reduce((a, id) => a + (s.offsets[id] || 0), 0);
  const dir = Math.sign(target);
  let rest = Math.abs(target), auto = auto0;
  const room = (id) => dir < 0 ? budgetOf(id) + s.offsets[id] : Infinity;
  while (rest > 0 && auto.length) {
    const each = Math.ceil(rest / auto.length / 1000) * 1000;
    const next = [];
    for (const id of auto) {
      const m = Math.max(0, Math.min(each, rest, room(id)));
      s.offsets[id] += dir * m; rest -= m;
      if (room(id) > 0) next.push(id);
      if (rest <= 0) break;
    }
    auto = next;
  }
}
// Chỉnh một mục (bàn phím hoặc −/+) → hạn mức chính tự tính lại
function offsetSet(id, change) {
  const s = S.sheet;
  s.offsets[id] = Math.round(change) || 0;
  offsetIds().forEach((x) => { if (!s.manual.includes(x)) s.manual.push(x); });
  s.value = Math.max(0, budgetOf(s.cat) - offSum());
}
function budgetCalc() {
  const s = S.sheet, spent = spentByParent(TODAY.slice(0, 7));
  const old = budgetOf(s.cat), newVal = s.value, delta = newVal - old;
  const os = offsetIds().map((id) => {
    const c = CATEGORIES.find((x) => x.id === id), amt = s.offsets[id] || 0, oOld = budgetOf(id);
    return { c, amt, oOld, oNew: oOld + amt };
  }).filter((o) => o.c);
  const totalChange = delta + os.reduce((a, o) => a + o.amt, 0);
  const bad = os.find((o) => o.oNew < 0);
  const error = bad ? `${bad.c.name} chỉ có hạn mức ${vnd(bad.oOld)}, không bớt được ${vnd(-bad.amt)}` : null;
  return { s, spent, old, newVal, delta, os, totalChange, error };
}
function offsetLabel() {
  const d = budgetDelta(), n = offsetIds().length;
  const base = d > 0 ? `Lấy bù ${short(d)} từ danh mục` : d < 0 ? `Trả ${short(-d)} dư về danh mục` : 'Bù trừ với danh mục';
  return base + (n ? ` · đã chọn ${n}` : ' · chọn được nhiều');
}
function budgetPreview() {
  const r = budgetCalc();
  const p = CATEGORIES.find((c) => c.id === r.s.cat);
  if (r.delta === 0 && !r.os.length) return '<p class="note-box">Nhập hạn mức mới, hoặc chọn danh mục rồi bấm − / + để chuyển tiền qua lại.</p>';
  const stateTag = (spent, lim) => spent > lim ? `<span class="tag over">Vượt ${short(spent - lim)}</span>` : lim && spent / lim >= 0.8 ? '<span class="tag warn">Gần hết</span>' : '<span class="tag ok">Ổn</span>';
  const total = EXP_PARENTS().reduce((s, c) => s + budgetOf(c.id), 0);
  // Tên + tag hạn mức mới, dòng dưới: đã dùng bao nhiêu + tình trạng
  const nameLine = (c, b) => `<span class="off-title">${c.icon} ${c.name}<span class="tag gray limit-tag num">${nf.format(Math.max(0, b))}</span></span>`;
  const usedLine = (c, b) => `<small class="num">Đã dùng ${short(r.spent[c.id] || 0)} ${b < 0 ? '' : stateTag(r.spent[c.id] || 0, b)}</small>`;
  const offRow = (o) => `<div class="off-row">
      <span class="off-name">${nameLine(o.c, o.oNew)}${usedLine(o.c, o.oNew)}</span>
      <span class="off-ctl">
        <button type="button" class="step" data-act="b-step" data-id="${o.c.id}" data-d="-1" aria-label="Giảm ngân sách ${o.c.name}">−</button>
        <button type="button" class="money-show off-amt ${o.amt < 0 ? 'exp' : o.amt > 0 ? 'inc' : 'zero'}" data-for="off-${o.c.id}"><span class="num">${o.amt < 0 ? '−' : o.amt > 0 ? '+' : ''}${nf.format(Math.abs(o.amt))}</span></button>
        <button type="button" class="step" data-act="b-step" data-id="${o.c.id}" data-d="1" aria-label="Tăng ngân sách ${o.c.name}">+</button>
      </span>
      <input id="off-${o.c.id}" class="off-input" data-id="${o.c.id}" type="hidden" value="${Math.abs(o.amt)}">
    </div>`;
  return `<div class="card list kv preview">
      <div class="off-row"><span class="off-name">${nameLine(p, r.newVal)}${usedLine(p, r.newVal)}</span></div>
      ${r.os.map(offRow).join('')}
      <div><span>Tổng ngân sách</span><span class="num">${r.totalChange === 0 ? 'Giữ nguyên ' + short(total) : `${short(total)} → <b>${short(total + r.totalChange)}</b>`}</span></div>
    </div>
    ${r.error ? `<p class="note-box exp">${r.error}</p>` : ''}`;
}
function sheetBudget() {
  const s = S.sheet, p = CATEGORIES.find((c) => c.id === s.cat);
  const spent = spentByParent(TODAY.slice(0, 7));
  const others = EXP_PARENTS().filter((c) => c.id !== s.cat);
  const on = (id) => id ? id in (s.offsets || {}) : !offsetIds().length;
  const chip = (id, label) => `<button class="chip accent ${on(id) ? 'on' : ''}" data-act="b-offset" data-id="${id}">${label}</button>`;
  return `
    <div class="sheet-head"><h3>${p.icon} Ngân sách ${p.name}</h3><button class="icon-btn" data-act="close-sheet-btn" aria-label="Đóng">${I.close}</button></div>
    <p class="muted num" style="margin:0 0 8px;font-size:13.5px">Đã chi tháng này ${vnd(spent[s.cat] || 0)} · hạn mức hiện tại ${vnd(budgetOf(s.cat))}</p>
    <div class="amount-box"><div class="amt-wrap"><input id="amt-input" class="num" inputmode="none" readonly placeholder="0" value="${fmtInput(s.value, 'VND')}" autocomplete="off"><span class="cur">₫</span></div></div>
    ${(spent[s.cat] || 0) > budgetOf(s.cat) ? `<button class="fit-btn" data-act="b-fit" data-v="${Math.ceil((spent[s.cat] || 0) / 50000) * 50000}">Tăng vừa đủ để hết vượt: ${vnd(Math.ceil((spent[s.cat] || 0) / 50000) * 50000)}</button>` : ''}
    <div class="field-label" id="offset-label">${offsetLabel()}</div>
    <div class="chips" style="flex-wrap:wrap">
      ${chip('', 'Không chọn')}
      ${others.map((c) => { const left = budgetOf(c.id) - (spent[c.id] || 0); return chip(c.id, `${c.icon} ${c.name} · ${left >= 0 ? 'dư ' + short(left) : 'vượt ' + short(-left)}`); }).join('')}
    </div>
    <div id="budget-preview" style="margin-top:14px">${budgetPreview()}</div>
    <button class="btn" data-act="budget-save">Lưu</button>`;
}
function refreshBudget() {
  const a = $('#amt-input');
  if (a) { a.value = fmtInput(S.sheet.value, 'VND'); sizeAmount(a); }
  $('#budget-preview').innerHTML = budgetPreview(); $('#offset-label').textContent = offsetLabel();
}

// ---------- Toast ----------
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

// ---------- Events ----------
const ACT = {
  pin: (d) => pressPin(d.k),
  go: (d) => { S.route = d.r; S.bMonth = ''; render(); window.scrollTo(0, 0); },
  notices: () => openNotices(),
  'notice-budget': (d) => openSheet({ kind: 'catDetail', cat: d.id, month: TODAY.slice(0, 7) }),
  'notice-wallets': () => { closeSheet(); ACT.sub({ r: 'wallets' }); },
  'notice-week': (d) => { closeSheet(); S.month = d.id; ACT.go({ r: 'txns' }); },
  'notice-month': (d) => { closeSheet(); S.route = 'budget'; S.bMonth = d.id; render(); window.scrollTo(0, 0); },
  'push-toggle': async () => {
    if (S.pushBusy) return;
    const st = pushState(), redraw = () => { if (!S.unlocked) return; render(); if (S.sheet?.kind === 'notices') renderSheet(false); };
    if (st === 'unsupported') return toast('Hãy mở app từ icon trên màn hình chính');
    if (st === 'denied') return toast('Bật lại trong Cài đặt iPhone → Thông báo → MidKCoin');
    S.pushBusy = true;
    let err;
    try { const job = st === 'on' ? pushDisable() : pushEnable(); redraw(); err = await job; }
    catch (e) { err = 'Lỗi: ' + e.message; if (e instanceof AuthError) { S.pushBusy = false; return onAuthExpired(); } }
    S.pushBusy = false; lastIconBadge = null; redraw();
    toast(err || (st === 'on' ? 'Đã tắt thông báo ngoài app' : 'Đã bật thông báo ngoài app'));
  },
  'push-test': async () => {
    if (!navigator.onLine) return toast('Cần có mạng');
    toast('Đang gửi…');
    try { const r = await api('pushTest'); toast(r.ok ? 'Đã gửi, chờ vài giây nhé' : r.error); } catch (e) { toast('Lỗi: ' + e.message); }
  },
  // Nhớ tab đã mở trang con, để nút Quay lại về đúng chỗ (vd. Tổng quan → Mục tiêu → Tổng quan)
  sub: (d) => { if (!SUBS[S.route]) S.backTo = S.route; S.route = d.r; render(); window.scrollTo(0, 0); },
  back: () => { S.route = S.backTo || 'more'; render(); window.scrollTo(0, 0); },
  add: (d) => openAdd(d.type || 'expense'),
  'close-sheet': (d, el, e) => { if (e.target === el) closeSheet(); },
  'close-sheet-btn': () => closeSheet(),
  'f-type': (d) => {
    const f = S.form; if (f.type === d.t) return;
    f.type = d.t; f.cat = null; f.parent = null;
    if (d.t === 'transfer' && f.wallet === f.to) f.to = WALLETS.find((w) => w.id !== f.wallet).id;
    renderSheet(false);
  },
  'f-parent': (d) => {
    const f = S.form, p = CATEGORIES.find((c) => c.id === d.id);
    f.parent = d.id;
    f.cat = p.children.length ? (p.children.some((c) => c.id === f.cat) ? f.cat : p.children[0].id) : p.id;
    renderSheet(false);
  },
  'f-cat': (d) => { S.form.cat = d.id; renderSheet(false); },
  'f-note': () => noteOpen(),
  'f-wallet': (d) => { S.form.wallet = d.id; S.form.walletSet = true; if (S.form.type === 'transfer') S.form.goal = null; renderSheet(false); },
  'f-to': (d) => { S.form.to = d.id; S.form.goal = null; renderSheet(false); },
  'f-goal': (d) => { S.form.goal = d.id || null; renderSheet(false); },
  'f-quick': (d) => { S.form.amount = Number(d.v); S.form.suggested = false; renderSheet(false); },
  save: () => saveForm(),
  tx: (d) => openSheet({ kind: 'tx', id: d.id }),
  'tx-edit': (d) => {
    const t = TX.find((x) => x.id === d.id);
    openAdd(t.type === 'expense' && t.to ? 'transfer' : t.type, { amount: t.amount, cat: t.cat || null, parent: t.cat ? parentId(t.cat) : null, wallet: t.wallet, to: t.to || defWallet('cash'), goal: t.goal || null, date: t.date, note: t.note, editId: t.id });
  },
  'tx-del': (d) => {
    if (!S.sheet.confirmDel) { S.sheet.confirmDel = true; return renderSheet(false); }
    removeRow('Transactions', d.id);
    closeSheet(); render(); toast('Đã xóa giao dịch');
  },
  month: (d) => { S.month = shiftMonth(S.month, Number(d.dir)); render(); },
  filter: (d) => { S.filter = d.f; $('#txlist').innerHTML = txListHtml(); document.querySelectorAll('[data-act="filter"]').forEach((c) => c.classList.toggle('on', c.dataset.f === d.f)); },
  'debt-tab': (d) => { S.debtTab = d.t; render(); },
  'cd-filter': (d) => { S.sheet.child = d.id && d.id !== S.sheet.child ? d.id : null; renderSheet(false); },
  'budget-detail': (d) => openSheet({ kind: 'catDetail', cat: d.cat, month: budgetMonth() }),
  'what-if': () => openSheet({ kind: 'whatIf', month: budgetMonth(), off: {}, open: {} }),
  'wi-open': (d) => { S.sheet.open[d.k] = !S.sheet.open[d.k]; renderSheet(false); },
  'wi-tx': (d) => { S.sheet.off[d.id] = !S.sheet.off[d.id]; renderSheet(false); },
  'wi-tick': (d) => {
    const items = wiFind(d.k), on = !items.every((t) => S.sheet.off[t.id]);
    items.forEach((t) => { S.sheet.off[t.id] = on; });
    renderSheet(false);
  },
  'wi-clear': () => { S.sheet.off = {}; renderSheet(false); },
  'b-month': (d) => { const m = shiftMonth(budgetMonth(), Number(d.dir)); S.bMonth = m < TODAY.slice(0, 7) ? m : ''; render(); },
  balance: () => openSheet({ kind: 'balance' }),
  'bal-goal': (d) => {
    const g = goalOf(d.id), net = balanceInfo().net;
    const src = [...SPEND_WALLETS()].filter((w) => w.currency === 'VND').sort((a, b) => balance(b.id) - balance(a.id))[0]?.id || defWallet('bank');
    openSheet({ kind: 'goal', goal: g.id, mode: d.mode, src, value: d.mode === 'in' ? net : Math.min(-net, goalSaved(g)) });
  },
  'bal-wallet': (d) => {
    const net = balanceInfo().net;
    const spend = [...SPEND_WALLETS()].filter((w) => w.currency === 'VND').sort((a, b) => balance(b.id) - balance(a.id))[0]?.id || defWallet('bank');
    if (d.mode === 'in') openAdd('transfer', { amount: net, wallet: spend, to: d.id, note: 'Để dành phần dư' });
    else openAdd('transfer', { amount: Math.min(-net, unallocated(d.id)), wallet: d.id, to: spend, note: 'Bù thiếu từ tiết kiệm' });
  },
  'bal-cut': (d) => {
    const net = balanceInfo().net, limit = budgetOf(d.cat), spent = spentByParent(TODAY.slice(0, 7))[d.cat] || 0;
    openSheet({ kind: 'budget', cat: d.cat, value: Math.max(spent, limit + net), offsets: {}, manual: [] });
  },
  'bal-even': () => {
    const cuts = evenCut(-balanceInfo().net);
    cuts.forEach((c) => saveRow('Budgets', { cat: c.p.id, amount: c.limit - c.cut }));
    render(); renderSheet(false);
    toast(`Đã giảm ngân sách ${cuts.length} danh mục`);
  },
  'budget-edit': (d) => {
    const p = CATEGORIES.find((c) => c.id === d.cat);
    openSheet({ kind: 'budget', cat: p.id, value: budgetOf(p.id), offsets: {}, manual: [] });
  },
  'goal-move': (d) => {
    const g = goalOf(d.id);
    const rec = RECURRING.find((r) => r.goal === g.id);
    const src = d.mode === 'in' ? defWallet('bank') : 'unalloc';
    openSheet({ kind: 'goal', goal: g.id, mode: d.mode, src, value: d.mode === 'in' ? (rec ? rec.amount : 1000000) : 0 });
  },
  'g-src': (d) => { S.sheet.src = d.id; renderSheet(false); },
  'goal-save': () => {
    const s = S.sheet, r = goalCalc();
    if (!s.value) return toast('Nhập số tiền');
    if (r.error) return toast(r.error);
    const sw = r.g.wallet, other = s.src === 'unalloc' ? sw : s.src;
    saveRow('Transactions', { id: uid(), date: TODAY, type: 'transfer', amount: s.value,
      wallet: s.mode === 'in' ? other : sw, to: s.mode === 'in' ? sw : other,
      cat: '', note: `${s.mode === 'in' ? 'Góp' : 'Rút'}: ${r.g.name}`, goal: r.g.id, goalDir: s.mode });
    closeSheet(); render();
    const now = goalSaved(r.g);
    toast(s.mode === 'in' ? (now >= r.g.target ? '🎉 Bạn đã đạt mục tiêu!' : `Đã góp · còn ${short(r.g.target - now)} nữa`) : `Đã rút · mục tiêu còn ${short(now)}`);
  },
  'goal-use': (d) => {
    const g = goalOf(d.id);
    openAdd('expense', { amount: goalSaved(g), wallet: g.wallet, goal: g.id, note: g.name });
  },
  'debt-pay': (d) => {
    const x = DEBTS.find((y) => y.id === d.id);
    const left = x.amount - x.paid, lend = x.kind === 'lend';
    openForm({
      title: lend ? `${x.person} trả tiền` : `Trả ${x.person}`,
      intro: `Còn ${vnd(left)}. ${lend ? 'Chọn ví nhận tiền' : 'Chọn ví trả tiền'}, số dư ví sẽ ${lend ? 'cộng' : 'trừ'} theo. Không tính vào Thu/Chi tháng.`,
      values: { amount: left, wallet: debtDefWallet() },
      fields: [
        { key: 'amount', label: 'Số tiền', type: 'money' },
        { key: 'wallet', label: lend ? 'Nhận vào ví' : 'Trả từ ví', type: 'chips', options: debtWalletOpts },
      ],
      cta: lend ? 'Xác nhận đã nhận' : 'Xác nhận đã trả',
      onSave: (v) => {
        if (!(v.amount > 0)) return 'Nhập số tiền';
        const amt = Math.min(v.amount, left);
        if (!lend && v.wallet !== 'none' && amt > balance(v.wallet)) return `${walletOf(v.wallet).name} chỉ còn ${vnd(balance(v.wallet))}`;
        saveRow('Debts', { ...x, paid: x.paid + amt });
        if (v.wallet && v.wallet !== 'none') debtTx(x.id, lend ? 'in' : 'out', amt, v.wallet, lend ? `${x.person} trả nợ` : `Trả nợ ${x.person}`);
        const y = DEBTS.find((z) => z.id === x.id);
        toast((y.paid >= y.amount ? 'Đã tất toán' : 'Đã ghi nhận') + (v.wallet !== 'none' ? ` · ${lend ? '+' : '−'}${short(amt)} ${walletOf(v.wallet).name}` : ''));
      },
    });
  },
  'amt-save': () => {
    const v = S.sheet.value;
    if (!v) return toast('Nhập số tiền');
    const fn = S.sheet.onSave; closeSheet(); fn(v); render();
  },
  'b-fit': (d) => { S.sheet.value = Number(d.v); S.sheet.manual = []; offsetSpread(); renderSheet(false); },
  'b-offset': (d) => {
    const s = S.sheet;
    if (!d.id) { s.offsets = {}; s.manual = []; }
    else if (d.id in s.offsets) { delete s.offsets[d.id]; s.manual = s.manual.filter((x) => x !== d.id); }
    else s.offsets[d.id] = 0;
    offsetSpread(); renderSheet(false);
  },
  'b-step': (d) => {
    const cur = S.sheet.offsets[d.id] || 0, n = Number(d.d);
    offsetSet(d.id, n > 0 ? Math.floor(cur / OFF_STEP) * OFF_STEP + OFF_STEP : Math.ceil(cur / OFF_STEP) * OFF_STEP - OFF_STEP);
    renderSheet(false);
  },
  'budget-save': () => {
    const r = budgetCalc();
    const used = r.os.filter((o) => o.amt);
    if (r.delta === 0 && !used.length) return closeSheet();
    if (r.error) return toast(r.error);
    if (r.delta) saveRow('Budgets', { cat: S.sheet.cat, amount: r.newVal });
    used.forEach((o) => saveRow('Budgets', { cat: o.c.id, amount: o.oNew }));
    closeSheet(); render();
    const n = overBudgetList().length;
    toast(`Đã cập nhật ${used.length + (r.delta ? 1 : 0)} ngân sách` + (n ? ` · còn ${n} mục vượt` : ' · không còn mục nào vượt'));
  },
  'rec-now': (d) => {
    const r = RECURRING.find((x) => x.id === d.id);
    if (r.type === 'transfer') return openAdd('transfer', { amount: r.amount, wallet: r.wallet, to: r.to, goal: r.goal, note: r.name });
    openAdd(r.type, { amount: r.amount, cat: r.cat, parent: parentId(r.cat), wallet: r.wallet, note: r.name });
  },
  setting: (d) => { saveRow('Settings', { key: d.k, value: String(!setOn(d.k)) }); render(); },
  sync: async () => {
    if (!navigator.onLine) return toast(`Đang ngoại tuyến${pendingCount() ? ` · ${pendingCount()} thay đổi chờ đồng bộ` : ''}`);
    const ok = await pull();
    toast(ok ? 'Đã đồng bộ với Google Sheet' : SYNC.error ? 'Lỗi: ' + SYNC.error : 'Chưa đồng bộ được, sẽ thử lại');
  },
  lock: () => lockNow(),
  'ff-chip': (d) => { S.sheet.values[d.k] = d.v; renderSheet(false); },
  'form-save': async () => {
    const s = S.sheet;
    if (!s || s.busy) return;
    s.busy = true; renderSheet(false);
    let err;
    try { err = await s.onSave(s.values); } catch (e) { err = e instanceof AuthError ? 'Phiên hết hạn, hãy đăng nhập lại' : e.message; }
    if (S.sheet !== s) return;
    s.busy = false;
    if (err) { renderSheet(false); return toast(err); }
    closeSheet(); render();
    if (s.done) toast(s.done);
  },
  'form-del': () => {
    const s = S.sheet;
    if (!s.confirmDel) { s.confirmDel = true; return renderSheet(false); }
    const err = s.onDelete();
    if (err && typeof err === 'object') return err.next();
    if (err) { s.confirmDel = false; renderSheet(false); return toast(err); }
    closeSheet(); render(); toast('Đã xóa');
  },
  'wallet-new': (d) => walletForm(null, d.kind ? { kind: d.kind, icon: '🐷' } : {}),
  'wallet-edit': (d) => walletForm(walletOf(d.id)),
  'wallet-own': (d) => walletOwnForm(walletOf(d.id)),
  'goal-new': () => goalForm(null),
  'goal-edit': (d) => goalForm(goalOf(d.id)),
  'rec-new': () => recForm(null),
  'rec-edit': (d) => recForm(RECURRING.find((r) => r.id === d.id)),
  'debt-new': () => debtForm(null),
  'debt-edit': (d) => debtForm(DEBTS.find((x) => x.id === d.id)),
  'cat-new': (d) => catForm(null, d.parent, d.type),
  'wm-pick': (d) => { S.sheet.target = d.v; renderSheet(false); },
  'wm-save': () => walletMoveSave(),
  'cm-pick': (d) => { S.sheet.target = d.v; renderSheet(false); if (d.v === '__new') $('#cm-name')?.focus(); },
  'cm-save': () => {
    const s = S.sheet, row = CAT_ROWS.find((x) => x.id === s.id);
    if (!row || !s.target) return;
    let target = s.target;
    if (target === '__new') {
      const name = ($('#cm-name')?.value || s.newName).trim();
      if (!name) return toast('Nhập tên mục con mới');
      if (CAT_ROWS.some((x) => x.parent === row.parent && x.id !== row.id && x.name.toLowerCase() === name.toLowerCase())) return toast('Đã có mục con tên này');
      target = uid().slice(0, 8);
      saveRow('Categories', { id: target, parent: row.parent, name, icon: ($('#cm-icon')?.value || s.newIcon).trim(), type: row.type, order: CAT_ROWS.filter((x) => x.parent === row.parent).length + 1 });
    }
    let n = 0;
    for (const t of TX.filter((x) => x.cat === row.id)) { saveRow('Transactions', { ...t, cat: target }); n++; }
    for (const r of RECURRING.filter((x) => x.cat === row.id)) saveRow('Recurring', { ...r, cat: target });
    removeRow('Categories', row.id);
    closeSheet(); render(); toast(`Đã chuyển ${n} giao dịch sang ${cat(target).name} và xóa ${row.name}`);
  },
  'cat-edit': (d) => catForm(d.id),
  'pin-change': () => openForm({
    title: 'Đổi mã PIN', cta: 'Đổi PIN', done: 'Đã đổi mã PIN',
    fields: [{ key: 'old', label: 'PIN hiện tại', type: 'pin', max: 6 }, { key: 'pin', label: 'PIN mới (4–6 số)', type: 'pin', max: 6 }, { key: 'pin2', label: 'Nhập lại PIN mới', type: 'pin', max: 6 }],
    onSave: async (v) => {
      if (!navigator.onLine) return 'Cần có mạng để đổi PIN';
      if (!/^\d{4,6}$/.test(v.pin || '')) return 'PIN mới phải gồm 4–6 chữ số';
      if (v.pin !== v.pin2) return 'Hai lần nhập PIN mới không khớp';
      const r = await api('changePin', { oldPin: v.old, newPin: v.pin });
      if (!r.ok) return r.error;
      await rememberPin(v.pin);
    },
  }),
  'remind-toggle': async () => {
    if (S.remindBusy) return;
    const { on, time } = META.reminder;
    S.remindBusy = true; render();
    let err;
    try { err = await saveReminder(!on, time); } catch (e) { err = e.message; if (e instanceof AuthError) { S.remindBusy = false; return onAuthExpired(); } }
    S.remindBusy = false;
    if (S.unlocked) render();
    toast(err || (on ? 'Đã tắt nhắc ghi chi tiêu' : `Đã bật, nhắc khoảng ${time} mỗi ngày`));
  },
  'remind-time': () => openForm({
    title: 'Giờ nhắc ghi chi tiêu', done: 'Đã lưu giờ nhắc',
    values: { time: META.reminder.time },
    fields: [{ key: 'time', label: 'Nhắc mỗi ngày lúc', type: 'time' }],
    onSave: (v) => /^\d{2}:\d{2}$/.test(v.time || '') ? saveReminder(META.reminder.on, v.time) : 'Chọn giờ nhắc',
  }),
  'email-edit': () => openForm({
    title: 'Email nhận cảnh báo', done: 'Đã lưu email',
    values: { email: META.email },
    fields: [{ key: 'email', label: 'Địa chỉ email' }],
    onSave: async (v) => {
      if (!/^\S+@\S+\.\S+$/.test(v.email || '')) return 'Email không hợp lệ';
      if (!navigator.onLine) return 'Cần có mạng';
      const r = await api('setEmail', { email: v.email.trim() });
      if (!r.ok) return r.error;
      META.email = v.email.trim(); persist();
    },
  }),
  'badge-enable': async () => {
    const st = iconBadgeState();
    if (st !== 'default') return toast(st === 'granted' ? 'Đã bật rồi' : st === 'denied' ? 'Bật lại trong Cài đặt iPhone → Thông báo → MidKCoin' : 'Hãy mở app từ icon trên màn hình chính');
    try { await Notification.requestPermission(); } catch (e) { /* bỏ qua */ }
    lastIconBadge = null;
    render();
    toast(Notification.permission === 'granted' ? 'Đã bật chấm đỏ trên icon' : 'Chưa được cho phép');
  },
  'email-test': async () => {
    if (!navigator.onLine) return toast('Cần có mạng');
    toast('Đang gửi…');
    try { const r = await api('testEmail'); toast(r.ok ? 'Đã gửi, kiểm tra hộp thư nhé' : r.error); } catch (e) { toast('Lỗi: ' + e.message); }
  },

  forget: () => {
    if (pendingCount() && !confirm(`Còn ${pendingCount()} thay đổi chưa lên Sheet sẽ bị mất. Vẫn đăng nhập lại?`)) return;
    forgetDevice(); startAuth();
  },
  'auth-retry': () => startAuth(),
  'setup-go': () => setupGo(),
};
const setOn = (k) => SETTINGS[k] !== 'false';

document.addEventListener('click', (e) => {
  if (e.target.closest('.drag-h')) { e.preventDefault(); return; }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACT[el.dataset.act];
  if (fn) fn(el.dataset, el, e);
});

// ---------- Màn nhập số tiền (bàn phím tính riêng, thay bàn phím iPhone) ----------
// Ô tiền chỉ hiện số in sẵn; chạm vào số sẽ mở màn nhập toàn màn hình.
const CALC = { el: null, tid: '', expr: '', orig: '', cur: 'VND', syncing: false };
const CALC_OPS = '+−×÷';
function isCalcInput(el) {
  if (!el || el.tagName !== 'INPUT') return false;
  if (el.id === 'f-amount' || el.id === 'amt-input') return true;
  return el.classList.contains('ff-input') && S.sheet?.fields?.find((f) => f.key === el.dataset.k)?.type === 'money';
}
function calcCur(el) {
  if (el.id === 'f-amount') return curOf(S.form.wallet);
  if (el.classList.contains('ff-input')) return S.sheet?.values?.currency === 'USD' ? 'USD' : 'VND';
  return 'VND';
}
function calcTitle(el) {
  if (el.id === 'f-amount') return { expense: 'Số tiền chi', income: 'Số tiền thu', transfer: 'Số tiền chuyển' }[S.form.type] || 'Số tiền';
  if (el.classList.contains('ff-input')) return S.sheet.fields.find((f) => f.key === el.dataset.k)?.label || 'Số tiền';
  if (el.classList.contains('off-input')) { const c = CATEGORIES.find((x) => x.id === el.dataset.id); return `${S.sheet.editSign > 0 ? 'Tăng' : 'Giảm'} ngân sách ${c?.name || ''}`; }
  return { budget: 'Ngân sách tháng', goal: 'Số tiền' }[S.sheet?.kind] || 'Số tiền';
}
function calcEval(expr) {
  const toks = expr.match(/\d+(?:\.\d*)?|\.\d+|[+−×÷]/g) || [];
  while (toks.length && CALC_OPS.includes(toks[toks.length - 1])) toks.pop();
  if (!toks.length) return null;
  if (toks[0] === '−') toks.unshift('0'); // số âm
  const terms = []; let cur = parseFloat(toks[0]) || 0, sign = 1;
  for (let i = 1; i < toks.length; i += 2) {
    const op = toks[i], v = parseFloat(toks[i + 1]) || 0;
    if (op === '×') cur *= v;
    else if (op === '÷') cur = v ? cur / v : cur;
    else { terms.push(sign * cur); sign = op === '+' ? 1 : -1; cur = v; }
  }
  terms.push(sign * cur);
  return terms.reduce((x, y) => x + y, 0);
}
function calcRound(v, cur) { return cur === 'VND' ? Math.round(v) : Math.round(v * 100) / 100; }
function calcFmtNum(t, cur) {
  const [i, d] = t.split('.');
  const int = i ? nf.format(Number(i)) : '0';
  return d === undefined ? int : int + (cur === 'VND' ? ',' : '.') + d;
}
function calcPretty(expr, cur) {
  return (expr.match(/\d+(?:\.\d*)?|\.\d*|[+−×÷]/g) || []).map((t) => CALC_OPS.includes(t) ? ` ${t} ` : calcFmtNum(t, cur)).join('');
}
function calcTarget() { return CALC.tid ? document.getElementById(CALC.tid) : null; }
function calcResult() { const r = calcEval(CALC.expr); return r === null ? null : calcRound(CALC.signed ? r : Math.max(0, r), CALC.cur); }
const calcExpr = (n) => String(n).replace('-', '−');
function syncMoneyShow(el) {
  if (el.classList.contains('off-input')) return; // ô bù ngân sách tự vẽ lại
  const b = document.querySelector(`.money-show[data-for="${el.id}"] .num`);
  if (b) b.textContent = el.value || '0';
}
function calcPush() {
  const el = calcTarget();
  if (!el) return calcClose();
  const r = calcResult();
  CALC.syncing = true;
  el.value = r === null ? '' : String(r);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  CALC.syncing = false;
  syncMoneyShow(el);
  const hasOp = /[+−×÷]/.test(CALC.expr.slice(1));
  // Số lớn: đang gõ biểu thức thì hiện biểu thức, xong thì hiện kết quả
  $('#ae-val').textContent = CALC.expr ? (hasOp ? calcPretty(CALC.expr, CALC.cur) : CALC.expr[0] === '−' ? '−' + calcFmtNum(CALC.expr.slice(1), CALC.cur) : calcFmtNum(CALC.expr, CALC.cur)) : '0';
  $('#ae-val').classList.toggle('long', $('#ae-val').textContent.length > 11);
  $('#ae-res').textContent = hasOp && r !== null ? '= ' + money(r, CALC.cur) : '';
}
function calcKey(k) {
  // Số tiền vừa lấy từ gợi ý: gõ số đầu tiên là thay luôn, khỏi phải xóa số cũ
  if (CALC.fresh && /^\d$/.test(k)) CALC.expr = '';
  CALC.fresh = false;
  const e = CALC.expr, last = e.slice(-1), num = (e.match(/[\d.]*$/) || [''])[0];
  if (k === 'C') CALC.expr = '';
  else if (k === '⌫') CALC.expr = e.slice(0, -1);
  else if (k === 'back') { CALC.expr = CALC.orig; calcPush(); return calcClose(); }
  else if (k === 'ok') {
    const r = calcResult();
    CALC.expr = r === null ? '' : calcExpr(r);
    if (CALC.tid === 'f-amount') S.form.suggested = false;
    calcPush(); return calcClose();
  } else if (CALC_OPS.includes(k)) {
    if (!e || e === '−') { if (k === '−' && CALC.signed) { CALC.expr = '−'; calcPush(); } return; }
    CALC.expr = CALC_OPS.includes(last) ? e.slice(0, -1) + k : e + k;
  } else if (k === '.') {
    if (num.includes('.')) return;
    CALC.expr = e + (num ? '.' : '0.');
  } else if (k === '000') {
    if (!num || /^0+$/.test(num)) return;
    CALC.expr = e + '000';
  } else {
    CALC.expr = num === '0' ? e.slice(0, -1) + k : e + k;
  }
  if (CALC.expr.replace(/\D/g, '').length > 15) { CALC.expr = e; return; }
  calcPush();
}
function calcBuild() {
  const keys = [['C', 'C', 'op'], ['÷', '÷', 'op'], ['×', '×', 'op'], ['⌫', '⌫', 'op'],
    ['7', '7'], ['8', '8'], ['9', '9'], ['−', '−', 'op'],
    ['4', '4'], ['5', '5'], ['6', '6'], ['+', '+', 'op'],
    ['1', '1'], ['2', '2'], ['3', '3'], ['ok', 'Xong', 'done'],
    ['0', '0'], ['000', '000'], ['.', ',', 'dot']];
  CALC.el = document.createElement('div');
  CALC.el.id = 'amt-ed';
  CALC.el.innerHTML = `
    <div class="ae-top"><button type="button" class="icon-btn" data-k="back" aria-label="Quay lại">${I.back}</button><h3 id="ae-title"></h3><span></span></div>
    <div class="ae-main">
      <div class="ae-num"><span id="ae-cur" class="ae-cur"></span><span id="ae-val" class="num"></span><button type="button" class="ae-clear" data-k="C" aria-label="Xóa hết">${I.close}</button></div>
      <div id="ae-res" class="ae-res num"></div>
    </div>
    <div class="calc-keys">${keys.map(([k, l, c]) => `<button type="button" class="${c || ''}" data-k="${k}">${l}</button>`).join('')}</div>`;
  CALC.el.addEventListener('pointerdown', (ev) => { if (ev.target.closest('button')) ev.preventDefault(); });
  CALC.el.addEventListener('click', (ev) => { ev.stopPropagation(); const b = ev.target.closest('button'); if (b) calcKey(b.dataset.k); });
  document.body.appendChild(CALC.el);
}
function calcOpen(el) {
  if (!el) return;
  if (!CALC.el) calcBuild();
  document.activeElement?.blur?.();
  CALC.tid = el.id;
  CALC.fresh = el.id === 'f-amount' && !!S.form.suggested;
  if (el.classList.contains('off-input')) S.sheet.editSign = (S.sheet.offsets[el.dataset.id] || 0) > 0 ? 1 : -1;
  CALC.cur = calcCur(el);
  const v = el.id === 'f-amount' ? S.form.amount : el.id === 'amt-input' ? S.sheet?.value : el.classList.contains('off-input') ? Math.abs(S.sheet?.offsets?.[el.dataset.id] || 0) : S.sheet?.values?.[el.dataset.k];
  CALC.signed = !!S.sheet?.fields?.find((f) => f.key === el.dataset.k)?.signed;
  CALC.expr = CALC.orig = Number(v) ? calcExpr(Number(v)) : '';
  $('#ae-title').textContent = calcTitle(el);
  $('#ae-cur').textContent = CALC.cur === 'VND' ? '₫' : '$';
  const tone = el.id === 'f-amount' ? S.form.type : '';
  $('#ae-val').className = 'num ' + (tone === 'expense' ? 'exp' : tone === 'income' ? 'inc' : '');
  CALC.el.querySelector('.dot').textContent = CALC.cur === 'VND' ? ',' : '.';
  calcPush();
  CALC.el.classList.add('show');
}
function calcClose() {
  CALC.tid = '';
  CALC.el?.classList.remove('show');
}
// Chạm vào số tiền (ô số lớn hoặc số in trong form) để mở màn nhập
document.addEventListener('click', (e) => {
  const show = e.target.closest('.money-show');
  if (show) { e.stopPropagation(); return calcOpen(document.getElementById(show.dataset.for)); }
  if (isCalcInput(e.target)) { e.stopPropagation(); calcOpen(e.target); }
}, true);
// Bàn phím máy tính khi màn nhập đang mở
document.addEventListener('keydown', (e) => {
  if (!CALC.tid) return;
  const map = { Enter: 'ok', Escape: 'back', Backspace: '⌫', '+': '+', '-': '−', '*': '×', '/': '÷', '.': '.', ',': '.', Delete: 'C' };
  const k = /^\d$/.test(e.key) ? e.key : map[e.key];
  if (k) { e.preventDefault(); e.stopPropagation(); calcKey(k); }
}, true);

function parseTyped(raw, cur) {
  if (cur === 'VND') return Number(raw.replace(/\D/g, '')) || 0;
  const v = parseFloat(raw.replace(',', '.').replace(/[^\d.]/g, ''));
  return isNaN(v) ? 0 : v;
}
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'f-amount') {
    const cur = curOf(S.form.wallet);
    S.form.amount = parseTyped(el.value, cur);
    if (cur === 'VND') el.value = fmtInput(S.form.amount, cur);
    sizeAmount(el);
  } else if (el.id === 'cm-name' || el.id === 'cm-icon') {
    S.sheet[el.id === 'cm-name' ? 'newName' : 'newIcon'] = el.value;
  } else if (el.id === 'amt-input') {
    S.sheet.value = parseTyped(el.value, 'VND');
    el.value = fmtInput(S.sheet.value, 'VND');
    sizeAmount(el);
    if (S.sheet.kind === 'budget') { S.sheet.manual = []; offsetSpread(); refreshBudget(); }
    if (S.sheet.kind === 'goal') $('#goal-preview').innerHTML = goalPreview();
  } else if (el.classList.contains('off-input')) {
    offsetSet(el.dataset.id, (S.sheet.editSign || -1) * (Number(el.value) || 0)); refreshBudget();
  } else if (el.classList.contains('ff-input')) {
    const k = el.dataset.k, fd = S.sheet.fields.find((x) => x.key === k);
    if (fd.type === 'money') {
      const sign = fd.signed && /^\s*[-−]/.test(el.value) ? -1 : 1;
      if (S.sheet.values.currency === 'USD') S.sheet.values[k] = sign * parseTyped(el.value, 'USD');
      else { S.sheet.values[k] = sign * parseTyped(el.value, 'VND'); el.value = el.value.trim() === '' ? '' : nf.format(S.sheet.values[k]); }
    } else if (fd.type === 'number') S.sheet.values[k] = el.value.replace(/\D/g, '');
    else S.sheet.values[k] = el.value;
  } else if (el.id === 'f-date') S.form.date = el.value;
  else if (el.id === 'search') { S.q = el.value; $('#txlist').innerHTML = txListHtml(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'amt-input') ACT[{ budget: 'budget-save', goal: 'goal-save' }[S.sheet?.kind] || 'amt-save']();
  if (e.target.classList?.contains('ff-input')) { e.preventDefault(); ACT['form-save'](); }
});
// Bàn phím vật lý cho màn hình PIN (tiện thử trên máy tính)
document.addEventListener('keydown', (e) => {
  if (S.unlocked || !['pin', 'login'].includes(S.auth.mode)) return;
  if (e.key === 'Enter') return pressPin('ok');
  if (/^\d$/.test(e.key)) pressPin(e.key);
  if (e.key === 'Backspace') pressPin('⌫');
});
window.addEventListener('online', () => { renderTop(); flush(); });
window.addEventListener('offline', () => { if (S.unlocked) renderTop(); });
// Tự khóa sau 5 phút ở nền; quay lại thì tải dữ liệu mới
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { S.hiddenAt = Date.now(); return; }
  if (!S.unlocked) return;
  if (Date.now() - S.hiddenAt > 5 * 60000 && S.hiddenAt) return lockNow();
  if (localISO() !== TODAY) { TODAY = localISO(); render(); }
  pull();
});

loadCache();
startAuth();
// Tự cập nhật: mỗi lần quay lại app thì hỏi bản mới; có bản mới thì tải lại trang (trừ khi đang mở bảng nhập)
// Chạm thông báo ngoài app: mở app rồi bung chuông (đang khóa thì chờ nhập PIN xong)
if (location.hash === '#thong-bao') { S.wantNotices = true; history.replaceState(null, '', location.pathname); }
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
  if (e.data !== 'notices') return;
  if (S.unlocked && !S.sheet) openNotices(); else if (!S.unlocked) S.wantNotices = true;
});
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadSW = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloading = false;
  const reloadNow = () => { if (reloading) return; reloading = true; location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadSW) return;
    if (!S.sheet) reloadNow();
    else document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') reloadNow(); });
  });
}

// ---------- Kéo thả đổi thứ tự ví (nút ☰) ----------
document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.drag-h');
  if (!h) return;
  const item = h.closest('.wgroup'), list = item && item.closest('.wsort');
  if (!list) return;
  e.preventDefault();
  const items = [...list.querySelectorAll(':scope > .wgroup')];
  if (items.length < 2) return;
  const from = items.indexOf(item), h0 = item.offsetHeight;
  const tops = items.map((x) => x.getBoundingClientRect().top);
  const startY = e.clientY;
  let to = from;
  item.classList.add('dragging');
  list.classList.add('sorting');
  try { h.setPointerCapture(e.pointerId); } catch (_) {}
  const move = (ev) => {
    const dy = ev.clientY - startY;
    item.style.transform = `translateY(${dy}px) scale(1.02)`;
    const mid = tops[from] + dy + h0 / 2;
    to = from;
    items.forEach((x, i) => {
      if (i === from) return;
      const c = tops[i] + x.offsetHeight / 2;
      if (i < from && mid < c) to = Math.min(to, i);
      if (i > from && mid > c) to = Math.max(to, i);
    });
    items.forEach((x, i) => {
      if (i === from) return;
      const shift = (i >= to && i < from) ? h0 : (i <= to && i > from) ? -h0 : 0;
      x.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };
  const end = () => {
    h.removeEventListener('pointermove', move);
    h.removeEventListener('pointerup', end);
    h.removeEventListener('pointercancel', end);
    items.forEach((x) => { x.style.transform = ''; });
    item.classList.remove('dragging');
    list.classList.remove('sorting');
    if (to === from) return;
    const ids = items.map((x) => x.dataset.id);
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    const group = new Set(ids);
    const kindOf = (id) => isHeld(id) ? 'held' : isSaving(id) ? 'saving' : 'spend';
    const g = kindOf(ids[0]);
    const all = ['spend', 'saving', 'held'].flatMap((k) => k === g ? ids : ORDERED_WALLETS().filter((w) => kindOf(w.id) === k && !group.has(w.id)).map((w) => w.id));
    all.forEach((id, i) => { const w = walletOf(id); if (w && Number(w.order) !== i + 1) saveRow('Wallets', { ...w, order: i + 1 }); });
    render();
    toast('Đã lưu thứ tự ví');
  };
  h.addEventListener('pointermove', move);
  h.addEventListener('pointerup', end);
  h.addEventListener('pointercancel', end);
});
