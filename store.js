'use strict';
/* ============================================================
   Lưu trữ: dữ liệu giữ trên máy (localStorage), mọi thay đổi được
   xếp vào hàng chờ rồi đẩy lên Google Sheet qua Apps Script khi có mạng.
   ============================================================ */

const localISO = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
let TODAY = localISO();

const RATES = { VND: 1, USD: 25400 };
let RATE_UPDATED = '';
const WALLETS = [];
const CATEGORIES = [];      // cây: danh mục cha kèm children
let CAT_ROWS = [];          // dạng phẳng như trong Sheet
const TX = [];
const BUDGETS = {};
const RECURRING = [];
const DEBTS = [];
const GOALS = [];
const SETTINGS = {};
const META = { sheetUrl: '', email: '', claude: false, model: '', lastSync: '' };

const ARRAYS = { Wallets: WALLETS, Transactions: TX, Recurring: RECURRING, Debts: DEBTS, Goals: GOALS };
const NUM_FIELDS = ['initial', 'order', 'amount', 'day', 'paid', 'target'];

// ---------- localStorage an toàn ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem('stc.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('stc.' + k, JSON.stringify(v)); } catch (e) { /* bỏ qua */ } },
  del(k) { try { localStorage.removeItem('stc.' + k); } catch (e) { /* bỏ qua */ } },
};

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
let QUEUE = LS.get('queue', []);

function norm(row) {
  const o = {};
  for (const [k, v] of Object.entries(row)) o[k] = NUM_FIELDS.includes(k) ? Number(v) || 0 : v === null || v === undefined ? '' : v;
  return o;
}

// Icon gợi ý cho mục con chưa đặt icon (theo tên). Icon người dùng tự đặt luôn được ưu tiên.
const ICON_HINTS = [
  [/cafe|cà phê|coffee|trà sữa|trà/, '☕'], [/ăn ngoài|nhà hàng|quán/, '🍽️'], [/chợ|siêu thị/, '🛒'],
  [/ăn vặt|bánh|snack/, '🍪'], [/bia|rượu|nhậu/, '🍺'],
  [/xăng|dầu/, '⛽'], [/grab|taxi|be |xe ôm/, '🚕'], [/gửi xe|đỗ xe|parking/, '🅿️'], [/bảo dưỡng|sửa xe|rửa xe/, '🔧'],
  [/vé|máy bay|tàu|xe khách/, '🎫'],
  [/điện thoại|sim|cước/, '📶'], [/tiền nhà|thuê nhà|nhà trọ/, '🔑'], [/điện/, '💡'], [/nước/, '🚰'], [/internet|wifi|mạng/, '🌐'],
  [/gas/, '🔥'],
  [/quần áo|thời trang|giày/, '👕'], [/gia dụng|đồ nhà/, '🧺'], [/công nghệ|điện tử|máy tính/, '🎧'],
  [/mỹ phẩm|làm đẹp|tóc/, '💄'], [/sách/, '📚'],
  [/phim|sự kiện|concert/, '🎟️'], [/đăng ký|dịch vụ|subscription|netflix|spotify/, '🔁'], [/du lịch/, '✈️'],
  [/game/, '🎮'],
  [/thuốc|khám|bệnh|bác sĩ/, '🩺'], [/thể thao|gym|tập/, '🏋️'], [/bảo hiểm/, '🛡️'],
  [/cưới/, '💍'], [/sinh nhật|quà/, '🎂'], [/ma chay|viếng/, '🕯️'], [/từ thiện/, '🤲'],
  [/học|khóa|course/, '🎓'], [/ con |em bé|bỉm/, '🍼'], [/thú cưng|chó|mèo/, '🐾'], [/bố mẹ|gia đình/, '👪'],
];
function guessIcon(name) {
  const n = ' ' + String(name || '').toLowerCase() + ' ';
  const hit = ICON_HINTS.find(([re]) => re.test(n));
  return hit ? hit[1] : '';
}

