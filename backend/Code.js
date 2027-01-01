/**
 * MidKCoin — Apps Script backend
 * - Google Sheet là cơ sở dữ liệu (mỗi bảng một tab)
 * - doPost là API JSON cho web trên GitHub Pages
 * - Claude API (key cất trong Script Properties) để hiểu câu gõ nhanh và đọc hóa đơn
 * - Trigger hằng ngày/tuần/tháng: khoản định kỳ, cảnh báo, email tổng kết
 */

const TZ = 'Asia/Ho_Chi_Minh';
const PROPS = PropertiesService.getScriptProperties();
const DEFAULT_MODEL = 'claude-haiku-5-5';
const TOKEN_DAYS = 30;

// Bảng -> cột. Cột nằm trong NUM là số, còn lại lưu dạng chữ (tránh Sheet tự đổi ngày tháng).
const TABLES = {
  Wallets: ['id', 'name', 'icon', 'currency', 'initial', 'kind', 'order'],
  Categories: ['id', 'parent', 'name', 'icon', 'type', 'order'],
  Transactions: ['id', 'date', 'type', 'amount', 'wallet', 'to', 'cat', 'goal', 'goalDir', 'note', 'createdAt', 'updatedAt'],
  Budgets: ['cat', 'amount'],
  Recurring: ['id', 'name', 'type', 'amount', 'wallet', 'to', 'cat', 'goal', 'day', 'mode', 'lastRun'],
  Debts: ['id', 'kind', 'person', 'amount', 'paid', 'due', 'note'],
  Goals: ['id', 'name', 'icon', 'target', 'wallet', 'initial', 'deadline'],
  Settings: ['key', 'value'],
};
const KEY_COL = { Budgets: 'cat', Settings: 'key' };
const NUM = ['initial', 'order', 'amount', 'day', 'paid', 'target'];

// ============================================================
// Cài đặt lần đầu — chạy hàm này một lần trong trình soạn thảo
// ============================================================
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  PROPS.setProperty('SHEET_ID', ss.getId());
  ss.setSpreadsheetTimeZone(TZ);

  Object.keys(TABLES).forEach((name) => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const cols = TABLES[name];
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold').setBackground('#E3F3EF');
    sh.setFrozenRows(1);
    cols.forEach((c, i) => {
      sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat(NUM.indexOf(c) >= 0 ? '#,##0.##' : '@');
    });
  });
  const blank = ss.getSheetByName('Sheet1') || ss.getSheetByName('Trang tính1');
  if (blank && ss.getSheets().length > 1) ss.deleteSheet(blank);

  // Tỷ giá tự cập nhật bằng GOOGLEFINANCE
  let rates = ss.getSheetByName('Rates');
  if (!rates) rates = ss.insertSheet('Rates');
  rates.getRange('A1:C1').setValues([['currency', 'vnd', 'note']]).setFontWeight('bold');
  rates.getRange('A2:C2').setValues([['USD', '=GOOGLEFINANCE("CURRENCY:USDVND")', 'Tự cập nhật từ Google Finance']]);

  seedDefaults_(ss);

  // Triggers
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyJob').timeBased().atHour(6).everyDays(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('weeklyJob').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).inTimezone(TZ).create();
  ScriptApp.newTrigger('monthlyJob').timeBased().onMonthDay(1).atHour(7).inTimezone(TZ).create();

  if (!PROPS.getProperty('TOKEN_SECRET')) PROPS.setProperty('TOKEN_SECRET', Utilities.getUuid() + Utilities.getUuid());
  if (!PROPS.getProperty('OWNER_EMAIL')) PROPS.setProperty('OWNER_EMAIL', Session.getEffectiveUser().getEmail());
  if (!PROPS.getProperty('CLAUDE_MODEL')) PROPS.setProperty('CLAUDE_MODEL', DEFAULT_MODEL);
  PROPS.setProperty('SETUP_OPEN', PROPS.getProperty('PIN_HASH') ? 'false' : 'true');
  Logger.log('Xong! Bây giờ mở web để đặt mã PIN và Claude API key.');
}

function seedDefaults_(ss) {
  const isEmpty = (name) => ss.getSheetByName(name).getLastRow() < 2;
  if (isEmpty('Wallets')) {
    writeRows_('Wallets', [
      { id: 'cash', name: 'Tiền mặt', icon: '💵', currency: 'VND', initial: 0, kind: 'spend', order: 1 },
      { id: 'bank', name: 'Ngân hàng', icon: '🏦', currency: 'VND', initial: 0, kind: 'spend', order: 2 },
      { id: 'momo', name: 'MoMo', icon: '📱', currency: 'VND', initial: 0, kind: 'spend', order: 3 },
      { id: 'usd', name: 'Ví USD', icon: '💲', currency: 'USD', initial: 0, kind: 'spend', order: 4 },
      { id: 'saving', name: 'Tiết kiệm', icon: '🐷', currency: 'VND', initial: 0, kind: 'saving', order: 5 },
    ]);
  }
  if (isEmpty('Categories')) {
    const P = [
      ['food', 'Ăn uống', '🍜', 'expense', [['food-out', 'Ăn ngoài'], ['food-cafe', 'Cafe, trà sữa'], ['food-market', 'Đi chợ, siêu thị']]],
      ['move', 'Di chuyển', '🛵', 'expense', [['move-fuel', 'Xăng'], ['move-ride', 'Grab, taxi'], ['move-park', 'Gửi xe']]],
      ['home', 'Nhà cửa', '🏠', 'expense', [['home-rent', 'Tiền nhà'], ['home-elec', 'Điện'], ['home-water', 'Nước'], ['home-net', 'Internet']]],
      ['shop', 'Mua sắm', '🛍️', 'expense', [['shop-clothes', 'Quần áo'], ['shop-house', 'Đồ gia dụng'], ['shop-tech', 'Đồ công nghệ']]],
      ['fun', 'Giải trí', '🎬', 'expense', [['fun-movie', 'Phim, sự kiện'], ['fun-sub', 'Đăng ký dịch vụ'], ['fun-travel', 'Du lịch']]],
      ['health', 'Sức khỏe', '💊', 'expense', [['health-med', 'Thuốc, khám bệnh'], ['health-gym', 'Thể thao']]],
      ['gift', 'Hiếu hỉ', '🎁', 'expense', [['gift-wed', 'Đám cưới'], ['gift-bday', 'Sinh nhật, quà']]],
      ['other-exp', 'Khác', '📦', 'expense', []],
      ['salary', 'Lương', '💼', 'income', []],
      ['bonus', 'Thưởng', '🎉', 'income', []],
      ['freelance', 'Freelance', '💻', 'income', []],
      ['interest', 'Lãi tiết kiệm', '📈', 'income', []],
      ['other-inc', 'Thu khác', '🪙', 'income', []],
    ];
    const rows = [];
    P.forEach((p, i) => {
      rows.push({ id: p[0], parent: '', name: p[1], icon: p[2], type: p[3], order: i + 1 });
      p[4].forEach((c, j) => rows.push({ id: c[0], parent: p[0], name: c[1], icon: '', type: p[3], order: j + 1 }));
    });
    writeRows_('Categories', rows);
  }
  if (isEmpty('Budgets')) {
    const B = { food: 4000000, move: 1200000, home: 6500000, shop: 2000000, fun: 1000000, health: 500000, gift: 1000000, 'other-exp': 500000 };
    writeRows_('Budgets', Object.keys(B).map((k) => ({ cat: k, amount: B[k] })));
  }
  if (isEmpty('Settings')) {
    writeRows_('Settings', [
      { key: 'alertBudget', value: 'true' }, { key: 'alertDue', value: 'true' },
      { key: 'weekly', value: 'true' }, { key: 'monthly', value: 'true' },
    ]);
  }
}

// ============================================================
// HTTP API
// ============================================================
function doGet() {
  return json_({ ok: true, app: 'so-thu-chi', configured: !!PROPS.getProperty('PIN_HASH'), setupOpen: PROPS.getProperty('SETUP_OPEN') === 'true' });
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'Yêu cầu không hợp lệ' }); }
  try {
    const action = body.action;
    if (action === 'status') return json_({ ok: true, configured: !!PROPS.getProperty('PIN_HASH'), setupOpen: PROPS.getProperty('SETUP_OPEN') === 'true', pinLen: Number(PROPS.getProperty('PIN_LEN') || 0) });
    if (action === 'setup') return json_(firstRun_(body));
    if (action === 'login') return json_(login_(body.pin));

    if (action === 'pushText') return json_(pushText_(body.endpoint));

    if (!checkToken_(body.token)) return json_({ ok: false, auth: false, error: 'Phiên đăng nhập đã hết hạn' });
    switch (action) {
      case 'bootstrap': return json_(bootstrap_(body.pinLen));
      case 'sync': return json_(sync_(body.ops || []));
      case 'ai.parse': return json_(aiParse_(body.text, body.today));
      case 'ai.receipt': return json_(aiReceipt_(body.image, body.mediaType, body.today));
      case 'changePin': return json_(changePin_(body.oldPin, body.newPin));
      case 'setClaudeKey': PROPS.setProperty('CLAUDE_API_KEY', String(body.key || '').trim()); return json_({ ok: true });
      case 'setEmail': PROPS.setProperty('OWNER_EMAIL', String(body.email || '').trim()); return json_({ ok: true });
      case 'setReminder': return json_(setReminder_(body.on === true, body.time));
      case 'pushOn': return json_(pushOn_(body.endpoint));
      case 'pushOff': return json_(pushOff_(body.endpoint));
      case 'pushTest': return json_(pushTest_());
      case 'testEmail': sendMail_('Thử email từ MidKCoin', '<p>Email cảnh báo và tổng kết sẽ gửi tới địa chỉ này.</p>'); return json_({ ok: true });
      default: return json_({ ok: false, error: 'Không rõ thao tác: ' + action });
    }
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- Auth ----------
function hash_(s) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8));
}
function sign_(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, PROPS.getProperty('TOKEN_SECRET')));
}
function issueToken_() {
  const exp = Date.now() + TOKEN_DAYS * 864e5;
  return exp + '.' + sign_(String(exp));
}
function checkToken_(token) {
  if (!token || typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  return Number(exp) > Date.now() && sig === sign_(exp);
}
function validPin_(pin) { return /^\d{4,6}$/.test(String(pin || '')); }

function firstRun_(b) {
  if (PROPS.getProperty('PIN_HASH')) return { ok: false, error: 'Đã cài đặt rồi' };
  if (PROPS.getProperty('SETUP_OPEN') !== 'true') return { ok: false, error: 'Hãy chạy hàm setup trong Apps Script trước' };
  if (!validPin_(b.pin)) return { ok: false, error: 'PIN phải gồm 4–6 chữ số' };
  const salt = Utilities.getUuid();
  PROPS.setProperties({ PIN_SALT: salt, PIN_HASH: hash_(salt + b.pin), PIN_LEN: String(String(b.pin).length), SETUP_OPEN: 'false' });
  if (b.claudeKey) PROPS.setProperty('CLAUDE_API_KEY', String(b.claudeKey).trim());
  return { ok: true, token: issueToken_() };
}

function login_(pin) {
  const lockUntil = Number(PROPS.getProperty('LOCK_UNTIL') || 0);
  if (lockUntil > Date.now()) return { ok: false, error: `Nhập sai quá nhiều lần. Thử lại sau ${Math.ceil((lockUntil - Date.now()) / 60000)} phút.` };
  if (!PROPS.getProperty('PIN_HASH')) return { ok: false, needSetup: true, error: 'Chưa cài đặt' };
  if (hash_(PROPS.getProperty('PIN_SALT') + pin) === PROPS.getProperty('PIN_HASH')) {
    PROPS.setProperties({ FAIL_COUNT: '0', PIN_LEN: String(String(pin).length) });
    return { ok: true, token: issueToken_() };
  }
  const fails = Number(PROPS.getProperty('FAIL_COUNT') || 0) + 1;
  PROPS.setProperty('FAIL_COUNT', String(fails));
  if (fails >= 5) { PROPS.setProperties({ LOCK_UNTIL: String(Date.now() + 15 * 60000), FAIL_COUNT: '0' }); }
  return { ok: false, error: fails >= 5 ? 'Sai 5 lần. Khóa 15 phút.' : `Sai mã PIN (còn ${5 - fails} lần thử)` };
}

function changePin_(oldPin, newPin) {
  if (hash_(PROPS.getProperty('PIN_SALT') + oldPin) !== PROPS.getProperty('PIN_HASH')) return { ok: false, error: 'PIN cũ không đúng' };
  if (!validPin_(newPin)) return { ok: false, error: 'PIN mới phải gồm 4–6 chữ số' };
  const salt = Utilities.getUuid();
  PROPS.setProperties({ PIN_SALT: salt, PIN_HASH: hash_(salt + newPin), PIN_LEN: String(String(newPin).length) });
  return { ok: true };
}

// ---------- Data ----------
function ss_() {
  return SpreadsheetApp.openById(PROPS.getProperty('SHEET_ID'));
}
function readTable_(name) {
  const sh = ss_().getSheetByName(name);
  const cols = TABLES[name];
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, cols.length).getValues()
    .filter((r) => r[0] !== '' && r[0] !== null)
    .map((r) => {
      const o = {};
      cols.forEach((c, i) => {
        let v = r[i];
        if (v instanceof Date) v = Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
        if (NUM.indexOf(c) >= 0) v = v === '' ? 0 : Number(v);
        else v = v === null ? '' : String(v);
        o[c] = v;
      });
      return o;
    });
}
function rowValues_(name, row) {
  return TABLES[name].map((c) => {
    const v = row[c];
    if (NUM.indexOf(c) >= 0) return v === '' || v === null || v === undefined ? '' : Number(v);
    return v === null || v === undefined ? '' : String(v);
  });
}
function writeRows_(name, rows) {
  if (!rows.length) return;
  const sh = ss_().getSheetByName(name);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, TABLES[name].length).setValues(rows.map((r) => rowValues_(name, r)));
}