function buildCats() {
  const byOrder = (a, b) => (a.order || 0) - (b.order || 0);
  const parents = CAT_ROWS.filter((c) => !c.parent).sort(byOrder);
  CATEGORIES.splice(0, CATEGORIES.length, ...parents.map((p) => ({
    id: p.id, name: p.name, icon: p.icon || '📦', type: p.type, order: p.order,
    children: CAT_ROWS.filter((c) => c.parent === p.id).sort(byOrder).map((c) => ({ id: c.id, name: c.name, icon: c.icon || guessIcon(c.name), order: c.order })),
  })));
}

function applyData(d) {
  const fill = (arr, rows) => arr.splice(0, arr.length, ...(rows || []).map(norm));
  fill(WALLETS, d.Wallets); WALLETS.sort((a, b) => a.order - b.order);
  CAT_ROWS = (d.Categories || []).map(norm); buildCats();
  fill(TX, d.Transactions);
  fill(RECURRING, d.Recurring);
  fill(DEBTS, d.Debts);
  fill(GOALS, d.Goals);
  Object.keys(BUDGETS).forEach((k) => delete BUDGETS[k]);
  (d.Budgets || []).forEach((b) => { BUDGETS[b.cat] = Number(b.amount) || 0; });
  Object.keys(SETTINGS).forEach((k) => delete SETTINGS[k]);
  (d.Settings || []).forEach((s) => { SETTINGS[s.key] = String(s.value); });
}

function snapshot() {
  return {
    Wallets: WALLETS, Categories: CAT_ROWS, Transactions: TX, Recurring: RECURRING, Debts: DEBTS, Goals: GOALS,
    Budgets: Object.entries(BUDGETS).map(([cat, amount]) => ({ cat, amount })),
    Settings: Object.entries(SETTINGS).map(([key, value]) => ({ key, value })),
  };
}
function persist() {
  LS.set('data', snapshot());
  LS.set('queue', QUEUE);
  LS.set('meta', { ...META, rates: RATES, rateUpdated: RATE_UPDATED });
}
function loadCache() {
  const d = LS.get('data', null);
  const m = LS.get('meta', null);
  if (m) { Object.assign(META, m); Object.assign(RATES, m.rates || {}); RATE_UPDATED = m.rateUpdated || ''; }
  if (d) applyData(d);
  // các thay đổi chưa đồng bộ đã nằm sẵn trong cache
  return !!d;
}

// ---------- Ghi dữ liệu ----------
function localUpsert(table, row) {
  if (ARRAYS[table]) {
    const arr = ARRAYS[table], i = arr.findIndex((x) => x.id === row.id);
    if (i >= 0) arr[i] = row; else arr.push(row);
    if (table === 'Wallets') WALLETS.sort((a, b) => a.order - b.order);
  } else if (table === 'Categories') {
    const i = CAT_ROWS.findIndex((x) => x.id === row.id);
    if (i >= 0) CAT_ROWS[i] = row; else CAT_ROWS.push(row);
    buildCats();
  } else if (table === 'Budgets') BUDGETS[row.cat] = row.amount;
  else if (table === 'Settings') SETTINGS[row.key] = String(row.value);
}
function localDelete(table, id) {
  if (ARRAYS[table]) { const arr = ARRAYS[table], i = arr.findIndex((x) => x.id === id); if (i >= 0) arr.splice(i, 1); }
  else if (table === 'Categories') { CAT_ROWS = CAT_ROWS.filter((x) => x.id !== id); buildCats(); }
}
// Hạn mức trong tab Budgets chỉ có bản hiện tại. Sang tháng mới thì chụp lại hạn mức tháng vừa qua
// (một dòng trong Settings, khóa budget-YYYY-MM) để trang Ngân sách xem lại được tháng cũ.
const snapKey = (m) => 'budget-' + m;
function keepBudgetSnap() {
  const [y, m] = TODAY.split('-').map(Number), key = snapKey(localISO(new Date(y, m - 2, 1)).slice(0, 7));
  if (SETTINGS[key] || !Object.keys(BUDGETS).length) return;
  saveRow('Settings', { key, value: JSON.stringify(BUDGETS) });
}
function saveRow(table, row) {
  if (table === 'Budgets') keepBudgetSnap(); // chụp trước khi hạn mức bị sửa
  row = norm(row);
  if (table === 'Transactions') { const now = new Date().toISOString(); row.updatedAt = now; row.createdAt = row.createdAt || now; }
  localUpsert(table, row);
  QUEUE.push({ t: 'upsert', table, row });
  persist();
  scheduleFlush();
  return row;
}
function removeRow(table, id) {
  localDelete(table, id);
  QUEUE.push({ t: 'delete', table, id });
  persist();
  scheduleFlush();
}
const isPending = (id) => QUEUE.some((op) => (op.row ? op.row.id : op.id) === id);
const pendingCount = () => QUEUE.length;