function rates_() {
  const out = { VND: 1, USD: 25400, updated: '' };
  try {
    const sh = ss_().getSheetByName('Rates');
    const vals = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 2).getValues();
    vals.forEach((r) => { if (r[0] && Number(r[1]) > 0) out[r[0]] = Number(r[1]); });
    out.updated = Utilities.formatDate(new Date(), TZ, 'HH:mm dd/MM');
  } catch (e) { /* giữ tỷ giá dự phòng */ }
  return out;
}

// pinLen: máy đã mở khóa bằng PIN báo độ dài PIN, để máy mới biết khi nào đủ số (cài trước bản này thì chưa có)
function bootstrap_(pinLen) {
  if (!PROPS.getProperty('PIN_LEN') && [4, 5, 6].includes(Number(pinLen))) PROPS.setProperty('PIN_LEN', String(pinLen));
  const data = {};
  Object.keys(TABLES).forEach((t) => { data[t] = readTable_(t); });
  return {
    ok: true, data, rates: rates_(),
    today: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'),
    sheetUrl: ss_().getUrl(),
    email: PROPS.getProperty('OWNER_EMAIL') || '',
    reminder: reminder_(),
    push: vapid_().pub,
    claude: !!PROPS.getProperty('CLAUDE_API_KEY'),
    model: PROPS.getProperty('CLAUDE_MODEL') || DEFAULT_MODEL,
  };
}

// ops: [{ t: 'upsert', table, row } | { t: 'delete', table, id }] — áp dụng theo thứ tự
function sync_(ops) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const book = ss_();
    const cache = {};
    const keysOf = (table) => {
      if (!cache[table]) {
        const sh = book.getSheetByName(table);
        const n = sh.getLastRow() - 1;
        const keyIdx = TABLES[table].indexOf(KEY_COL[table] || 'id') + 1;
        cache[table] = { sh, keyIdx, keys: n > 0 ? sh.getRange(2, keyIdx, n, 1).getValues().map((r) => String(r[0])) : [] };
      }
      return cache[table];
    };
    let applied = 0;
    ops.forEach((op) => {
      if (!TABLES[op.table]) return;
      const c = keysOf(op.table);
      const keyName = KEY_COL[op.table] || 'id';
      if (op.t === 'upsert') {
        const key = String(op.row[keyName]);
        const vals = [rowValues_(op.table, op.row)];
        const i = c.keys.indexOf(key);
        if (i >= 0) c.sh.getRange(i + 2, 1, 1, TABLES[op.table].length).setValues(vals);
        else { c.sh.getRange(c.keys.length + 2, 1, 1, TABLES[op.table].length).setValues(vals); c.keys.push(key); }
        applied++;
      } else if (op.t === 'delete') {
        const i = c.keys.indexOf(String(op.id));
        if (i >= 0) { c.sh.deleteRow(i + 2); c.keys.splice(i, 1); applied++; }
      }
    });
    return { ok: true, applied };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================
// Claude
// ============================================================
function claude_(content, schema, system) {
  const key = PROPS.getProperty('CLAUDE_API_KEY');
  if (!key) throw new Error('Chưa có Claude API key (vào Cài đặt để thêm)');
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' },
    muteHttpExceptions: true,
    payload: JSON.stringify({
      model: PROPS.getProperty('CLAUDE_MODEL') || DEFAULT_MODEL,
      max_tokens: 2048,
      system,
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content }],
    }),
  });
  const code = res.getResponseCode();
  const out = JSON.parse(res.getContentText());
  if (code !== 200) throw new Error('Claude lỗi ' + code + ': ' + (out.error && out.error.message || ''));
  if (out.stop_reason === 'refusal') throw new Error('Claude từ chối xử lý yêu cầu này');
  const text = (out.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

function txSchema_(wallets, cats) {
  return {
    type: 'object',
    properties: {
      ok: { type: 'boolean', description: 'false nếu không tìm thấy số tiền' },
      type: { type: 'string', enum: ['expense', 'income', 'transfer'] },
      amount: { type: 'number', description: 'Số tiền theo đơn vị tiền của ví (VND không có số lẻ)' },
      wallet: { type: 'string', enum: wallets },
      to: { type: 'string', enum: wallets.concat(['']), description: 'Ví nhận, chỉ khi type=transfer; ngược lại để rỗng' },
      cat: { type: 'string', enum: cats.concat(['']), description: 'Rỗng khi type=transfer' },
      date: { type: 'string', description: 'yyyy-MM-dd' },
      note: { type: 'string', description: 'Ghi chú ngắn gọn tiếng Việt, viết hoa chữ đầu' },
    },
    required: ['ok', 'type', 'amount', 'wallet', 'to', 'cat', 'date', 'note'],
    additionalProperties: false,
  };
}

function context_() {
  const wallets = readTable_('Wallets');
  const cats = readTable_('Categories');
  const parents = cats.filter((c) => !c.parent);
  const leaf = [];
  parents.forEach((p) => {
    const kids = cats.filter((c) => c.parent === p.id);
    if (kids.length) kids.forEach((k) => leaf.push({ id: k.id, label: `${p.name} › ${k.name}`, type: p.type }));
    else leaf.push({ id: p.id, label: p.name, type: p.type });
  });
  const wText = wallets.map((w) => `- ${w.id}: ${w.name} (${w.currency}${w.kind === 'saving' ? ', ví tiết kiệm' : String(w.kind || '').indexOf('held') === 0 ? ', tiền cầm hộ người khác' : ''})`).join('\n');
  const cText = leaf.map((c) => `- ${c.id}: ${c.label} [${c.type === 'income' ? 'thu' : 'chi'}]`).join('\n');
  return { walletIds: wallets.map((w) => w.id), catIds: leaf.map((c) => c.id), wText, cText };
}

function aiParse_(text, today) {
  if (!text) return { ok: false, error: 'Chưa nhập nội dung' };
  const ctx = context_();
  const system = `Bạn chuyển một câu ghi chép thu chi tiếng Việt thành một giao dịch JSON.
Hôm nay là ${today}. "hôm qua", "hôm kia", "thứ 2 tuần này"... tính theo ngày đó.
Quy ước số tiền: "k"/"nghìn"/"ngàn" = ×1.000; "tr"/"triệu"/"củ" = ×1.000.000; "1tr5" = 1.500.000; "2tr35" = 2.350.000; "$"/"usd"/"đô" = đô la Mỹ (chọn ví USD và giữ nguyên số đô).
Không nói rõ ví: khoản chi nhỏ dùng tiền mặt, lương/thu nhập dùng ngân hàng. "ck"/"chuyển khoản"/"thẻ" là ngân hàng. "rút tiền" là chuyển từ ngân hàng sang tiền mặt.
Ví hiện có:
${ctx.wText}
Danh mục (chọn danh mục con sát nghĩa nhất):
${ctx.cText}`;
  const r = claude_([{ type: 'text', text }], txSchema_(ctx.walletIds, ctx.catIds), system);
  return { ok: true, result: r };
}

function aiReceipt_(image, mediaType, today) {
  if (!image) return { ok: false, error: 'Không có ảnh' };
  const ctx = context_();
  const system = `Bạn đọc ảnh hóa đơn/biên lai và trả về MỘT giao dịch chi tổng (type=expense).
amount = tổng tiền phải trả cuối cùng (sau giảm giá, đã gồm VAT). date = ngày trên hóa đơn (yyyy-MM-dd), nếu không đọc được thì dùng ${today}.
note = tên cửa hàng + số món, ví dụ "Co.opmart · 12 món". Chọn danh mục chiếm phần lớn tiền.
Ví: nếu hóa đơn ghi thanh toán thẻ/chuyển khoản thì chọn ngân hàng, MoMo thì MoMo, còn lại tiền mặt.
Nếu ảnh không phải hóa đơn, trả ok=false.
Ví hiện có:
${ctx.wText}
Danh mục:
${ctx.cText}`;
  const content = [
    { type: 'image', source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: image } },
    { type: 'text', text: 'Đọc hóa đơn này.' },
  ];
  const r = claude_(content, txSchema_(ctx.walletIds, ctx.catIds), system);
  return { ok: true, result: r };
}

// ============================================================
// Jobs: định kỳ, cảnh báo, email
// ============================================================
function settings_() {
  const s = {};
  readTable_('Settings').forEach((r) => { s[r.key] = r.value; });
  return s;
}
const on_ = (s, k) => s[k] !== 'false';
const fmt_ = (n) => Math.round(n).toLocaleString('vi-VN') + ' ₫';
const short_ = (n) => Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1).replace('.0', '').replace('.', ',') + 'tr' : Math.round(n / 1e3) + 'k';