// ---------- API ----------
const AUTH = {
  get token() { return LS.get('token', ''); },
  set token(v) { v ? LS.set('token', v) : LS.del('token'); },
};
class AuthError extends Error {}

async function api(action, payload = {}, timeoutMs = 30000) {
  if (!API_URL) throw new Error('Chưa cấu hình API_URL trong config.js');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // text/plain để tránh CORS preflight
      body: JSON.stringify({ action, token: AUTH.token, ...payload }),
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const j = await res.json();
    if (j.auth === false) throw new AuthError(j.error || 'Phiên đã hết hạn');
    return j;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Đồng bộ ----------
let flushing = false, flushTimer = null, active = 0;
const SYNC = { state: 'idle', error: '' }; // idle | syncing | error
function begin() { active++; SYNC.state = 'syncing'; onSyncChange(); }
function end(err, pulled) {
  active = Math.max(0, active - 1);
  if (err) { SYNC.state = 'error'; SYNC.error = err; }
  else { SYNC.error = ''; if (!active) SYNC.state = 'idle'; }
  if (!active || err) onSyncChange(pulled);
}
function scheduleFlush(delay = 400) {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush(), delay);
}
async function flush() {
  if (flushing || !QUEUE.length || !navigator.onLine || !AUTH.token) return false;
  flushing = true; begin();
  const ops = QUEUE.slice(0, 200);
  try {
    const r = await api('sync', { ops });
    if (!r.ok) throw new Error(r.error || 'Lỗi đồng bộ');
    QUEUE.splice(0, ops.length);
    META.lastSync = new Date().toISOString();
    persist();
    flushing = false;
    end(null);
    if (QUEUE.length) return flush();
    return true;
  } catch (e) {
    flushing = false;
    end(e.message);
    if (e instanceof AuthError) onAuthExpired();
    else setTimeout(() => flush(), 30000); // thử lại sau 30 giây
    return false;
  }
}
// Đẩy hàng chờ trước, rồi tải bản mới nhất từ Sheet
async function pull() {
  if (!navigator.onLine || !AUTH.token) return false;
  await flush();
  if (QUEUE.length) return false;
  begin();
  try {
    const r = await api('bootstrap', { pinLen: LS.get('pinLen', 0) });
    if (!r.ok) throw new Error(r.error);
    if (QUEUE.length) { end(null); return false; } // có thay đổi mới trong lúc tải: lần sau
    applyData(r.data);
    Object.assign(RATES, r.rates); RATE_UPDATED = r.rates.updated || '';
    Object.assign(META, { sheetUrl: r.sheetUrl, email: r.email, claude: r.claude, model: r.model, reminder: r.reminder || null, push: r.push || '', lastSync: new Date().toISOString() });
    persist();
    keepBudgetSnap();
    end(null, true);
    return true;
  } catch (e) {
    end(e.message);
    if (e instanceof AuthError) onAuthExpired();
    return false;
  }
}

// app.js ghi đè hai hàm này
let onSyncChange = () => {};
let onAuthExpired = () => {};

// ---------- Mã PIN trên máy (để mở khóa cả khi mất mạng) ----------
async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function rememberPin(pin) {
  let salt = LS.get('salt', '');
  if (!salt) { salt = uid(); LS.set('salt', salt); }
  LS.set('pinCheck', await sha256(salt + ':' + pin));
  LS.set('pinLen', pin.length);
}
async function checkLocalPin(pin) {
  const check = LS.get('pinCheck', '');
  return !!check && check === await sha256(LS.get('salt', '') + ':' + pin);
}
function forgetDevice() {
  ['token', 'pinCheck', 'pinLen', 'data', 'queue', 'meta', 'salt', 'noticeRead'].forEach((k) => LS.del(k));
  QUEUE = [];
}