function sendMail_(subject, html) {
  const to = PROPS.getProperty('OWNER_EMAIL') || Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({
    to, subject: '[MidKCoin] ' + subject, name: 'MidKCoin',
    htmlBody: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111827;max-width:560px">${html}<p style="color:#9CA3AF;font-size:12px;margin-top:24px">Tắt/bật email trong Cài đặt của web.</p></div>`,
  });
}

function toVnd_(amount, walletId, wallets, rates) {
  const w = wallets.filter((x) => x.id === walletId)[0];
  return amount * (rates[w ? w.currency : 'VND'] || 1);
}
function parentOf_(catId, cats) {
  const c = cats.filter((x) => x.id === catId)[0];
  return c ? (c.parent || c.id) : '';
}

function dailyJob() {
  const now = new Date();
  const today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  const month = today.slice(0, 7);
  const day = Number(today.slice(8));
  const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const s = settings_();
  const recurring = readTable_('Recurring');
  const ops = [];
  const notes = [];
  let autoCount = 0;

  // 1. Khoản định kỳ
  recurring.forEach((r) => {
    const runDay = Math.min(r.day, dim);
    if (r.mode === 'auto' && day >= runDay && r.lastRun !== month) {
      const id = `auto-${r.id}-${month}`; // app nhận ra khoản tự ghi nhờ đầu "auto-"
      autoCount++;
      const goalDir = r.goal ? (r.type === 'transfer' ? 'in' : 'out') : '';
      ops.push({ t: 'upsert', table: 'Transactions', row: { id, date: today, type: r.type, amount: r.amount, wallet: r.wallet, to: r.to, cat: r.cat, goal: r.goal, goalDir, note: r.name, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } });
      r.lastRun = month;
      ops.push({ t: 'upsert', table: 'Recurring', row: r });
    }
    if (r.mode === 'remind' && on_(s, 'alertDue') && runDay - day === 2) {
      notes.push(`🔁 <b>${r.name}</b> đến hạn ngày ${runDay}/${month.slice(5)} (khoảng ${fmt_(r.amount)}). Nhớ nhập số tiền thực tế.`);
    }
  });
  if (ops.length) sync_(ops);

  // 2. Nợ / cho vay đến hạn
  if (on_(s, 'alertDue')) {
    readTable_('Debts').forEach((d) => {
      if (d.paid >= d.amount || !d.due) return;
      const diff = Math.round((new Date(d.due + 'T00:00:00') - new Date(today + 'T00:00:00')) / 864e5);
      if (diff === 2 || diff === 0 || diff === -1) {
        const who = d.kind === 'lend' ? `${d.person} cần trả bạn` : `Bạn cần trả ${d.person}`;
        notes.push(`🤝 ${who} <b>${fmt_(d.amount - d.paid)}</b> — ${diff > 0 ? `còn ${diff} ngày` : diff === 0 ? 'hạn là hôm nay' : 'đã quá hạn'}.`);
      }
    });
  }

  // 3. Cảnh báo ngân sách (mỗi mức chỉ gửi 1 lần/tháng)
  if (on_(s, 'alertBudget')) {
    const wallets = readTable_('Wallets'), cats = readTable_('Categories'), rates = rates_();
    const spent = {}, held = heldIds_(wallets);
    readTable_('Transactions').forEach((t) => {
      if (t.type === 'expense' && t.date.slice(0, 7) === month && !held[t.wallet]) {
        const p = parentOf_(t.cat, cats);
        spent[p] = (spent[p] || 0) + toVnd_(t.amount, t.wallet, wallets, rates);
      }
    });
    readTable_('Budgets').forEach((b) => {
      const sp = spent[b.cat] || 0;
      const level = sp > b.amount ? 'over' : b.amount && sp / b.amount >= 0.8 ? '80' : '';
      if (!level) return;
      const flag = `ALERT_${month}_${b.cat}_${level}`;
      if (PROPS.getProperty(flag)) return;
      PROPS.setProperty(flag, '1');
      const name = (cats.filter((c) => c.id === b.cat)[0] || {}).name || b.cat;
      notes.push(level === 'over'
        ? `🔴 <b>${name}</b> đã vượt ngân sách: ${fmt_(sp)} / ${fmt_(b.amount)} (vượt ${short_(sp - b.amount)}).`
        : `🟠 <b>${name}</b> đã dùng ${Math.round(sp / b.amount * 100)}% ngân sách: ${fmt_(sp)} / ${fmt_(b.amount)}.`);
    });
  }

  // 4. Thông báo ngoài app. Lỗi ở đây không được chặn email
  try {
    if (pushSubs_().length) {
      const lines = pushLines_(today, autoCount);
      if (lines.length) pushSend_(lines.join('\n'));
    }
  } catch (e) { console.error('Push: ' + (e && e.stack || e)); }

  if (notes.length) sendMail_(`${notes.length} điều cần để ý hôm nay`, notes.map((n) => `<p>${n}</p>`).join(''));
}

// Tiền cầm hộ (kind 'held' hoặc 'held:<ví chứa>'): không tính vào Thu/Chi, ngân sách
function heldIds_(wallets) {
  const r = {};
  wallets.forEach((w) => { if (w.kind === 'held' || String(w.kind || '').indexOf('held:') === 0) r[w.id] = true; });
  return r;
}

function summary_(from, to, title) {
  const wallets = readTable_('Wallets'), cats = readTable_('Categories'), rates = rates_();
  const tx = readTable_('Transactions').filter((t) => t.date >= from && t.date <= to);
  let inc = 0, exp = 0, saved = 0;
  const byCat = {}, held = heldIds_(wallets);
  tx.forEach((t) => {
    if (held[t.wallet]) return; // ví giữ hộ: tiền của người khác, không tính
    const v = toVnd_(t.amount, t.wallet, wallets, rates);
    if (t.type === 'income') inc += v;
    if (t.type === 'expense') { exp += v; const p = parentOf_(t.cat, cats); byCat[p] = (byCat[p] || 0) + v; }
    if (t.type === 'transfer' && t.goal && t.wallet !== t.to) saved += (t.goalDir === 'in' ? 1 : -1) * v;
  });
  const top = Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]).slice(0, 5).map((k) => {
    const c = cats.filter((x) => x.id === k)[0] || { name: k, icon: '' };
    return `<tr><td style="padding:4px 12px 4px 0">${c.icon} ${c.name}</td><td style="text-align:right">${fmt_(byCat[k])}</td></tr>`;
  }).join('');
  return `<h2 style="margin:0 0 4px">${title}</h2>
    <p style="color:#6B7280;margin:0 0 16px">${from.split('-').reverse().join('/')} – ${to.split('-').reverse().join('/')}</p>
    <table style="border-collapse:collapse;margin-bottom:16px">
      <tr><td style="padding:4px 12px 4px 0">Thu</td><td style="text-align:right;color:#15935A"><b>+${fmt_(inc)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0">Chi</td><td style="text-align:right;color:#D9434B"><b>−${fmt_(exp)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0">Còn lại</td><td style="text-align:right"><b>${fmt_(inc - exp)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0">Để dành ròng</td><td style="text-align:right">${fmt_(saved)}</td></tr>
    </table>
    ${top ? `<p style="margin:0 0 6px"><b>Chi nhiều nhất</b></p><table style="border-collapse:collapse">${top}</table>` : '<p>Không có khoản chi nào.</p>'}`;
}

// ============================================================
// Thông báo ngoài app (Web Push)
// Tin gửi đi KHÔNG kèm nội dung: máy nhận được thì gọi pushText để lấy câu chữ.
// Câu chữ hiện trên màn hình khóa nên không ghi số tiền hay tên người.
// ============================================================
const PUSH_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
const PUSH_SUB = 'https://kienltvnwork.github.io/thu-chi/';

function pushSubs_() { return JSON.parse(PROPS.getProperty('PUSH_SUBS') || '[]'); }
function savePushSubs_(list) { PROPS.setProperty('PUSH_SUBS', JSON.stringify(list.slice(-5))); } // tối đa 5 máy
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function pushOn_(endpoint) {
  const url = String(endpoint || '');
  if (!PUSH_HOSTS.test(url)) return { ok: false, error: 'Máy này chưa hỗ trợ thông báo' };
  return withLock_(() => { savePushSubs_(pushSubs_().filter((x) => x !== url).concat(url)); return { ok: true }; });
}
function pushOff_(endpoint) {
  return withLock_(() => { savePushSubs_(pushSubs_().filter((x) => x !== endpoint)); return { ok: true }; });
}
// Không cần đăng nhập: chỉ máy giữ đúng địa chỉ nhận (chuỗi bí mật dài) mới lấy được, và chỉ là câu chung chung
function pushText_(endpoint) {
  if (pushSubs_().indexOf(String(endpoint || '')) < 0) return { ok: false };
  return { ok: true, text: PROPS.getProperty('PUSH_TEXT') || '' };
}
function pushTest_() {
  if (!pushSubs_().length) return { ok: false, error: 'Chưa bật thông báo ngoài app' };
  const r = pushSend_('Thông báo thử: mọi thứ đang hoạt động.');
  return r.sent ? { ok: true } : { ok: false, error: 'Chưa gửi được (mã ' + r.codes.join(', ') + ')' };
}

// Gửi tới mọi máy đã bật. Máy đã gỡ app (404/410) thì bỏ khỏi danh sách.
function pushSend_(text) {
  const subs = pushSubs_(), gone = [], codes = [], jwt = {};
  if (!subs.length) return { sent: 0, codes };
  PROPS.setProperty('PUSH_TEXT', text);
  const key = vapid_();
  subs.forEach((url) => {
    try {
      const origin = url.match(/^https:\/\/[^/]+/)[0];
      jwt[origin] = jwt[origin] || vapidJwt_(origin, key);
      const code = UrlFetchApp.fetch(url, {
        method: 'post', payload: '', muteHttpExceptions: true,
        headers: { TTL: '43200', Urgency: 'high', Authorization: `vapid t=${jwt[origin]}, k=${key.pub}` },
      }).getResponseCode();
      codes.push(code);
      if (code === 404 || code === 410) gone.push(url);
    } catch (e) { console.error('Push: ' + e); codes.push('lỗi mạng'); }
  });
  if (gone.length) withLock_(() => savePushSubs_(pushSubs_().filter((x) => gone.indexOf(x) < 0)));
  return { sent: codes.filter((c) => c >= 200 && c < 300).length, codes };
}

// ---------- Chữ ký VAPID (ES256). Apps Script không có sẵn đường cong P-256 nên tự tính bằng BigInt ----------
const big_ = (hex) => BigInt('0x' + hex);
const B0 = BigInt(0), B1 = BigInt(1), B2 = BigInt(2), B3 = BigInt(3), B4 = BigInt(4), B8 = BigInt(8);
const EC_P = big_('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const EC_N = big_('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const EC_G = [big_('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'), big_('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'), B1];
const mod_ = (a, m) => { const r = a % m; return r < B0 ? r + m : r; };
function inv_(a, m) {
  let r0 = m, r1 = mod_(a, m), t0 = B0, t1 = B1;
  while (r1 > B0) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [t0, t1] = [t1, t0 - q * t1]; }
  return mod_(t0, m);
}
// Điểm [X, Y, Z] tọa độ Jacobi, null = điểm vô cực
function ecDouble_(p) {
  if (!p) return null;
  const [x, y, z] = p, P = EC_P, z2 = mod_(z * z, P), y2 = mod_(y * y, P);
  const s = mod_(B4 * x * y2, P), m = mod_(B3 * (x - z2) * (x + z2), P), x3 = mod_(m * m - B2 * s, P);
  return [x3, mod_(m * (s - x3) - B8 * y2 * y2, P), mod_(B2 * y * z, P)];
}
function ecAdd_(p, q) {
  if (!p) return q;
  if (!q) return p;
  const P = EC_P, z1 = mod_(p[2] * p[2], P), z2 = mod_(q[2] * q[2], P);
  const u1 = mod_(p[0] * z2, P), u2 = mod_(q[0] * z1, P), s1 = mod_(p[1] * z2 * q[2], P), s2 = mod_(q[1] * z1 * p[2], P);
  if (u1 === u2) return s1 === s2 ? ecDouble_(p) : null;
  const h = mod_(u2 - u1, P), r = mod_(s2 - s1, P), h2 = mod_(h * h, P), h3 = mod_(h2 * h, P), v = mod_(u1 * h2, P);
  const x3 = mod_(r * r - h3 - B2 * v, P);
  return [x3, mod_(r * (v - x3) - s1 * h3, P), mod_(h * p[2] * q[2], P)];
}
function ecMulG_(k) { // trả về tọa độ thường [x, y]
  let p = null;
  k.toString(2).split('').forEach((bit) => { p = ecDouble_(p); if (bit === '1') p = ecAdd_(p, EC_G); });
  const zi = inv_(p[2], EC_P), zi2 = mod_(zi * zi, EC_P);
  return [mod_(p[0] * zi2, EC_P), mod_(p[1] * zi2 * zi, EC_P)];
}
const hex32_ = (n) => ('0'.repeat(64) + n.toString(16)).slice(-64);
const hexBytes_ = (hex) => hex.match(/../g).map((h) => { const v = parseInt(h, 16); return v > 127 ? v - 256 : v; });
const bytesHex_ = (bytes) => bytes.map((b) => ('0' + (b & 255).toString(16)).slice(-2)).join('');
const b64_ = (x) => Utilities.base64EncodeWebSafe(x).replace(/=+$/, '');
const sha_ = (text) => bytesHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));

// Cặp khóa tạo một lần, khóa riêng chỉ nằm trong Script Properties
function vapid_() {
  const read = () => JSON.parse(PROPS.getProperty('VAPID') || 'null');
  return read() || withLock_(() => {
    const had = read();
    if (had) return had;
    const seed = [1, 2, 3, 4].map(() => Utilities.getUuid()).join('');
    const d = mod_(big_(sha_(seed)), EC_N - B1) + B1, q = ecMulG_(d);
    const key = { d: hex32_(d), pub: b64_(hexBytes_('04' + hex32_(q[0]) + hex32_(q[1]))) };
    PROPS.setProperty('VAPID', JSON.stringify(key));
    return key;
  });
}
function vapidJwt_(origin, key) {
  const part = (o) => b64_(Utilities.newBlob(JSON.stringify(o)).getBytes());
  const body = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: PUSH_SUB });
  return body + '.' + b64_(hexBytes_(ecSign_(body, key.d)));
}
function ecSign_(text, dHex) {
  const d = big_(dHex), e = big_(sha_(text));
  for (let i = 0; ; i++) {
    // số k bí mật, khác nhau cho mỗi nội dung
    const k = mod_(big_(bytesHex_(Utilities.computeHmacSha256Signature(i + ':' + Utilities.getUuid() + ':' + text, dHex))), EC_N);
    if (k === B0) continue;
    const r = mod_(ecMulG_(k)[0], EC_N), s = mod_(inv_(k, EC_N) * (e + r * d), EC_N);
    if (r !== B0 && s !== B0) return hex32_(r) + hex32_(s);
  }
}

// ---------- Sáng nay có gì cần báo (chỉ đếm số khoản). Mốc nhắc giống notices() trong app.js ----------
function pushLines_(today, autoCount) {
  const month = today.slice(0, 7), first = today.slice(8) === '01', lines = [];
  const toDate = (s) => new Date(s + 'T00:00:00Z');
  const plus = (n) => new Date(toDate(today).getTime() + n * 864e5).toISOString().slice(0, 10);
  const wallets = readTable_('Wallets'), cats = readTable_('Categories'), tx = readTable_('Transactions'), rates = rates_();
  const recurring = readTable_('Recurring');
  if (autoCount) lines.push(`Đã tự ghi ${autoCount} khoản định kỳ`);

  const due = { lend: 0, borrow: 0 };
  readTable_('Debts').forEach((d) => {
    if (d.paid >= d.amount) return;
    const diff = d.due ? Math.round((toDate(d.due) - toDate(today)) / 864e5) : null;
    if (diff === null ? first : diff === 2 || diff === 0 || diff === -1 || (diff < 0 && first)) due[d.kind === 'lend' ? 'lend' : 'borrow']++;
  });
  if (due.lend) lines.push(`${due.lend} khoản cho vay cần để ý`);
  if (due.borrow) lines.push(`${due.borrow} khoản bạn cần trả`);

  // Định kỳ của đúng 2 ngày tới (tính cả khi sang tháng mới)
  const soon = plus(2), sm = soon.slice(0, 7);
  const next = recurring.filter((r) => recDate_(r, sm) === soon && r.lastRun !== sm);
  const remind = next.filter((r) => r.mode === 'remind').length;
  if (remind) lines.push(`${remind} khoản định kỳ sắp tới hạn, nhớ ghi`);
  const need = {};
  recurring.forEach((r) => {
    if (r.mode !== 'auto' || r.type === 'income') return;
    [1, 2].forEach((n) => { const d = plus(n); if (recDate_(r, d.slice(0, 7)) === d && r.lastRun !== d.slice(0, 7)) need[r.wallet] = (need[r.wallet] || 0) + r.amount; });
  });
  const low = wallets.filter((w) => need[w.id] && next.some((r) => r.mode === 'auto' && r.type !== 'income' && r.wallet === w.id) && balance_(w, tx, wallets, rates) < need[w.id]).length;
  if (low) lines.push(`${low} ví không đủ tiền cho khoản sắp tự ghi`);

  // Ngân sách: mỗi mức báo một lần trong tháng
  const spent = {}, held = heldIds_(wallets);
  tx.forEach((t) => {
    if (t.type === 'expense' && t.date.slice(0, 7) === month && !held[t.wallet]) { const p = parentOf_(t.cat, cats); spent[p] = (spent[p] || 0) + toVnd_(t.amount, t.wallet, wallets, rates); }
  });
  const sent = JSON.parse(PROPS.getProperty('PUSH_BUDGET') || '{}');
  const flags = sent.month === month ? sent : { month };
  let bud = 0;
  readTable_('Budgets').forEach((b) => {
    const sp = spent[b.cat] || 0, level = sp > b.amount ? 2 : b.amount && sp / b.amount >= 0.8 ? 1 : 0;
    if (level > (flags[b.cat] || 0)) { flags[b.cat] = level; bud++; }
  });
  PROPS.setProperty('PUSH_BUDGET', JSON.stringify(flags));
  if (bud) lines.push(`${bud} danh mục chạm hạn mức ngân sách`);

  const prev = new Date(toDate(month + '-01').getTime() - 864e5).toISOString().slice(0, 7);
  if (first && tx.some((t) => t.date.slice(0, 7) === prev)) lines.push('Đã có tổng kết tháng trước');
  if (toDate(today).getUTCDay() === 1 && tx.some((t) => t.date >= plus(-7) && t.date < today)) lines.push('Đã có tổng kết tuần');
  return lines;
}
// Ngày chạy của khoản định kỳ trong tháng (tháng ngắn thì lấy ngày cuối)
function recDate_(r, month) {
  const [y, m] = month.split('-').map(Number), dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return month + '-' + ('0' + Math.min(r.day, dim)).slice(-2);
}
// Số dư một ví, cùng cách tính với balance() trong app.js
function balance_(w, tx, wallets, rates) {
  const into = (t) => toVnd_(t.amount, t.wallet, wallets, rates) / (rates[w.currency] || 1);
  return tx.reduce((b, t) => {
    if (t.wallet === w.id) {
      if (t.type === 'income') b += t.amount;
      if (t.type === 'expense' || t.type === 'transfer') b -= t.amount;
      if (t.type === 'debt') b += (t.goalDir === 'in' ? 1 : -1) * t.amount;
    }
    if (t.to === w.id && (t.type === 'expense' || t.type === 'transfer')) b += into(t);
    return b;
  }, w.initial);
}

// ---------- Nhắc ghi chi tiêu hằng ngày ----------
// Trigger của Google chạy lệch tối đa khoảng 15 phút so với giờ đã chọn
function reminder_() {
  return { on: PROPS.getProperty('REMIND_ON') === 'true', time: PROPS.getProperty('REMIND_TIME') || '21:00' };
}
function setReminder_(on, time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time || ''))) return { ok: false, error: 'Giờ nhắc không hợp lệ' };
  if (on && !pushSubs_().length) return { ok: false, error: 'Hãy bật thông báo ngoài app trước' };
  return withLock_(() => {
    ScriptApp.getProjectTriggers().forEach((t) => { if (t.getHandlerFunction() === 'reminderJob') ScriptApp.deleteTrigger(t); });
    if (on) {
      const [h, m] = time.split(':').map(Number);
      ScriptApp.newTrigger('reminderJob').timeBased().atHour(h).nearMinute(m).everyDays(1).inTimezone(TZ).create();
    }
    PROPS.setProperties({ REMIND_ON: String(on), REMIND_TIME: time });
    return { ok: true, reminder: reminder_() };
  });
}
function reminderJob() { pushSend_('Nhớ ghi chi tiêu hôm nay nhé'); }

function weeklyJob() {
  if (!on_(settings_(), 'weekly')) return;
  const end = new Date(); end.setDate(end.getDate() - 1);
  const start = new Date(end); start.setDate(start.getDate() - 6);
  const f = (d) => Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
  sendMail_('Tổng kết tuần', summary_(f(start), f(end), 'Tổng kết tuần qua'));
}

function monthlyJob() {
  if (!on_(settings_(), 'monthly')) return;
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  const f = (d) => Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
  const goals = readTable_('Goals');
  const tx = readTable_('Transactions');
  const goalHtml = goals.map((g) => {
    const saved = tx.reduce((s, t) => t.goal === g.id ? s + (t.goalDir === 'in' ? 1 : -1) * t.amount : s, g.initial);
    return `<li>${g.icon} ${g.name}: ${fmt_(saved)} / ${fmt_(g.target)} (${Math.round(saved / g.target * 100)}%)</li>`;
  }).join('');
  sendMail_(`Tổng kết tháng ${start.getMonth() + 1}/${start.getFullYear()}`,
    summary_(f(start), f(end), `Tổng kết tháng ${start.getMonth() + 1}/${start.getFullYear()}`) + (goalHtml ? `<p style="margin:16px 0 6px"><b>Mục tiêu tiết kiệm</b></p><ul>${goalHtml}</ul>` : ''));
}
