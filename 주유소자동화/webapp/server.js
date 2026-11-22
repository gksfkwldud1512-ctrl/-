'use strict';
const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const os      = require('os');
const { version } = require('./package.json');

// 바탕화면 탱크 실재고량 파일 고정 경로
const TANK_DESKTOP_FILE = path.join(os.homedir(), 'Desktop', '탱크 실재고량.xlsx');

const app  = express();
// PORT 환경변수로 테스트 서버를 다른 포트에 띄울 수 있음 (기본 3000)
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json());

// ── 외부 접속 로그인 (lib/auth.js) ─────────────────────────────
// 이 PC(localhost)는 그대로, 터널(Tailscale Funnel 등)로 들어온 요청은 로그인해야 통과
const auth = require('./lib/auth').createAuth(path.join(__dirname, 'data'));
app.use(auth.middleware);
app.get('/api/auth/status', (req, res) => {
  const external = auth.isExternal(req);
  res.json({ ok: true, external, loggedIn: !external || auth.validSession(req), hasPassword: auth.hasPassword() });
});
app.post('/api/auth/login', (req, res) => {
  const r = auth.login(req, req.body?.password);
  if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error });
  res.setHeader('Set-Cookie', auth.makeCookie(auth.isExternal(req)));
  res.json({ ok: true });
});
app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${auth.COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
  res.json({ ok: true });
});
// 비밀번호 정하기·바꾸기 — 이 PC에선 바로, 외부에선 지금 비밀번호 확인 후
app.post('/api/auth/password', (req, res) => {
  const { current, password } = req.body || {};
  if (auth.isExternal(req) && !auth.checkPassword(current)) return res.status(403).json({ ok: false, error: '지금 비밀번호가 다릅니다.' });
  try { auth.setPassword(password); }
  catch (e) { return res.status(400).json({ ok: false, error: e.message }); }
  if (auth.isExternal(req)) res.setHeader('Set-Cookie', auth.makeCookie(true));   // 바꾼 사람은 계속 로그인 상태로
  res.json({ ok: true });
});
// 이 PC에서만 쓰는 기능: 사내 BOS DB 접속, 홈택스 자동입력(PC 화면에서 브라우저를 띄움), 메일·카카오 계정 설정
app.use(['/api/test-bos-db', '/api/inspect-bos-db', '/api/hometax', '/api/hometax-fill',
         '/api/kakao/auth', '/api/kakao/callback', '/api/kakao/settings'], auth.localOnly);
app.post('/api/settings', auth.localOnly);

// 정적 파일 캐시 완전 방지 (HTML 포함 — 코드 업데이트 즉시 반영)
app.use((req, res, next) => {
  // API 응답도 포함 — 모바일 브라우저가 종합 데이터를 캐시해 옛 값이 보이던 문제 방지
  if (/\.(js|css|html)$/.test(req.path) || req.path.startsWith('/api/')
      || req.path === '/' || req.path === '') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/version', (req, res) => res.json({ version }));

const DATA_DIR    = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const OUTPUT_DIR  = path.join(__dirname, 'output');

[DATA_DIR, UPLOADS_DIR, OUTPUT_DIR].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// 여러 파일을 한 번에 올리면 같은 밀리초에 저장돼 이름이 겹쳐 덮어써짐 → 1씩 늘려 항상 다른 이름
let lastUploadStamp = 0;
function nextUploadStamp() {
  lastUploadStamp = Math.max(Date.now(), lastUploadStamp + 1);
  return lastUploadStamp;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => cb(null, `upload_${nextUploadStamp()}.xlsx`),
  }),
  fileFilter: (req, file, cb) => cb(null, /\.(xlsx|xls)$/i.test(file.originalname)),
});

// ── 업로드 기록 (자료 현황·정합성 점검용) ─────────────────────
// data/upload_log.json = [{ at, file, saved, type, range, targets[], warnings[] }] 최근 500건
const UPLOAD_LOG_FILE = path.join(DATA_DIR, 'upload_log.json');
const UPLOAD_LOG_MAX  = 500;

// multer는 한글 파일명을 latin1로 넘겨줌 → utf8로 복원
function uploadOriginalName(file) {
  try { return Buffer.from(file.originalname, 'latin1').toString('utf8'); } catch (_) { return file.originalname; }
}

function logUpload(file, type, targets, warnings = [], range = null) {
  try {
    const list = readJSON(UPLOAD_LOG_FILE, []);
    list.push({ at: new Date().toISOString(), file: file ? uploadOriginalName(file) : '',
                saved: file ? path.basename(file.path) : '', type, range, targets, warnings });
    writeJSON(UPLOAD_LOG_FILE, list.slice(-UPLOAD_LOG_MAX));
  } catch (e) { console.error('[upload-log]', e.message); }
}

const CUSTOMERS_FILE       = path.join(DATA_DIR, 'customers.json');
const SETTINGS_FILE        = path.join(DATA_DIR, 'settings.json');
const PURCHASE_PRICES_FILE = path.join(DATA_DIR, 'purchase_prices.json');
const PURCHASE_LOTS_FILE    = path.join(DATA_DIR, 'purchase_lots.json');
const FIFO_DAILY_FILE       = path.join(DATA_DIR, 'fifo_daily_prices.json');
const TANK_ACTUALS_FILE     = path.join(DATA_DIR, 'tank_actuals.json');
const EXPENSES_FILE         = path.join(DATA_DIR, 'expenses.json');
const DAILY_DIR            = path.join(DATA_DIR, 'daily');
const BANK_DEPOSITS_FILE   = path.join(DATA_DIR, 'bank_deposits.json');
const COMPLETION_FILE      = path.join(DATA_DIR, 'completion.json');
const AR_DEPOSITS_FILE     = path.join(DATA_DIR, 'ar_deposits.json');
const AR_ALIASES_FILE      = path.join(DATA_DIR, 'ar_vendor_aliases.json');
const AR_MANUAL_PAID_FILE  = path.join(DATA_DIR, 'ar_manual_paid.json');

// (폐지 2026-11-04) 사람이 근거 없이 "완납 처리/받음 체크"하던 기능 — 이제 미수는 통장 입금·카드결제 자료로만 지움.
//   ar_manual_paid.json은 기록으로만 남기고 계산에 쓰지 않음. 통장·카드 자료가 없는 돈(개인통장 입금 등)은
//   data/ar_extra_deposits.json에 날짜·금액·계좌를 적어 넣음 (loadArExtraDeposits)
function loadArManualPaidSet() {
  return new Set();
}

// 개인통장 등 앱이 모르는 계좌로 받은 외상대금 — VS Code에서 data/ar_extra_deposits.json을 직접 수정
//   { "입금": [ { "날짜": "2026-10-15", "업체": "배준용", "금액": 500000, "대상월": "2026-09",
//               "입금계좌": "대표 개인통장(농협)", "메모": "" } ] }
//   대상월: "2026-09" 한 달 / ["2026-08","2026-09"] 여러 달(오래된 달부터 채움) / [{"월":"2026-08","금액":300000}, …] 금액 지정
const AR_EXTRA_DEPOSITS_FILE = path.join(DATA_DIR, 'ar_extra_deposits.json');
const AR_EXTRA_TEMPLATE = {
  '설명': [
    '개인통장 등 앱이 모르는 계좌로 받은 외상대금을 여기에 적으면 미수에서 빠집니다 (통장·카드 자료가 있는 입금은 적지 마세요 — 이중 반영).',
    '입금 한 건 = { } 하나. 날짜(YYYY-MM-DD)·업체(미수확인 화면의 거래처명 그대로)·금액(숫자, 쉼표 없이)·대상월·입금계좌는 꼭 적기.',
    '대상월: "2026-09" 또는 ["2026-08","2026-09"](오래된 달부터 채움) 또는 [{"월":"2026-08","금액":300000},{"월":"2026-09","금액":200000}]',
    '저장하면 미수확인 화면을 새로 열 때 바로 반영됩니다 (서버 재시작 불필요). 잘못 적은 줄은 화면 위쪽에 빨간 글씨로 표시됩니다.',
  ],
  '예시(반영 안 됨)': { '날짜': '2026-10-15', '업체': '배준용', '금액': 500000, '대상월': '2026-09', '입금계좌': '대표 개인통장(농협)', '메모': '' },
  '입금': [],
};
function loadArExtraDeposits() {
  if (!fs.existsSync(AR_EXTRA_DEPOSITS_FILE)) {
    try { fs.writeFileSync(AR_EXTRA_DEPOSITS_FILE, JSON.stringify(AR_EXTRA_TEMPLATE, null, 2), 'utf8'); } catch (_) {}
  }
  const errors = [];
  let raw;
  try { raw = JSON.parse(fs.readFileSync(AR_EXTRA_DEPOSITS_FILE, 'utf8').replace(/^﻿/, '')); }
  catch (e) { return { deposits: [], errors: [`ar_extra_deposits.json을 읽을 수 없습니다 (쉼표·따옴표 확인): ${e.message}`] }; }
  const list = Array.isArray(raw) ? raw : (raw['입금'] || []);
  const deposits = [];
  list.forEach((r, i) => {
    const no = `${i + 1}번째 입금`;
    const date = String(r['날짜'] || '').trim().replace(/[./]/g, '-');
    const vendor = String(r['업체'] || '').trim();
    const amount = Number(String(r['금액'] ?? '').replace(/,/g, ''));
    const account = String(r['입금계좌'] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return errors.push(`${no}: 날짜를 2026-10-15 형식으로 적어 주세요`);
    if (!vendor) return errors.push(`${no}: 업체가 없습니다`);
    if (!(amount > 0)) return errors.push(`${no} (${vendor}): 금액이 없습니다`);
    if (!account) return errors.push(`${no} (${vendor}): 입금계좌를 적어 주세요 (어느 통장으로 받았는지)`);
    let tm = r['대상월'];
    if (!tm) return errors.push(`${no} (${vendor}): 대상월이 없습니다`);
    if (!Array.isArray(tm)) tm = [tm];
    let assign;
    if (tm.every(x => typeof x === 'object' && x)) {
      assign = tm.map(x => ({ month: String(x['월'] || '').trim(), amount: Number(String(x['금액'] ?? '').replace(/,/g, '')) }));
      if (assign.some(a => !/^\d{4}-\d{2}$/.test(a.month) || !(a.amount > 0))) return errors.push(`${no} (${vendor}): 대상월의 "월"·"금액"을 확인해 주세요`);
      const sum = assign.reduce((s, a) => s + a.amount, 0);
      if (Math.abs(sum - amount) > 1) return errors.push(`${no} (${vendor}): 대상월 금액 합계 ${sum.toLocaleString()} ≠ 입금 금액 ${amount.toLocaleString()}`);
    } else {
      const months = tm.map(x => String(x).trim());
      if (months.some(m => !/^\d{4}-\d{2}$/.test(m))) return errors.push(`${no} (${vendor}): 대상월을 2026-09 형식으로 적어 주세요`);
      assign = months.length === 1 ? [{ month: months[0], amount }] : null;   // 여러 달 = 배분 로직이 오래된 달부터 채움
      if (!assign) assign = months.sort().map(m => ({ month: m, amount: 0 }));
    }
    deposits.push({ id: `extra_${date}_${i}`, date, month: date.slice(0, 7), amount, vendor, account, memo: String(r['메모'] || ''), assign });
  });
  return { deposits, errors };
}

const AR_CARD_PAYMENTS_FILE = path.join(DATA_DIR, 'ar_card_payments.json');
const AR_DISCOUNT_FILE      = path.join(DATA_DIR, 'ar_discount_vendors.json');

// 미수 배분에 쓰는 입금 목록 = 통장 입금(ar_deposits) + 사람이 매칭한 현장 카드결제
// 카드결제는 대상 월이 확정된 수동 입금으로 취급 (근거 "card")
function loadArDepositsWithCards() {
  // 유가보조 업체의 카드결제 기록 중 정산 파일과 같은 날·같은 금액은 정산 입금으로 셈 (이중 계산 방지)
  const cards = readJSON(AR_CARD_PAYMENTS_FILE, []).filter(c => !isArSubsidyDuplicate(c.vendorName, c.date, c.amount)).map(c => ({
    id: `card_${c.id}`, date: c.date, month: c.date.slice(0, 7), amount: c.amount,
    payer: `카드 ${c.cardCompany || ''} ${c.cardNo || ''}`.trim(),
    note: `현장 카드결제 (승인 ${c.approvalNo})`,
    matchedVendor: c.vendorName, manual: true, isCard: true, splits: [],
    monthAssign: c.assign || [{ month: c.month, amount: c.amount }],
  }));
  // 개인통장 등 직접 적은 입금 (data/ar_extra_deposits.json)
  const extras = loadArExtraDeposits().deposits.map(x => ({
    id: x.id, date: x.date, month: x.month, amount: x.amount,
    payer: x.account, note: `직접 기록 입금 (ar_extra_deposits.json)${x.memo ? ' — ' + x.memo : ''}`,
    matchedVendor: x.vendor, manual: true, isExtra: true, splits: [],
    monthAssign: x.assign.some(a => !a.amount) ? null : x.assign,
    extraMonths: x.assign.some(a => !a.amount) ? x.assign.map(a => a.month) : null,
  }));
  // 통장 입금은 비고·사람 확정·학습 프로필로 업체·월을 정한 뒤 사용 (resolveArDeposits)
  const arMatrix = require('./lib/arLedger').buildArMatrix(DATA_DIR);
  const base = routeUmbrellaDeposits(routeDeliveryDeposits(resolveArDeposits(readJSON(AR_DEPOSITS_FILE, [])),
    arMatrix, loadArProfiles()), arMatrix).concat(cards, extras, arSubsidyDeposits());
  return base.concat(bosReceiptDeposits(base));
}

// BOS 유류대 입금현황(ar_bos_receipts.json) → 통장으로 확인할 수 없는 받은 돈
//   현장카드·기타 업체: 등록된 입금 전부 (현금으로 등록돼 있어도 실제로는 현장 카드결제)
//   통장 업체: 통장으로 안 들어오는 것만 — 입금유형 카드·상품권·조정(할인·별도 결제), 참고사항 카드·화물복지·유가보조
//   업체·등록월별로 합쳐 그 달(등록일이 속한 달 = 갚은 거래월)에 배정
//   통장·카드 매칭·확인 처리로 이미 받은 달은 "현금" 등록이 그 돈과 같은 돈이라 빼고, 비현금 등록만 더함
//   BOS는 달력 월로, 앱은 마감 기간(26~25)으로 나누는 등 경계가 달라 앞뒤 달로 조금씩 넘치므로
//   남는 돈은 앞서 등록된 달의 부족분부터 채우고, 그래도 남으면 다음 등록 달로 넘김 (마지막 달은 초과로 둠)
const AR_BOS_RECEIPTS_FILE = path.join(DATA_DIR, 'ar_bos_receipts.json');
function bosReceiptDeposits(baseDeposits) {
  const receipts = readJSON(AR_BOS_RECEIPTS_FILE, []);
  if (!receipts.length) return [];
  const { NONFUEL_SUFFIX } = require('./lib/arLedger');
  const profiles = loadArProfiles();
  const groups = new Map();
  for (const r of receipts) {
    // 유가보조 업체의 유가보조·버스 화물복지 결제 등록은 정산 파일(주유분 줄)과 같은 돈
    if (isArSubsidyDuplicate(r.vendor, r.date, r.amount, r.note || '') && /유가보조|화물복지|버스/.test(r.note || '')) continue;
    const pt = profiles[r.vendor]?.payType;
    const nonCash = r.kind !== '현금' || /카드|화물복지|유가보조/.test(r.note);
    if ((pt === 'bank' || !pt) && !nonCash) continue;
    // 유외상품 따로 관리 업체: 참고사항에 요소수·유록스 등이 적힌 등록은 "업체 · 유외상품" 줄로
    const vendor = profiles[r.vendor]?.splitNonFuel && /요소수|유록스|유외|워셔/.test(r.note) ? r.vendor + NONFUEL_SUFFIX : r.vendor;
    const month = r.date.slice(0, 7);
    const key = `${vendor}|${month}`;
    if (!groups.has(key)) groups.set(key, { vendor, month, date: r.date, amount: 0, nonCash: 0, rows: [] });
    const g = groups.get(key);
    g.amount += r.amount;
    if (nonCash) g.nonCash += r.amount;
    g.rows.push(r);
    if (r.date > g.date) g.date = r.date;
  }
  // 통장 입금·카드 매칭·확인 처리로 이미 받은 몫은 BOS 등록과 같은 돈 → 그만큼은 빼고 남은 외상만 채움
  const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
  const arMatrix = buildArMatrix(DATA_DIR);
  const noteOf = g => g.rows.map(r => `${r.date.slice(5)} ${r.kind}${r.cardCompany ? '(' + r.cardCompany + ')' : ''} ${r.amount.toLocaleString()}${r.note ? ' ' + r.note : ''}`).join(' / ');
  const base = allocateArDeposits(arMatrix, baseDeposits, loadArManualPaidSet(), loadArDiscountVendors());
  const byVendor = new Map();
  [...groups.values()].sort((a, b) => a.month.localeCompare(b.month)).forEach(g => {
    if (!byVendor.has(g.vendor)) byVendor.set(g.vendor, []);
    byVendor.get(g.vendor).push(g);
  });
  const out = [];
  for (const [vendor, list] of byVendor) {
    const bm = new Map((base[vendor]?.months || []).map(m => [m.month, m]));
    // 잔액 관리 업체: 등록 한 건 = 결제 한 건. 이미 카드·통장으로 잡힌 같은 금액(앞뒤 31일 안)은 같은 돈이라 뺌
    if (profiles[vendor]?.balanceMode) {
      const known = baseDeposits.filter(d => d.matchedVendor === vendor).map(d => ({ date: d.date, amount: d.amount, used: false }));
      for (const r of list.flatMap(g => g.rows)) {
        const dup = known.find(k => !k.used && k.amount === r.amount && Math.abs(daysBetween(k.date, r.date)) <= 31);
        if (dup) { dup.used = true; continue; }
        out.push({ id: `bos_${vendor}|${r.slip || r.date}`, date: r.date, month: r.date.slice(0, 7), amount: r.amount, payer: 'BOS 입금등록',
          note: noteOf({ rows: [r] }), matchedVendor: vendor, manual: true, isCard: true, isBos: true, splits: [],
          monthAssign: [{ month: r.date.slice(0, 7), amount: r.amount }] });
      }
      continue;
    }
    // 유외상품 줄: 몇 달치를 모아 낸 돈 → 참고사항의 시작 월("2/1 ~ 6/30")부터 오래된 미수 달 순으로 채움
    if (vendor.endsWith(NONFUEL_SUFFIX)) {
      const rem = new Map([...bm].map(([m, x]) => [m, Math.max(0, x.remaining)]));
      for (const g of list) {
        const st = g.rows.map(r => r.note.match(/(\d{1,2})\s*\/\s*\d{1,2}\s*~/)).find(Boolean);
        const from = st ? `${g.month.slice(0, 4)}-${st[1].padStart(2, '0')}` : '';
        let pool = g.amount;
        const assign = [];
        for (const [m, left] of [...rem].sort()) {
          if (pool <= 0 || m < from || m > g.month || left <= 0) continue;
          const amt = Math.min(pool, left);
          assign.push({ month: m, amount: amt }); rem.set(m, left - amt); pool -= amt;
        }
        if (pool > 0) assign.push({ month: g.month, amount: pool });
        out.push({ id: `bos_${vendor}|${g.month}`, date: g.date, month: g.month, amount: g.amount, payer: 'BOS 입금등록',
          note: noteOf(g), matchedVendor: vendor, manual: true, isCard: true, isBos: true, splits: [], monthAssign: assign });
      }
      continue;
    }
    const rem = new Map(list.map(g => [g.month, Math.max(0, bm.get(g.month)?.remaining || 0)]));
    const paidElsewhere = new Set(list.filter(g => bm.get(g.month)?.paid > 0 || bm.get(g.month)?.manualPaidCard).map(g => g.month));
    let carry = 0;
    list.forEach((g, i) => {
      if (!bm.has(g.month)) return;   // 이 업체 외상이 없는 달 (다른 업체 몫을 합쳐 등록한 것 등) — 넘기지 않음
      // 그 달을 통장·카드 매칭·확인 처리로 이미 받았으면 현금 등록은 같은 돈 — 비현금 등록(할인·카드 등)으로 그 달 남은 몫만 채움
      let pool = carry + (paidElsewhere.has(g.month) ? Math.min(Math.max(0, g.nonCash), rem.get(g.month)) : Math.max(0, g.amount));
      carry = 0;
      const assign = [];
      const give = (month, amt) => {
        if (amt <= 0) return;
        const same = assign.find(x => x.month === month);
        if (same) same.amount += amt; else assign.push({ month, amount: amt });
        rem.set(month, rem.get(month) - amt); pool -= amt;
      };
      give(g.month, Math.min(pool, rem.get(g.month)));
      list.slice(0, i).forEach(p => { if (rem.get(p.month) > AR_DONE_TOL) give(p.month, Math.min(pool, rem.get(p.month))); });
      if (pool > 0) {
        if (i < list.length - 1) carry = pool;
        else if (!paidElsewhere.has(g.month)) give(g.month, pool);
      }
      if (!assign.length) return;   // 전부 다음 달로 넘어감
      out.push({
        id: `bos_${vendor}|${g.month}`, date: g.date, month: g.month, amount: assign.reduce((s, a) => s + a.amount, 0),
        payer: 'BOS 입금등록',
        note: noteOf(g)
          + (g.amount !== assign.reduce((s, a) => s + a.amount, 0) || assign.length > 1 ? ' (앞뒤 달과 차액 조정)' : ''),
        matchedVendor: vendor, manual: true, isCard: true, isBos: true, splits: [],
        monthAssign: assign,
      });
    });
  }
  return out;
}

// BOS 유류대 입금현황 업로드 → 파일 기간 안의 기존 행은 새 파일 내용으로 교체
async function ingestArBosReceipts(file) {
  const { parseBosReceipts } = require('./lib/arBosReceiptParser');
  const { rows, range } = await parseBosReceipts(file.path);
  if (!rows.length) throw new Error('입금 행이 없습니다.');
  const kept = readJSON(AR_BOS_RECEIPTS_FILE, []).filter(r => r.date < range.from || r.date > range.to);
  writeJSON(AR_BOS_RECEIPTS_FILE, kept.concat(rows).sort((a, b) => a.date.localeCompare(b.date) || a.slip.localeCompare(b.slip)));
  return { count: rows.length, range };
}

function loadArDiscountVendors() { return readJSON(AR_DISCOUNT_FILE, {}); }

// 외상 한 달의 상태 — 입금 지연(lagMonths) 기한 전이면 "입금 대기"(정상), 지나면 "미수"
//   done 완료 | discount 할인 입금으로 완료 | waiting 입금 대기 | partial-wait 일부 입금·기한 전
//   short 부족(기한 지남) | overdue 미수(기한 지남) | card-wait 현장카드 업체 받음 체크 전
//   balance 잔액 관리 업체(수시로 아무 금액 결제)의 아직 안 갚은 달
const AR_DONE_TOL = 100;
function arMonthStatus(m, profile, nowYm) {
  if (!(m.charge > 0)) return null;
  if (m.remaining <= AR_DONE_TOL) return 'done';
  if (profile?.balanceMode) return 'balance';
  const disc = profile?.discount;
  if (disc && m.paid > 0) {
    const allow = disc.rate ? m.charge * disc.rate * 1.3 + AR_DONE_TOL : (disc.fixed || 0) + 1000;
    if (m.remaining <= allow) return 'discount';
  }
  if (profile?.payType === 'card') return 'card-wait';
  const { ymShift } = require('./lib/arLearn');
  // 마감일 업체(기간 26~25 등) + 정해진 입금일(다음달 10일): 입금일이 주말·공휴일이면 며칠 늦게 들어오므로 여유 AR_PAYDAY_GRACE일
  if (m.dueDate) {
    const today = localDateStr(new Date());
    if (today <= addDaysStr(m.dueDate, AR_PAYDAY_GRACE)) return m.paid > 0 ? 'partial-wait' : 'waiting';
    return m.paid > 0 ? 'short' : 'overdue';
  }
  const hi = profile?.lagMonths?.[1] ?? 2;
  if (nowYm <= ymShift(m.month, hi)) return m.paid > 0 ? 'partial-wait' : 'waiting';
  return m.paid > 0 ? 'short' : 'overdue';
}

const AR_PAYDAY_GRACE = 4;
function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDaysStr(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + n));
}

function currentYm() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// 업체 months 배열에 status를 달고 상태별 금액 합계
// unresolved: 이 업체의 "확인 필요" 입금 — 그 입금이 들어갈 만한 달(suggestedWindow)은 미수 대신 "확인 필요"(review)
function annotateArStatus(months, profile, unresolved = [], nowYm = currentYm()) {
  const sum = { overdue: 0, waiting: 0, cardWait: 0, review: 0, overdueMonths: 0 };
  const reviewMonths = new Set(unresolved.flatMap(u => (u.suggestedWindow || []).map(w => w.month)));
  const { ymShift } = require('./lib/arLearn');
  months.forEach(m => {
    // 입금일이 정해진 업체: 기간이 끝난 다음 달 payDay일이 입금 예정일
    if (profile?.payDay > 0) m.dueDate = `${ymShift(m.month, 1)}-${String(Math.min(28, profile.payDay)).padStart(2, '0')}`;
    m.status = arMonthStatus(m, profile, nowYm);
    if ((m.status === 'overdue' || m.status === 'short') && reviewMonths.has(m.month)) m.status = 'review';
    const left = Math.max(0, m.remaining || 0);
    if (m.status === 'overdue' || m.status === 'short' || m.status === 'balance') { sum.overdue += left; sum.overdueMonths++; }
    else if (m.status === 'waiting' || m.status === 'partial-wait') sum.waiting += left;
    else if (m.status === 'card-wait') sum.cardWait += left;
    else if (m.status === 'review') sum.review += left;
  });
  return sum;
}
// ── 외상 입금 매칭: 업체별 결제 특징(프로필) + 학습 기반 자동 매칭 ─────────────
// data/ar_vendor_profiles.json = { 업체명: { payType:'bank'|'card'|'other'|null, payers[], lagMonths:[lo,hi],
//   discount:{rate}|{fixed}|null, payGroup, noteKeywords[], installments, confirmed, memo, edited, stats } }
//   처음엔 통장 비고(사장님이 적은 대상 월)로 학습한 초안(lib/arLearn.js), 점검 화면에서 고친 값은 edited=true로 보존
// data/ar_ignore_payers.json = [정규식 문자열] — 외상과 무관한 입금(카드사 정산·대출·세무서 환급·이자 등)
const AR_PROFILES_FILE = path.join(DATA_DIR, 'ar_vendor_profiles.json');
const AR_IGNORE_FILE   = path.join(DATA_DIR, 'ar_ignore_payers.json');
const DEFAULT_AR_IGNORE = ['^현\\d{6,}', '현대주덕', '세무서', '이자', '결산', '스카이넷', '면세유환급'];

function arIgnoreMatcher() {
  const { stripBankSuffix } = require('./lib/bankExpenseParser');
  const res = readJSON(AR_IGNORE_FILE, DEFAULT_AR_IGNORE).map(p => { try { return new RegExp(p); } catch (_) { return null; } }).filter(Boolean);
  return payer => { const s = stripBankSuffix(payer); return res.some(r => r.test(s)); };
}

function arMatchContext(arMatrix) {
  const { buildVendorAliasIndex, matchPayerToVendor } = require('./lib/arLedger');
  // "업체 · 배달" 줄은 입금자명 매칭 대상에서 뺌 (본 업체와 이름이 같아 업체를 하나로 못 정하게 됨) — 배달분은 routeDeliveryDeposits가 나눔
  const { DELIVERY_SUFFIX } = require('./lib/arLedger');
  // "업체 · 주유분(유가보조)" 줄도 뺌 — 통장 입금은 안 들어오고 정산 파일로만 받음
  const { SUBSIDY_SUFFIX } = require('./lib/arLedger');
  const aliasIndex = buildVendorAliasIndex([...arMatrix.byVendor.keys()].filter(k => !k.endsWith(DELIVERY_SUFFIX) && !k.endsWith(SUBSIDY_SUFFIX)),readJSON(CUSTOMERS_FILE, []), readJSON(AR_ALIASES_FILE, {}));
  return { aliasIndex, matchPayer: matchPayerToVendor, isIgnored: arIgnoreMatcher() };
}

// 통장 비고로 프로필 초안을 학습해 저장된 프로필과 합침 (사람이 고친 업체(edited)는 그대로 둠)
function learnArProfiles() {
  const { buildArMatrix } = require('./lib/arLedger');
  const { learnFromNotes, buildProfiles } = require('./lib/arLearn');
  const arMatrix = buildArMatrix(DATA_DIR);
  const learned  = learnFromNotes(readJSON(AR_DEPOSITS_FILE, []), arMatrix, arMatchContext(arMatrix));
  const cardVendors = new Set([
    ...readJSON(AR_CARD_PAYMENTS_FILE, []).map(c => c.vendorName),
    ...Object.keys(AR_FIXED_CARD_VENDORS), ...Object.entries(readJSON(AR_PROFILES_FILE, {})).filter(([, p]) => p?.splitNonFuel).map(([n]) => n),
  ]);
  const drafts = buildProfiles(learned.filter(a => a.vendor && a.months.length), arMatrix, { cardVendors });
  // 사람이 등록해 둔 입금계좌명(ar_vendor_aliases)도 입금자명으로
  for (const [v, names] of Object.entries(readJSON(AR_ALIASES_FILE, {}))) {
    if (!drafts[v]) continue;
    names.forEach(n => { if (!drafts[v].payers.includes(n)) drafts[v].payers.push(n); });
  }
  const saved = readJSON(AR_PROFILES_FILE, {});
  const merged = {};
  for (const [v, d] of Object.entries(drafts)) {
    const s = saved[v];
    merged[v] = s?.edited ? { ...s, stats: d.stats } : { ...d, confirmed: !!s?.confirmed, memo: s?.memo || '' };
  }
  for (const [v, s] of Object.entries(saved)) if (!merged[v]) merged[v] = s;   // 이번 학습에 없는 업체도 유지
  writeJSON(AR_PROFILES_FILE, merged);
  return { profiles: merged, learned };
}

function loadArProfiles() {
  const all = fs.existsSync(AR_PROFILES_FILE) ? readJSON(AR_PROFILES_FILE, {}) : learnArProfiles().profiles;
  // 유외상품 따로 관리 업체(splitNonFuel): 미수 표의 "업체 · 유외상품" 줄도 같은 결제방식으로
  const { NONFUEL_SUFFIX } = require('./lib/arLedger');
  for (const [n, p] of Object.entries(all)) {
    if (!p?.splitNonFuel) continue;
    const k = n + NONFUEL_SUFFIX;
    all[k] = { payers: [], lagMonths: null, discount: null, payGroup: null, noteKeywords: [], memo: '', ...all[k], payType: p.payType, nonFuelOf: n };
  }
  // 배달 따로 관리 업체(splitDelivery): "업체 · 배달" 줄 — 입금자명·지연은 본 업체와 같게
  const { DELIVERY_SUFFIX } = require('./lib/arLedger');
  for (const [n, p] of Object.entries(all)) {
    if (!p?.splitDelivery) continue;
    const k = n + DELIVERY_SUFFIX;
    all[k] = { payers: [], lagMonths: p.lagMonths || null, discount: null, payGroup: null, noteKeywords: [], memo: '', ...all[k], payType: p.payType, nonFuelOf: n, deliveryOf: n };
  }
  // 유가보조 업체 "업체 · 주유분(유가보조)" 줄: 다음 달 중순 정산 → 입금 기한 1개월
  const { SUBSIDY_SUFFIX } = require('./lib/arLedger');
  for (const n of [...AR_SUBSIDY_VENDORS, ...Object.keys(AR_SUBSIDY_UMBRELLA)]) {
    const k = n + SUBSIDY_SUFFIX;
    all[k] = { payers: [], discount: null, payGroup: null, noteKeywords: [], memo: '', ...all[k], payType: 'other', lagMonths: [1, 1], nonFuelOf: n, subsidyOf: n };
  }
  return all;
}

// 배달 따로 관리 업체: 통장 입금 중 배달분을 "업체 · 배달" 줄로 보냄
//   비고에 "배달"이 있거나, 배달 줄의 오래된 미수 연속 달 합계와 입금액이 같으면(±100원) 배달분
//   대상 달은 비고 월이 배달 줄에 있으면 그 달, 아니면 오래된 미수 달부터 연속으로 금액이 맞는 달들
function routeDeliveryDeposits(deposits, arMatrix, profiles) {
  const { DELIVERY_SUFFIX } = require('./lib/arLedger');
  const bases = Object.entries(profiles).filter(([, p]) => p?.splitDelivery).map(([n]) => n);
  if (!bases.length) return deposits;
  const used = new Map();   // 배달 줄 달별로 이미 배정된 금액
  const out = deposits.map(d => ({ ...d }));
  for (const base of bases) {
    const dv = base + DELIVERY_SUFFIX;
    const charges = (arMatrix.byVendor.get(dv) || []).slice().sort((a, b) => a.month.localeCompare(b.month));
    if (!charges.length) continue;
    const left = ym => (charges.find(c => c.month === ym)?.charge || 0) - (used.get(ym) || 0);
    // 이 업체로 매칭된 입금 + 업체를 못 정했지만 입금자명이 이 업체 입금자명인 입금(배달분은 주유분 달과 금액이 안 맞아 못 정해짐)
    const payers = (profiles[base]?.payers || []).map(p => p.replace(/\s/g, '')).filter(Boolean);
    const payerOf = d => String(d.payer || '').split('/')[0].replace(/\s/g, '');
    const mine = out.filter(d => !(d.splits || []).length && !d.ignored &&
        (d.matchedVendor === base || (!d.matchedVendor && payers.includes(payerOf(d)))))
      .sort((a, b) => a.date.localeCompare(b.date));
    for (const d of mine) {
      if (d.manual && d.monthAssign?.length && d.matchBasis === 'manual' && !/배달/.test(d.note || '')) continue;
      const open = charges.filter(c => c.month < d.date.slice(0, 7) && left(c.month) > 100).map(c => c.month);
      let pick = null;
      for (let i = 0; i < open.length && !pick; i++) {
        let sum = 0;
        for (let j = i; j < open.length; j++) {
          sum += left(open[j]);
          if (Math.abs(sum - d.amount) <= 100) { pick = open.slice(i, j + 1); break; }
          if (sum > d.amount + 100) break;
        }
      }
      const noteDel = /배달/.test(d.note || '');
      if (!pick && !noteDel) continue;
      // 주유분 달과 금액이 정확히 맞는 입금(비고 "N월 버스" 등)은 주유분으로 둠
      if (!noteDel && (d.monthAssign || []).some(m => Math.abs((arMatrix.byVendor.get(base) || []).find(c => c.month === m.month)?.charge - d.amount) <= 100)) continue;
      const months = pick || (open.length ? [open[0]] : null);
      if (!months) continue;
      let rest = d.amount;
      const assign = months.map((ym, i) => {
        const a = i === months.length - 1 ? rest : Math.min(rest, left(ym));
        rest -= a; used.set(ym, (used.get(ym) || 0) + a);
        return { month: ym, amount: a };
      });
      Object.assign(d, { matchedVendor: dv, monthAssign: assign, needsReview: false, matchBasis: d.matchBasis === 'manual' ? 'manual' : 'auto' });
    }
  }
  return out;
}

// 유외상품 따로 관리 업체 { 업체명: true }
function arSplitNonFuelVendors() {
  return Object.fromEntries(Object.entries(loadArProfiles()).filter(([, p]) => p?.splitNonFuel).map(([n]) => [n, true]));
}

// ar_deposits(통장 입금) → 업체·월이 정해진 입금 목록
//   ① 사람이 월까지 정한 것(monthAssign) ② 비고에 적힌 대상 월(학습과 같은 방식으로 업체 판단)
//   ③ 나머지는 프로필(입금자명·지연·할인·나눠 내기·합산)로 자동 매칭 — 하나로 정해질 때만 확정, 아니면 "확인 필요"
//   matchBasis: 'manual'|'note'|'auto'|'review'|'ignored'|'none'
function resolveArDeposits(raw) {
  const { buildArMatrix } = require('./lib/arLedger');
  const { learnFromNotes, autoMatch } = require('./lib/arLearn');
  const arMatrix = buildArMatrix(DATA_DIR);
  const ctx      = arMatchContext(arMatrix);
  const profiles = loadArProfiles();
  const keyOf = d => d.id;

  const noteTruth = new Map(learnFromNotes(raw.filter(d => d.note), arMatrix, ctx)
    .filter(a => a.vendor && a.months.length).map(a => [a.dep.id, a]));
  const fixed = new Map(), forceVendor = new Map(), basis = new Map();
  for (const d of raw) {
    if (d.ignoredManual) continue;   // 사람이 외상 무관으로 뺀 입금
    if (d.monthAssign?.length && d.matchedVendor) {
      fixed.set(d.id, { vendor: d.matchedVendor, months: d.monthAssign, splits: [] });
      basis.set(d.id, 'manual');
      continue;
    }
    const t = noteTruth.get(d.id);
    if (d.manual && d.matchedVendor) {
      // 업체를 사람이 정했으면 그 업체로 — 비고 정답과 같은 업체면 비고 월까지 그대로
      if (t && t.vendor === d.matchedVendor) { fixed.set(d.id, { vendor: t.vendor, months: t.months, splits: t.splits }); basis.set(d.id, 'manual'); }
      else forceVendor.set(d.id, d.matchedVendor);
      continue;
    }
    if (t) { fixed.set(d.id, { vendor: t.vendor, months: t.months, splits: t.splits }); basis.set(d.id, 'note'); }
  }

  // 사람이 "외상 무관"으로 뺀 입금(ignoredManual)도 제외
  const results = new Map(autoMatch(raw, arMatrix, profiles,
    { ...ctx, isIgnored: (p, d) => !!d?.ignoredManual || ctx.isIgnored(p), fixed, forceVendor, keyOf }).map(r => [r.dep.id, r]));
  // BOS 업체명이 달마다 괄호(지점명)만 다르게 찍힌 경우 — 예: 1~3·5~7월 "(주)하나항공여행사", 4월만 "(주)하나항공여행사(음성지점)"
  //   입금 업체의 그 달 외상이 없고, 괄호만 다른 업체의 같은 달 외상이 입금액과 같으면(±100원) 그 업체로 옮김
  const baseName = n => String(n).replace(/\(주\)|주식회사|㈜/g, '').replace(/\(.*?\)/g, '').replace(/\s/g, '');
  const chargeOf = (v, ym) => (arMatrix.byVendor.get(v) || []).find(m => m.month === ym)?.charge || 0;
  const sisterFix = (vendor, months, amount) => {
    if (!vendor || !months?.length || months.length !== 1 || chargeOf(vendor, months[0].month) > 0) return null;
    const ym = months[0].month, base = baseName(vendor);
    const sis = [...arMatrix.byVendor.keys()].filter(v => v !== vendor && baseName(v) === base && Math.abs(chargeOf(v, ym) - amount) <= 100);
    return sis.length === 1 ? sis[0] : null;
  };
  for (const [id, r] of results) {
    if (r.splits?.length) continue;
    const dep = r.dep || raw.find(d => d.id === id);
    if (dep?.monthAssign?.length && dep.manual) continue;   // 사람이 정한 것은 그대로
    const to = sisterFix(r.vendor, r.months, dep?.amount || 0);
    if (to) { r.vendor = to; r.sisterFrom = dep.matchedVendor || null; }
  }
  return raw.map(d => {
    const r = results.get(d.id);
    if (!r) return d;
    if (r.status === 'ignored') return { ...d, matchedVendor: null, monthAssign: null, splits: [], matchBasis: 'ignored', ignored: true };
    const b = basis.get(d.id) || (r.status === 'auto' ? 'auto' : r.vendor ? 'review' : 'none');
    // 이미 있는 분할(사람이 나눈 것, 비고 "2,380,128 명신포함"에서 읽은 것)은 그대로 두고
    // 이 업체 몫(입금액 − 분할)만 대상 월에 배정. 분할이 없을 때만 자동·비고 합산 입금을 분할로 변환
    let splits, months = r.months?.length ? r.months : null;
    if ((d.splits || []).length) {
      splits = d.splits.map(s => s.monthAssign?.length || !months ? s
        : { ...s, monthAssign: [{ month: months[months.length - 1].month, amount: s.amount }] });
      const own = d.amount - splits.reduce((t, x) => t + x.amount, 0);
      if (months) {
        const sum = months.reduce((t, m) => t + m.amount, 0);
        if (Math.abs(sum - own) > 1) months = months.length === 1 ? [{ month: months[0].month, amount: own }] : months.map((m, i) => i === months.length - 1 ? { ...m, amount: own - (sum - m.amount) } : m);
      }
    } else {
      splits = (r.splits || []).map(s => ({ vendorName: s.vendor, amount: s.amount, manual: false, sourceFragment: null, monthAssign: [{ month: s.month, amount: s.amount }] }));
    }
    return {
      ...d,
      matchedVendor: r.vendor || null,
      monthAssign: months,   // 분할 몫을 뺀 이 업체 몫
      splits,
      matchBasis: b,
      needsReview: b === 'review',
      candidates: (r.candidates || []).map(c => ({ vendor: c.vendor, months: c.months })),
    };
  });
}

const ASSET_BANK_FILE      = path.join(DATA_DIR, 'asset_bank_balances.json');
const ASSET_LOANS_FILE     = path.join(DATA_DIR, 'asset_loans.json');

if (!fs.existsSync(DAILY_DIR)) fs.mkdirSync(DAILY_DIR, { recursive: true });

// ── FIFO 단가 재계산 ──────────────────────────────────────────
// 입고 이력(purchase_lots) + 일별 판매(daily/*.json) → 날짜별 적용 단가 계산
function recomputeFifoPrices() {
  const lots = readJSON(PURCHASE_LOTS_FILE, []);
  if (!lots.length) return;

  // 모든 일별 판매량 집계
  const salesByFuel = {};  // { fuel: [{date, qty}] }
  if (fs.existsSync(DAILY_DIR)) {
    fs.readdirSync(DAILY_DIR)
      .filter(f => f.endsWith('.json'))
      .forEach(f => {
        const day = readJSON(path.join(DAILY_DIR, f), {});
        if (!day.bos?.date || !day.bos?.fuels) return;
        const date = day.bos.date;
        for (const [fuel, data] of Object.entries(day.bos.fuels)) {
          if (!['휘발유','경유','등유'].includes(fuel)) continue;
          if (!salesByFuel[fuel]) salesByFuel[fuel] = [];
          salesByFuel[fuel].push({ date, qty: data.qty || 0 });
        }
      });
  }
  for (const fuel of Object.keys(salesByFuel)) {
    salesByFuel[fuel].sort((a, b) => a.date.localeCompare(b.date));
  }

  const priceChanges = [];

  for (const fuel of ['휘발유', '경유', '등유']) {
    // type:'stock' 또는 stock 필드가 있는 항목은 재고 스냅샷이므로 FIFO 입고 계산에서 제외
    const fuelLots = lots
      .filter(l => l.fuel === fuel && l.qty > 0 && l.type !== 'stock' && !l.stock)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (!fuelLots.length) continue;

    const sales = salesByFuel[fuel] || [];
    let lotIdx   = 0;
    let remaining = fuelLots[0].qty;
    priceChanges.push({ date: fuelLots[0].date, fuel, price: fuelLots[0].price });

    for (const sale of sales) {
      if (sale.date < fuelLots[lotIdx].date) continue;
      remaining -= sale.qty;

      while (remaining <= 0 && lotIdx < fuelLots.length - 1) {
        lotIdx++;
        remaining += fuelLots[lotIdx].qty;
        // 재고 소진 당일부터 다음 단가 적용
        priceChanges.push({ date: sale.date, fuel, price: fuelLots[lotIdx].price });
      }
    }
  }

  priceChanges.sort((a, b) => a.date.localeCompare(b.date) || a.fuel.localeCompare(b.fuel));
  writeJSON(PURCHASE_PRICES_FILE, priceChanges);
}

const { parseBosDaily, parseCustomerSales } = require('./lib/dailyBosParser');
const { parseEasyshop }    = require('./lib/easyshopParser');
const { matchCards }       = require('./lib/cardMatcher');
const { parseBankDeposits } = require('./lib/bankParser');
const { calcVatQuarter, loadSettings: loadVatSettings } = require('./lib/vatCalculator');
const opinet = require('./lib/opinetClient');
const kakao = require('./lib/kakaoMessenger');

function vendorFile(year, month) {
  const mo = String(month).padStart(2, '0');
  return path.join(DATA_DIR, `vendors_${year}_${mo}.json`);
}

function fuelSummaryFile(year, month) {
  const mo = String(month).padStart(2, '0');
  return path.join(DATA_DIR, `monthly_fuel_${year}_${mo}.json`);
}

function getVendors(year, month) {
  return readJSON(vendorFile(year, month), []);
}

// ── 거래명세서 업체 합산 (업체 통합) ─────────────────────────────
// data/statement_merges.json = { "YYYY-MM": {...}, "YYYY-MM~": {...} }  값 = { "합쳐질 업체": "받는 업체" }
//   "YYYY-MM" → 그 달만,  "YYYY-MM~" → 그 달부터 계속
// 예) 명신 → 현대스크랩: 2026-09부터 계속 (BOS엔 10월 이후에도 명신이 따로 기록됨)
// 거래명세서 생성 시에만 합산한다. vendors_YYYY_MM.json 원본·미수확인·고객판매현황은 그대로.
const STATEMENT_MERGES_FILE = path.join(DATA_DIR, 'statement_merges.json');

function getStatementMerges(year, month) {
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const out = {};
  for (const [key, map] of Object.entries(readJSON(STATEMENT_MERGES_FILE, {}))) {
    const from = key.endsWith('~') ? key.slice(0, -1) : null;
    if (from ? ym >= from : key === ym) Object.assign(out, map);
  }
  return out;
}

// 업체 목록에 합산 정보 표시용 필드 추가 (금액 필드는 건드리지 않음 → 합계 중복 없음)
//   합쳐지는 업체: statementMergedInto = 받는 업체명
//   받는 업체:     statementMergedFrom = [{ name, credit }]
function annotateStatementMerges(vendors, year, month) {
  const merges = getStatementMerges(year, month);
  return vendors.map(v => {
    if (merges[v.name]) return { ...v, statementMergedInto: merges[v.name] };
    const from = Object.entries(merges)
      .filter(([src, dst]) => dst === v.name)
      .map(([src]) => vendors.find(x => x.name === src))
      .filter(Boolean)
      .map(s => ({ name: s.name, credit: s.totalCredit || 0 }));
    // taxTxs: 세금계산서도 거래명세서처럼 합산 발행 (명신 → 현대스크랩, 사용자 요청 2026-11-01)
    return from.length ? { ...v, statementMergedFrom: from, taxTxs: buildStatementVendor(v, vendors, merges).txs } : v;
  });
}

// 거래명세서용 업체 객체: 받는 업체에 합쳐질 업체의 외상 거래를 붙이고 날짜순 정렬
function buildStatementVendor(target, vendors, merges) {
  const sources = Object.entries(merges)
    .filter(([src, dst]) => dst === target.name)
    .map(([src]) => vendors.find(x => x.name === src))
    .filter(v => v?.hasCredit);
  if (!sources.length) return target;
  const txs = target.txs.concat(...sources.map(s => s.txs))
    .slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const add = sources.reduce((s, x) => s + (x.totalCredit || 0), 0);
  return { ...target, txs, totalCredit: (target.totalCredit || 0) + add, total: (target.total || 0) + add };
}

// ── 거래명세서 유외상품만 발행 업체 ──────────────────────────────
// data/statement_nonfuel_only.json = ["업체명", ...]  (월 구분 없이 계속 적용)
// 유류(휘발유·경유·등유)를 유가보조금 카드(주유전용)로 결제하는 업체 — BOS엔 외상으로
// 잡히지만 카드로 이미 결제됐으므로 거래명세서엔 요소수·유록스 등 유외상품만 넣는다.
const STATEMENT_NONFUEL_FILE = path.join(DATA_DIR, 'statement_nonfuel_only.json');
const STATEMENT_FUELS = new Set(['휘발유', '경유', '등유']);

function isStatementNonFuelOnly(name) {
  return readJSON(STATEMENT_NONFUEL_FILE, []).includes(name);
}

// 유가보조금 카드 결제 거래 표시 (t.subsidyCard = true) — 세금계산서 발행 대상에서 빠짐
//   대상: SUBSIDY_CARD_VENDORS 3곳의 2026-09 이후 유류 거래 중 BOS에 카드 승인번호가 있는 것
//   승인번호 없는 유류(외상 그대로)와 유외상품은 세금계산서 발행 대상
//   예전 데이터(승인번호 칸 자체가 없음)는 유류 전부를 카드 결제로 봄 (9월~ 실제 데이터 전부 카드 승인 있음)
const SUBSIDY_CARD_FROM = '2026/09';
// 버스 유가보조금 카드로 유류를 결제하는 업체 (사용자 지정 2026-11-01)
const SUBSIDY_CARD_VENDORS = new Set([
  '(주)하나항공여행사(음성지점)',
  '(주)하나항공여행사(청주본사)',
  '하나관광여행사',
  '한누리투어(주)',      // 9월~ 외상 + 국민 949101 카드 승인 (2026-11-01 추가)
  // 한누리관광(주)(차량 745941, BC 624404)은 유가보조 정산 내역에 없음 → 세금계산서 발행 대상 (사용자 확인 2026-11-01)
]);
function isSubsidyCardTx(t) {
  if (!STATEMENT_FUELS.has(t.product)) return false;
  if (String(t.date || '').replace(/-/g, '/').slice(0, 7) < SUBSIDY_CARD_FROM) return false;
  return t.approvalNo === undefined ? true : !!t.approvalNo;
}

// ── 유가보조 정산 내역 매칭 (자료 올리기로 매달 업로드) ─────────────
// data/subsidy_settlements.json = 정산 행 누적 (lib/subsidyMatcher.parseSubsidySettlement)
// 정산 업체 ↔ 우리 업체: 사업자번호 (customers.json bizNo 또는 아래 기본 표)
const SUBSIDY_SETTLE_FILE = path.join(DATA_DIR, 'subsidy_settlements.json');
// 정산 파일 사업자번호 → 우리 업체 (data/subsidy_bizno_map.json, gitignore — 고객 정보라 코드에 두지 않음)
const SUBSIDY_BIZNO_FILE = path.join(DATA_DIR, 'subsidy_bizno_map.json');
function subsidyBizNoMap() {
  const map = { ...readJSON(SUBSIDY_BIZNO_FILE, {}) };
  for (const c of readJSON(CUSTOMERS_FILE, [])) {
    const b = String(c.bizNo || '').replace(/\D/g, '');
    if (b.length === 10 && SUBSIDY_CARD_VENDORS.has(c.name)) map[b] = c.name;
  }
  return map;
}
// 카드(VAN) 자료: 승인번호 → 거래 (그 달 + 다음 달 일마감)
function cardByApprovalFor(ym) {
  const out = new Map();
  if (!fs.existsSync(DAILY_DIR)) return out;
  const [y, m] = ym.split('-').map(Number);
  const nx = new Date(y, m, 1);
  const nextYm = `${nx.getFullYear()}-${String(nx.getMonth() + 1).padStart(2, '0')}`;
  for (const f of fs.readdirSync(DAILY_DIR)) {
    if (!(f.startsWith(ym) || f.startsWith(nextYm)) || !f.endsWith('.json')) continue;
    for (const t of readJSON(path.join(DAILY_DIR, f), {})?.card?.cardTxs || []) {
      if (t.approvalNo && !out.has(String(t.approvalNo))) out.set(String(t.approvalNo), t);
    }
  }
  return out;
}
// 업체 × 이용월 매칭 결과 (정산 파일·거래 파일이 바뀔 때만 다시 계산)
const _subsidyCache = new Map();
function subsidyMonthMatch(name, ym) {
  const { matchVendorMonth } = require('./lib/subsidyMatcher');
  const [y, m] = ym.split('-');
  const mt = f => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };
  const stamp = `${mt(SUBSIDY_SETTLE_FILE)}|${mt(vendorFile(y, m))}|${mt(CUSTOMERS_FILE)}`;
  const key = `${name}|${ym}`;
  const hit = _subsidyCache.get(key);
  if (hit && hit.stamp === stamp) return hit.result;
  const v = getVendors(y, m).find(x => x.name === name);
  const bizMap = subsidyBizNoMap();
  const settleRows = readJSON(SUBSIDY_SETTLE_FILE, []).filter(r => bizMap[r.bizNo] === name);
  const result = matchVendorMonth({ ym, txs: (v?.txs || []).concat(v?.cardTxs || []), settleRows, cardByApproval: cardByApprovalFor(ym) });
  result.keySet = new Set(result.keys);
  result.excludedSet = new Set(result.excluded);
  _subsidyCache.set(key, { stamp, result });
  return result;
}

// 유가보조 표시: 정산 확인된 달은 정산에 들어간 거래만 subsidyCard(subsidyConfirmed),
//   정산에 없는 거래는 subsidyExcluded(세금계산서 대상). 정산 전·불일치 달은 카드 승인 기준(subsidyPending)
function markSubsidyCard(v) {
  if (!v || !SUBSIDY_CARD_VENDORS.has(v.name)) return v;
  const { txKey } = require('./lib/subsidyMatcher');
  const mark = list => (list || []).map(t => {
    if (!isSubsidyCardTx(t)) return t;
    const ym = String(t.date || '').replace(/\//g, '-').slice(0, 7);
    const r = subsidyMonthMatch(v.name, ym);
    if (r.status === 'matched') {
      return r.keySet.has(txKey(t)) ? { ...t, subsidyCard: true, subsidyConfirmed: true } : { ...t, subsidyExcluded: true };
    }
    return { ...t, subsidyCard: true, subsidyPending: true };
  });
  const out = { ...v, txs: mark(v.txs) };
  if (v.cardTxs) out.cardTxs = mark(v.cardTxs);
  return out;
}

// 업체 목록 표시용 정산 상태 (그 달 기준)
function subsidyStatusFor(name, year, month) {
  if (!SUBSIDY_CARD_VENDORS.has(name)) return null;
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  if (ym.replace('-', '/') < SUBSIDY_CARD_FROM) return null;
  const { describeMatch } = require('./lib/subsidyMatcher');
  const r = subsidyMonthMatch(name, ym);
  return { status: r.status, text: describeMatch(name, r) };
}

async function ingestSubsidySettlement(file) {
  const { parseSubsidySettlement, mergeSettlements, usageMonthOf, describeMatch } = require('./lib/subsidyMatcher');
  const { rows, range } = await parseSubsidySettlement(file.path);
  if (!rows.length) throw new Error('정산 행이 없습니다.');
  const { list, added } = mergeSettlements(readJSON(SUBSIDY_SETTLE_FILE, []), rows);
  writeJSON(SUBSIDY_SETTLE_FILE, list);
  // 이번 파일에 들어 있는 우리 업체 이용월 매칭 결과
  const bizMap = subsidyBizNoMap();
  const pairs = new Map();
  for (const r of rows) {
    const name = bizMap[r.bizNo];
    if (name) pairs.set(`${name}|${usageMonthOf(r)}`, { name, ym: usageMonthOf(r) });
  }
  const results = [...pairs.values()]
    .filter(p => p.ym.replace('-', '/') >= SUBSIDY_CARD_FROM)
    .sort((a, b) => a.ym.localeCompare(b.ym) || a.name.localeCompare(b.name))
    .map(p => ({ ...p, r: subsidyMonthMatch(p.name, p.ym) }));
  const others = [...new Set(rows.filter(r => !bizMap[r.bizNo]).map(r => r.company))];
  return { count: rows.length, added, range, results, others,
           lines: results.map(x => describeMatch(x.name, x.r)) };
}

// ── 미수: 유가보조 업체 주유분 / 유외상품 분리 (사용자 지정 2026-11-22) ─────────────
// 하나 3곳·한누리 2곳은 BOS엔 전부 외상이지만 실제 결제는 두 갈래:
//   주유분(버스 유가보조 카드)  → 버스 유가보조금 통합관리시스템이 다음 달 중순 정산 (transcompSetlExcel)
//   유외상품 + 유가보조 아닌 유류 → 전자세금계산서 발행 후 통장(수시입출금) 입금
// 미수 표: "업체"(통장으로 받는 몫) + "업체 · 주유분(유가보조)"(정산으로 받는 몫) 두 줄
//   주유분 = 정산 확인된 달은 정산에 들어간 외상 거래, 정산 전·불일치 달은 승인번호 있는 외상 유류,
//            승인번호 칸이 없던 달(7·8월)은 min(정산 합계, 외상 유류)
//   분리는 그 업체 정산이 처음 나온 이용월부터 (그 전 달은 통장으로 전부 받음)
//   정산 금액은 BOS "신용카드"로 입력된 유가보조 결제(외상 아님)도 포함 → 그 몫(카드 VAN 금액)을 빼고 주유분 줄에 넣음
const AR_SUBSIDY_VENDORS = new Set([...SUBSIDY_CARD_VENDORS, '한누리관광(주)']);
// BOS가 8월 전엔 세 업체를 한 이름으로 기록 → 그 달에 따로 된 이름이 없으면 세 업체 정산을 이 이름으로
const AR_SUBSIDY_UMBRELLA = {
  '(주)하나항공여행사': ['(주)하나항공여행사(음성지점)', '(주)하나항공여행사(청주본사)', '하나관광여행사'],
};
function arSubsidyBizMap() {
  const map = subsidyBizNoMap();
  for (const c of readJSON(CUSTOMERS_FILE, [])) {
    const b = String(c.bizNo || '').replace(/\D/g, '');
    if (b.length === 10 && AR_SUBSIDY_VENDORS.has(c.name)) map[b] = c.name;
  }
  return map;
}
function isArSubsidyVendor(name) { return AR_SUBSIDY_VENDORS.has(name) || !!AR_SUBSIDY_UMBRELLA[name]; }

// 업체 → 그 업체 몫 정산 행 [{...row, usageYm, member}]
function arSubsidyRowsByVendor() {
  const { usageMonthOf } = require('./lib/subsidyMatcher');
  const bizMap = arSubsidyBizMap();
  const out = {};
  const hasEntry = new Map();
  const entryIn = (name, ym) => {
    const k = `${name}|${ym}`;
    if (!hasEntry.has(k)) { const [y, m] = ym.split('-'); hasEntry.set(k, getVendors(y, m).some(v => v.name === name && v.totalCredit > 0)); }
    return hasEntry.get(k);
  };
  for (const r of readJSON(SUBSIDY_SETTLE_FILE, [])) {
    const member = bizMap[r.bizNo];
    if (!member) continue;
    const usageYm = usageMonthOf(r);
    let name = member;
    if (!entryIn(member, usageYm)) {
      const umb = Object.entries(AR_SUBSIDY_UMBRELLA).find(([u, ms]) => ms.includes(member) && entryIn(u, usageYm));
      if (umb) name = umb[0];
    }
    (out[name] = out[name] || []).push({ ...r, usageYm, member });
  }
  return out;
}

// 업체 × 이용월 주유분 계산 → { charge(주유분 외상), credit(정산으로 받은 돈), rows, basis, txs }
const _arSubsidyCache = new Map();
function arSubsidyMonth(v, ym) {
  if (!v || !isArSubsidyVendor(v.name)) return null;
  const mt = f => { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } };
  const [y, m] = ym.split('-');
  const stamp = `${mt(SUBSIDY_SETTLE_FILE)}|${mt(SUBSIDY_BIZNO_FILE)}|${mt(vendorFile(y, m))}|${mt(CUSTOMERS_FILE)}|${mt(DAILY_DIR)}`;
  const key = `${v.name}|${ym}`;
  const hit = _arSubsidyCache.get(key);
  if (hit && hit.stamp === stamp) return hit.result;
  const result = computeArSubsidyMonth(v, ym);
  _arSubsidyCache.set(key, { stamp, result });
  return result;
}
function computeArSubsidyMonth(v, ym) {
  const { txKey } = require('./lib/subsidyMatcher');
  const allRows = arSubsidyRowsByVendor()[v.name] || [];
  if (!allRows.length) return null;
  const from = allRows.map(r => r.usageYm).sort()[0];
  if (ym < from) return null;
  const rows = allRows.filter(r => r.usageYm === ym);
  const txs = v.txs || [];
  const isFuel = t => STATEMENT_FUELS.has(t.product);
  const ratio = (() => { const s = txs.reduce((a, t) => a + (t.amount || 0), 0); return s > 0 ? (v.totalCredit || 0) / s : 0; })();
  const normD = d => String(d || '').replace(/\//g, '-');
  const hasApproval = txs.some(t => 'approvalNo' in t);
  const cardByAppr = cardByApprovalFor(ym);
  const vanAmount = t => Number(cardByAppr.get(String(t.approvalNo))?.amount) || Number(t.amount) || 0;
  let subTxs = [], cardPart = [], basis;
  if (hasApproval) {
    const r = SUBSIDY_CARD_VENDORS.has(v.name) ? subsidyMonthMatch(v.name, ym) : null;
    if (r?.status === 'matched') {
      subTxs = txs.filter(t => r.keySet.has(txKey(t)));
      cardPart = (v.cardTxs || []).filter(t => r.keySet.has(txKey(t)));
      basis = 'matched';
    } else {
      subTxs = txs.filter(t => isFuel(t) && t.approvalNo);
      cardPart = (v.cardTxs || []).filter(t => isFuel(t) && t.approvalNo);
      basis = r?.status === 'mismatch' ? 'mismatch' : 'approval';
    }
  } else {
    // 승인번호 칸이 없던 달: 건별 정산 행은 같은 날·같은 금액 외상 유류, 합계 행은 금액만큼 유류를 주유분으로
    const used = new Set();
    for (const r of rows.filter(x => x.count <= 1)) {
      const t = txs.find(x => !used.has(x) && isFuel(x) && normD(x.date) === r.payDate && Number(x.amount) === r.amount);
      if (t) { used.add(t); subTxs.push(t); }
    }
    const agg = rows.filter(x => x.count > 1).reduce((s, x) => s + x.amount, 0);
    const fuelLeft = txs.filter(t => isFuel(t) && !used.has(t)).reduce((s, t) => s + (t.amount || 0), 0);
    basis = 'amount';
    const charge = Math.round((subTxs.reduce((s, t) => s + t.amount, 0) + Math.min(agg, fuelLeft)) * ratio);
    const credit = subTxs.reduce((s, t) => s + t.amount, 0) + agg;
    return { ym, from, charge, credit, rows, basis, subTxs: subTxs.map(txKey), cardPart: [], cardPartAmount: 0 };
  }
  const charge = Math.round(subTxs.reduce((s, t) => s + (t.amount || 0), 0) * ratio);
  const cardPartAmount = cardPart.reduce((s, t) => s + vanAmount(t), 0);
  // 정산 행 중 이 업체 거래와 맞는 것만 (건별 정산 행은 외상 거래와 같은 날·같은 금액일 때만)
  const credit = rows.reduce((s, r) => {
    if (r.count > 1) return s + r.amount;
    const ok = subTxs.concat(cardPart).some(t => normD(t.date) === r.payDate && (Number(t.amount) === r.amount || vanAmount(t) === r.amount));
    return ok ? s + r.amount : s;
  }, 0) - (rows.length ? cardPartAmount : 0);
  return { ym, from, charge, credit: rows.length ? credit : 0, rows, basis,
           subTxs: subTxs.map(txKey), cardPart: cardPart.map(txKey), cardPartAmount };
}

// arLedger.buildArMatrix가 업체·월마다 물어봄 → 주유분 금액 (없으면 null = 나누지 않음)
require('./lib/arLedger').setSubsidySplit((v, ym) => {
  const r = arSubsidyMonth(v, ym);
  return r && r.charge > 0 ? r.charge : null;
});

// 정산 → 주유분 줄 입금 (업체 × 이용월 1건, 근거 "유가보조 정산")
function arSubsidyDeposits() {
  const { SUBSIDY_SUFFIX } = require('./lib/arLedger');
  const out = [];
  const won = n => Number(n || 0).toLocaleString();
  for (const [name, rows] of Object.entries(arSubsidyRowsByVendor())) {
    for (const ym of [...new Set(rows.map(r => r.usageYm))].sort()) {
      const [y, m] = ym.split('-');
      const v = getVendors(y, m).find(x => x.name === name);
      const r = arSubsidyMonth(v, ym);
      if (!r || !(r.credit > 0) || !(r.charge > 0)) continue;
      const mine = rows.filter(x => x.usageYm === ym);
      const date = mine.map(x => x.payDate).sort().pop();
      out.push({
        id: `subsidy_${name}|${ym}`, date, month: date.slice(0, 7), amount: r.credit,
        payer: '버스 유가보조 정산',
        note: `유가보조 정산 ${mine.map(x => `${x.payDate.slice(5)} ${x.member !== name ? x.member + ' ' : ''}${x.count}건 ${won(x.liters)}L ${won(x.amount)}`).join(' / ')}`
          + (r.cardPartAmount ? ` − BOS 신용카드 입력분 ${won(r.cardPartAmount)}` : ''),
        matchedVendor: name + SUBSIDY_SUFFIX, manual: true, isCard: true, isSubsidy: true, splits: [],
        monthAssign: [{ month: ym, amount: r.credit }],
      });
    }
  }
  return out;
}

// BOS가 한 이름으로 기록한 달(7월 "(주)하나항공여행사")에 음성지점·청주본사·하나관광 이름으로 들어온 통장 입금
//   → 그 달 그 업체 외상이 없고 묶음 이름 외상이 있으면 묶음 이름으로 (비고 "7월 하나관광" 등)
function routeUmbrellaDeposits(deposits, arMatrix) {
  const { extractMonthHint } = require('./lib/arNoteParser');
  const has = (v, ym) => (arMatrix.byVendor.get(v) || []).some(m => m.month === ym && m.charge > 0);
  return deposits.map(d => {
    const umb = Object.entries(AR_SUBSIDY_UMBRELLA).find(([, ms]) => ms.includes(d.matchedVendor))?.[0];
    if (!umb || (d.splits || []).length) return d;
    const months = d.monthAssign?.length ? d.monthAssign.map(m => m.month) : [extractMonthHint(d.note, d.date)].filter(Boolean);
    if (!months.length || !months.every(ym => !has(d.matchedVendor, ym) && has(umb, ym))) return d;
    return { ...d, matchedVendor: umb, needsReview: false,
             monthAssign: d.monthAssign?.length ? d.monthAssign : [{ month: months[0], amount: d.amount }],
             note: `${d.note || ''} (BOS가 이 달은 ${umb} 한 이름으로 기록)`.trim() };
  });
}

// 카드(VAN) 자료에 찍힌 유가보조 정산 결제(한누리투어 국민 9436 등)·BOS 유가보조 등록은 정산 파일과 같은 돈 → 미수에서 뺌
function isArSubsidyDuplicate(vendorName, date, amount, note) {
  const { SUBSIDY_SUFFIX } = require('./lib/arLedger');
  const base = String(vendorName || '').replace(SUBSIDY_SUFFIX, '');
  if (!isArSubsidyVendor(base) && !Object.values(AR_SUBSIDY_UMBRELLA).flat().includes(base)) return false;
  if (note != null && /유가보조|화물복지|버스/.test(note)) return true;
  const rows = readJSON(SUBSIDY_SETTLE_FILE, []);
  return rows.some(r => r.payDate === date && Math.abs(r.amount - amount) <= 100);
}

// ── 카드 결제분도 거래명세서에 넣는 업체 ──────────────────────
// data/statement_include_card.json = ["업체명", ...]. BOS에 신용카드(유가보조금 카드)로 찍혀
// 외상이 없어도 거래명세서는 받아야 하는 업체. 업로드 시 카드 거래를 cardTxs로 따로 보관
const STATEMENT_CARD_FILE = path.join(DATA_DIR, 'statement_include_card.json');
const statementCardVendors = () => new Set(readJSON(STATEMENT_CARD_FILE, []));

// 외상 거래 + 카드 거래를 합친 거래명세서용 업체 (금액 필드도 명세서 기준으로)
function withStatementCard(v) {
  v = markSubsidyCard(v);
  if (!v || !(v.cardTxs || []).length || !statementCardVendors().has(v.name)) return v;
  const txs = (v.txs || []).concat(v.cardTxs).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const amt = txs.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  return { ...v, txs, totalCredit: amt, total: amt, hasCredit: true };
}

// 명세서 품목 범위: 'nonfuel'(유외상품만, 기본) / 'fuel'(유류만) / 'all'(전체)
// 이 업체들만 고를 수 있음. 마지막 선택은 customers.json statementScope 에 저장
const STATEMENT_SCOPES = ['nonfuel', 'fuel', 'all'];

function filterStatementScope(v, scope) {
  if (scope === 'all') return v;
  const wantFuel = scope === 'fuel';
  const txs = (v.txs || []).filter(t => STATEMENT_FUELS.has(t.product) === wantFuel);
  const amt = txs.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  return { ...v, txs, totalCredit: amt, total: amt, hasCredit: txs.length > 0 };
}

function statementScopeOf(name, customers, requested) {
  if (STATEMENT_SCOPES.includes(requested)) return requested;
  const saved = (customers.find(c => c.name === name) || {}).statementScope;
  if (STATEMENT_SCOPES.includes(saved)) return saved;
  // 카드분 명세서 업체·유가보조 카드 업체(하나 3곳)는 기본 전체 — 하나 3곳은 합계 아래 유가보조 결제·세금계산서 발행금액 행 표시
  return (statementCardVendors().has(name) || SUBSIDY_CARD_VENDORS.has(name)) ? 'all' : 'nonfuel';
}

// 업체 목록 표시용: 유가보조금 업체에 유외/유류 금액과 선택 범위 표시 (금액 필드는 그대로)
// 업체 거래 날짜로 그 달 정산 상태
function subsidyStatusOfVendor(v) {
  const d = String(((v.txs || [])[0] || (v.cardTxs || [])[0] || {}).date || '').replace(/\//g, '-');
  return d ? subsidyStatusFor(v.name, d.slice(0, 4), d.slice(5, 7)) : null;
}

function annotateNonFuelOnly(vendors) {
  const list = readJSON(STATEMENT_NONFUEL_FILE, []);
  const customers = readJSON(CUSTOMERS_FILE, []);
  return vendors.map(v => {
    const sv = withStatementCard(v);
    const card = sv !== v ? { statementCardAmount: (v.cardTxs || []).reduce((s, t) => s + (Number(t.amount) || 0), 0),
                              statementAllAmount: sv.totalCredit } : {};
    const subsidyAmount = (sv.txs || []).filter(t => t.subsidyCard).reduce((s, t) => s + (Number(t.amount) || 0), 0);
    return list.includes(v.name)
      ? { ...markSubsidyCard(v), ...card, statementNonFuelOnly: true, statementSubsidyAmount: subsidyAmount,
          subsidyStatus: subsidyStatusOfVendor(v),
          taxTxs: sv.txs,   // 세금계산서 미리보기용: 카드분 명세서 업체는 카드 거래 포함 (유가보조 카드분은 subsidyCard 표시)
          statementNonFuelAmount: filterStatementScope(sv, 'nonfuel').totalCredit,
          statementFuelAmount: filterStatementScope(sv, 'fuel').totalCredit,
          statementScope: statementScopeOf(v.name, customers) }
      : { ...v, ...card };
  });
}

function readJSON(file, def) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { console.error('[readJSON]', file, e.message); }
  return def;
}
function writeJSON(file, data) {
  // 원자적 쓰기: 임시 파일에 먼저 쓰고 rename → 전원 차단 시에도 데이터 보존
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

// ── BOS 월 자료 범위 ─────────────────────────────────────────────
// data/bos_coverage.json = { 'YYYY-MM': { vendors: 'YYYY-MM-DD', customerSales: 'YYYY-MM-DD' } }
// 그 달 자료가 며칠까지 저장돼 있는지. 8/20~9/13 같은 파일이 이미 9/30까지 있는 9월을
// 9/13까지로 덮어쓰지 않도록, 저장된 자료보다 앞에서 끝나는 파일은 그 달을 건너뛴다.
const BOS_COVERAGE_FILE = path.join(DATA_DIR, 'bos_coverage.json');

function storedBosCoverage(ym, kind) {
  const saved = readJSON(BOS_COVERAGE_FILE, {})[ym]?.[kind];
  if (saved) return saved;
  // 기록 전부터 있던 달: 거래명세서 저장 때 같이 만든 월 판매집계(monthly_fuel)의 마지막 날짜로 추정
  const [y, m] = ym.split('-');
  const keys = Object.keys(readJSON(fuelSummaryFile(y, m), {})).sort();
  return keys.length ? keys[keys.length - 1].replace(/\//g, '-') : '';
}

function setBosCoverage(ym, kind, to) {
  const all = readJSON(BOS_COVERAGE_FILE, {});
  all[ym] = { ...(all[ym] || {}), [kind]: to };
  writeJSON(BOS_COVERAGE_FILE, all);
}

// ── Excel 업로드 & 파싱 ────────────────────────────────────────
// BOS 판매전표 상세조회 → 월별 업체 집계(vendors_YYYY_MM.json, 거래명세서·미수용)
// 업로드 파일이 여러 달치를 한꺼번에 담고 있을 수 있음(예: "1월~7월 통합 세부거래내역").
// 실제 판매일자(r[1]) 기준으로 달마다 나눠서 각자 올바른 월 파일에 저장한다.
// 화면에서 선택한 연/월을 무조건 믿고 통째로 덮어쓰면, 여러 달 데이터가 섞여 있을 때
// 다른 달 기존 자료까지 통째로 잘못 덮어써버리는 사고가 난다 (실제 발생했던 사고).
// 그 달 1일 자료가 없는 달은 부분 기간 조회 파일로 보고 저장하지 않는다
// (parseCustomerSales와 같은 가드 — 8/20~9/13 파일이 8월 전체를 덮어쓰던 사고 방지).
// 이미 저장된 자료보다 앞에서 끝나는 달도 건너뛴다 (storedBosCoverage 참고).
// → { savedMonths, skippedMonths, olderMonths, byMonthVendors: Map(ym → vendors), range, warnings }
async function ingestBosVendors(file, year, month) {
  const { readExcelRowsAuto, buildVendorsFromRows } = require('./lib/excelParser');
  const rows = await readExcelRowsAuto(file.path);
  const byMonth = new Map();   // 'YYYY-MM' -> rows[]
  const hasDay1 = new Set();
  const fallback = [];         // 판매일자를 못 읽은 행 → 화면에서 선택한 연/월로 처리
  rows.forEach(r => {
    const d = String(r[1] || '').replace(/\//g, '-');
    const ym = /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : null;
    if (ym) {
      if (!byMonth.has(ym)) byMonth.set(ym, []);
      byMonth.get(ym).push(r);
      if (d.slice(0, 10) === `${ym}-01`) hasDay1.add(ym);
    } else fallback.push(r);
  });
  if (fallback.length && year && month) {
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    if (!byMonth.has(ym)) { byMonth.set(ym, []); hasDay1.add(ym); }
    byMonth.get(ym).push(...fallback);
  }

  const savedMonths = [], skippedMonths = [], olderMonths = [];
  const byMonthVendors = new Map();
  const dates = rows.map(r => String(r[1] || '').replace(/\//g, '-').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const range = dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
  for (const [ym, ymRows] of byMonth) {
    if (!hasDay1.has(ym)) { skippedMonths.push(ym); continue; }
    const monthTo = ymRows.map(r => String(r[1] || '').replace(/\//g, '-').slice(0, 10)).sort().pop() || '';
    const stored  = storedBosCoverage(ym, 'vendors');
    if (stored && monthTo && stored > monthTo) { olderMonths.push(`${ym}(저장 ${stored.slice(5)}까지 / 파일 ${monthTo.slice(5)}까지)`); continue; }
    const [y, mo] = ym.split('-');
    const { vendors, fuelSummary } = buildVendorsFromRows(ymRows, { keepCardTxsFor: new Set([...statementCardVendors(), ...SUBSIDY_CARD_VENDORS]) });
    writeJSON(vendorFile(y, mo), vendors);
    writeJSON(fuelSummaryFile(y, mo), fuelSummary);
    savedMonths.push(ym);
    byMonthVendors.set(ym, vendors);
    if (monthTo) setBosCoverage(ym, 'vendors', monthTo);
  }
  savedMonths.sort(); skippedMonths.sort();
  const warnings = [];
  if (skippedMonths.length) warnings.push(`1일 자료가 없는 부분 기간이라 거래명세서 데이터에서 제외: ${skippedMonths.join(', ')}`);
  if (olderMonths.length)   warnings.push(`이미 더 최근까지 저장돼 있어 거래명세서 데이터를 바꾸지 않음: ${olderMonths.join(', ')}`);
  if (savedMonths.length) logUpload(file, 'bos-vendors', savedMonths.map(ym => `거래명세서 ${ym}`), warnings, range);
  return { savedMonths, skippedMonths, olderMonths, byMonthVendors, range, warnings };
}

app.post('/api/parse-excel', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: '파일이 없습니다.' });
    const year  = req.body.year  || new Date().getFullYear();
    const month = req.body.month || new Date().getMonth() + 1;
    const { savedMonths, skippedMonths, byMonthVendors, warnings } = await ingestBosVendors(req.file, year, month);
    if (!savedMonths.length) {
      return res.status(400).json({ ok: false, error: `반영하지 않았습니다 — ${warnings.join(' / ')}. 그 달 1일부터 오늘까지 조회해서 다시 받아 주세요.` });
    }

    // 선택한 연/월에 해당하는 데이터가 파일에 없었으면(예: 다른 달 파일만 있는 경우)
    // 화면에는 빈 배열 대신 방금 처리된 것 중 하나를 대표로 보여준다.
    const selectedYm = `${year}-${String(month).padStart(2, '0')}`;
    const primaryVendors = byMonthVendors.get(selectedYm) || byMonthVendors.values().next().value || [];

    res.json({ ok: true, vendors: annotateNonFuelOnly(annotateStatementMerges(primaryVendors, year, month)), savedMonths, skippedMonths, warnings });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 업체 목록 조회 (월별, BOS + 배달 합산) ────────────────────
app.get('/api/vendors', (req, res) => {
  const year  = req.query.year  || new Date().getFullYear();
  const month = req.query.month || new Date().getMonth() + 1;
  res.json({ ok: true, vendors: annotateNonFuelOnly(annotateStatementMerges(getVendors(year, month), year, month)) });
});

// ── 월별 업로드 현황 ──────────────────────────────────────────
app.get('/api/monthly-status', (req, res) => {
  const year = req.query.year || new Date().getFullYear();
  const months = {};
  for (let m = 1; m <= 12; m++) {
    const mo = String(m).padStart(2, '0');
    months[mo] = fs.existsSync(vendorFile(year, m));
  }
  res.json({ ok: true, months });
});

// ── 월별 영업이익 분석 ────────────────────────────────────────────
app.get('/api/monthly-profit', (req, res) => {
  const year  = req.query.year  || new Date().getFullYear();
  const month = req.query.month || new Date().getMonth() + 1;

  const fuelSummary   = readJSON(fuelSummaryFile(year, month), null);
  const prices        = readJSON(PURCHASE_PRICES_FILE, []);
  // fifo_daily_prices.json = 마감자료에서 직접 추출한 일별 FIFO 단가 (정확한 기준)
  const fifoDaily     = readJSON(FIFO_DAILY_FILE, []);
  const fifoDailyMap  = {};
  for (const e of fifoDaily) { if (!fifoDailyMap[e.date]) fifoDailyMap[e.date] = e; } // 날짜별 첫 번째 항목 우선

  if (!fuelSummary) return res.json({ ok: true, fuelTotals: null });

  // 날짜 기준 매입단가 조회 — fifo_daily_prices 우선, 없으면 purchase_prices fallback
  function getPriceForDate(date, fuel) {
    const d = date.replace(/\//g, '-');
    // 1순위: 마감자료에서 추출한 일별 FIFO 단가
    const fifoEntry = fifoDailyMap[d];
    if (fifoEntry && fifoEntry[fuel]?.price) return fifoEntry[fuel].price;
    // 2순위: 입고 이력 기반 계산 단가 (fallback)
    let found = null;
    for (const p of prices) {
      if (p.fuel === fuel && p.date <= d) found = p.price;
    }
    return found;
  }

  const FUEL_TYPES = ['휘발유', '경유', '등유'];
  const totals = {};  // { product: { qty, amount, cost, profit } }

  for (const [date, fuels] of Object.entries(fuelSummary)) {
    for (const [prod, data] of Object.entries(fuels)) {
      if (!totals[prod]) totals[prod] = { qty: 0, amount: 0, cost: 0, hasPrice: false };
      totals[prod].qty    += data.qty;
      totals[prod].amount += data.amount;

      if (FUEL_TYPES.includes(prod)) {
        const p = getPriceForDate(date, prod);
        if (p != null) {
          totals[prod].cost     += data.qty * p;
          totals[prod].hasPrice  = true;
        }
      }
    }
  }

  // 이익 계산
  for (const [prod, t] of Object.entries(totals)) {
    if (FUEL_TYPES.includes(prod)) {
      t.profit = t.hasPrice ? Math.round(t.amount - t.cost) : null;
    } else {
      t.profit = t.amount;  // 세차/유외상품은 전액 이익 (원가는 일마감에서 관리)
    }
  }

  res.json({ ok: true, fuelTotals: totals, hasPrices: prices.length > 0 });
});

// ── 연간 고객별 판매 현황 (외상 거래 기준) ───────────────────────
app.get('/api/customer-sales', (req, res) => {
  const year = parseInt(req.query.year) || new Date().getFullYear();
  const customerMap = {};

  for (let m = 1; m <= 12; m++) {
    const vendors = readJSON(vendorFile(year, m), []);
    const mo = String(m).padStart(2, '0');
    for (const vendor of vendors) {
      if (!vendor.txs || !vendor.txs.length) continue;
      if (!customerMap[vendor.name]) {
        customerMap[vendor.name] = { name: vendor.name, months: {} };
      }
      let qty = 0, amount = 0;
      for (const tx of vendor.txs) {
        qty += tx.qty || 0;
        amount += tx.amount || 0;
      }
      if (amount > 0 || qty > 0) {
        customerMap[vendor.name].months[mo] = { qty, amount };
      }
    }
  }

  const customers = Object.values(customerMap)
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  res.json({ ok: true, year, customers });
});

// ── 배달 Excel 확인 (배달판매전표리스트 형식) ─────────────────────
// 배달 내역은 BOS에 이미 포함된 데이터 → 합산 없이 확인용으로만 파싱
app.post('/api/parse-delivery-excel', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: '파일이 없습니다.' });
    const { parseDeliveryExcel } = require('./lib/excelParser');
    const delivVendors = parseDeliveryExcel(req.file.path);
    const txCount   = delivVendors.reduce((s, v) => s + v.txs.length, 0);
    const totalAmt  = delivVendors.reduce((s, v) => s + v.total, 0);
    // vendors_delivery 파일 저장 안 함 — BOS 데이터에 이미 포함
    res.json({ ok: true, delivCount: delivVendors.length, txCount, totalAmt });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════
// 업체별 단가 현황
//   게시가 = 할인단가(BOS 실제 판매단가) + 할인가(수기 입력)
// ══════════════════════════════════════════════════════════════
const VENDOR_DISCOUNTS_FILE = path.join(DATA_DIR, 'vendor_discounts.json');
const PRICE_FUELS   = ['휘발유', '경유', '등유'];
// 단가 현황 대상 업체 (부분일치 — "(주)중앙안전유리" 처럼 접두어가 붙어도 매칭)
const PRICE_VENDORS = ['중앙안전유리', '현대스크랩'];

function ymKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

// 해당 월 할인가 조회 — 없으면 직전 월 값을 자동 승계
function getDiscounts(year, month) {
  const all = readJSON(VENDOR_DISCOUNTS_FILE, {});
  const cur = all[ymKey(year, month)];
  if (cur) return cur;
  const pm = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  return all[ymKey(pm.y, pm.m)] || {};
}

// vendors_YYYY_MM.json → 대상 업체별 날짜×유종 판매단가 추출
function buildVendorPrices(year, month) {
  const vendors   = getVendors(year, month);
  const discounts = getDiscounts(year, month);

  return PRICE_VENDORS.map(keyword => {
    const v = vendors.find(x => x.name.includes(keyword));
    const disc = discounts[keyword] || {};
    const dsc  = {};
    PRICE_FUELS.forEach(f => { dsc[f] = Number(disc[f]) || 0; });

    // 날짜 → 유종 → 단가별 거래건수 (같은 날 단가가 여러 개면 최빈값 채택)
    const dateMap = {};
    (v?.txs || []).forEach(t => {
      if (!PRICE_FUELS.includes(t.product) || !t.unitPrice) return;
      const d = String(t.date).replace(/-/g, '/');
      ((dateMap[d] ??= {})[t.product] ??= {});
      dateMap[d][t.product][t.unitPrice] = (dateMap[d][t.product][t.unitPrice] || 0) + 1;
    });

    const daily = Object.keys(dateMap).sort().map(date => {
      const sold = {}, posted = {};
      PRICE_FUELS.forEach(f => {
        const counts = dateMap[date][f];
        if (!counts) { sold[f] = null; posted[f] = null; return; }
        // 최빈 단가 (동수면 높은 쪽) → 그날의 대표 판매단가
        const best = Object.entries(counts).sort(
          (a, b) => b[1] - a[1] || Number(b[0]) - Number(a[0])
        )[0][0];
        sold[f]   = Number(best);
        posted[f] = Number(best) + dsc[f];
      });
      return { date, sold, posted };
    });

    return { keyword, name: v?.name || keyword, found: !!v, discounts: dsc, daily };
  });
}

// GET /api/vendor-prices?year=&month=
app.get('/api/vendor-prices', (req, res) => {
  try {
    const year  = Number(req.query.year)  || new Date().getFullYear();
    const month = Number(req.query.month) || new Date().getMonth() + 1;
    res.json({ ok: true, year, month, fuels: PRICE_FUELS, vendors: buildVendorPrices(year, month) });
  } catch (e) {
    console.error('[vendor-prices]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/vendor-discounts  { year, month, keyword, discounts:{휘발유,경유,등유} }
app.post('/api/vendor-discounts', (req, res) => {
  try {
    const { year, month, keyword, discounts } = req.body;
    if (!year || !month || !keyword) {
      return res.status(400).json({ ok: false, error: 'year/month/keyword 필요' });
    }
    const all = readJSON(VENDOR_DISCOUNTS_FILE, {});
    const key = ymKey(year, month);
    // 직전 월 승계본이 있으면 그 값을 기준으로 병합 (첫 저장 시 다른 업체 값 유실 방지)
    all[key] ??= { ...getDiscounts(year, month) };
    all[key][keyword] = PRICE_FUELS.reduce((o, f) => {
      o[f] = Number(discounts?.[f]) || 0;
      return o;
    }, {});
    writeJSON(VENDOR_DISCOUNTS_FILE, all);
    res.json({ ok: true, vendors: buildVendorPrices(year, month) });
  } catch (e) {
    console.error('[vendor-discounts]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/export-vendor-prices?year=&month=&keyword=업체
//   업체 1곳만 내보냄 (타사 단가 노출 방지 — keyword 필수)
//   단가가 바뀐 날만 기록 (동일 단가가 이어지면 변경 시점 1행만)
app.get('/api/export-vendor-prices', async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const year    = Number(req.query.year)  || new Date().getFullYear();
    const month   = Number(req.query.month) || new Date().getMonth() + 1;
    const keyword = String(req.query.keyword || '').trim();

    if (!keyword) return res.status(400).send('업체를 지정하세요 (keyword 필수)');
    const v = buildVendorPrices(year, month).find(x => x.keyword === keyword);
    if (!v) return res.status(404).send('대상 업체가 아닙니다: ' + keyword);

    // ── 변경 시점 추출 ──────────────────────────────────────────
    // 유종 중 하나라도 단가가 바뀐 날만 행 생성. 거래 없는 날(null)은 변화로 보지 않음.
    // 행에는 그 시점의 유효 단가를 유종별로 모두 기록 (직전 값 이어쓰기).
    const cur  = {};
    const rows = [];
    v.daily.forEach(d => {
      let any = false;
      PRICE_FUELS.forEach(f => {
        const p = d.sold[f];
        if (p == null) return;          // 그날 거래 없음 → 직전 단가 유지
        if (cur[f] !== p) { any = true; cur[f] = p; }
      });
      if (any) rows.push({ date: d.date, sold: { ...cur } });
    });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(`${year}년 ${month}월 단가`);

    const THIN = { style: 'thin', color: { argb: 'FFCBD5E1' } };
    const BORD = { top: THIN, left: THIN, bottom: THIN, right: THIN };

    // 2단 헤더: 날짜 | 업체명 | 게시가(휘/경/등) | 할인단가(휘/경/등)
    const LAST_COL = 8;
    ws.mergeCells('A1:A2'); ws.getCell('A1').value = '날짜';
    ws.mergeCells('B1:B2'); ws.getCell('B1').value = '업체명';
    [['C', 'E', '게시가'], ['F', 'H', '할인단가']].forEach(([s, e, label]) => {
      ws.mergeCells(`${s}1:${e}1`);
      ws.getCell(`${s}1`).value = label;
    });
    PRICE_FUELS.forEach((f, i) => {
      ws.getCell(2, 3 + i).value = f;
      ws.getCell(2, 6 + i).value = f;
    });
    const HEAD_BG = { 게시가: 'FFFEF3C7', 할인단가: 'FFDCFCE7' };
    for (let r = 1; r <= 2; r++) {
      for (let c = 1; c <= LAST_COL; c++) {
        const cell = ws.getCell(r, c);
        cell.font      = { bold: true, size: 10 };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border    = BORD;
        const g = c >= 6 ? '할인단가' : c >= 3 ? '게시가' : null;
        cell.fill = { type: 'pattern', pattern: 'solid',
                      fgColor: { argb: g ? HEAD_BG[g] : 'FFF1F5F9' } };
      }
    }
    ws.columns = [{ width: 12 }, { width: 22 }, ...Array(6).fill({ width: 10 })];

    // ── 데이터: 변경 시점만 ─────────────────────────────────────
    let r = 3;
    rows.forEach(row => {
      ws.getCell(r, 1).value = row.date;
      ws.getCell(r, 2).value = v.name;
      PRICE_FUELS.forEach((f, i) => {
        // 아직 한 번도 거래가 없던 유종은 공란, 그 외에는 현재 유효 단가
        const s = row.sold[f];
        ws.getCell(r, 3 + i).value = s == null ? '' : s + v.discounts[f];
        ws.getCell(r, 6 + i).value = s == null ? '' : s;
      });
      for (let c = 1; c <= LAST_COL; c++) {
        const cell = ws.getCell(r, c);
        cell.border    = BORD;
        cell.font      = { size: 10 };
        cell.alignment = { horizontal: c <= 2 ? 'center' : 'right', vertical: 'middle' };
        if (c >= 3) cell.numFmt = '#,##0';
      }
      r++;
    });

    if (!rows.length) {
      ws.mergeCells('A3:H3');
      ws.getCell('A3').value = '해당 월 거래 내역이 없습니다.';
      ws.getCell('A3').alignment = { horizontal: 'center' };
    }

    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 2 }];

    const safe  = v.name.replace(/[\\/:*?"<>|]/g, '_');
    const fname = `단가현황_${safe}_${year}년${String(month).padStart(2, '0')}월.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) {
    console.error('[export-vendor-prices]', e);
    res.status(500).send(e.message);
  }
});

// ── 거래명세서 생성 (외상 업체만) ────────────────────────────
app.post('/api/generate', async (req, res) => {
  try {
    const { vendorNames, issueDate, year, month, printMethods, splitDelivery, statementScopes } = req.body;
    if (!vendorNames?.length) return res.status(400).json({ ok: false, error: '업체를 선택하세요.' });

    const vendors   = getVendors(year, month);
    const customers = readJSON(CUSTOMERS_FILE, []);
    // 업체 통합: 합쳐질 업체를 선택하면 받는 업체로 바꿔서 한 번만 생성 (중복 발행 방지)
    const merges    = getStatementMerges(year, month);
    const names     = [...new Set(vendorNames.map(n => merges[n] || n))];
    // 외상 거래가 있는 업체만 생성
    const selected  = names
      .map(n => withStatementCard(vendors.find(v => v.name === n)))
      .filter(v => v?.hasCredit)
      .map(v => buildStatementVendor(v, vendors, merges))
      .map(v => isStatementNonFuelOnly(v.name)
        ? filterStatementScope(v, statementScopeOf(v.name, customers, (statementScopes || {})[v.name]))
        : v)
      .filter(v => v.hasCredit);

    if (!selected.length) return res.status(400).json({ ok: false, error: '선택한 업체 중 거래명세서에 넣을 외상 거래가 없습니다.' });

    const { generateStatements } = require('./lib/statementGenerator');
    const files = await generateStatements(selected, customers, OUTPUT_DIR, issueDate, year, month, printMethods || {}, splitDelivery || {});
    res.json({ ok: true, files });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 생성 파일 목록 ────────────────────────────────────────────
app.get('/api/files', (req, res) => {
  if (!fs.existsSync(OUTPUT_DIR)) return res.json({ ok: true, files: [] });
  const files = fs.readdirSync(OUTPUT_DIR)
    .filter(f => f.endsWith('.xlsx'))
    .map(f => ({ name: f, mtime: fs.statSync(path.join(OUTPUT_DIR, f)).mtime }))
    .sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
  res.json({ ok: true, files });
});

// ── 파일 다운로드 ─────────────────────────────────────────────
app.get('/api/download/:filename', (req, res) => {
  const fp = path.join(OUTPUT_DIR, path.basename(req.params.filename));   // ../ 로 output 밖 파일을 못 받게
  if (!fs.existsSync(fp)) return res.status(404).end('Not found');
  res.download(fp);
});

// ── 고객 조회 ────────────────────────────────────────────────
// ── 거래 업체 → 고객관리 자동 등록 ─────────────────────────────
// 월마감(vendors_YYYY_MM)·고객판매현황(customer_sales_YYYY_MM)에 한 번이라도 나온 업체를
// customers.json에 이름만 먼저 추가 → 고객관리 탭에서 바로 [수정]으로 정보 입력.
// 현금고객·포인트·상품권처럼 실제 업체가 아닌 이름은 제외. 사용자가 삭제한 업체는
// data/customer_sync_ignore.json에 기록해 다시 추가하지 않음.
const CUSTOMER_SYNC_IGNORE_FILE = path.join(DATA_DIR, 'customer_sync_ignore.json');
const NON_CUSTOMER_NAME = /^(현금고객|대표현금고객)$|포인트|상품권|쿠폰|멤버쉽|멤버십/;
let customerSyncSig = '';

function syncCustomersFromTrades() {
  const files = fs.readdirSync(DATA_DIR).filter(f => /^(vendors|customer_sales)_\d{4}_\d{2}\.json$/.test(f)).sort();
  const sig = files.map(f => f + ':' + fs.statSync(path.join(DATA_DIR, f)).mtimeMs).join('|')
    + '|' + (fs.existsSync(CUSTOMERS_FILE) ? fs.statSync(CUSTOMERS_FILE).mtimeMs : 0);
  if (sig === customerSyncSig) return 0;

  // 업체별: 고객번호, 결제구분, 처음·마지막 거래월
  const seen = new Map();
  for (const f of files) {
    const [, kind, y, m] = f.match(/^(vendors|customer_sales)_(\d{4})_(\d{2})/);
    const ym = `${y}-${m}`;
    for (const v of readJSON(path.join(DATA_DIR, f), [])) {
      const name = String(v?.name || '').trim();
      if (!name || NON_CUSTOMER_NAME.test(name)) continue;
      if (kind === 'vendors' && !(v.total || v.totalCredit || v.totalOther)) continue;
      if (kind === 'customer_sales' && !v.totalAmount) continue;
      const s = seen.get(name) || { custNo: '', payTypes: new Set(), first: ym, last: ym };
      s.custNo = s.custNo || v.custNo || v.no || '';
      if (kind === 'vendors' && v.hasCredit) s.payTypes.add('외상');
      if (v.payType) s.payTypes.add(v.payType);
      if (ym < s.first) s.first = ym;
      if (ym > s.last)  s.last  = ym;
      seen.set(name, s);
    }
  }

  const customers = readJSON(CUSTOMERS_FILE, []);
  const ignore = new Set(readJSON(CUSTOMER_SYNC_IGNORE_FILE, []));
  const today = new Date().toISOString().slice(0, 10);
  let added = 0, changed = false;
  for (const [name, s] of seen) {
    const info = { custNo: s.custNo, tradePayTypes: [...s.payTypes], firstTradeMonth: s.first, lastTradeMonth: s.last };
    const c = customers.find(x => x.name === name);
    if (c) {
      if (JSON.stringify([c.custNo, c.tradePayTypes, c.firstTradeMonth, c.lastTradeMonth]) !==
          JSON.stringify([c.custNo || info.custNo, info.tradePayTypes, info.firstTradeMonth, info.lastTradeMonth])) {
        Object.assign(c, { ...info, custNo: c.custNo || info.custNo });
        changed = true;
      }
    } else if (!ignore.has(name)) {
      customers.push({ name, ...info, autoAdded: today });
      added++; changed = true;
    }
  }
  if (changed) writeJSON(CUSTOMERS_FILE, customers);
  customerSyncSig = files.map(f => f + ':' + fs.statSync(path.join(DATA_DIR, f)).mtimeMs).join('|')
    + '|' + fs.statSync(CUSTOMERS_FILE).mtimeMs;
  return added;
}

app.get('/api/customers', (req, res) => {
  try { syncCustomersFromTrades(); } catch (e) { console.error('[customer-sync]', e.message); }
  res.json({ ok: true, customers: readJSON(CUSTOMERS_FILE, []) });
});

// ── 고객 저장 ────────────────────────────────────────────────
app.post('/api/customers', (req, res) => {
  const { name, bizNo, ceoName, contactName, email, taxEmail, phone, address, bizType, bizItem, printMethod, hometaxMethod, taxIssuance, splitDelivery, mergeGasoline, mergeFuelAs, statementScope } = req.body;
  if (!name) return res.status(400).json({ ok: false, error: '업체명은 필수입니다.' });
  const customers = readJSON(CUSTOMERS_FILE, []);
  const idx = customers.findIndex(c => c.name === name);
  // 기존 데이터와 병합 — 빈 값으로 기존 데이터를 덮어쓰지 않음
  const existing = idx >= 0 ? customers[idx] : {};
  const customer = {
    ...existing,          // 거래 정보(custNo·tradePayTypes 등) 보존
    name,
    bizNo:        bizNo        || existing.bizNo        || '',
    ceoName:      ceoName      || existing.ceoName      || '',
    contactName:  contactName  || existing.contactName  || '',
    email:        email        || existing.email        || '',
    taxEmail:     taxEmail     || existing.taxEmail     || '',
    phone:        phone        || existing.phone        || '',
    address:      address      || existing.address      || '',
    bizType:      bizType      || existing.bizType      || '',
    bizItem:      bizItem      || existing.bizItem      || '',
    printMethod:  printMethod  !== undefined ? printMethod  : (existing.printMethod  || ''),
    hometaxMethod:hometaxMethod !== undefined ? hometaxMethod : (existing.hometaxMethod || '통합'),
    taxIssuance:  taxIssuance  !== undefined ? taxIssuance  : (existing.taxIssuance  || '합산'),
    splitDelivery: splitDelivery !== undefined
      ? (splitDelivery === true || splitDelivery === 'true')
      : (existing.splitDelivery || false),
    // 세금계산서 발행 시 휘발유를 경유로 합산
    mergeGasoline: mergeGasoline !== undefined
      ? (mergeGasoline === true || mergeGasoline === 'true')
      : (existing.mergeGasoline || false),
    // 세금계산서 발행 시 모든 유류를 한 유종(등유/경유/휘발유)으로 합산 — '' 이면 미사용
    mergeFuelAs: mergeFuelAs !== undefined
      ? (['휘발유', '경유', '등유'].includes(mergeFuelAs) ? mergeFuelAs : '')
      : (existing.mergeFuelAs || ''),
    // 유가보조금 업체 거래명세서 품목 범위 (nonfuel/fuel/all)
    statementScope: ['nonfuel', 'fuel', 'all'].includes(statementScope) ? statementScope : (existing.statementScope || ''),
  };
  if (idx >= 0) customers[idx] = customer;
  else customers.push(customer);
  writeJSON(CUSTOMERS_FILE, customers);
  const ign = readJSON(CUSTOMER_SYNC_IGNORE_FILE, []);
  if (ign.includes(name)) writeJSON(CUSTOMER_SYNC_IGNORE_FILE, ign.filter(n => n !== name));
  res.json({ ok: true });
});

// ── 고객 삭제 ────────────────────────────────────────────────
app.delete('/api/customers/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name);
  const customers = readJSON(CUSTOMERS_FILE, []).filter(c => c.name !== name);
  writeJSON(CUSTOMERS_FILE, customers);
  // 거래 업체 자동 등록으로 다시 생기지 않게 기록
  const ign = readJSON(CUSTOMER_SYNC_IGNORE_FILE, []);
  if (!ign.includes(name)) writeJSON(CUSTOMER_SYNC_IGNORE_FILE, ign.concat(name));
  res.json({ ok: true });
});

// ── 고객 Excel 양식 다운로드 ──────────────────────────────────
app.get('/api/customer-template', async (req, res) => {
  const templatePath = path.join(__dirname, '고객등록양식.xlsx');
  if (!fs.existsSync(templatePath)) {
    const { createTemplate } = require('./lib/createCustomerTemplate');
    await createTemplate(templatePath);
  }
  res.download(templatePath, '고객등록양식.xlsx');
});

// ── 고객 Excel 업로드 & 병합 ──────────────────────────────────
app.post('/api/import-customers', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: '파일이 없습니다.' });

    const XLSX = require('xlsx');
    const wb   = XLSX.readFile(req.file.path);
    const ws   = wb.Sheets['고객등록'] || wb.Sheets[wb.SheetNames[0]];

    // 헤더 행 자동 탐지: 셀 값이 정확히 '업체명 *' 또는 '업체명'인 행을 찾아 파싱
    const rawRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    let headerIdx = 0;
    for (let i = 0; i < Math.min(rawRows.length, 5); i++) {
      if (rawRows[i].some(c => String(c).trim() === '업체명 *' || String(c).trim() === '업체명')) {
        headerIdx = i; break;
      }
    }
    const headers = rawRows[headerIdx].map(h => String(h).trim());
    const rows = rawRows.slice(headerIdx + 1).map(r => {
      const obj = {};
      headers.forEach((h, i) => { obj[h] = r[i]; });
      return obj;
    });

    const customers = readJSON(CUSTOMERS_FILE, []);
    let added = 0, updated = 0;

    rows.forEach(row => {
      // '업체명 *' 또는 '업체명' 컬럼 모두 지원
      const name = String(row['업체명 *'] || row['업체명'] || '').trim();
      // 빈 행·안내문·합계 행 제외
      if (!name || name.startsWith('★') || name.startsWith('총 ') ||
          name.startsWith('출력방법') || name.startsWith('※')) return;

      const incoming = {
        name,
        bizNo:        String(row['사업자번호']           || '').trim(),
        ceoName:      String(row['대표자명']             || '').trim(),
        contactName:  String(row['담당자명']             || '').trim(),
        email:        String(row['이메일']               || '').trim(),
        taxEmail:     String(row['세금계산서이메일']     || '').trim(),
        phone:        String(row['연락처']               || '').trim(),
        address:      String(row['주소']                 || '').trim(),
        bizType:      String(row['업태']                 || '').trim(),
        bizItem:      String(row['종목']                 || '').trim(),
        printMethod:  String(row['출력방법']             || '').trim(),
        hometaxMethod:String(row['세금계산서발행방식']   || '').trim() || '통합',
        taxIssuance:  String(row['세금계산서발행구분']   || '').trim() || '합산',
      };

      const idx = customers.findIndex(c => c.name === name);
      if (idx >= 0) {
        ['bizNo','ceoName','contactName','email','taxEmail','phone','address','bizType','bizItem','printMethod','hometaxMethod','taxIssuance'].forEach(k => {
          if (incoming[k] && incoming[k] !== '통합' && incoming[k] !== '합산') customers[idx][k] = incoming[k];
          else if (k === 'hometaxMethod') customers[idx][k] = incoming[k] || '통합';
          else if (k === 'taxIssuance')   customers[idx][k] = incoming[k] || '합산';
        });
        updated++;
      } else {
        customers.push(incoming);
        added++;
      }
    });

    writeJSON(CUSTOMERS_FILE, customers);
    res.json({ ok: true, added, updated, total: customers.length });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 메일 발송 ────────────────────────────────────────────────
app.post('/api/send-email', async (req, res) => {
  try {
    const { vendorName, email, filename, year, month, extraMemo } = req.body;
    const settings = readJSON(SETTINGS_FILE, {});
    if (!settings.smtpUser || !settings.smtpPass)
      return res.status(400).json({ ok: false, error: 'SMTP 설정 없음 — [설정] 탭에서 입력하세요.' });

    const fp = path.join(OUTPUT_DIR, filename);
    if (!fs.existsSync(fp))
      return res.status(400).json({ ok: false, error: '거래명세서 파일 없음 — 먼저 생성하세요.' });

    const { sendEmail } = require('./lib/emailSender');
    await sendEmail(settings, email, vendorName, fp, month, extraMemo || '');

    // 완료 상태 기록 — 발송 성공 시 발송일자와 함께 저장
    if (year && month) {
      const all = readJSON(COMPLETION_FILE, {});
      const key = `${year}-${String(month).padStart(2, '0')}`;
      const cur = all[key] || { statements: [], emails: [], taxInvoices: [] };
      const today = new Date().toISOString().slice(0, 10);
      const map = new Map((cur.emails || []).map(t => [t.name, t]));
      map.set(vendorName, { name: vendorName, date: today });
      cur.emails = [...map.values()];
      all[key] = cur;
      writeJSON(COMPLETION_FILE, all);
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 세금계산서 일괄발행 Excel 생성 ───────────────────────────
app.post('/api/generate-tax-excel', (req, res) => {
  try {
    const { issueDate, year, month, taxMethods } = req.body;
    if (!issueDate) return res.status(400).json({ ok: false, error: '발행일자를 입력하세요.' });

    const vendors   = getVendors(year, month);
    const customers = readJSON(CUSTOMERS_FILE, []);

    if (!vendors.length) return res.status(400).json({ ok: false, error: 'Excel 파일을 먼저 업로드하세요.' });

    const { generateTaxInvoiceExcel } = require('./lib/taxInvoiceGenerator');
    // 유가보조금 카드 결제 유류는 표시만 하고 calcProducts가 제외 (세금계산서 발행 안 함)
    // 카드분 명세서 업체(한누리 등)는 BOS "신용카드" 거래도 포함 — 유가보조 카드분만 빠짐
    // 거래명세서 업체 합산(명신 → 현대스크랩)도 같게: 받는 업체 1장에 합쳐 발행, 합쳐질 업체는 따로 발행 안 함
    const merges   = getStatementMerges(year, month);
    const hasName  = new Set(vendors.map(v => v.name));
    const taxVendors = vendors
      .filter(v => !(merges[v.name] && hasName.has(merges[v.name])))
      .map(v => buildStatementVendor(withStatementCard(v), vendors, merges));
    const result = generateTaxInvoiceExcel(taxVendors, customers, issueDate, taxMethods || {}, OUTPUT_DIR);

    // 완료 상태 기록 — 실제로 세금계산서 행이 생성된 업체만 (result.issued)
    const issuedNames = result.issued || [];
    if (issuedNames.length) {
      const all = readJSON(COMPLETION_FILE, {});
      const key = `${year}-${String(month).padStart(2, '0')}`;
      const cur = all[key] || { statements: [], emails: [], taxInvoices: [] };
      const today = new Date().toISOString().slice(0, 10);
      const map = new Map((cur.taxInvoices || []).map(t => [t.name, t]));
      issuedNames.forEach(name => map.set(name, { name, date: today }));
      cur.taxInvoices = [...map.values()];
      all[key] = cur;
      writeJSON(COMPLETION_FILE, all);
    }

    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 홈택스 자동화 ────────────────────────────────────────────
app.post('/api/hometax', async (req, res) => {
  try {
    const { vendorName, issueDate, year, month } = req.body;
    const vendors   = getVendors(year, month);
    const customers = readJSON(CUSTOMERS_FILE, []);
    const vendor    = vendors.find(v => v.name === vendorName);
    const customer  = customers.find(c => c.name === vendorName) || {};

    if (!vendor)
      return res.status(400).json({ ok: false, error: '업체 데이터 없음 — Excel 파일을 먼저 업로드하세요.' });
    if (!customer.bizNo)
      return res.status(400).json({ ok: false, error: `${vendorName} 사업자번호 없음 — [고객 관리]에 등록하세요.` });

    const hometaxMethod = req.body.hometaxMethod || customer.hometaxMethod || '통합';
    const { openHometax, calcTaxData } = require('./lib/hometaxBot');
    const taxData = calcTaxData(vendor);

    // 발행 데이터 계산 (UI 패널 표시용)
    const products = Object.entries(taxData).map(([name, d]) => ({
      name, qty: d.qty, supply: d.sup, tax: d.tax, amount: d.amt
    }));
    const totalSupply = products.reduce((s, p) => s + p.supply, 0);
    const totalTax    = products.reduce((s, p) => s + p.tax, 0);
    const totalAmount = products.reduce((s, p) => s + p.amount, 0);
    const invoiceCount = hometaxMethod === '분리' ? products.length : 1;

    // puppeteer 자동화 백그라운드 실행
    openHometax(vendor, customer, issueDate, hometaxMethod).catch(e =>
      console.error('[홈택스봇]', e.message)
    );

    res.json({
      ok: true,
      hometaxMethod,
      invoiceCount,
      customer: { name: customer.name, bizNo: customer.bizNo },
      issueDate,
      products,
      totalSupply,
      totalTax,
      totalAmount,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 홈택스 자동 입력 (건별발급 화면에서 호출) ─────────────────
app.post('/api/hometax-fill', async (req, res) => {
  try {
    const { productIndex } = req.body;
    const { fillCurrentPage } = require('./lib/hometaxBot');
    const result = await fillCurrentPage(productIndex || 0);
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

// ── 홈택스 브라우저 상태 조회 ─────────────────────────────────
app.get('/api/hometax-status', (req, res) => {
  const { getBrowserStatus } = require('./lib/hometaxBot');
  res.json({ ok: true, ...getBrowserStatus() });
});

// ── 설정 ─────────────────────────────────────────────────────
app.get('/api/settings', (req, res) => {
  const s = readJSON(SETTINGS_FILE, {});
  res.json({ ok: true, smtpUser: s.smtpUser || '', hasPass: !!s.smtpPass, hasCertPass: !!s.certPass });
});

app.post('/api/settings', (req, res) => {
  const { smtpUser, smtpPass, certPass } = req.body;
  const s = readJSON(SETTINGS_FILE, {});
  if (smtpUser)  s.smtpUser  = smtpUser;
  if (smtpPass)  s.smtpPass  = smtpPass;
  if (certPass)  s.certPass  = certPass;
  writeJSON(SETTINGS_FILE, s);
  res.json({ ok: true });
});

// ── 일마감 ───────────────────────────────────────────────────

function dailyFile(date) { return path.join(DAILY_DIR, `${date}.json`); }

// 카드 대사 재확인용 앞뒤 날짜 범위 — BOS·카드 날짜가 하루이틀 어긋나 들어간 건 탐색
const MATCH_NEIGHBOR_DAYS = 3;
const NICE_START_DATE     = '2026-09-04';

function shiftDate(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// loadDay(date) → 그 날짜 daily JSON (없으면 null). 가까운 날짜부터 순서대로 반환
function matchNeighbors(date, loadDay) {
  const list = [];
  for (let k = 1; k <= MATCH_NEIGHBOR_DAYS; k++) {
    for (const n of [-k, k]) {
      const d = loadDay(shiftDate(date, n));
      if (d?.bos?.cardTxs || d?.card?.cardTxs) {
        list.push({ date: d.date, bosCards: d.bos?.cardTxs || [], cardTxs: d.card?.cardTxs || [] });
      }
    }
  }
  return list;
}

function runMatching(daily, loadDay = date => readJSON(dailyFile(date), null)) {
  if (daily.bos?.cardTxs && daily.card?.cardTxs) {
    daily.matching = matchCards(daily.bos.cardTxs, daily.card.cardTxs, {
      uploadedSources: Object.keys(daily.cardSources || {}).map(k => CARD_SOURCE_LABEL[k] || k),
      // 나이스는 2026-09-04부터 사용 — 그 전 날짜는 이지샵만 있으면 정상
      expectedSources: daily.date >= NICE_START_DATE ? ['이지샵', '나이스'] : ['이지샵'],
      neighbors:       daily.date ? matchNeighbors(daily.date, loadDay) : [],
    });
  } else {
    delete daily.matching;
  }
}

function saveCustomerSales(monthMap) {
  for (const [ym, customers] of Object.entries(monthMap)) {
    const fpath = path.join(DATA_DIR, `customer_sales_${ym.replace('-','_')}.json`);
    // 기존 데이터와 병합 (같은 key는 덮어쓰기)
    const existing = readJSON(fpath, []);
    const existMap = {};
    existing.forEach(c => { existMap[`${c.name}||${c.payType}`] = c; });
    customers.forEach(c => { existMap[`${c.name}||${c.payType}`] = c; });
    writeJSON(fpath, Object.values(existMap).sort((a,b) => b.totalAmount - a.totalAmount));
  }
}

// BOS 업로드 (단일 날짜 또는 월별 파일 모두 처리)
// BOS 판매전표 → 일마감(data/daily) + 고객판매현황(customer_sales_*)
// → { count, date(마지막 날짜), range, customerMonths, warnings }
async function ingestBosDaily(file) {
  const days = await parseBosDaily(file.path);
  let lastDate = '';
  for (const parsed of days) {
    const existing = readJSON(dailyFile(parsed.date), { date: parsed.date });
    existing.bos   = parsed;
    runMatching(existing);
    writeJSON(dailyFile(parsed.date), existing);
    lastDate = parsed.date;
  }
  const dates = days.map(d => d.date).sort();
  const range = dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
  const warnings = [];
  // 고객별 판매 집계도 함께 저장 (그 달 1일이 없는 부분 기간 달은 parseCustomerSales가 제외)
  let customerMonths = [];
  try {
    const monthMap = await parseCustomerSales(file.path);
    const fileMonths = [...new Set(dates.map(d => d.slice(0, 7)))];
    const skipped = fileMonths.filter(ym => !monthMap[ym]);
    // 이미 저장된 자료보다 앞에서 끝나는 달은 덮어쓰지 않음
    const older = [];
    for (const ym of Object.keys(monthMap)) {
      const monthTo = dates.filter(d => d.startsWith(ym)).pop() || '';
      const stored  = storedBosCoverage(ym, 'customerSales');
      if (stored && monthTo && stored > monthTo) { older.push(`${ym}(저장 ${stored.slice(5)}까지 / 파일 ${monthTo.slice(5)}까지)`); delete monthMap[ym]; }
    }
    saveCustomerSales(monthMap);
    customerMonths = Object.keys(monthMap).sort();
    customerMonths.forEach(ym => { const to = dates.filter(d => d.startsWith(ym)).pop(); if (to) setBosCoverage(ym, 'customerSales', to); });
    if (skipped.length) {
      warnings.push(`고객판매현황 미반영: ${skipped.join(', ')} (그 달 1일 자료가 없는 부분 기간이거나 판매전표 상세조회 형식이 아님)`);
    }
    if (older.length) warnings.push(`이미 더 최근까지 저장돼 있어 고객판매현황을 바꾸지 않음: ${older.join(', ')}`);
  } catch (e) { warnings.push(`고객판매현황 집계 실패: ${e.message}`); }
  // BOS가 나중에 올라와도 카드에만 있는 거래가 확정되므로 외상 카드결제 자동 반영을 다시 돌림
  const arAuto = days.length ? runArCardAutoSafe() : { applied: [], text: '' };
  if (days.length) {
    logUpload(file, 'bos-daily', [`일마감 ${days.length}일`, ...customerMonths.map(ym => `고객판매현황 ${ym}`), ...(arAuto.text ? [arAuto.text] : [])], warnings, range);
  }
  return { count: days.length, date: lastDate, range, customerMonths, warnings, arAuto };
}

app.post('/api/daily/upload-bos', upload.single('file'), async (req, res) => {
  if (!req.file) return res.json({ ok: false, error: '파일 없음' });
  try {
    const { count, date, warnings } = await ingestBosDaily(req.file);
    res.json({ ok: true, count, date, warnings });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── 고객 판매 현황 ────────────────────────────────────────────
// 월별 고객 판매 집계 조회
app.get('/api/daily/customer-sales', (req, res) => {
  const ym = req.query.month; // YYYY-MM
  if (!ym) return res.json({ ok: false, error: 'month 파라미터 필요' });
  const fpath = path.join(DATA_DIR, `customer_sales_${ym.replace('-','_')}.json`);
  res.json({ ok: true, month: ym, customers: readJSON(fpath, []) });
});

// uploads/ 폴더의 BOS 상세조회 파일을 전부 재파싱하여 고객 판매 데이터 재구축
app.post('/api/daily/rebuild-customer-sales', async (req, res) => {
  const UPLOADS_DIR = path.join(__dirname, 'uploads');
  if (!fs.existsSync(UPLOADS_DIR)) return res.json({ ok: true, processed: 0 });

  // 기존 customer_sales_*.json 초기화 (깨끗하게 재구축)
  fs.readdirSync(DATA_DIR).filter(f => f.startsWith('customer_sales_') && f.endsWith('.json'))
    .forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
  const coverage = readJSON(BOS_COVERAGE_FILE, {});
  Object.values(coverage).forEach(c => delete c.customerSales);
  writeJSON(BOS_COVERAGE_FILE, coverage);

  const files = fs.readdirSync(UPLOADS_DIR).filter(f => f.endsWith('.xlsx'));
  const processedMonths = new Set();
  let errors = 0;

  for (const fname of files) {
    try {
      const monthMap = await parseCustomerSales(path.join(UPLOADS_DIR, fname));
      if (Object.keys(monthMap).length > 0) {
        saveCustomerSales(monthMap);
        Object.keys(monthMap).forEach(ym => processedMonths.add(ym));
      }
    } catch(_) { errors++; }
  }

  res.json({ ok: true, months: [...processedMonths].sort(), errors });
});

// 카드 VAN 출처 — 2026-09-04부터 유류는 나이스, 세차·유외상품은 기존 이지샵 단말기 유지
const CARD_SOURCE_LABEL = { easyshop: '이지샵', nice: '나이스' };

// 출처별로 따로 저장된 카드내역을 하나로 합쳐 day.card 생성
// (카드수수료·입금예정·계좌대사·영업이익은 모두 day.card를 보므로 기존 로직 그대로 동작)
function mergeCardSources(sources) {
  const merged = {
    date: '', totalAmount: 0, totalFee: 0, totalNet: 0, count: 0,
    depositDate: '', cardTxs: [], depositExpected: {}, bySource: {},
  };
  const depDates = [];
  for (const [key, src] of Object.entries(sources)) {
    if (!src) continue;
    const label = CARD_SOURCE_LABEL[key] || key;
    merged.date         = src.date;
    merged.totalAmount += src.totalAmount || 0;
    merged.totalFee    += src.totalFee    || 0;
    merged.totalNet    += src.totalNet    || 0;
    merged.count       += src.count       || 0;
    merged.bySource[label] = { amount: src.totalAmount || 0, count: src.count || 0 };
    (src.cardTxs || []).forEach(t => merged.cardTxs.push({ ...t, source: label }));
    for (const [dep, byCo] of Object.entries(src.depositExpected || {})) {
      if (!merged.depositExpected[dep]) merged.depositExpected[dep] = {};
      for (const [co, amt] of Object.entries(byCo)) {
        merged.depositExpected[dep][co] = (merged.depositExpected[dep][co] || 0) + amt;
      }
    }
    if (src.depositDate) depDates.push(src.depositDate);
  }
  merged.depositDate = depDates.sort()[0] || '';
  return merged;
}

// 카드 매출 → 일마감 day.cardSources[sourceKey] ('easyshop' | 'nice') → { count, date, range }
async function ingestCard(file, sourceKey) {
  const days = await parseEasyshop(file.path);
  let lastDate = '';
  for (const parsed of days) {
    const existing = readJSON(dailyFile(parsed.date), { date: parsed.date });
    // 출처 구분 없이 저장된 예전 card는 어느 VAN 파일인지 알 수 없으므로 이번 업로드로 교체
    if (!existing.cardSources) existing.cardSources = {};
    existing.cardSources[sourceKey] = parsed;
    existing.card = mergeCardSources(existing.cardSources);
    runMatching(existing);
    writeJSON(dailyFile(parsed.date), existing);
    lastDate = parsed.date;
  }
  const dates = days.map(d => d.date).sort();
  const range = dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
  const arAuto = days.length ? runArCardAutoSafe() : { applied: [], text: '' };
  if (days.length) logUpload(file, `card-${sourceKey}`, [`일마감 카드(${CARD_SOURCE_LABEL[sourceKey] || sourceKey}) ${days.length}일`, ...(arAuto.text ? [arAuto.text] : [])], [], range);
  return { count: days.length, date: lastDate, range, arAuto };
}

async function saveCardUpload(req, res, sourceKey) {
  if (!req.file) return res.json({ ok: false, error: '파일 없음' });
  try {
    const { count, date, arAuto } = await ingestCard(req.file, sourceKey);
    res.json({ ok: true, count, date, arAutoText: arAuto?.text || '' });
  } catch (e) { res.json({ ok: false, error: e.message }); }
}

// 이지샵 카드 업로드 (세차·유외상품) — 단일 날짜 또는 월별 파일 모두 처리
app.post('/api/daily/upload-card', upload.single('file'), (req, res) => saveCardUpload(req, res, 'easyshop'));
// 나이스정보통신 카드 업로드 (유류)
app.post('/api/daily/upload-nice', upload.single('file'), (req, res) => saveCardUpload(req, res, 'nice'));

// 매입단가 조회
app.get('/api/daily/purchase-prices', (req, res) => {
  res.json({ ok: true, prices: readJSON(PURCHASE_PRICES_FILE, []) });
});
// 매입단가 추가 { date, fuel, price }
app.post('/api/daily/purchase-prices', (req, res) => {
  const { date, fuel, price } = req.body;
  if (!date || !fuel || !price) return res.json({ ok: false, error: '날짜/유종/단가를 모두 입력하세요.' });
  const list = readJSON(PURCHASE_PRICES_FILE, []);
  const idx = list.findIndex(e => e.date === date && e.fuel === fuel);
  if (idx >= 0) list[idx].price = +price;
  else list.push({ date, fuel, price: +price });
  list.sort((a, b) => a.date.localeCompare(b.date) || a.fuel.localeCompare(b.fuel));
  writeJSON(PURCHASE_PRICES_FILE, list);
  res.json({ ok: true, prices: list });
});
// 매입단가 삭제 { date, fuel }
app.delete('/api/daily/purchase-prices', (req, res) => {
  const { date, fuel } = req.body;
  const list = readJSON(PURCHASE_PRICES_FILE, []).filter(e => !(e.date === date && e.fuel === fuel));
  writeJSON(PURCHASE_PRICES_FILE, list);
  res.json({ ok: true, prices: list });
});

// ── 일별 FIFO 단가 조회 ───────────────────────────────────────
app.get('/api/daily/fifo-prices', (req, res) => {
  res.json({ ok: true, prices: readJSON(FIFO_DAILY_FILE, []) });
});

// ── 탱크 실재고 업로드 (오차 계산용, 영업이익 무관) ──────────────
// 탱크 실재고량.xlsx → tank_actuals.json (파일이 누적형이라 전체 교체) → { count, from, to }
function ingestTank(file) {
  const { parseTankStock } = require('./lib/tankStockParser');
  const data = parseTankStock(file.path);
  if (!data.length) throw new Error('파싱 결과가 없습니다. 파일 형식을 확인하세요.');
  writeJSON(TANK_ACTUALS_FILE, data);
  const from = data[0].date;
  const to   = data[data.length - 1].date;
  logUpload(file, 'tank', [`탱크 실재고 ${data.length}일`], [], { from, to });
  return { count: data.length, from, to };
}

app.post('/api/upload-tank-actuals', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    res.json({ ok: true, ...ingestTank(req.file) });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── 바탕화면 탱크 실재고량 파일 자동 동기화 ─────────────────────
app.post('/api/sync-tank-actuals', (req, res) => {
  try {
    if (!fs.existsSync(TANK_DESKTOP_FILE)) {
      return res.json({ ok: false, error: `파일을 찾을 수 없습니다: ${TANK_DESKTOP_FILE}` });
    }
    const { parseTankStock } = require('./lib/tankStockParser');
    const data = parseTankStock(TANK_DESKTOP_FILE);
    if (!data.length) return res.json({ ok: false, error: '파싱 결과가 없습니다. 파일 형식을 확인하세요.' });
    writeJSON(TANK_ACTUALS_FILE, data);
    const from = data[0].date;
    const to   = data[data.length - 1].date;
    res.json({ ok: true, count: data.length, from, to });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── BOS PostgreSQL 연결 테스트 ────────────────────────────────────
// 접속 후보 계정은 data/secrets.json의 bosDb { host, port, users[], passwords[], databases[] } (코드·GitHub에 비밀번호를 두지 않음)
app.post('/api/test-bos-db', async (req, res) => {
  const { Client } = require('pg');
  const cfg = readJSON(path.join(DATA_DIR, 'secrets.json'), {}).bosDb || {};
  const HOST = cfg.host || '192.168.0.11';
  const PORT = cfg.port || 5432;
  const USERS     = cfg.users || [];
  const PASSWORDS = cfg.passwords || [];
  const DATABASES = cfg.databases || ['bos'];
  if (!USERS.length || !PASSWORDS.length) return res.json({ ok: false, error: 'data/secrets.json에 bosDb 계정이 없습니다.' });

  for (const user of USERS) {
    for (const password of PASSWORDS) {
      for (const database of DATABASES) {
        const client = new Client({ host: HOST, port: PORT, user, password, database, connectionTimeoutMillis: 3000 });
        try {
          await client.connect();
          const { rows } = await client.query(
            `SELECT table_name FROM information_schema.tables
             WHERE table_schema='public' ORDER BY table_name`
          );
          await client.end();
          return res.json({ ok: true, user, password, database, tables: rows.map(r => r.table_name) });
        } catch (_) {
          try { await client.end(); } catch (_2) {}
        }
      }
    }
  }
  res.json({ ok: false, error: '모든 자격증명 조합 실패. BOS 납품업체에 DB 계정 문의 필요.' });
});

// ── BOS DB 테이블 컬럼 인스펙트 (스키마 파악용, 일회성) ────────────
app.post('/api/inspect-bos-db', async (req, res) => {
  const { Client } = require('pg');
  const { user, password, database, table } = req.body;
  if (!user || !password || !database) return res.json({ ok: false, error: 'user/password/database 필요' });
  const client = new Client({ host: '192.168.0.11', port: 5432, user, password, database, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    // 테이블 목록 (table 미지정 시)
    if (!table) {
      const { rows } = await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`
      );
      await client.end();
      return res.json({ ok: true, tables: rows.map(r => r.table_name) });
    }
    // 컬럼 목록
    const cols = await client.query(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [table]
    );
    // 최근 3행 샘플
    let sample = [];
    try {
      const s = await client.query(`SELECT * FROM ${table} ORDER BY 1 DESC LIMIT 3`);
      sample = s.rows;
    } catch (_) {}
    await client.end();
    res.json({ ok: true, columns: cols.rows, sample });
  } catch (e) {
    try { await client.end(); } catch (_) {}
    res.json({ ok: false, error: e.message });
  }
});

// ── 탱크 재고 오차 조회 (종합 탭 전용, 참고용) ────────────────────
// year/month 미전달 시 전체 기간 반환
app.get('/api/tank-variance', (req, res) => {
  try {
    const tankActuals = readJSON(TANK_ACTUALS_FILE, []);
    if (!tankActuals.length) return res.json({ ok: true, rows: [], monthTotal: null });

    // 날짜 → 실재고 맵
    const actualMap = {};
    for (const a of tankActuals) actualMap[a.date] = a;

    // 일별 BOS 판매량 로드 (전체)
    const dailySales = {};
    if (fs.existsSync(DAILY_DIR)) {
      fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).forEach(f => {
        const d = readJSON(path.join(DAILY_DIR, f), {});
        if (!d.bos?.date) return;
        const dt = d.bos.date;
        dailySales[dt] = { 휘발유: d.bos.fuels?.휘발유?.qty || 0, 경유: d.bos.fuels?.경유?.qty || 0, 등유: d.bos.fuels?.등유?.qty || 0 };
      });
    }

    // 입고량 맵 (purchase_lots)
    const lots = readJSON(PURCHASE_LOTS_FILE, []);
    const receiptMap = {};
    for (const l of lots) {
      if (!receiptMap[l.date]) receiptMap[l.date] = {};
      receiptMap[l.date][l.fuel] = (receiptMap[l.date][l.fuel] || 0) + (l.qty || 0);
    }

    // FIFO 단가 참조 (영업이익 계산과 동일 기존 로직 그대로)
    const prices    = readJSON(PURCHASE_PRICES_FILE, []);
    const fifoDaily = readJSON(FIFO_DAILY_FILE, []);
    const fifoMap   = {};
    for (const e of fifoDaily) { if (!fifoMap[e.date]) fifoMap[e.date] = e; }

    function getFifoPrice(date, fuel) {
      const fe = fifoMap[date];
      if (fe && fe[fuel]?.price) return fe[fuel].price;
      const list = prices.filter(p => p.fuel === fuel && p.date <= date);
      return list.length ? list[list.length - 1].price : 0;
    }

    // 전체 기간 오차 계산 (날짜 오름차순 정렬)
    // 공식: 재고차(D) = ATG(D-1) - ATG(D) + D일 입고량
    //       오차(D)   = 재고차 - BOS판매량(D)
    const sorted = [...tankActuals].sort((a, b) => a.date.localeCompare(b.date));
    if (!sorted.length) return res.json({ ok: true, rows: [], monthTotal: null });

    // 날짜 → ATG 맵 (전일 조회용)
    const atgMap = {};
    for (const a of sorted) atgMap[a.date] = a;

    const rows = [];
    const FUELS = ['휘발유', '경유', '등유'];

    for (let i = 0; i < sorted.length; i++) {
      const today = sorted[i];

      // 전일 ATG — 같은 배열 안에 없으면 맵에서 조회 (월 경계 처리)
      const prev = i > 0 ? sorted[i - 1] : null;
      if (!prev) continue; // 첫날은 전일 없으므로 스킵

      const hasBos = !!dailySales[today.date];
      const row = { date: today.date, hasBos, fuels: {} };

      for (const fuel of FUELS) {
        const atgPrev  = prev[fuel]  || 0;   // 전일 ATG
        const atgCurr  = today[fuel] || 0;   // 당일 ATG
        const receipts = receiptMap[today.date]?.[fuel] || 0;
        // 재고차 = 전일ATG - 당일ATG + 당일입고량 (입고로 인한 탱크 상승분 상쇄 → 순수 소비량 산출)
        const tankDiff = atgPrev - atgCurr + receipts;
        const bosSales = dailySales[today.date]?.[fuel] || 0;
        const variance = tankDiff - bosSales; // 양수=탱크 더 소비, 음수=BOS가 더 기록
        const price    = getFifoPrice(today.date, fuel);
        row.fuels[fuel] = {
          atgPrev:  Math.round(atgPrev),
          atgCurr:  Math.round(atgCurr),
          receipts: Math.round(receipts),
          tankDiff: Math.round(tankDiff * 10) / 10,
          bosSales: Math.round(bosSales * 10) / 10,
          variance: Math.round(variance * 10) / 10,
          price,
          amount:   Math.round(variance * price),
        };
      }
      rows.push(row);
    }

    // 전체 합계 + 월별 소계 (BOS 있는 날만 집계)
    const monthTotal = { 휘발유: 0, 경유: 0, 등유: 0, total: 0 };
    const byMonth = {};
    for (const row of rows) {
      if (!row.hasBos) continue; // BOS 없는 날 제외
      const ym = row.date.substr(0, 7);
      if (!byMonth[ym]) byMonth[ym] = { 휘발유: 0, 경유: 0, 등유: 0, total: 0 };
      for (const fuel of FUELS) {
        const amt = row.fuels[fuel]?.amount || 0;
        monthTotal[fuel] += amt;
        monthTotal.total += amt;
        byMonth[ym][fuel] += amt;
        byMonth[ym].total += amt;
      }
    }

    res.json({ ok: true, rows, monthTotal, byMonth });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── 기초재고 기준점 조회/저장 ──────────────────────────────────
app.get('/api/base-stock', (req, res) => {
  const lots = readJSON(PURCHASE_LOTS_FILE, []);
  const stocks = lots.filter(l => l.stock != null);
  // 가장 최근 날짜의 stock 항목만 반환
  const dates = [...new Set(stocks.map(s => s.date))].sort().reverse();
  const latest = dates[0] || null;
  const result = {};
  for (const s of stocks.filter(s => s.date === latest)) {
    result[s.fuel] = { qty: s.qty, price: s.price, date: s.date };
  }
  res.json({ ok: true, date: latest, stocks: result });
});

app.post('/api/base-stock', express.json(), (req, res) => {
  try {
    const { date, stocks } = req.body;  // stocks: { '휘발유': qty, '경유': qty, '등유': qty }
    if (!date) return res.json({ ok: false, error: '기준일을 입력하세요.' });
    let lots = readJSON(PURCHASE_LOTS_FILE, []);
    // 해당 날짜 기존 stock 항목 제거
    lots = lots.filter(l => !(l.stock != null && l.date === date));
    for (const [fuel, qty] of Object.entries(stocks)) {
      if (!qty || isNaN(qty)) continue;
      // 직전 입고 단가 자동 참조 (실 입고 lot만, 스냅샷 제외)
      const prevLot = lots
        .filter(l => l.fuel === fuel && l.date <= date && !l.stock)
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      const price = prevLot?.price || 0;
      lots.push({ date, fuel, qty: Number(qty), price, type: 'stock', stock: Number(qty) });
    }
    lots.sort((a, b) => a.date.localeCompare(b.date) || (a.fuel || '').localeCompare(b.fuel || ''));
    writeJSON(PURCHASE_LOTS_FILE, lots);
    res.json({ ok: true, date, saved: Object.keys(stocks).length });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── 탱크 현황 계산 (FIFO 기준 현재고 + 전달단가 잔여량) ────────
// targetDate(YYYY-MM-DD) 기준 유종별 잔량/단가를 계산하는 순수 함수.
// /api/daily/tank-status 라우트와 자산현황(재고금액)에서 공통으로 사용.
function computeTankStatus(targetDate) {
  const lots = readJSON(PURCHASE_LOTS_FILE, []);
  const CAPACITY = { '휘발유': 100000, '경유': 300000, '등유': 50000 };

  const totalSoldByFuel = {};
  if (fs.existsSync(DAILY_DIR)) {
    fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).forEach(f => {
      const day = readJSON(path.join(DAILY_DIR, f), {});
      if (!day.bos?.date || day.bos.date >= targetDate) return;
      for (const [fuel, data] of Object.entries(day.bos.fuels || {})) {
        if (!['휘발유', '경유', '등유'].includes(fuel)) continue;
        totalSoldByFuel[fuel] = (totalSoldByFuel[fuel] || 0) + (data.qty || 0);
      }
    });
  }

  const tanks = {};
  for (const fuel of ['휘발유', '경유', '등유']) {
    const fuelLots = lots
      .filter(l => l.fuel === fuel && l.qty > 0 && l.date <= targetDate)
      .sort((a, b) => a.date.localeCompare(b.date));

    // 실재고(stock) 보정 기준점 — 가장 최근 stock 입력이 있는 lot
    let stockCorrection = null;
    for (const lot of fuelLots) {
      if (lot.stock != null) stockCorrection = lot;
    }

    let sold = totalSoldByFuel[fuel] || 0;
    let lotIdx = 0;
    let remainingInLot = fuelLots[0]?.qty || 0;
    let prevPrice = null;

    if (stockCorrection) {
      const stockDate  = stockCorrection.date;
      const baseQty    = stockCorrection.stock;
      const basePrice  = stockCorrection.price;

      // 기준점 이후 BOS 판매량 (스냅샷 날짜 당일 판매도 포함: 스냅샷은 당일 판매 전 잔량)
      let soldAfterStock = 0;
      if (fs.existsSync(DAILY_DIR)) {
        fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).forEach(f => {
          const day = readJSON(path.join(DAILY_DIR, f), {});
          if (!day.bos?.date || day.bos.date < stockDate || day.bos.date >= targetDate) return;
          soldAfterStock += (day.bos.fuels?.[fuel]?.qty || 0);
        });
      }

      // FIFO 큐: 기초재고 + 이후 입고 lot (날짜 순, stock 스냅샷 엔트리 제외)
      const lotsAfterStock = fuelLots.filter(l => l.date >= stockDate && !l.stock && l.type !== 'stock');
      const queue = [
        { qty: baseQty, price: basePrice },
        ...lotsAfterStock.map(l => ({ qty: l.qty, price: l.price })),
      ];

      // FIFO 소비
      let toConsume = soldAfterStock;
      for (const q of queue) {
        if (toConsume <= 0) break;
        const take = Math.min(toConsume, q.qty);
        q.qty   -= take;
        toConsume -= take;
      }

      // 잔여 큐에서 단가별 집계
      const active = queue.filter(q => q.qty > 0);
      const totalRem = active.reduce((s, q) => s + q.qty, 0);
      const curP = active[0]?.price ?? basePrice;
      let sameQ = 0, nxtP = null, nxtQ = 0;
      for (const q of active) {
        if (q.price === curP)  { sameQ += q.qty; }
        else {
          if (nxtP === null) nxtP = q.price;
          if (q.price === nxtP) nxtQ += q.qty;
        }
      }

      tanks[fuel] = {
        capacity: CAPACITY[fuel],
        totalRemaining:      Math.round(totalRem),
        currentLotRemaining: Math.round(sameQ),
        nextLotsQty:         Math.round(totalRem - sameQ),
        currentPrice:        curP,
        previousPrice:       null,
        nextLotPrice:        nxtP,
        nextLotQty:          Math.round(nxtQ),
        stockCorrected:      true,
        stockDate,
      };
      continue;
    }

    while (lotIdx < fuelLots.length && sold > 0) {
      if (sold >= remainingInLot) {
        sold -= remainingInLot;
        prevPrice = fuelLots[lotIdx].price;
        lotIdx++;
        remainingInLot = lotIdx < fuelLots.length ? fuelLots[lotIdx].qty : 0;
      } else {
        remainingInLot -= sold;
        sold = 0;
      }
    }

    const currentPrice = fuelLots[lotIdx]?.price || null;

    // 단가별 재고 분리: 현재 단가 잔량 vs 다음 단가 잔량
    let sameQty = remainingInLot;  // 현재 단가(currentPrice)와 같은 lot 합산
    let nextLotPrice = null;
    let nextLotQty = 0;            // 현재와 다른(새) 단가 lot 합산
    let nextLotsQty = 0;           // 전체 다음 lot 합산 (totalRemaining 계산용)
    for (let i = lotIdx + 1; i < fuelLots.length; i++) {
      const lp = fuelLots[i].price;
      const lq = fuelLots[i].qty;
      nextLotsQty += lq;
      if (lp === currentPrice) {
        sameQty += lq;             // 같은 단가 → 현재 단가 묶음에 합산
      } else {
        if (nextLotPrice === null) nextLotPrice = lp;
        if (lp === nextLotPrice) nextLotQty += lq;  // 다음 단가 묶음
      }
    }

    tanks[fuel] = {
      capacity: CAPACITY[fuel],
      totalRemaining:    Math.round(remainingInLot + nextLotsQty),
      currentLotRemaining: Math.round(sameQty),     // 현재 단가 전체 잔량
      nextLotsQty:       Math.round(nextLotsQty),
      currentPrice,
      previousPrice: prevPrice,
      nextLotPrice,   // 다음 단가 (현재와 다를 경우)
      nextLotQty:    Math.round(nextLotQty),  // 다음 단가의 수량만
    };
  }

  return tanks;
}

app.get('/api/daily/tank-status', (req, res) => {
  const targetDate = req.query.date || new Date().toISOString().slice(0, 10);
  const tanks = computeTankStatus(targetDate);
  res.json({ ok: true, date: targetDate, tanks });
});

// ── 자산현황 (통장금액/재고금액/채권금액/대출 종합) ──────────────
// data/daily/*.json 파일명에서 데이터가 존재하는 월(YYYY-MM) 목록을 오름차순으로 추출
function assetMonthList() {
  if (!fs.existsSync(DAILY_DIR)) return [];
  const months = new Set();
  fs.readdirSync(DAILY_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .forEach(f => months.add(f.slice(0, 7)));
  const thisMonth = new Date().toISOString().slice(0, 7);
  months.add(thisMonth);
  return [...months].sort();
}

// targetDate(그 달 1일) 기준 유종별 재고를 매입단가로 환산한 총액
function computeInventoryValue(targetDate) {
  const tanks = computeTankStatus(targetDate);
  return Object.values(tanks).reduce((sum, t) => sum + (t.totalRemaining || 0) * (t.currentPrice || 0), 0);
}

function monthEndDate(ym) {
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return `${ym}-${String(lastDay).padStart(2, '0')}`;
}

// ym월 말일 시점 미수(채권) 잔액 합계 — 그 달까지 발생한 거래대금과 그 달까지 들어온
// 입금만으로 계산(그 이후 월의 거래대금/입금은 제외)해서 월별로 실제 다른 값이 나오게 함.
// 업체별 remaining은 0 미만(초과입금)을 0으로 클램프해서 합산 — 초과입금 업체가 전체
// 채권총액을 깎아먹지 않도록(미수확인 탭의 "상계 금지" 원칙과 동일).
function computeReceivableTotal(arMatrix, allDeposits, ym) {
  const { allocateArDeposits } = require('./lib/arLedger');
  const cutoff = monthEndDate(ym);
  const matrixAsOf = {
    months: arMatrix.months.filter(m => m <= ym),
    byVendor: new Map([...arMatrix.byVendor].map(([name, arr]) => [name, arr.filter(x => x.month <= ym)])),
  };
  const depositsAsOf = allDeposits.filter(d => d.date <= cutoff);
  const alloc = allocateArDeposits(matrixAsOf, depositsAsOf, loadArManualPaidSet(), loadArDiscountVendors());
  return Object.values(alloc).reduce((sum, a) => sum + Math.max(0, a.remaining), 0);
}

// 해당 월(ym)에 입력된 통장 잔액 중 최신 항목, 없으면 그 이전 달 중 가장 최근 항목을 이월
function findBankBalanceForMonth(balances, ym) {
  const inMonth = balances.filter(b => b.date.slice(0, 7) === ym).sort((a, b) => b.date.localeCompare(a.date));
  if (inMonth.length) return { amount: inMonth[0].amount, date: inMonth[0].date, carried: false };
  const before = balances.filter(b => b.date.slice(0, 7) < ym).sort((a, b) => b.date.localeCompare(a.date));
  if (before.length) return { amount: before[0].amount, date: before[0].date, carried: true };
  return { amount: null, date: null, carried: false };
}

app.get('/api/asset-overview', (req, res) => {
  try {
    const { buildArMatrix } = require('./lib/arLedger');
    const months   = assetMonthList();
    const balances = readJSON(ASSET_BANK_FILE, []);
    const loans    = readJSON(ASSET_LOANS_FILE, []);
    const loanTotal = loans.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    const arMatrix   = buildArMatrix(DATA_DIR);
    const allDeposits = loadArDepositsWithCards();

    const rows = months.map(month => {
      const bank = findBankBalanceForMonth(balances, month);
      const inventoryValue = computeInventoryValue(`${month}-01`);
      const receivableValue = computeReceivableTotal(arMatrix, allDeposits, month);
      const bankAmount = bank.amount || 0;
      const netWorth = bankAmount + inventoryValue + receivableValue - loanTotal;
      return {
        month,
        bankAmount, bankDate: bank.date, bankCarried: bank.carried,
        inventoryValue, receivableValue, loanTotal, netWorth,
      };
    });

    res.json({ ok: true, months, rows, loans, loanTotal, bankBalances: balances });
  } catch (e) {
    console.error('[asset-overview]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/asset/bank-balance', (req, res) => {
  try {
    const { date, amount, memo } = req.body;
    if (!date) return res.status(400).json({ ok: false, error: '기준일을 입력하세요.' });
    if (!amount && amount !== 0) return res.status(400).json({ ok: false, error: '금액을 입력하세요.' });
    const list = readJSON(ASSET_BANK_FILE, []);
    list.push({ id: `bank_${Date.now()}`, date, amount: Number(amount) || 0, memo: memo || '' });
    list.sort((a, b) => a.date.localeCompare(b.date));
    writeJSON(ASSET_BANK_FILE, list);
    res.json({ ok: true, bankBalances: list });
  } catch (e) {
    console.error('[asset/bank-balance:post]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/asset/bank-balance/:id', (req, res) => {
  try {
    const list = readJSON(ASSET_BANK_FILE, []).filter(x => x.id !== req.params.id);
    writeJSON(ASSET_BANK_FILE, list);
    res.json({ ok: true, bankBalances: list });
  } catch (e) {
    console.error('[asset/bank-balance:delete]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 대출 추가/수정 — id 있으면 수정, 없으면 추가
app.post('/api/asset/loans', (req, res) => {
  try {
    const { id, name, amount, interestRate, memo } = req.body;
    if (!name) return res.status(400).json({ ok: false, error: '대출명을 입력하세요.' });
    if (!amount && amount !== 0) return res.status(400).json({ ok: false, error: '금액을 입력하세요.' });
    const list = readJSON(ASSET_LOANS_FILE, []);
    const rec = {
      id: id || `loan_${Date.now()}`,
      name, amount: Number(amount) || 0,
      interestRate: Number(interestRate) || 0,
      memo: memo || '',
    };
    const idx = list.findIndex(x => x.id === rec.id);
    if (idx >= 0) list[idx] = rec; else list.push(rec);
    writeJSON(ASSET_LOANS_FILE, list);
    res.json({ ok: true, loans: list });
  } catch (e) {
    console.error('[asset/loans:post]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/asset/loans/:id', (req, res) => {
  try {
    const list = readJSON(ASSET_LOANS_FILE, []).filter(x => x.id !== req.params.id);
    writeJSON(ASSET_LOANS_FILE, list);
    res.json({ ok: true, loans: list });
  } catch (e) {
    console.error('[asset/loans:delete]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 입고 이력 (FIFO 재고 관리) ─────────────────────────────
// 조회
app.get('/api/daily/lots', (req, res) => {
  try { res.json({ ok: true, lots: readJSON(PURCHASE_LOTS_FILE, []) }); }
  catch (e) { res.json({ ok: false, error: e.message }); }
});
// 추가 { date, fuel, qty, price, stock? }
app.post('/api/daily/lots', (req, res) => {
  try {
    const { date, fuel, qty, price, stock } = req.body;
    if (!date || !fuel || !qty || !price) return res.json({ ok: false, error: '날짜/유종/수량/단가를 모두 입력하세요.' });
    const lots = readJSON(PURCHASE_LOTS_FILE, []);
    const entry = { date, fuel, qty: +qty, price: +price };
    if (stock !== undefined && stock !== '' && stock !== null) entry.stock = +stock;
    lots.push(entry);
    lots.sort((a, b) => a.date.localeCompare(b.date) || a.fuel.localeCompare(b.fuel));
    writeJSON(PURCHASE_LOTS_FILE, lots);
    try { recomputeFifoPrices(); } catch (e2) { console.error('[recomputeFifoPrices]', e2.message); }
    res.json({ ok: true, lots, prices: readJSON(PURCHASE_PRICES_FILE, []) });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});
// 삭제 { date, fuel, price } (같은 날짜+유종+단가 첫 번째 삭제)
app.delete('/api/daily/lots', (req, res) => {
  try {
    const { date, fuel, price } = req.body;
    const lots = readJSON(PURCHASE_LOTS_FILE, []);
    const idx = lots.findIndex(l => l.date === date && l.fuel === fuel && l.price === +price);
    if (idx >= 0) lots.splice(idx, 1);
    writeJSON(PURCHASE_LOTS_FILE, lots);
    try { recomputeFifoPrices(); } catch (e2) { console.error('[recomputeFifoPrices]', e2.message); }
    res.json({ ok: true, lots, prices: readJSON(PURCHASE_PRICES_FILE, []) });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── 주문목록(현대오일뱅크) 업로드 → 배차수량 자동 입고 반영 ─────
// 출하일자 기준 배차완료 항목만 반영. 이미 입고 이력이 있는 날짜+유종은 건드리지 않고
// (마감자료 임포트·수동 입력·정산단가 수정 등으로 이미 확정된 값을 보존),
// 아직 등록되지 않은 날짜+유종만 신규로 추가한다 — 재업로드해도 중복 없음.
// 정유사 주문목록 → purchase_lots.json 신규 입고만 추가 (같은 날짜·유종은 건너뜀)
// → { count, skipped, lots, prices?, message? }
function ingestOrders(file) {
  const { parseOrderLots } = require('./lib/orderListParser');
  const parsed = parseOrderLots(file.path);
  if (!parsed.length) throw new Error('배차 완료된 유류 항목을 찾을 수 없습니다.');

  const lots = readJSON(PURCHASE_LOTS_FILE, []);
  const existingKeys = new Set(
    lots.filter(l => l.type !== 'stock' && l.stock == null).map(l => `${l.date}|${l.fuel}`)
  );

  const newLots = parsed.filter(l => !existingKeys.has(`${l.date}|${l.fuel}`));
  const skipped = parsed.length - newLots.length;
  const dates = parsed.map(l => l.date).sort();
  const range = { from: dates[0], to: dates[dates.length - 1] };

  if (!newLots.length) {
    logUpload(file, 'orders', ['입고이력 신규 0건'], [], range);
    return { count: 0, skipped, lots, message: '이미 등록된 입고 내역뿐입니다 (신규 항목 없음).' };
  }

  const merged = lots.concat(newLots).sort((a, b) => a.date.localeCompare(b.date) || a.fuel.localeCompare(b.fuel));
  writeJSON(PURCHASE_LOTS_FILE, merged);
  try { recomputeFifoPrices(); } catch (e2) { console.error('[recomputeFifoPrices]', e2.message); }
  logUpload(file, 'orders', [`입고이력 신규 ${newLots.length}건`], [], range);
  return { count: newLots.length, skipped, lots: merged, prices: readJSON(PURCHASE_PRICES_FILE, []) };
}

app.post('/api/daily/lots/upload-orders', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    res.json({ ok: true, ...ingestOrders(req.file) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 마감자료 Excel 업로드 (FIFO 단가 + 입고 이력 임포트) ─────
app.post('/api/upload-management', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    const { parseSalesMgmt, extractLots, extractFifoDaily } = require('./lib/managementParser');

    // 1) 입고 이력(lots) 추출 → purchase_lots.json 저장
    const newLots = extractLots(req.file.path);
    writeJSON(PURCHASE_LOTS_FILE, newLots);

    // 2) 일별 FIFO 단가 추출 → fifo_daily_prices.json 저장 (영업이익 정확 계산의 기준)
    const fifoDaily = extractFifoDaily(req.file.path);
    writeJSON(FIFO_DAILY_FILE, fifoDaily);

    // 3) FIFO 재계산 → purchase_prices.json 갱신
    recomputeFifoPrices();

    // 3) lots가 없으면 단가 변경일만 직접 임포트 (fallback)
    const currentLots = readJSON(PURCHASE_LOTS_FILE, []);
    if (!currentLots.length) {
      const changes = parseSalesMgmt(req.file.path);
      const list = readJSON(PURCHASE_PRICES_FILE, []);
      for (const ch of changes) {
        const idx = list.findIndex(e => e.date === ch.date && e.fuel === ch.fuel);
        if (idx >= 0) list[idx].price = ch.price;
        else list.push({ date: ch.date, fuel: ch.fuel, price: ch.price });
      }
      list.sort((a, b) => a.date.localeCompare(b.date) || a.fuel.localeCompare(b.fuel));
      writeJSON(PURCHASE_PRICES_FILE, list);
    }

    const finalPrices = readJSON(PURCHASE_PRICES_FILE, []);
    res.json({ ok: true, lotCount: newLots.length, priceCount: finalPrices.length, lots: newLots, prices: finalPrices, fifoDaily });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 지출관리 ─────────────────────────────────────────────────
app.get('/api/expenses', (req, res) => {
  const list = readJSON(EXPENSES_FILE, []);
  const month = req.query.month;
  res.json({ ok: true, expenses: month ? list.filter(e => e.month === month) : list });
});

app.post('/api/upload-expenses', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    const { parseExpenses } = require('./lib/expenseParser');
    const list = parseExpenses(req.file.path);
    writeJSON(EXPENSES_FILE, list);
    res.json({ ok: true, count: list.length });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 수시입출예금 업로드 → 지출 자동 분류 ────────────────────────
// 통장 적요1/날짜/금액이 같으면 같은 원본 거래로 간주 (재업로드 시 수동매칭 보존용 키)
function arDepositKey(d) { return `${d.date}|${d.payer}|${d.amount}`; }

// 통장 입금(비카드) → 외상 업체 자동매칭 + 비고 분할힌트 해석 후 병합 저장
//   같은 달을 다시 업로드해도, 사람이 직접 확정해둔 것(거래처 수동매칭/수동분할/수동월배정)은
//   자연키(date|payer|amount)로 보존한다. note/자동계산 splits는 매번 다시 계산해도 되는
//   파생 데이터라 재계산(파싱 로직이 개선되면 자동으로 다시 반영됨).
function mergeArDeposits(rawDeposits) {
  const { buildArMatrix, buildVendorAliasIndex, matchPayerToVendor, resolveSplitFragment } = require('./lib/arLedger');
  const { extractSplitHint } = require('./lib/arNoteParser');
  const affectedMonths = [...new Set(rawDeposits.map(d => d.month))];

  const all = readJSON(AR_DEPOSITS_FILE, []);
  const preserveMap = new Map();
  all.forEach(d => {
    const hasManualDecision = d.manual || (d.splits || []).some(s => s.manual) || d.monthAssign || d.ignoredManual;
    if (hasManualDecision && affectedMonths.includes(d.month)) {
      preserveMap.set(arDepositKey(d), {
        matchedVendor: d.matchedVendor, score: d.score, suggestion: d.suggestion, manual: d.manual,
        splits: d.splits || [], monthAssign: d.monthAssign || null, ignoredManual: !!d.ignoredManual,
      });
    }
  });
  const kept = all.filter(d => !affectedMonths.includes(d.month));

  const arMatrix    = buildArMatrix(DATA_DIR);
  const vendorNames = [...arMatrix.byVendor.keys()];
  const customers   = readJSON(CUSTOMERS_FILE, []);
  const aliasMap    = readJSON(AR_ALIASES_FILE, {});
  const aliasIndex  = buildVendorAliasIndex(vendorNames, customers, aliasMap);

  let seq = 0;
  const fresh = rawDeposits.map(d => {
    const id = `${d.date}_${seq++}`;
    const preserved = preserveMap.get(arDepositKey(d));
    if (preserved) return { id, ...d, ...preserved };

    const { name, score, suggestion } = matchPayerToVendor(d.payer, aliasIndex);

    // 비고에 "금액+업체명조각+포함" 패턴이 있으면 다른 업체 몫으로 자동 분할
    let splits = [];
    if (name) {
      const hint = extractSplitHint(d.note);
      if (hint && hint.amount > 0 && hint.amount < d.amount) {
        const resolvedVendor = resolveSplitFragment(hint.fragment, aliasIndex);
        if (resolvedVendor && resolvedVendor !== name) {
          splits = [{ vendorName: resolvedVendor, amount: hint.amount, manual: false, sourceFragment: hint.fragment, monthAssign: null }];
        }
      }
    }

    return { id, ...d, matchedVendor: name, score, suggestion, manual: false, splits, monthAssign: null };
  });

  writeJSON(AR_DEPOSITS_FILE, kept.concat(fresh));
  return { affectedMonths, count: fresh.length };
}

// 카드사 입금(통장 적요 "삼성13929395" 등) → bank_deposits.json (일마감 카드 입금 대사)
// 날짜별 카드사별 병합, 재업로드 시 최신값으로 덮어씀 → { dateCount, range }
function ingestBankCardDeposits(filePath) {
  const newDeposits = parseBankDeposits(filePath);
  const existing    = readJSON(BANK_DEPOSITS_FILE, {});
  for (const [date, cards] of Object.entries(newDeposits)) {
    if (!existing[date]) existing[date] = {};
    for (const [card, amt] of Object.entries(cards)) existing[date][card] = amt;
  }
  writeJSON(BANK_DEPOSITS_FILE, existing);
  const dates = Object.keys(newDeposits).sort();
  return { dateCount: dates.length, range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null };
}

// 통장 수시입출 파일 1개 → 지출목록 + 외상 미수 입금 매칭 + 카드사 입금 대사 (한 번에)
// → { count, months, ar, cardDeposits, warnings }
function ingestBank(file) {
  const { parseBankExpenses, parseBankIncoming } = require('./lib/bankExpenseParser');
  // 기존 지출목록(이미 계정과목이 확정된 항목들)을 참조로 넘겨 자동 매칭
  const history = readJSON(EXPENSES_FILE, []);
  const newItems = parseBankExpenses(file.path, history);

  // 영향을 받는 월 목록
  const affectedMonths = [...new Set(newItems.map(e => e.month))];

  // expenses.json 에서 source==='bank' 이고 해당 월인 것 제거 후 새 항목 추가
  let list = history.filter(e => !(e.source === 'bank' && affectedMonths.includes(e.month)));
  list = list.concat(newItems);
  writeJSON(EXPENSES_FILE, list);

  const warnings = [];
  // 같은 파일의 "입금" 쪽 → 외상 미수금 회수 매칭 (월마감 → 미수확인에 반영)
  let arResult = { affectedMonths: [], count: 0 };
  try {
    const incoming = parseBankIncoming(file.path);
    if (incoming.length) arResult = mergeArDeposits(incoming);
  } catch (e) {
    console.error('[ingestBank] AR 입금 매칭 실패:', e.message);
    warnings.push(`미수 입금 매칭 실패: ${e.message}`);
  }

  // 같은 파일의 카드사 입금 → 일마감 카드 입금 대사
  let cardDeposits = { dateCount: 0, range: null };
  try { cardDeposits = ingestBankCardDeposits(file.path); }
  catch (e) { warnings.push(`카드사 입금 반영 실패: ${e.message}`); }

  const dates = newItems.map(e => e.date).filter(Boolean).sort();
  const range = dates.length ? { from: dates[0], to: dates[dates.length - 1] } : cardDeposits.range;
  logUpload(file, 'bank', [
    `지출목록 ${newItems.length}건 (${affectedMonths.join(', ')})`,
    `미수 입금 ${arResult.count}건`,
    `카드사 입금 ${cardDeposits.dateCount}일`,
  ], warnings, range);
  return { count: newItems.length, months: affectedMonths, ar: arResult, cardDeposits, warnings };
}

app.post('/api/upload-bank-expenses', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    res.json({ ok: true, ...ingestBank(req.file) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════
// 외상 미수금 입금 확인 (월마감 → 설정 탭 우측)
// ══════════════════════════════════════════════════════════════

// GET /api/ar/summary — 업체별 월별 거래대금·입금·배분 결과 + 미매칭/미확정 목록
app.get('/api/ar/summary', (req, res) => {
  try {
    const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
    const arMatrix  = buildArMatrix(DATA_DIR);
    const deposits  = loadArDepositsWithCards();   // 비고·사람 확정·학습 자동 매칭으로 업체·월이 정해진 입금
    const aliasMap  = readJSON(AR_ALIASES_FILE, {});
    const discounts = loadArDiscountVendors();
    const profiles  = loadArProfiles();
    const alloc     = allocateArDeposits(arMatrix, deposits, loadArManualPaidSet(), discounts);

    const vendors = [...arMatrix.byVendor.keys()].sort((a, b) => a.localeCompare(b, 'ko')).map(name => {
      const a = alloc[name];
      const profile = profiles[name] || null;
      const statusSum = annotateArStatus(a.months, profile, a.unresolved);
      return {
        name,
        payType: profile?.payType || null,   // bank 통장 / card 현장카드 / other 기타 / null 미정
        profileConfirmed: !!profile?.confirmed,
        cutoffDay: profile?.cutoffDay || null,   // 마감일 업체: 거래 기간 (cutoffDay+1)일~다음달 cutoffDay일
        payDay: profile?.payDay || null,         // 정해진 입금일 (다음달 N일)
        ...statusSum,                        // overdue(기한 지난 미수) · waiting(입금 대기) · cardWait · overdueMonths
        reviewCount: (a.unresolved || []).length,
        aliases: aliasMap[name] || [],   // 등록된 입금계좌명(통장 적요와 업체명이 다를 때)
        months: a.months,               // [{month,charge,paid,remaining,lagMonths}]
        allocations: a.allocations,      // [{depositId,date,amount,note,isSplit,appliedTo,source}]
        unresolved: a.unresolved,        // 이 업체 몫 중 대상월 미확정인 것들
        totalCharge: a.totalCharge,
        totalPaid:   a.totalPaid,
        totalDiscount: a.totalDiscount || 0,
        discountSetting: discounts[name] || null,   // 할인 입금 업체 설정 { maxDiff }
        splitNonFuel: !!profile?.splitNonFuel,   // 이 줄은 유류분만 (매달 카드결제), 유외상품은 아래 별도 줄
        nonFuelOf: profile?.nonFuelOf || null,   // "업체 · 유외상품"·"업체 · 배달" 줄 — 본 업체 줄 바로 아래
        deliveryOf: profile?.deliveryOf || null, splitDelivery: !!profile?.splitDelivery,
        subsidyOf: profile?.subsidyOf || null,   // "업체 · 주유분(유가보조)" 줄 — 유가보조 정산(transcomp)으로만 받음
        subsidySplit: !!arMatrix.byVendor.has(name + require('./lib/arLedger').SUBSIDY_SUFFIX),   // 이 줄은 유외상품 등 통장으로 받는 몫
        balanceMode: !!a.balanceMode,            // 잔액 관리: 결제는 이월 잔액 → 오래된 달 순, months에 inMonth·balance
        openingBalance: a.openingBalance || 0, openingLeft: a.openingLeft || 0,
        remaining:   a.remaining,
        surplus:     a.surplus,
        matched:     a.remaining <= 0,
        beforeTrackCount: a.beforeTrackCount || 0,
        beforeTrackAmount: a.beforeTrackAmount || 0,
      };
    });

    const unmatched = deposits
      .filter(d => !d.matchedVendor && !d.isCard && !d.isExtra && !d.ignored)
      .sort((a, b) => b.date.localeCompare(a.date));

    // 전체 업체 취합 미확정 배분 목록 (모달용)
    const unresolvedAllocations = [];
    vendors.forEach(v => {
      (v.unresolved || []).forEach(u => unresolvedAllocations.push({ ...u, vendorName: v.name }));
    });
    unresolvedAllocations.sort((a, b) => b.date.localeCompare(a.date));

    res.json({ ok: true, months: arMatrix.months, vendors, unmatched, unresolvedAllocations, extraDepositErrors: loadArExtraDeposits().errors });
  } catch (e) {
    console.error('[ar/summary]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 거래처 마진 분석 보조 데이터 (고객판매현황 → 마진 분석) ──────────
// 카드수수료율: 해당 월 일마감 카드내역의 수수료/매출.
//   나이스 "통합거래조회"처럼 수수료 컬럼이 없는 파일(totalFee=0)은 제외하고 계산,
//   해당 월에 수수료 데이터가 전혀 없으면 전체 기간 평균을 사용
function cardFeeRateStats(ym) {
  const month = { fee: 0, amount: 0 }, all = { fee: 0, amount: 0 };
  const add = (acc, src) => {
    if (!src || !(src.totalFee > 0) || !(src.totalAmount > 0)) return;
    acc.fee += src.totalFee; acc.amount += src.totalAmount;
  };
  for (const f of fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json'))) {
    const d = readJSON(path.join(DAILY_DIR, f), {});
    const srcs = d.cardSources ? Object.values(d.cardSources) : [d.card];
    srcs.forEach(s => { add(all, s); if (f.startsWith(ym)) add(month, s); });
  }
  if (month.amount > 0) return { rate: month.fee / month.amount, source: 'month' };
  if (all.amount > 0)   return { rate: all.fee / all.amount, source: 'all' };
  return { rate: 0, source: 'none' };
}

app.get('/api/customer-margin-meta', (req, res) => {
  try {
    const ym = String(req.query.month || '');
    if (!/^\d{4}-\d{2}$/.test(ym)) return res.json({ ok: false, error: 'month=YYYY-MM 필요' });
    const fee = cardFeeRateStats(ym);

    // 외상 결제지연: 업체별 평균/최대 지연개월 + 조회월 이전 청구분 중 미수 잔액
    const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
    const arMatrix = buildArMatrix(DATA_DIR);
    const alloc    = allocateArDeposits(arMatrix, loadArDepositsWithCards(), loadArManualPaidSet(), loadArDiscountVendors());
    const ar = {};
    for (const name of arMatrix.byVendor.keys()) {
      const months = alloc[name]?.months || [];
      const lags = months.map(m => m.lagMonths).filter(l => l != null);
      ar[name] = {
        avgLag:  lags.length ? Math.round(lags.reduce((a, b) => a + b, 0) / lags.length * 10) / 10 : null,
        maxLag:  lags.length ? Math.max(...lags) : null,
        overdue: Math.round(months.filter(m => m.month < ym && m.remaining > 0)
                                  .reduce((s, m) => s + m.remaining, 0)),
      };
    }
    res.json({ ok: true, month: ym, cardFeeRate: fee.rate, cardFeeRateSource: fee.source, ar });
  } catch (e) {
    console.error('[customer-margin-meta]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/ar/match — 미매칭 입금 건을 수동으로 업체에 지정 (vendorName=null이면 매칭 해제)
app.post('/api/ar/match', (req, res) => {
  try {
    const { depositId, vendorName } = req.body;
    if (!depositId) return res.status(400).json({ ok: false, error: 'depositId 필요' });

    const list = readJSON(AR_DEPOSITS_FILE, []);
    const dep  = list.find(d => d.id === depositId);
    if (!dep) return res.status(404).json({ ok: false, error: '해당 입금 건을 찾을 수 없습니다.' });

    dep.matchedVendor = vendorName || null;
    dep.manual = !!vendorName;
    dep.score  = vendorName ? 1 : 0;
    writeJSON(AR_DEPOSITS_FILE, list);

    // 사람이 직접 지정한 입금계좌명은 별칭으로 저장 → 다음 달부터 자동매칭됨
    if (vendorName && dep.payer) {
      const aliasMap = readJSON(AR_ALIASES_FILE, {});
      const list2 = aliasMap[vendorName] || [];
      if (!list2.includes(dep.payer)) {
        aliasMap[vendorName] = [...list2, dep.payer];
        writeJSON(AR_ALIASES_FILE, aliasMap);
      }
    }

    res.json({ ok: true });
  } catch (e) {
    console.error('[ar/match]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 매칭 로직 개선(별칭 추가, stripCorpMarkers 규칙 추가 등) 후 파일을 다시 올리지 않아도
// 기존에 미매칭이었던 건들을 즉시 재평가 — 사람이 직접 지정(manual)한 건은 건드리지 않음
app.post('/api/ar/rematch', (req, res) => {
  try {
    const { buildArMatrix, buildVendorAliasIndex, matchPayerToVendor, resolveSplitFragment } = require('./lib/arLedger');
    const { extractSplitHint } = require('./lib/arNoteParser');
    const list = readJSON(AR_DEPOSITS_FILE, []);
    const arMatrix = buildArMatrix(DATA_DIR);
    const vendorNames = [...arMatrix.byVendor.keys()];
    const customers = readJSON(CUSTOMERS_FILE, []);
    const aliasMap = readJSON(AR_ALIASES_FILE, {});
    const aliasIndex = buildVendorAliasIndex(vendorNames, customers, aliasMap);

    let rematched = 0;
    list.forEach(d => {
      if (d.manual || d.matchedVendor) return;   // 수동확정 또는 이미 매칭된 건은 건드리지 않음
      const { name, score, suggestion } = matchPayerToVendor(d.payer, aliasIndex);
      if (!name) { d.score = score; d.suggestion = suggestion; return; }
      d.matchedVendor = name; d.score = score; d.suggestion = null;
      if (!d.splits || !d.splits.length) {
        const hint = extractSplitHint(d.note);
        if (hint && hint.amount > 0 && hint.amount < d.amount) {
          const resolvedVendor = resolveSplitFragment(hint.fragment, aliasIndex);
          if (resolvedVendor && resolvedVendor !== name) {
            d.splits = [{ vendorName: resolvedVendor, amount: hint.amount, manual: false, sourceFragment: hint.fragment, monthAssign: null }];
          }
        }
      }
      rematched++;
    });
    writeJSON(AR_DEPOSITS_FILE, list);
    res.json({ ok: true, rematched });
  } catch (e) {
    console.error('[ar/rematch]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// (폐지 2026-11-04) 근거 없는 "완납 처리/받음 체크" — 통장·카드 자료 또는 data/ar_extra_deposits.json 기록으로만 미수를 지움
app.post('/api/ar/mark-paid', (req, res) => {
  return res.status(410).json({ ok: false, error: '수동 받음 체크는 없어졌습니다. 통장·카드 자료로 확인하거나, 개인통장 입금은 data/ar_extra_deposits.json에 적어 주세요.' });
  try {
    const { vendorName, month, note } = req.body;
    if (!vendorName || !month) return res.status(400).json({ ok: false, error: 'vendorName/month 필요' });
    const list = readJSON(AR_MANUAL_PAID_FILE, []);
    const idx = list.findIndex(x => x.vendorName === vendorName && x.month === month);
    const rec = { vendorName, month, note: note || '카드결제', markedAt: new Date().toISOString() };
    if (idx >= 0) list[idx] = rec; else list.push(rec);
    writeJSON(AR_MANUAL_PAID_FILE, list);
    res.json({ ok: true });
  } catch (e) {
    console.error('[ar/mark-paid:post]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/ar/mark-paid', (req, res) => {
  return res.status(410).json({ ok: false, error: '수동 받음 체크는 없어졌습니다.' });
  try {
    const { vendorName, month } = req.body;
    const list = readJSON(AR_MANUAL_PAID_FILE, []).filter(x => !(x.vendorName === vendorName && x.month === month));
    writeJSON(AR_MANUAL_PAID_FILE, list);
    res.json({ ok: true });
  } catch (e) {
    console.error('[ar/mark-paid:delete]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 현장 카드결제 매칭 ────────────────────────────────────────
// 일마감 카드 대사의 "카드에만 있는 거래"(BOS에 없음) 중 큰 금액은 대부분 외상대금을
// 현장에서 카드로 결제한 것 → 후보로 모아 사람이 업체·월에 매칭하면 그 달 입금으로 반영
const AR_CARD_MIN_AMOUNT = 300000;

function prevMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

app.get('/api/ar/card-candidates', (req, res) => {
  try {
    const minAmount = Number(req.query.min) || AR_CARD_MIN_AMOUNT;
    const { buildArMatrix } = require('./lib/arLedger');
    const arMatrix   = buildArMatrix(DATA_DIR);
    const matched    = readJSON(AR_CARD_PAYMENTS_FILE, []);
    const matchedIds = new Set(matched.map(c => c.cardId || c.id));

    // 추천 근거 1: 외상 업체 월 매출과 금액 정확히 일치 (결제일 이전 달만)
    const charges = [];
    for (const [name, arr] of arMatrix.byVendor) arr.forEach(m => charges.push({ name, month: m.month, charge: m.charge }));
    // 추천 근거 2: 같은 카드번호로 예전에 매칭한 업체
    const byCardNo = {};
    matched.forEach(c => { if (c.cardNo) byCardNo[c.cardNo] = c.vendorName; });

    const candidates = [];
    for (const f of fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).sort()) {
      const d = readJSON(path.join(DAILY_DIR, f), {});
      runMatching(d);  // 승인번호 오타 재확인 등 최신 대사 기준으로 후보 산출
      for (const e of d.matching?.errors || []) {
        if (e.type !== 'easy_only' || !(e.easyAmount >= minAmount)) continue;
        const date = f.slice(0, 10);
        const id = `${date}|${e.approvalNo}`;
        if (matchedIds.has(id)) continue;
        const exact = charges.filter(c => c.charge === e.easyAmount && c.month < date.slice(0, 7));
        let suggestion = null;
        if (exact.length === 1) {
          suggestion = { vendorName: exact[0].name, month: exact[0].month, reason: '금액 일치' };
        } else if (e.cardNo && byCardNo[e.cardNo]) {
          suggestion = { vendorName: byCardNo[e.cardNo], month: prevMonth(date.slice(0, 7)), reason: '같은 카드' };
        }
        candidates.push({
          id, date, approvalNo: e.approvalNo, cardCompany: e.cardCompany, cardNo: e.cardNo,
          amount: e.easyAmount, transTime: e.transTime || '', source: e.source || '', suggestion,
        });
      }
    }
    candidates.sort((a, b) => b.date.localeCompare(a.date));
    matched.sort((a, b) => b.date.localeCompare(a.date));
    res.json({ ok: true, minAmount, candidates, matched });
  } catch (e) {
    console.error('[ar/card-candidates]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 미입금 월 ↔ 카드결제 금액 일치 자동 판단 ──────────────────
// 미수 금액과 같은 카드결제(BOS에 없고 이지샵·나이스에만 있는 건)가 있으면 현장 카드결제로 판단.
// 같은 날 같은 카드로 나눠 긁은 결제(최대 3건)는 합쳐서 비교. 카드 금액은 원단위 절사되는 경우가
// 있어 AR_CARD_ROUND_TOL 이내 차이는 일치로 본다.
const AR_CARD_ROUND_TOL      = 100;
// "후보"(사람이 보고 판단) 허용 차이 — 일반 업체는 1%·5천원 이내, 마감일 업체는 기간 경계 거래가
// 앞뒤로 넘어가는 경우가 있어 15% 이내
const AR_CARD_NEAR_TOL        = { rate: 0.01, max: 5000 };
const AR_CARD_NEAR_TOL_CUTOFF = { rate: 0.15, max: 300000 };
const AR_CARD_WINDOW_DAYS        = 70;  // 일반 업체: 그 달 1일부터 탐색 일수
const AR_CARD_WINDOW_DAYS_CUTOFF = 15;  // 마감일 업체: 기간 마감일(25일)부터 탐색 일수
// 26일~다음달 25일 기준으로 결제하는 업체 (기간 M = 전월 26일 ~ M월 25일). 같은 그룹은 한 번에 합쳐 결제하기도 함
const AR_CUTOFF_VENDORS = { '다올이앤씨': 25, '다올이앤씨(주)보수보강': 25 };
const AR_PAY_GROUPS     = [['다올이앤씨', '다올이앤씨(주)보수보강']];
// 마감일 업체 = 위 상수 + 업체별 점검에서 마감일(cutoffDay)을 정한 업체.
// 프로필에 cutoffDay가 있으면 미수 표도 기간 단위(키 = 기간이 끝나는 달)라 카드 대조도 기간 키로 배분
function arCutoffVendors() {
  const out = { ...AR_CUTOFF_VENDORS };
  for (const [n, p] of Object.entries(loadArProfiles())) if (p?.cutoffDay > 0) out[n] = p.cutoffDay;
  return out;
}
function arPeriodVendors() {
  return new Set(Object.entries(loadArProfiles()).filter(([, p]) => p?.cutoffDay > 0).map(([n]) => n));
}
// 유외상품 따로 관리 업체(프로필 splitNonFuel)의 "업체 · 유외상품" 줄: 몇 달(약 6개월)치를 모아 결제 → 카드는 연속 달 누적과 비교
const AR_NONFUEL_MAX_MONTHS = 7;
// 매달 고정 금액을 다음 달 초에 카드로 결제하는 업체 — 매출과 결제액의 차액은 주유소가 자체 입금처리
// (카드 결제액 = amount 이면 전월 매출 완료로 보고, 차액은 초과입금으로 잡지 않음)
const AR_FIXED_CARD_VENDORS = { '대소방범대': { amount: 330000 } };

// 카드번호 비교용 (이지샵 9445-2078-****-151*, 나이스 9445-20**-****-1516 처럼 가리는 자리가 달라 앞4+12~14번째 숫자로 비교)
function cardKey(no) {
  const d = String(no || '').replace(/-/g, '');
  return d.length >= 15 ? d.slice(0, 4) + d.slice(12, 15) : d;
}

function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`;
}

// 마감일 업체의 기간별 외상 매출 { 'YYYY-MM': { amount, from, to, assign:[{month,amount}] } }
function buildCutoffPeriods(name, cutDay, byPeriod = false) {
  const periods = {};
  for (const f of fs.readdirSync(DATA_DIR).filter(f => /^vendors_\d{4}_\d{2}\.json$/.test(f))) {
    const v = readJSON(path.join(DATA_DIR, f), []).find(x => x.name === name && x.hasCredit);
    for (const t of v?.txs || []) {
      const [y, m, d] = t.date.split('/').map(Number);
      const cal = `${y}-${String(m).padStart(2, '0')}`;
      const key = d > cutDay ? addMonths(cal, 1) : cal;
      const p = periods[key] || (periods[key] = {
        amount: 0, from: `${addMonths(key, -1)}-${cutDay + 1}`, to: `${key}-${String(cutDay).padStart(2, '0')}`, parts: {},
      });
      p.amount += t.amount;
      p.parts[cal] = (p.parts[cal] || 0) + t.amount;
    }
  }
  for (const p of Object.values(periods)) {
    p.assign = byPeriod ? [{ month: Object.keys(periods).find(k => periods[k] === p), amount: p.amount }]
                        : Object.entries(p.parts).sort().map(([month, amount]) => ({ month, amount }));
    delete p.parts;
  }
  return periods;
}

// 카드에만 있는 결제(이미 업체에 매칭한 건 제외)
function listUnmatchedCardPayments() {
  const used = new Set(readJSON(AR_CARD_PAYMENTS_FILE, []).map(c => c.cardId || c.id));
  // 버스 유가보조 정산 결제(한누리투어 국민 9436 등)는 정산 파일로 미수 처리 → 외상 카드결제 후보에서 뺌
  const settled = new Set(readJSON(SUBSIDY_SETTLE_FILE, []).map(r => `${r.payDate}|${r.amount}`));
  const cards = [];
  for (const f of fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).sort()) {
    const d = readJSON(path.join(DAILY_DIR, f), {});
    runMatching(d);
    const date = f.slice(0, 10);
    for (const e of d.matching?.errors || []) {
      if (e.type !== 'easy_only' || !(e.easyAmount > 0)) continue;
      const id = `${date}|${e.approvalNo}`;
      if (used.has(id) || settled.has(`${date}|${e.easyAmount}`)) continue;
      cards.push({ id, date, approvalNo: e.approvalNo, cardCompany: e.cardCompany, cardNo: e.cardNo,
                   amount: e.easyAmount, transTime: e.transTime || '', source: e.source || '' });
    }
  }
  return cards;
}

// 같은 날·같은 카드 결제 묶음에서 1~3건 조합 (묶음 전체도 포함)
function cardCombos(cards) {
  const batches = {};
  cards.forEach(c => (batches[`${c.date}|${c.cardNo}`] = batches[`${c.date}|${c.cardNo}`] || []).push(c));
  const combos = [];
  for (const b of Object.values(batches)) {
    const n = b.length;
    b.forEach((c, i) => {
      combos.push([c]);
      if (n > 8) return;
      for (let j = i + 1; j < n; j++) {
        combos.push([c, b[j]]);
        for (let k = j + 1; k < n; k++) combos.push([c, b[j], b[k]]);
      }
    });
    if (n > 3 && n <= 8) combos.push(b);
  }
  return combos.map(cs => ({ cards: cs, date: cs[0].date, amount: cs.reduce((s, c) => s + c.amount, 0) }));
}

function daysBetween(a, b) { return Math.round((new Date(b) - new Date(a)) / 86400000); }

// 미수 대상 목록: 일반 업체 = 달력 월 남은 금액, 마감일 업체 = 26~25 기간 합계(+그룹 합산)
// "업체 · 유외상품" 줄: 연속된 미수 달(2~AR_NONFUEL_MAX_MONTHS개월)의 남은 금액 합계와 카드 비교
function buildNonFuelTargets(name, a) {
  const out = [];
  const nf = (a.months || []).filter(m => m.remaining > 0).map(m => ({ month: m.month, amount: m.remaining }));
  for (let i = 0; i < nf.length; i++) {
    for (let j = i; j < nf.length && j - i < AR_NONFUEL_MAX_MONTHS; j++) {
      const win = nf.slice(i, j + 1);
      const ml = win.length > 1 ? `${Number(win[0].month.slice(5, 7))}~${Number(win[win.length - 1].month.slice(5, 7))}월` : `${Number(win[0].month.slice(5, 7))}월`;
      out.push({ key: `${name}|${win[0].month}~${win[win.length - 1].month}`, kind: 'nonfuel',
                 label: `${ml} 유외상품${win.length > 1 ? ' 누적' : ''}`, from: `${win[win.length - 1].month}-01`,
                 amount: win.reduce((s, x) => s + x.amount, 0),
                 parts: [{ vendorName: name, assign: win.map(x => ({ month: x.month, amount: x.amount })) }] });
    }
  }
  return out;
}

// 그 달 그 업체 외상 유류(휘발유·경유·등유) 주유량 — 유류 L당 할인 업체(프로필 fuelDiscountPerL, 예: 상공회의소 30원) 카드 대조용
function arMonthFuelLiters(name, ym) {
  const v = readJSON(path.join(DATA_DIR, `vendors_${ym.replace('-', '_')}.json`), [])
    .find(x => String(x.name || '').trim() === name && x.hasCredit);
  return (v?.txs || []).reduce((s, t) => s + (['휘발유', '경유', '등유'].includes(t.product) ? Number(t.qty) || 0 : 0), 0);
}

function buildArCardTargets(alloc) {
  const { NONFUEL_SUFFIX } = require('./lib/arLedger');
  const targets = [];
  const cutoffs = arCutoffVendors(), periodVendors = arPeriodVendors();
  const profiles = loadArProfiles();
  const remainOf = (name, month) => (alloc[name]?.months || []).find(m => m.month === month)?.remaining || 0;
  for (const [name, a] of Object.entries(alloc)) {
    if (cutoffs[name] || a.balanceMode) continue;   // 잔액 관리 업체는 달별 금액과 맞춰 볼 수 없음
    if (profiles[name]?.subsidyOf || isArSubsidyVendor(name)) continue;   // 유가보조 업체: 주유분 = 정산 파일, 유외상품 = 통장 (현장 카드 아님)
    if (AR_FIXED_CARD_VENDORS[name]) {
      const fixed = AR_FIXED_CARD_VENDORS[name].amount;
      for (const m of a.months || []) {
        if (!(m.remaining > 0) || m.remaining > fixed) continue;
        targets.push({ key: `${name}|${m.month}|fixed`, kind: 'fixed', fixedAmount: fixed,
                       label: `${Number(m.month.slice(5, 7))}월분 — 매달 ${fixed.toLocaleString()}원 고정 결제 (차액 ${(fixed - m.remaining).toLocaleString()}원 자체 입금처리)`,
                       from: `${addMonths(m.month, 1)}-01`, amount: fixed,
                       parts: [{ vendorName: name, assign: [{ month: m.month, amount: m.remaining }] }] });
      }
      continue;
    }
    if (name.endsWith(NONFUEL_SUFFIX)) {
      targets.push(...buildNonFuelTargets(name, a));
      continue;
    }
    const perL = Number(profiles[name]?.fuelDiscountPerL) || 0;
    for (const m of a.months || []) {
      if (!(m.remaining > 0)) continue;
      // 유류 L당 할인 업체: 아직 하나도 안 받은 달은 "매출 − 유류 L × 할인단가"를 카드 금액과 비교
      if (perL > 0 && m.remaining === m.charge) {
        const liters = arMonthFuelLiters(name, m.month);
        const discount = Math.round(liters * perL);
        if (discount > 0 && discount < m.remaining) {
          targets.push({ key: `${name}|${m.month}`, kind: 'fuelDiscount',
                         fuelDiscount: { perL, liters: Math.round(liters * 100) / 100, amount: discount },
                         label: `${Number(m.month.slice(5, 7))}월 미수 (유류 ${(Math.round(liters * 100) / 100).toLocaleString()}L × ${perL}원 할인 ${discount.toLocaleString()}원)`,
                         from: `${m.month}-01`, amount: m.remaining - discount,
                         parts: [{ vendorName: name, assign: [{ month: m.month, amount: m.remaining }] }] });
          continue;
        }
      }
      targets.push({ key: `${name}|${m.month}`, label: `${Number(m.month.slice(5, 7))}월 미수`, from: `${m.month}-01`,
                     amount: m.remaining, parts: [{ vendorName: name, assign: [{ month: m.month, amount: m.remaining }] }] });
    }
  }
  // 이미 카드결제로 확인한 마감일 업체 기간 (업체|기간월)
  const covered = new Set(readJSON(AR_CARD_PAYMENTS_FILE, []).flatMap(c => c.coverKeys || []));
  const cutoffPeriods = {};
  for (const [name, cut] of Object.entries(cutoffs)) {
    if (!alloc[name]) continue;
    cutoffPeriods[name] = buildCutoffPeriods(name, cut, periodVendors.has(name));
    for (const [pm, p] of Object.entries(cutoffPeriods[name])) {
      // 기간에 걸친 달력 월이 아직 미수이고, 그 기간을 카드로 확인한 적 없을 때만 대상
      if (covered.has(`${name}|${pm}`)) continue;
      if (!p.assign.some(x => remainOf(name, x.month) > 0)) continue;
      targets.push({ key: `${name}|${pm}`, period: pm, label: `${p.from.slice(5).replace('-', '/')}~${p.to.slice(5).replace('-', '/')} 기간`,
                     from: p.to, amount: p.amount, parts: [{ vendorName: name, assign: p.assign }] });
    }
  }
  for (const group of AR_PAY_GROUPS) {
    const months = new Set(group.flatMap(n => Object.keys(cutoffPeriods[n] || {})));
    for (const pm of months) {
      const members = group.filter(n => cutoffPeriods[n]?.[pm]);
      if (members.length < 2 || members.some(n => covered.has(`${n}|${pm}`))) continue;
      const parts = members.map(n => ({ vendorName: n, assign: cutoffPeriods[n][pm].assign }));
      if (!parts.some(pt => pt.assign.some(x => remainOf(pt.vendorName, x.month) > 0))) continue;
      const p0 = cutoffPeriods[members[0]][pm];
      targets.push({ key: `${group.join('+')}|${pm}`, period: pm, group: members,
                     label: `${p0.from.slice(5).replace('-', '/')}~${p0.to.slice(5).replace('-', '/')} 기간 (${members.length}개 업체 합산)`,
                     from: p0.to, amount: members.reduce((s, n) => s + cutoffPeriods[n][pm].amount, 0), parts });
    }
  }
  return targets;
}

function computeArCardMatches() {
  const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
  const arMatrix = buildArMatrix(DATA_DIR);
  const alloc    = allocateArDeposits(arMatrix, loadArDepositsWithCards(), loadArManualPaidSet(), loadArDiscountVendors());
  const combos   = cardCombos(listUnmatchedCardPayments());
  const targets  = buildArCardTargets(alloc);

  for (const t of targets) {
    const days = t.period ? AR_CARD_WINDOW_DAYS_CUTOFF : t.kind === 'fixed' ? 30 : AR_CARD_WINDOW_DAYS;
    const tol  = t.period ? AR_CARD_NEAR_TOL_CUTOFF : AR_CARD_NEAR_TOL;
    const inWindow = combos.filter(c => c.date >= t.from && daysBetween(t.from, c.date) <= days);
    const exact = inWindow.filter(c => Math.abs(c.amount - t.amount) <= AR_CARD_ROUND_TOL);
    if (exact.length) {
      t.options = exact.map(c => ({ ...c, diff: c.amount - t.amount }));
      t.status  = 'match';
    } else {
      // 가까운 금액의 묶음(차이 큰 순 제외) — 사람이 보고 판단
      t.options = inWindow
        .filter(c => Math.abs(c.amount - t.amount) <= Math.min(tol.max, t.amount * tol.rate))
        .map(c => ({ ...c, diff: c.amount - t.amount }))
        .sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff)).slice(0, 3);
      t.status  = t.options.length ? 'candidate' : 'none';
    }
  }
  // 유외 누적 대상: 그 업체(유류분 줄 포함)가 쓰던 카드일 때만 "일치", 아니면 "후보"
  const { NONFUEL_SUFFIX } = require('./lib/arLedger');
  const baseOf = n => n.endsWith(NONFUEL_SUFFIX) ? n.slice(0, -NONFUEL_SUFFIX.length) : n;
  const knownCards = {};
  const addKnown = (n, no) => (knownCards[baseOf(n)] = knownCards[baseOf(n)] || new Set()).add(cardKey(no));
  readJSON(AR_CARD_PAYMENTS_FILE, []).forEach(c => { if (c.cardNo) addKnown(c.vendorName, c.cardNo); });
  targets.filter(t => !t.kind && !t.group && t.status === 'match').forEach(t =>
    t.options.forEach(o => o.cards.forEach(c => addKnown(t.parts[0].vendorName, c.cardNo))));
  for (const t of targets.filter(x => x.kind === 'nonfuel' && x.status !== 'none')) {
    const known = knownCards[baseOf(t.parts[0].vendorName)] || new Set();
    const exact = t.options.filter(o => Math.abs(o.diff) <= AR_CARD_ROUND_TOL);
    const sameCard = exact.filter(o => o.cards.every(c => known.has(cardKey(c.cardNo))));
    if (sameCard.length) { t.options = sameCard; t.status = 'match'; }
    else if (exact.length) { t.options = exact; t.status = 'candidate'; }
    else t.status = 'none';   // 유외 누적은 금액이 정확히 같을 때만 보여줌
  }
  // 그룹 합산 대상은 업체별 단독 일치가 하나도 없을 때만 사용 (단독 일치가 우선)
  for (const t of targets.filter(x => x.group)) {
    const singleExact = t.group.some(n => targets.some(x => x.key === `${n}|${t.period}` && x.status === 'match'));
    if (singleExact) t.status = 'none';
  }
  // 같은 카드가 여러 대상에 일치하면 "후보"로 낮춤 (사람이 고르도록)
  const useCount = {};
  targets.filter(t => t.status === 'match').forEach(t =>
    new Set(t.options.flatMap(o => o.cards.map(c => c.id))).forEach(id => { useCount[id] = (useCount[id] || 0) + 1; }));
  for (const t of targets) {
    if (t.status !== 'match') continue;
    const uniq = t.options.filter(o => o.cards.every(c => useCount[c.id] === 1));
    if (t.options.length > 1 || !uniq.length) t.status = 'candidate';
  }
  // 다른 대상에 확실히 일치한 카드는 후보에서 제외 (예: 이형찬 결제가 다른 업체 유외 누적 후보로 뜨는 것 방지)
  const sureIds = new Set(targets.filter(t => t.status === 'match')
    .flatMap(t => t.options.length === 1 ? t.options[0].cards.map(c => c.id) : []));
  for (const t of targets.filter(x => x.status === 'candidate')) {
    t.options = t.options.filter(o => !o.cards.some(c => sureIds.has(c.id)));
    if (!t.options.length) t.status = 'none';
  }
  return targets.filter(t => t.status !== 'none');
}

app.get('/api/ar/card-auto-match', (req, res) => {
  try {
    const targets = computeArCardMatches();
    // 화면 셀(업체|달력월)에서 바로 찾을 수 있게 색인
    const byCell = {};
    for (const t of targets) {
      for (const pt of t.parts) {
        for (const a of pt.assign) {
          const k = `${pt.vendorName}|${a.month}`;
          (byCell[k] = byCell[k] || []).push(t.key);
        }
      }
    }
    res.json({ ok: true, targets, byCell });
  } catch (e) {
    console.error('[ar/card-auto-match]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 카드결제로 확인 처리 — 서버에서 다시 계산해 선택한 조합을 업체·월별로 나눠 저장
// ── 현장 카드결제 → 외상 결제 자동 반영 ─────────────────────────
// 일마감 카드대사의 "카드에만 있는 거래" 중 확실한 것만 자동으로 외상 결제로 잡음. 나머지는 지금처럼 확인 필요.
//   exact       미수 달(또는 연속 달·기간·합산) 금액과 원단위까지 일치하고 후보가 하나뿐
//               (만원 단위로 딱 떨어지는 금액·고정 결제·두 업체 합산은 그 업체가 전에 쓴 카드일 때만)
//   cutoff-card 마감일 업체(26~25) 기간 금액과 ±15% 이내 + 전에 쓴 카드 (BOS 유외상품 미입력·단가 차이로 조금 다를 수 있음)
//   balance-card 잔액 관리 업체(수시 결제)가 전에 쓴 카드로 10만원 이상 결제
const AR_AUTO_CUTOFF_RATE = 0.15;
const AR_AUTO_BALANCE_MIN = 100000;

// 업체(유외상품 줄은 본 업체로)별 전에 쓴 카드 { 업체명: Set(cardKey) }
function arKnownCardKeys() {
  const { NONFUEL_SUFFIX } = require('./lib/arLedger');
  const known = {};
  for (const c of readJSON(AR_CARD_PAYMENTS_FILE, [])) {
    if (!c.cardNo || c.rounding) continue;
    const v = c.vendorName.endsWith(NONFUEL_SUFFIX) ? c.vendorName.slice(0, -NONFUEL_SUFFIX.length) : c.vendorName;
    (known[v] = known[v] || new Set()).add(cardKey(c.cardNo));
  }
  return known;
}

// 현장카드 업체의 "BOS 입금등록만으로 완료된 달"과 금액이 같은(±100원) 카드결제 → [{ t, o, rule: 'bos-card' }]
//   카드 날짜는 그 달 1일 ~ AR_CARD_WINDOW_DAYS일. 카드 하나·칸 하나가 서로 하나씩만 맞을 때만
function planArCardBosReplace(usedIds = new Set()) {
  const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
  const alloc = allocateArDeposits(buildArMatrix(DATA_DIR), loadArDepositsWithCards(), loadArManualPaidSet(), loadArDiscountVendors());
  const profiles = loadArProfiles();
  const cards = listUnmatchedCardPayments().filter(c => !usedIds.has(c.id));
  const cands = [];
  for (const [name, a] of Object.entries(alloc)) {
    const p = profiles[name];
    if (p?.payType !== 'card' || a.balanceMode || p?.cutoffDay || AR_FIXED_CARD_VENDORS[name]) continue;
    for (const m of a.months || []) {
      if (!(m.charge > 0) || m.remaining > 0) continue;
      const srcs = (a.allocations || []).filter(x => (x.appliedTo || []).some(t => t.month === m.month)).map(x => x.source);
      if (!srcs.length || srcs.some(s => s !== 'bos')) continue;
      for (const c of cards) {
        if (c.date < `${m.month}-01` || daysBetween(`${m.month}-01`, c.date) > AR_CARD_WINDOW_DAYS) continue;
        if (Math.abs(c.amount - m.charge) > AR_CARD_ROUND_TOL) continue;
        cands.push({ name, month: m.month, charge: m.charge, card: c });
      }
    }
  }
  const byCard = {}, byCell = {};
  cands.forEach(x => { byCard[x.card.id] = (byCard[x.card.id] || 0) + 1; byCell[`${x.name}|${x.month}`] = (byCell[`${x.name}|${x.month}`] || 0) + 1; });
  return cands.filter(x => byCard[x.card.id] === 1 && byCell[`${x.name}|${x.month}`] === 1).map(x => ({
    rule: 'bos-card',
    t: { key: `${x.name}|${x.month}`, label: `${Number(x.month.slice(5, 7))}월 (BOS 입금등록 → 카드 확인)`, amount: x.charge,
         parts: [{ vendorName: x.name, assign: [{ month: x.month, amount: x.charge }] }] },
    o: { cards: [x.card], date: x.card.date, amount: x.card.amount, diff: x.card.amount - x.charge },
  }));
}

// 자동 반영할 것 계산 (저장 안 함) → [{ t, o, rule } | { balance: true, vendorName, card, rule }]
function planArCardAuto() {
  const { NONFUEL_SUFFIX } = require('./lib/arLedger');
  const baseOf = n => n.endsWith(NONFUEL_SUFFIX) ? n.slice(0, -NONFUEL_SUFFIX.length) : n;
  const known = arKnownCardKeys();
  const isKnown = (vendors, cards) => cards.every(c => vendors.some(v => known[baseOf(v)]?.has(cardKey(c.cardNo))));
  const picks = [];
  for (const t of computeArCardMatches()) {
    const vendors = t.parts.map(pt => pt.vendorName);
    if (t.status === 'match' && t.options.length === 1) {
      const o = t.options[0];
      const knownCard = isKnown(vendors, o.cards);
      if ((t.kind === 'fixed' || t.group || o.amount % 10000 === 0) && !knownCard) continue;
      picks.push({ t, o, rule: knownCard ? 'exact-card' : 'exact' });
    } else if (t.period && t.status === 'candidate') {
      const ok = t.options.filter(o => isKnown(vendors, o.cards) && Math.abs(o.diff) <= t.amount * AR_AUTO_CUTOFF_RATE);
      if (ok.length === 1) picks.push({ t, o: ok[0], rule: 'cutoff-card' });
    }
  }
  // 같은 카드나 같은 칸(업체|월)을 두 곳에서 잡으면 사람이 고르도록 둘 다 뺌
  const cardUse = {}, cellUse = {};
  picks.forEach(pk => {
    pk.o.cards.forEach(c => { cardUse[c.id] = (cardUse[c.id] || 0) + 1; });
    pk.t.parts.forEach(pt => pt.assign.forEach(a => { const k = `${pt.vendorName}|${a.month}`; cellUse[k] = (cellUse[k] || 0) + 1; }));
  });
  const out = picks.filter(pk => pk.o.cards.every(c => cardUse[c.id] === 1)
    && pk.t.parts.every(pt => pt.assign.every(a => cellUse[`${pt.vendorName}|${a.month}`] === 1)));
  // 현장카드 업체에서 BOS 입금등록으로만 완료된 달 = 금액이 같은 카드결제 → 카드 근거로 기록
  //   (그 달 BOS 현금 등록은 같은 돈이라 배분에서 자동으로 빠짐 → 미수 금액 변화 없음)
  const used = new Set(out.flatMap(pk => pk.o.cards.map(c => c.id)));
  for (const pk of planArCardBosReplace(used)) { out.push(pk); pk.o.cards.forEach(c => used.add(c.id)); }
  // 잔액 관리 업체: 전에 쓴 카드로 결제한 것 (카드가 한 업체에만 알려져 있을 때)
  const balanceVendors = Object.entries(loadArProfiles()).filter(([, p]) => p?.balanceMode).map(([n]) => n);
  if (balanceVendors.length) {
    for (const c of listUnmatchedCardPayments()) {
      if (used.has(c.id) || c.amount < AR_AUTO_BALANCE_MIN) continue;
      const owners = Object.keys(known).filter(v => known[v].has(cardKey(c.cardNo)));
      if (owners.length === 1 && balanceVendors.includes(owners[0])) out.push({ balance: true, vendorName: owners[0], card: c, rule: 'balance-card' });
    }
  }
  return out;
}

// 계획대로 ar_card_payments에 저장 → { applied: [{ rule, vendors, months, date, amount }] }
function applyArCardAuto() {
  const picks = planArCardAuto();
  if (!picks.length) return { applied: [] };
  const list = readJSON(AR_CARD_PAYMENTS_FILE, []);
  const at = new Date().toISOString();
  const applied = [];
  for (const pk of picks) {
    if (pk.balance) {
      const c = pk.card;
      list.push({ id: c.id, cardId: c.id, matchKey: `balance|${c.id}`, date: c.date, approvalNo: c.approvalNo, cardCompany: c.cardCompany,
        cardNo: c.cardNo, amount: c.amount, vendorName: pk.vendorName, month: c.date.slice(0, 7), matchedAt: at,
        autoApplied: true, autoRule: pk.rule });
      applied.push({ rule: pk.rule, vendors: [pk.vendorName], months: [], date: c.date, amount: c.amount });
      continue;
    }
    recordArCardMatch(list, pk.t, pk.o, { autoApplied: true, autoRule: pk.rule });
    applied.push({ rule: pk.rule, vendors: pk.t.parts.map(pt => pt.vendorName), months: pk.t.parts.flatMap(pt => pt.assign.map(a => a.month)),
                   date: pk.o.date, amount: pk.o.amount, diff: pk.o.diff || 0, label: pk.t.label });
  }
  writeJSON(AR_CARD_PAYMENTS_FILE, list);
  return { applied };
}

// 자료를 올린 뒤 자동 반영 — 실패해도 업로드는 그대로 (결과 문구만)
function runArCardAutoSafe() {
  try {
    const { applied } = applyArCardAuto();
    return { applied, text: applied.length ? `외상 카드결제 자동 반영 ${applied.length}건 (${applied.map(a => `${a.vendors.join('+')} ${a.amount.toLocaleString()}`).join(', ')})` : '' };
  } catch (e) {
    console.error('[ar card auto]', e);
    return { applied: [], text: '', error: e.message };
  }
}

// POST /api/ar/card-auto/apply — 미수확인 화면을 열 때 등: 확실한 현장 카드결제를 외상 결제로 자동 반영
app.post('/api/ar/card-auto/apply', (req, res) => {
  try { res.json({ ok: true, ...applyArCardAuto() }); }
  catch (e) { console.error('[ar/card-auto/apply]', e); res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/ar/card-auto/preview — 자동 반영될 것 미리보기 (저장 안 함)
app.get('/api/ar/card-auto/preview', (req, res) => {
  try {
    const picks = planArCardAuto().map(pk => pk.balance
      ? { rule: pk.rule, vendors: [pk.vendorName], months: [], date: pk.card.date, amount: pk.card.amount, cards: [pk.card] }
      : { rule: pk.rule, vendors: pk.t.parts.map(pt => pt.vendorName), months: pk.t.parts.flatMap(pt => pt.assign.map(a => a.month)),
          label: pk.t.label, target: pk.t.amount, date: pk.o.date, amount: pk.o.amount, diff: pk.o.diff || 0, cards: pk.o.cards });
    res.json({ ok: true, picks });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// 카드결제 조합(opt)을 대상(t)의 업체·월 칸에 나눠 list(ar_card_payments)에 추가 → matchKey
//   extra: 자동 반영이면 { autoApplied: true, autoRule }
function recordArCardMatch(list, t, opt, extra = {}) {
  // 배분할 칸 목록 (업체·월·금액) — 카드 금액을 앞 칸부터 채움
  const slots = t.parts.flatMap(pt => pt.assign.map(a => ({ vendorName: pt.vendorName, month: a.month, left: a.amount })));
  const matchKey = `${t.key}|${Date.now()}`;
  let si = 0;
  for (const c of opt.cards) {
    let left = c.amount;
    const byVendor = {};
    while (left > 0 && si < slots.length) {
      const s = slots[si];
      const amt = Math.min(left, s.left);
      (byVendor[s.vendorName] = byVendor[s.vendorName] || []).push({ month: s.month, amount: amt });
      s.left -= amt; left -= amt;
      if (s.left <= 0) si++;
    }
    // 절사 차액 등 남은 금액은 마지막 칸에 붙임 (고정 결제 업체는 차액을 자체 입금처리하므로 붙이지 않음)
    let selfHandled = 0;
    if (t.kind === 'fixed') selfHandled = left;
    else if (left > 0 && slots.length) {
      const s = slots[slots.length - 1];
      const arr = byVendor[s.vendorName] = byVendor[s.vendorName] || [];
      const last = arr.find(x => x.month === s.month);
      if (last) last.amount += left; else arr.push({ month: s.month, amount: left });
    }
    for (const [vendorName, assign] of Object.entries(byVendor)) {
      const amount = assign.reduce((s, x) => s + x.amount, 0);
      list.push({
        id: `${c.id}#${vendorName}`, cardId: c.id, matchKey, date: c.date, approvalNo: c.approvalNo,
        cardCompany: c.cardCompany, cardNo: c.cardNo, amount, vendorName,
        month: assign[assign.length - 1].month, assign, auto: true,
        coverKeys: t.period ? t.parts.map(pt => `${pt.vendorName}|${t.period}`) : [], matchedAt: new Date().toISOString(),
        ...(t.kind === 'fixed' ? { cardAmount: c.amount, selfHandled, note: '고정 결제 — 차액 자체 입금처리' } : {}),
        ...extra,
      });
    }
  }
  // 카드 금액이 원단위 절사로 몇십원 적으면 그 차액도 같이 채워 미수가 남지 않게 함 (취소 시 함께 삭제)
  const short = slots.reduce((s, x) => s + Math.max(0, x.left), 0);
  // 유류 L당 할인 업체: 할인액(+절사 차액)을 할인 레코드로 채워 그 달 완료 (취소 시 함께 삭제)
  if (t.kind === 'fuelDiscount' && short > 0 && short <= t.fuelDiscount.amount + AR_CARD_ROUND_TOL) {
    const lastCard = opt.cards[opt.cards.length - 1];
    for (const s of slots.filter(x => x.left > 0)) {
      list.push({
        id: `${matchKey}#fueldisc#${s.vendorName}#${s.month}`, cardId: null, matchKey, date: lastCard.date,
        approvalNo: '', cardCompany: `유류 L당 ${t.fuelDiscount.perL}원 할인`, cardNo: '', amount: s.left, vendorName: s.vendorName,
        month: s.month, assign: [{ month: s.month, amount: s.left }], auto: true, rounding: true, fuelDiscount: t.fuelDiscount,
        note: `유류 ${t.fuelDiscount.liters}L × ${t.fuelDiscount.perL}원 할인`,
        coverKeys: [], matchedAt: new Date().toISOString(), ...extra,
      });
    }
  } else if (short > 0 && short <= AR_CARD_ROUND_TOL) {
    const lastCard = opt.cards[opt.cards.length - 1];
    for (const s of slots.filter(x => x.left > 0)) {
      list.push({
        id: `${matchKey}#round#${s.vendorName}#${s.month}`, cardId: null, matchKey, date: lastCard.date,
        approvalNo: '', cardCompany: '원단위 절사', cardNo: '', amount: s.left, vendorName: s.vendorName,
        month: s.month, assign: [{ month: s.month, amount: s.left }], auto: true, rounding: true,
        coverKeys: [], matchedAt: new Date().toISOString(), ...extra,
      });
    }
  }
  return matchKey;
}

app.post('/api/ar/card-auto-match/confirm', (req, res) => {
  try {
    const { key, optionIndex = 0 } = req.body;
    const t = computeArCardMatches().find(x => x.key === key);
    const opt = t?.options?.[optionIndex];
    if (!opt) return res.status(400).json({ ok: false, error: '일치하는 카드결제를 다시 찾지 못했습니다. 새로고침 후 다시 시도하세요.' });
    const list = readJSON(AR_CARD_PAYMENTS_FILE, []);
    const matchKey = recordArCardMatch(list, t, opt);
    writeJSON(AR_CARD_PAYMENTS_FILE, list);
    res.json({ ok: true, matchKey });
  } catch (e) {
    console.error('[ar/card-auto-match/confirm]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/ar/card-payments', (req, res) => {
  try {
    const { id, date, approvalNo, cardCompany, cardNo, amount, vendorName, month } = req.body;
    if (!id || !vendorName || !/^\d{4}-\d{2}$/.test(month || '') || !(Number(amount) > 0)) {
      return res.status(400).json({ ok: false, error: '업체와 대상 월을 선택하세요.' });
    }
    const list = readJSON(AR_CARD_PAYMENTS_FILE, []).filter(c => c.id !== id);
    list.push({ id, date, approvalNo, cardCompany, cardNo, amount: Number(amount), vendorName, month,
                matchedAt: new Date().toISOString() });
    writeJSON(AR_CARD_PAYMENTS_FILE, list);
    res.json({ ok: true });
  } catch (e) {
    console.error('[ar/card-payments:post]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/ar/card-payments', (req, res) => {
  try {
    // matchKey가 오면 자동 판단으로 함께 저장된 묶음(여러 카드·여러 업체) 전체 취소
    const { id, matchKey } = req.body;
    writeJSON(AR_CARD_PAYMENTS_FILE, readJSON(AR_CARD_PAYMENTS_FILE, []).filter(c => matchKey ? c.matchKey !== matchKey : c.id !== id));
    res.json({ ok: true });
  } catch (e) {
    console.error('[ar/card-payments:delete]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 할인 입금 업체 (거래명세서에서 직접 할인해 몇만원 적게 입금하는 업체) ──
// maxDiff > 0 이면 지정, 0/빈값이면 해제
app.post('/api/ar/discount-vendors', (req, res) => {
  try {
    const { vendorName, maxDiff } = req.body;
    if (!vendorName) return res.status(400).json({ ok: false, error: 'vendorName 필요' });
    const map = loadArDiscountVendors();
    if (Number(maxDiff) > 0) map[vendorName] = { maxDiff: Number(maxDiff) };
    else delete map[vendorName];
    writeJSON(AR_DISCOUNT_FILE, map);
    res.json({ ok: true });
  } catch (e) {
    console.error('[ar/discount-vendors]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 입금계좌명 별칭 관리 (업체명과 통장 적요가 다를 때 수동 등록) ─────
app.get('/api/ar/aliases', (req, res) => {
  res.json({ ok: true, aliases: readJSON(AR_ALIASES_FILE, {}) });
});

app.post('/api/ar/aliases', (req, res) => {
  try {
    const { vendorName, alias } = req.body;
    if (!vendorName || !alias) return res.status(400).json({ ok: false, error: 'vendorName/alias 필요' });
    const aliasMap = readJSON(AR_ALIASES_FILE, {});
    const list = aliasMap[vendorName] || [];
    if (!list.includes(alias)) aliasMap[vendorName] = [...list, alias];
    writeJSON(AR_ALIASES_FILE, aliasMap);
    res.json({ ok: true, aliases: aliasMap });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/ar/aliases', (req, res) => {
  try {
    const { vendorName, alias } = req.body;
    const aliasMap = readJSON(AR_ALIASES_FILE, {});
    if (aliasMap[vendorName]) {
      aliasMap[vendorName] = aliasMap[vendorName].filter(a => a !== alias);
      if (!aliasMap[vendorName].length) delete aliasMap[vendorName];
    }
    writeJSON(AR_ALIASES_FILE, aliasMap);
    res.json({ ok: true, aliases: aliasMap });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 입금 분할 (한 입금이 여러 업체에 걸치는 경우, 예: 현대스크랩 입금 중 일부가 명신 몫) ──
// POST: 분할 추가 (수동) / DELETE: 분할 제거
app.post('/api/ar/split', (req, res) => {
  try {
    const { depositId, vendorName, amount } = req.body;
    if (!depositId || !vendorName || !amount) {
      return res.status(400).json({ ok: false, error: 'depositId/vendorName/amount 필요' });
    }
    const list = readJSON(AR_DEPOSITS_FILE, []);
    const dep = list.find(d => d.id === depositId);
    if (!dep) return res.status(404).json({ ok: false, error: '해당 입금 건을 찾을 수 없습니다.' });

    const splits     = dep.splits || [];
    const splitTotal = splits.reduce((s, x) => s + x.amount, 0);
    const remaining   = dep.amount - splitTotal;
    const amt = Number(amount);
    if (!(amt > 0) || amt > remaining) {
      return res.status(400).json({ ok: false, error: `분할 금액은 1원 이상 ${remaining.toLocaleString()}원 이하여야 합니다.` });
    }
    dep.splits = [...splits, { vendorName, amount: amt, manual: true, sourceFragment: null, monthAssign: null }];
    writeJSON(AR_DEPOSITS_FILE, list);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/ar/split', (req, res) => {
  try {
    const { depositId, splitIndex } = req.body;
    const list = readJSON(AR_DEPOSITS_FILE, []);
    const dep = list.find(d => d.id === depositId);
    if (!dep) return res.status(404).json({ ok: false, error: '해당 입금 건을 찾을 수 없습니다.' });
    dep.splits = (dep.splits || []).filter((_, i) => i !== Number(splitIndex));
    writeJSON(AR_DEPOSITS_FILE, list);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/ar/resolve-allocation — 자동으로 확정 못한(또는 재조정하고 싶은) 배분을
//   사람이 직접 월별로 지정. target='primary'면 입금 자체 몫, {splitIndex:N}이면 N번째
//   분할 몫. monthAssign을 빈 배열/null로 보내면 오버라이드 해제(자동판별로 되돌림).
app.post('/api/ar/resolve-allocation', (req, res) => {
  try {
    const { depositId, target, monthAssign } = req.body;
    if (!depositId) return res.status(400).json({ ok: false, error: 'depositId 필요' });
    const list = readJSON(AR_DEPOSITS_FILE, []);
    const dep = list.find(d => d.id === depositId);
    if (!dep) return res.status(404).json({ ok: false, error: '해당 입금 건을 찾을 수 없습니다.' });

    const assign = (Array.isArray(monthAssign) && monthAssign.length) ? monthAssign : null;

    if (!target || target === 'primary') {
      dep.monthAssign = assign;
    } else if (typeof target === 'object' && target.splitIndex != null) {
      const s = (dep.splits || [])[target.splitIndex];
      if (!s) return res.status(404).json({ ok: false, error: '해당 분할 항목을 찾을 수 없습니다.' });
      s.monthAssign = assign;
      s.manual = true;   // 월을 수동 확정한 이상 이 분할도 재업로드 시 보존 대상
    } else {
      return res.status(400).json({ ok: false, error: 'target 형식 오류' });
    }

    writeJSON(AR_DEPOSITS_FILE, list);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 기타(미분류) 지출 재매칭: 계정과목이 확정된 다른 항목들을 참조하여
//    거래처명(정확/유사) 또는 동일 금액이 일치하면 계정과목을 자동 적용 ──
app.post('/api/expenses/rematch', (req, res) => {
  try {
    const { buildHistoryIndex, classifyVendor } = require('./lib/bankExpenseParser');
    const list = readJSON(EXPENSES_FILE, []);
    const reference = list.filter(e => e.subCategory && e.subCategory !== '기타');
    const idx = buildHistoryIndex(reference);

    let updated = 0;
    list.forEach(e => {
      if (e.subCategory !== '기타' || !e.vendor) return;
      const m = classifyVendor(e.vendor, e.amount, idx);
      if (m.subCategory !== '기타') {
        e.category = m.category;
        e.subCategory = m.subCategory;
        e.account = m.account;
        updated++;
      }
    });

    writeJSON(EXPENSES_FILE, list);
    res.json({ ok: true, updated, remaining: list.filter(e => e.subCategory === '기타').length });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 지출 항목 삭제 (month+date+vendor+amount 기준) ───────────────
app.delete('/api/expenses/delete', (req, res) => {
  const { month, date, vendor, amount } = req.body;
  const list = readJSON(EXPENSES_FILE, []);
  const idx  = list.findIndex(e =>
    e.month === month &&
    (e.date || '') === (date || '') &&
    e.vendor === vendor &&
    e.amount == amount  // 숫자/문자열 모두 허용
  );
  if (idx >= 0) list.splice(idx, 1);
  writeJSON(EXPENSES_FILE, list);
  res.json({ ok: true });
});

// ── 계정과목 동기화: 4~5월 기준으로 1~3월 일괄 업데이트 ──────────
app.post('/api/expenses/sync-categories', (req, res) => {
  const { srcMonths = ['2026-04', '2026-05'], dstMonths = ['2026-01', '2026-02', '2026-03'] } = req.body;
  const list = readJSON(EXPENSES_FILE, []);

  // 1. 기준 월(4~5월)에서 업체명 → {category, subCategory} 매핑 구성
  //    같은 업체가 여러 달에 있으면 가장 나중 월 값 사용
  const vendorMap = {};
  list
    .filter(e => srcMonths.includes(e.month))
    .sort((a, b) => (a.month||'').localeCompare(b.month||''))  // 월 순서대로
    .forEach(e => {
      vendorMap[e.vendor] = { category: e.category, subCategory: e.subCategory };
    });

  // 2. 대상 월(1~3월) 항목에 매핑 적용
  let updated = 0;
  list.forEach(e => {
    if (!dstMonths.includes(e.month)) return;
    const mapped = vendorMap[e.vendor];
    if (!mapped) return;
    if (e.category !== mapped.category || e.subCategory !== mapped.subCategory) {
      e.category    = mapped.category;
      e.subCategory = mapped.subCategory;
      updated++;
    }
  });

  writeJSON(EXPENSES_FILE, list);
  res.json({ ok: true, updated, total: list.filter(e => dstMonths.includes(e.month)).length });
});

// ── 지출 항목 수정 (계정과목/분류 변경) ──────────────────────────
app.post('/api/expenses/update', (req, res) => {
  const { month, date, vendor, amount, field, value } = req.body;
  const ALLOWED = ['category', 'subCategory'];
  if (!ALLOWED.includes(field)) return res.json({ ok: false, error: '수정 불가 필드' });
  const list = readJSON(EXPENSES_FILE, []);
  const idx  = list.findIndex(e =>
    e.month === month &&
    (e.date || '') === (date || '') &&
    e.vendor === vendor &&
    e.amount == amount
  );
  if (idx >= 0) { list[idx][field] = value; writeJSON(EXPENSES_FILE, list); }
  res.json({ ok: true });
});

// 수동 지출 추가/삭제
app.post('/api/expenses', (req, res) => {
  const { month, category, subCategory, vendor, amount } = req.body;
  if (!month || !amount) return res.json({ ok: false, error: '월과 금액을 입력하세요.' });
  const list = readJSON(EXPENSES_FILE, []);
  list.push({ month, category: category||'변동비', subCategory: subCategory||'기타', vendor: vendor||'', amount: +amount });
  writeJSON(EXPENSES_FILE, list);
  res.json({ ok: true, expenses: list.filter(e => e.month === month) });
});

app.delete('/api/expenses/:idx', (req, res) => {
  const list = readJSON(EXPENSES_FILE, []);
  list.splice(+req.params.idx, 1);
  writeJSON(EXPENSES_FILE, list);
  res.json({ ok: true });
});

// ══════════════════════════════════════════════════════════════
// 현대오일뱅크 지원금
//   지원기간 + 지원단가(원/L)만 입력 → 그 기간 입고량으로 지원금 자동 산정
// ══════════════════════════════════════════════════════════════
const OILBANK_FILE = path.join(DATA_DIR, 'oilbank_supports.json');

// 실제 입고분만 집계 — stock 스냅샷은 재고 기준점이므로 입고가 아님
function isRealLot(l) {
  return l.type !== 'stock' && !l.stock && (Number(l.qty) || 0) > 0;
}

// 기간 내 입고량 (유종별 + 합계). limitYm 지정 시 해당 월과 겹치는 부분만
//   fuels: 지원 대상 유종 배열. 비어있으면 전체 유종
function lotsQtyInRange(from, to, limitYm, fuels) {
  const lots = readJSON(PURCHASE_LOTS_FILE, []);
  const pick = Array.isArray(fuels) && fuels.length ? new Set(fuels) : null;
  let start = from, end = to;
  if (limitYm) {
    // 지원기간이 여러 달에 걸칠 때 해당 월 몫만 계산
    if (start.slice(0, 7) < limitYm) start = `${limitYm}-01`;
    if (end.slice(0, 7)   > limitYm) end   = `${limitYm}-31`;
    if (start.slice(0, 7) > limitYm || end.slice(0, 7) < limitYm) {
      return { total: 0, byFuel: {} };
    }
  }
  const byFuel = {};
  let total = 0;
  lots.forEach(l => {
    if (!isRealLot(l)) return;
    if (pick && !pick.has(l.fuel)) return;   // 체크된 유종만 집계
    const d = String(l.date || '');
    if (d < start || d > end) return;
    const q = Number(l.qty) || 0;
    byFuel[l.fuel] = (byFuel[l.fuel] || 0) + q;
    total += q;
  });
  return { total, byFuel };
}

// 지원 대상 유종 (미지정 이전 데이터는 전체 유종으로 간주)
function supportFuels(s) {
  return Array.isArray(s.fuels) && s.fuels.length ? s.fuels : PRICE_FUELS;
}

// 지원 목록 + 산정 결과
function buildSupports() {
  return readJSON(OILBANK_FILE, []).map(s => {
    const fuels = supportFuels(s);
    const { total, byFuel } = lotsQtyInRange(s.from, s.to, null, fuels);
    const unit = Number(s.unitAmount) || 0;
    return { ...s, fuels, qty: total, byFuel, amount: Math.round(total * unit) };
  }).sort((a, b) => String(b.from).localeCompare(String(a.from)));
}

// 특정 월에 귀속되는 지원금 합계 (종합 탭 반영용)
function oilbankSupportForMonth(ym) {
  return readJSON(OILBANK_FILE, []).reduce((sum, s) => {
    const { total } = lotsQtyInRange(s.from, s.to, ym, supportFuels(s));
    return sum + Math.round(total * (Number(s.unitAmount) || 0));
  }, 0);
}

app.get('/api/oilbank-supports', (req, res) => {
  try {
    res.json({ ok: true, supports: buildSupports() });
  } catch (e) {
    console.error('[oilbank-supports]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 추가/수정 — id 있으면 수정, 없으면 추가
app.post('/api/oilbank-supports', (req, res) => {
  try {
    const { id, from, to, unitAmount, memo, fuels } = req.body;
    if (!from || !to) return res.status(400).json({ ok: false, error: '지원기간을 입력하세요.' });
    if (from > to)    return res.status(400).json({ ok: false, error: '시작일이 종료일보다 늦습니다.' });

    const picked = Array.isArray(fuels) ? fuels.filter(f => PRICE_FUELS.includes(f)) : [];
    if (!picked.length) return res.status(400).json({ ok: false, error: '지원 유종을 1개 이상 선택하세요.' });

    const list = readJSON(OILBANK_FILE, []);
    const rec  = {
      id: id || `ob_${Date.now()}`,
      from, to,
      unitAmount: Number(unitAmount) || 0,
      fuels: picked,
      memo: memo || '',
    };
    const idx = list.findIndex(x => x.id === rec.id);
    if (idx >= 0) list[idx] = rec; else list.push(rec);
    writeJSON(OILBANK_FILE, list);
    res.json({ ok: true, supports: buildSupports() });
  } catch (e) {
    console.error('[oilbank-supports:post]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/oilbank-supports/:id', (req, res) => {
  try {
    const list = readJSON(OILBANK_FILE, []).filter(x => x.id !== req.params.id);
    writeJSON(OILBANK_FILE, list);
    res.json({ ok: true, supports: buildSupports() });
  } catch (e) {
    console.error('[oilbank-supports:delete]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 부가세 신고 (분기별 예상 세액) ──────────────────────────────
// 계산은 lib/vatCalculator.js, 설정·수동 입력·실제 신고값은 data/vat_settings.json
const VAT_SETTINGS_FILE = path.join(DATA_DIR, 'vat_settings.json');
const VAT_KEY_RE = /^\d{4}-Q[1-4]$/;

function updateVatSettings(fn) {
  const s = loadVatSettings(DATA_DIR);
  fn(s);
  writeJSON(VAT_SETTINGS_FILE, s);
  return s;
}

app.get('/api/vat/summary', (req, res) => {
  try {
    const year = parseInt(req.query.year) || new Date().getFullYear();
    const quarter = parseInt(req.query.quarter) || Math.floor(new Date().getMonth() / 3) + 1;
    if (quarter < 1 || quarter > 4) return res.status(400).json({ ok: false, error: '분기는 1~4입니다.' });
    res.json({ ok: true, ...calcVatQuarter(DATA_DIR, year, quarter), settings: loadVatSettings(DATA_DIR) });
  } catch (e) {
    console.error('[vat/summary]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 기타 매입(소액 세금계산서·사업용 카드 등) 추가/수정 — id 있으면 수정
app.post('/api/vat/manual-purchase', (req, res) => {
  try {
    const { key, entry } = req.body;
    if (!VAT_KEY_RE.test(key || '')) return res.status(400).json({ ok: false, error: '분기 키가 올바르지 않습니다.' });
    const toNum = v => Number(String(v ?? '').replace(/,/g, ''));
    const supply = Math.round(toNum(entry?.supply));
    if (!entry?.name || !Number.isFinite(supply)) return res.status(400).json({ ok: false, error: '내용과 공급가액을 입력하세요.' });
    const rec = {
      id: entry.id || `vp_${Date.now()}`,
      kind: ['세금계산서', '카드', '현금영수증'].includes(entry.kind) ? entry.kind : '세금계산서',
      name: String(entry.name).trim(),
      supply,
      tax: entry.tax === '' || entry.tax == null ? Math.round(supply * 0.1) : Math.round(toNum(entry.tax)),
      deductible: entry.deductible !== false,
      memo: entry.memo || '',
    };
    updateVatSettings(s => {
      const list = (s.manualPurchases[key] = s.manualPurchases[key] || []);
      const idx = list.findIndex(x => x.id === rec.id);
      if (idx >= 0) list[idx] = rec; else list.push(rec);
    });
    res.json({ ok: true, entry: rec });
  } catch (e) {
    console.error('[vat/manual-purchase]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.delete('/api/vat/manual-purchase', (req, res) => {
  try {
    const { key, id } = req.body;
    updateVatSettings(s => {
      if (s.manualPurchases[key]) s.manualPurchases[key] = s.manualPurchases[key].filter(x => x.id !== id);
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[vat/manual-purchase:delete]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 실제 신고 금액 저장 (values = null 이면 삭제)
app.post('/api/vat/actual', (req, res) => {
  try {
    const { key, values } = req.body;
    if (!VAT_KEY_RE.test(key || '')) return res.status(400).json({ ok: false, error: '분기 키가 올바르지 않습니다.' });
    const fields = ['salesInvoiceSupply', 'salesCardSupply', 'salesOtherSupply', 'outputTax', 'inputInvoiceSupply', 'inputCardSupply', 'inputTax', 'payable'];
    updateVatSettings(s => {
      if (!values) { delete s.actual[key]; return; }
      const rec = { ...(s.actual[key] || {}) };
      for (const f of fields) {
        if (values[f] === '' || values[f] == null) delete rec[f];
        else rec[f] = Math.round(Number(String(values[f]).replace(/,/g, '')));
      }
      s.actual[key] = rec;
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[vat/actual]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 일반 설정: 면세 고객, 전자신고공제, 고정 매입
app.post('/api/vat/settings', (req, res) => {
  try {
    const { taxFreeCustomers, eFilingCredit, fixedPurchases } = req.body;
    updateVatSettings(s => {
      if (Array.isArray(taxFreeCustomers)) s.taxFreeCustomers = [...new Set(taxFreeCustomers.map(String))];
      if (typeof eFilingCredit === 'boolean') s.eFilingCredit = eFilingCredit;
      if (Array.isArray(fixedPurchases)) s.fixedPurchases = fixedPurchases;
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[vat/settings]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 오피넷 단가표 (미소 + 주변 주유소 + 평균가) ─────────────────
app.get('/api/prices/board', async (req, res) => {
  try {
    const board = { ...(await opinet.getBoard(DATA_DIR, { force: req.query.refresh === '1' })) };
    const s = opinet.loadSettings(DATA_DIR);
    const pinned = new Set(s.pinned.map(String));
    if (board.nearby) board.nearby = board.nearby.map(n => ({ ...n, pinned: pinned.has(n.id) }));
    res.json({ ...board, settings: { hasKey: !!s.certkey, myStationId: s.myStationId, radius: s.radius, pinned: s.pinned } });
  } catch (e) {
    console.error('[prices/board]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 카카오톡 매일 단가 발송 (나 + 팀원 가족) ─────────────────────
const KAKAO_REDIRECT = `http://localhost:${PORT}/api/kakao/callback`;

function kakaoDaily(board) {
  return kakao.sendDaily(DATA_DIR, board, opinet.loadSettings(DATA_DIR).pinned).then(r => {
    if (r) console.log(r.ok ? `[kakao] 단가 발송 → ${r.sent.join(', ')}` : `[kakao] 단가 발송 실패: ${r.error}`);
  });
}

app.get('/api/kakao/auth', (req, res) => {
  const s = kakao.loadSettings(DATA_DIR);
  if (!s.restKey) return res.status(400).send('카카오 REST API 키를 먼저 저장하세요.');
  res.redirect(kakao.authUrl(s, KAKAO_REDIRECT));
});

app.get('/api/kakao/callback', async (req, res) => {
  const page = msg => `<!DOCTYPE html><meta charset="utf-8"><body style="font-family:'Malgun Gothic';padding:24px">${msg}</body>`;
  if (req.query.state === 'family') return res.send(page('동의 완료. 이 창은 닫아도 됩니다.'));
  if (req.query.error) return res.send(page(`카카오 연결 취소/실패: ${req.query.error_description || req.query.error}`));
  try {
    await kakao.handleCallback(DATA_DIR, req.query.code, KAKAO_REDIRECT);
    res.send(page('카카오 연결 완료. 단가표 설정으로 돌아가 받을 사람을 고르세요.<script>setTimeout(()=>location.href="/board.html",1500)</script>'));
  } catch (e) {
    console.error('[kakao/callback]', e);
    res.send(page(`카카오 연결 실패: ${e.message}`));
  }
});

app.get('/api/kakao/status', async (req, res) => {
  const s = kakao.loadSettings(DATA_DIR);
  const out = {
    ok: true, hasKey: !!s.restKey, hasSecret: !!s.clientSecret, connected: !!(s.tokens && s.tokens.refresh),
    refreshExpiresAt: s.tokens && s.tokens.refreshExpiresAt, recipients: s.recipients, sendToMe: s.sendToMe,
    enabled: s.enabled, lastSentDate: s.lastSentDate, lastResult: s.lastResult, redirectUri: KAKAO_REDIRECT,
    familyUrl: s.restKey ? kakao.authUrl(s, KAKAO_REDIRECT, 'family') : '', friends: [],
  };
  if (out.connected) {
    try { out.friends = await kakao.listFriends(DATA_DIR); } catch (e) { out.friendsError = e.message; }
  }
  res.json(out);
});

app.post('/api/kakao/settings', (req, res) => {
  try {
    const { restKey, clientSecret, recipients, sendToMe, enabled } = req.body;
    const s = kakao.loadSettings(DATA_DIR);
    if (typeof restKey === 'string' && restKey.trim() && restKey.trim() !== s.restKey) {
      s.restKey = restKey.trim();
      s.tokens = null;   // 다른 앱 키면 기존 연결은 못 씀
    }
    if (typeof clientSecret === 'string') s.clientSecret = clientSecret.trim();
    if (Array.isArray(recipients)) {
      s.recipients = recipients.filter(r => r && r.uuid).map(r => ({ uuid: String(r.uuid), name: String(r.name || '') }));
    }
    if (typeof sendToMe === 'boolean') s.sendToMe = sendToMe;
    if (typeof enabled === 'boolean') s.enabled = enabled;
    kakao.saveSettings(DATA_DIR, s);
    res.json({ ok: true });
  } catch (e) {
    console.error('[kakao/settings]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 지금 바로 발송 (매일 발송 기록은 바꾸지 않음)
app.post('/api/kakao/test', async (req, res) => {
  try {
    const board = await opinet.getBoard(DATA_DIR);
    if (!board.ok) throw new Error(board.error || '단가표를 불러오지 못했습니다.');
    const sent = await kakao.send(DATA_DIR, board, opinet.loadSettings(DATA_DIR).pinned);
    res.json({ ok: true, sent });
  } catch (e) {
    console.error('[kakao/test]', e);
    res.json({ ok: false, error: e.message });
  }
});

// 인증키·주유소 ID·반경·강조 업체 저장 (키·ID가 바뀌면 캐시 초기화)
app.post('/api/prices/settings', (req, res) => {
  try {
    const { certkey, myStationId, radius, pinned } = req.body;
    const s = opinet.loadSettings(DATA_DIR);
    let reset = false;
    if (typeof certkey === 'string' && certkey.trim() && certkey.trim() !== s.certkey) { s.certkey = certkey.trim(); reset = true; }
    if (typeof myStationId === 'string' && myStationId.trim() !== s.myStationId) { s.myStationId = myStationId.trim(); reset = true; }
    if (radius != null && !isNaN(Number(radius))) {
      const r = Math.max(500, Math.min(5000, Math.round(Number(radius))));
      if (r !== s.radius) { s.radius = r; reset = true; }
    }
    if (Array.isArray(pinned)) s.pinned = [...new Set(pinned.map(String))];
    opinet.saveSettings(DATA_DIR, s);
    if (reset) opinet.resetCache(DATA_DIR);
    res.json({ ok: true });
  } catch (e) {
    console.error('[prices/settings]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── 종합 보고 (월별 요약) ────────────────────────────────────
app.get('/api/summary/:yearMonth', (req, res) => {
  const ym = req.params.yearMonth;  // "2026-05"

  // 일별 판매 데이터 합산
  const dailyFiles = fs.existsSync(DAILY_DIR)
    ? fs.readdirSync(DAILY_DIR).filter(f => f.startsWith(ym) && f.endsWith('.json'))
    : [];

  let totalSales = { 휘발유: 0, 경유: 0, 등유: 0, carwash: 0, others: 0 };
  let totalQty   = { 휘발유: 0, 경유: 0, 등유: 0 };
  let totalCardFee = 0;
  const prices = readJSON(PURCHASE_PRICES_FILE, []);
  const fifoDaily = readJSON(FIFO_DAILY_FILE, []);
  const fifoDailyMap = {};
  for (const e of fifoDaily) { if (!fifoDailyMap[e.date]) fifoDailyMap[e.date] = e; }

  function getFifoPrice(date, fuel) {
    // fifo_daily_prices 우선 (마감자료 기준), fallback → purchase_prices
    const fe = fifoDailyMap[date];
    if (fe && fe[fuel]?.price) return fe[fuel].price;
    const list = prices.filter(p => p.fuel === fuel && p.date <= date);
    return list.length ? list[list.length-1].price : 0;
  }

  let totalProfit = 0;
  let totalOtherCost = 0;   // 유외상품 수기 원가 합계 (세차·유외 이익 분해 표시용)
  let hasPrices = prices.length > 0;
  const profitByFuel = { 휘발유: 0, 경유: 0, 등유: 0 };
  const costByFuel   = { 휘발유: 0, 경유: 0, 등유: 0 };

  for (const f of dailyFiles) {
    const d = readJSON(path.join(DAILY_DIR, f), {});
    if (!d.bos?.date) continue;
    const date = d.bos.date;
    for (const fuel of ['휘발유','경유','등유']) {
      const fuelData = d.bos.fuels?.[fuel];
      if (!fuelData) continue;
      totalSales[fuel] += fuelData.amount || 0;
      totalQty[fuel]   += fuelData.qty    || 0;
      const buyPrice = getFifoPrice(date, fuel);
      if (buyPrice) {
        const fp = (fuelData.amount || 0) - (fuelData.qty || 0) * buyPrice;
        totalProfit    += fp;
        profitByFuel[fuel] += fp;
        costByFuel[fuel]   += (fuelData.qty || 0) * buyPrice;
      }
    }
    totalSales.carwash += d.bos.carwash?.amount || 0;
    totalSales.others  += d.bos.others?.amount  || 0;
    const otC = d.otherCost || 0;
    totalOtherCost += otC;
    totalProfit += (d.bos.carwash?.amount || 0);
    totalProfit += (d.bos.others?.amount  || 0) - otC;
    totalCardFee += d.card?.totalFee || 0;
    totalProfit -= d.card?.totalFee || 0;
  }

  // 유종별 평균매입단가
  const avgBuyPriceByFuel = {};
  for (const fuel of ['휘발유','경유','등유']) {
    avgBuyPriceByFuel[fuel] = totalQty[fuel] > 0
      ? Math.round(costByFuel[fuel] / totalQty[fuel]) : null;
  }

  // 지출 합산
  const expenses = readJSON(EXPENSES_FILE, []).filter(e => e.month === ym);
  const totalExpense = expenses.reduce((s, e) => s + (e.amount || 0), 0);
  const expByCategory = {};
  for (const e of expenses) {
    if (!expByCategory[e.category]) expByCategory[e.category] = 0;
    expByCategory[e.category] += e.amount;
  }

  // 지출 Top5 (계정과목별)
  const expBySubCat = {};
  for (const e of expenses) {
    const key = e.subCategory || e.category || '기타';
    expBySubCat[key] = (expBySubCat[key] || 0) + (e.amount || 0);
  }
  const expenseTop5 = Object.entries(expBySubCat)
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([name, amount]) => ({ name, amount }));

  // 고객 매출 Top5 (외상/카드 구분)
  const custSalesFile = path.join(DATA_DIR, `customer_sales_${ym.replace('-','_')}.json`);
  let customerTop5 = [], cardTop5 = [];
  if (fs.existsSync(custSalesFile) && hasPrices) {
    const allCusts = readJSON(custSalesFile, []);
    const avgBuyForTop = {};
    for (const fuel of ['휘발유','경유','등유']) {
      avgBuyForTop[fuel] = totalQty[fuel] > 0 ? costByFuel[fuel] / totalQty[fuel] : 0;
    }
    const computeProfit = (c) => {
      let profit = 0;
      for (const [fuel, fd] of Object.entries(c.fuels || {})) {
        profit += (fd.amount || 0) - (fd.qty || 0) * (avgBuyForTop[fuel] || 0);
      }
      return profit;
    };
    const toTop5 = (list) => list.map(c => {
      const profit = computeProfit(c);
      return {
        name: c.name, payType: c.payType,
        qty: Math.round(c.totalQty),
        amount: Math.round(c.totalAmount),
        avgSellPrice: c.totalQty > 0 ? Math.round(c.totalAmount / c.totalQty) : null,
        profit: Math.round(profit),
        profitPct: c.totalAmount > 0 ? Math.round(profit / c.totalAmount * 1000) / 10 : null,
      };
    }).sort((a,b) => b.amount - a.amount).slice(0,5);

    customerTop5 = toTop5(allCusts.filter(c => c.payType === '외상'));
    cardTop5     = toTop5(allCusts.filter(c => c.payType === '신용카드'));
  } else {
    // fallback: vendors 파일
    const vendorFile = path.join(DATA_DIR, `vendors_${ym.replace('-','_')}.json`);
    if (fs.existsSync(vendorFile) && hasPrices) {
    const vendors = readJSON(vendorFile, []);
    const avgBuy = {};
    for (const fuel of ['휘발유','경유','등유']) {
      avgBuy[fuel] = totalQty[fuel] > 0 ? costByFuel[fuel] / totalQty[fuel] : 0;
    }
    customerTop5 = vendors
      .filter(v => v.hasCredit && (v.txs?.length || 0) > 0)
      .map(v => {
        let totalAmt = 0, totalQtyC = 0, profitC = 0;
        const byFuel = {};
        for (const tx of (v.txs || [])) {
          const fuel = ['휘발유','경유','등유'].includes(tx.product) ? tx.product : null;
          totalAmt += tx.amount || 0;
          if (fuel) {
            if (!byFuel[fuel]) byFuel[fuel] = { qty: 0, amount: 0 };
            byFuel[fuel].qty    += tx.qty    || 0;
            byFuel[fuel].amount += tx.amount || 0;
            totalQtyC += tx.qty || 0;
          }
        }
        for (const [fuel, fd] of Object.entries(byFuel)) {
          profitC += fd.amount - fd.qty * (avgBuy[fuel] || 0);
        }
        return {
          name: v.name,
          qty: Math.round(totalQtyC),
          amount: Math.round(totalAmt),
          avgSellPrice: totalQtyC > 0 ? Math.round(totalAmt / totalQtyC) : null,
          profit: Math.round(profitC),
          profitPct: totalAmt > 0 ? Math.round(profitC / totalAmt * 1000) / 10 : null,
        };
      })
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);
    } // end fallback vendors
  }

  const totalRevenue = Object.values(totalSales).reduce((s,v)=>s+v, 0);
  // 현대오일뱅크 지원금 — 해당 월에 귀속되는 금액 (순이익에 가산)
  const oilbankSupport = oilbankSupportForMonth(ym);

  res.json({
    ok: true,
    yearMonth: ym,
    sales: totalSales,
    qty: totalQty,
    revenue: totalRevenue,
    profit: hasPrices ? Math.round(totalProfit) : null,
    profitByFuel: hasPrices ? { 휘발유: Math.round(profitByFuel.휘발유), 경유: Math.round(profitByFuel.경유), 등유: Math.round(profitByFuel.등유) } : null,
    // 영업이익 분해: 유종이익 + 세차·유외이익 − 카드수수료 = profit
    // (화면에서 유종별 합계와 총 영업이익이 안 맞아 보이던 문제를 없애기 위해 항목별로 내려줌)
    fuelProfit: hasPrices ? Math.round(profitByFuel.휘발유 + profitByFuel.경유 + profitByFuel.등유) : null,
    etcProfit: Math.round((totalSales.carwash || 0) + (totalSales.others || 0) - totalOtherCost),
    otherCost: Math.round(totalOtherCost),
    avgBuyPriceByFuel: hasPrices ? avgBuyPriceByFuel : null,
    cardFee: totalCardFee,
    expense: totalExpense,
    expByCategory,
    expenseTop5,
    customerTop5,
    cardTop5,
    oilbankSupport,
    netProfit: hasPrices ? Math.round(totalProfit - totalExpense + oilbankSupport) : null,
  });
});

// ── 연간 결과보고서 (12개월 집계) ────────────────────────────
app.get('/api/annual-summary', (req, res) => {
  const year = parseInt(req.query.year) || new Date().getFullYear();

  const prices   = readJSON(PURCHASE_PRICES_FILE, []);
  const allExpenses = readJSON(EXPENSES_FILE, []);
  const fifoDaily = readJSON(FIFO_DAILY_FILE, []);
  const fifoDailyMap = {};
  for (const e of fifoDaily) { if (!fifoDailyMap[e.date]) fifoDailyMap[e.date] = e; }

  function getFifoPrice(date, fuel) {
    // fifo_daily_prices 우선 (마감자료 기준), fallback → purchase_prices
    const fe = fifoDailyMap[date];
    if (fe && fe[fuel]?.price) return fe[fuel].price;
    const list = prices.filter(p => p.fuel === fuel && p.date <= date);
    return list.length ? list[list.length-1].price : 0;
  }

  const hasPrices = prices.length > 0;
  const months = [];

  for (let m = 1; m <= 12; m++) {
    const ym = `${year}-${String(m).padStart(2,'0')}`;
    const dailyFiles = fs.existsSync(DAILY_DIR)
      ? fs.readdirSync(DAILY_DIR).filter(f => f.startsWith(ym) && f.endsWith('.json'))
      : [];

    if (!dailyFiles.length) { months.push(null); continue; }

    let sales = { 휘발유:0, 경유:0, 등유:0, carwash:0, others:0 };
    let qty   = { 휘발유:0, 경유:0, 등유:0 };
    let profit = 0, cardFee = 0;
    let fuelProfit = { 휘발유:0, 경유:0, 등유:0 };

    for (const f of dailyFiles) {
      const d = readJSON(path.join(DAILY_DIR, f), {});
      if (!d.bos?.date) continue;
      const date = d.bos.date;
      for (const fuel of ['휘발유','경유','등유']) {
        const fd = d.bos.fuels?.[fuel];
        if (!fd) continue;
        sales[fuel] += fd.amount || 0;
        qty[fuel]   += fd.qty    || 0;
        const bp = getFifoPrice(date, fuel);
        const fp = bp ? (fd.amount||0) - (fd.qty||0)*bp : 0;
        fuelProfit[fuel] += fp;
        profit += fp;
      }
      sales.carwash += d.bos.carwash?.amount || 0;
      sales.others  += d.bos.others?.amount  || 0;
      profit += (d.bos.carwash?.amount || 0);
      profit += (d.bos.others?.amount  || 0) - (d.otherCost || 0);
      cardFee += d.card?.totalFee || 0;
      profit  -= d.card?.totalFee || 0;
    }

    const expense = allExpenses
      .filter(e => e.month === ym)
      .reduce((s, e) => s + (e.amount||0), 0);
    const revenue = Object.values(sales).reduce((s,v)=>s+v, 0);
    const support = oilbankSupportForMonth(ym);

    months.push({
      month: m, ym,
      sales, qty, fuelProfit,
      revenue,
      profit:    hasPrices ? Math.round(profit)            : null,
      cardFee,
      expense,
      oilbankSupport: support,
      netProfit: hasPrices ? Math.round(profit - expense + support) : null,
    });
  }

  res.json({ ok: true, year, months, hasPrices });
});

// ── 카드 차이 조정 (사유 등록) ───────────────────────────────
app.post('/api/daily/:date/card-adjustments', (req, res) => {
  const { date } = req.params;
  const { reason, amount, cardCompany, note } = req.body;
  if (!reason || !amount) return res.json({ ok: false, error: '사유와 금액을 입력하세요.' });
  const existing = readJSON(dailyFile(date), null);
  if (!existing) return res.json({ ok: false, error: '데이터 없음' });
  if (!existing.cardAdjustments) existing.cardAdjustments = [];
  existing.cardAdjustments.push({
    reason,
    amount:      +amount,
    cardCompany: cardCompany || '',
    note:        note || '',
    createdAt:   new Date().toISOString().slice(0, 10),
  });
  writeJSON(dailyFile(date), existing);
  res.json({ ok: true, adjustments: existing.cardAdjustments });
});

app.delete('/api/daily/:date/card-adjustments/:idx', (req, res) => {
  const { date, idx } = req.params;
  const existing = readJSON(dailyFile(date), null);
  if (!existing?.cardAdjustments) return res.json({ ok: false, error: '데이터 없음' });
  existing.cardAdjustments.splice(+idx, 1);
  writeJSON(dailyFile(date), existing);
  res.json({ ok: true, adjustments: existing.cardAdjustments });
});

// 유외상품 원가 수기 저장
app.post('/api/daily/:date/other-cost', (req, res) => {
  const { date }   = req.params;
  const { cost }   = req.body;
  const existing   = readJSON(dailyFile(date), null);
  if (!existing) return res.json({ ok: false, error: '데이터 없음' });
  existing.otherCost = +cost || 0;
  writeJSON(dailyFile(date), existing);
  res.json({ ok: true });
});

// 월별 전체 조회
app.get('/api/daily/month/:yearMonth', (req, res) => {
  const ym   = req.params.yearMonth;
  const days = fs.readdirSync(DAILY_DIR)
    .filter(f => f.startsWith(ym) && f.endsWith('.json'))
    .map(f => readJSON(path.join(DAILY_DIR, f), {}))
    .sort((a, b) => a.date.localeCompare(b.date));
  // 카드 대사는 조회 시점에 다시 계산 — 앞뒤 날짜 파일이 나중에 올라와도 재확인 결과가 최신으로 반영됨
  const cache = new Map(days.map(d => [d.date, d]));
  const loadDay = date => {
    if (!cache.has(date)) cache.set(date, readJSON(dailyFile(date), null));
    return cache.get(date);
  };
  days.forEach(d => runMatching(d, loadDay));
  // 카드에만 있는 거래 중 외상 결제로 잡힌 것 표시 (arPayment) + 그날 합계(arCardTotal) — 대사 차이에서 뺌
  const arByCard = {};
  for (const c of readJSON(AR_CARD_PAYMENTS_FILE, [])) {
    const id = c.cardId || (c.rounding ? null : c.id.split('#')[0]);
    if (!id) continue;
    const x = arByCard[id] = arByCard[id] || { vendors: [], months: [], auto: !!c.autoApplied };
    if (!x.vendors.includes(c.vendorName)) x.vendors.push(c.vendorName);
    (c.assign || [{ month: c.month }]).forEach(a => { if (!x.months.includes(a.month)) x.months.push(a.month); });
  }
  days.forEach(d => {
    if (!d.matching) return;
    let total = 0;
    for (const e of d.matching.errors || []) {
      if (e.type !== 'easy_only') continue;
      const hit = arByCard[`${d.date}|${e.approvalNo}`];
      if (hit) { e.arPayment = hit; total += e.easyAmount || 0; }
    }
    d.matching.arCardTotal = total;
  });
  res.json({ ok: true, days });
});

// 은행 입금내역 조회 — :date 보다 반드시 먼저 등록
app.get('/api/daily/bank-deposits', (req, res) => {
  res.json({ ok: true, deposits: readJSON(BANK_DEPOSITS_FILE, {}) });
});

// 일별 조회 — catch-all이므로 구체 경로 뒤에 위치
app.get('/api/daily/:date', (req, res) => {
  res.json({ ok: true, data: readJSON(dailyFile(req.params.date), null) });
});

// 은행 입금내역 업로드 (월 1회)
app.post('/api/daily/upload-bank', upload.single('file'), (req, res) => {
  if (!req.file) return res.json({ ok: false, error: '파일 없음' });
  try {
    const { dateCount, range } = ingestBankCardDeposits(req.file.path);
    logUpload(req.file, 'bank-card', [`카드사 입금 ${dateCount}일`], [], range);
    res.json({ ok: true, dateCount });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// ── 탱크현황 Excel 내보내기 ──────────────────────────────────────
// GET /api/export-tank-status?from=YYYY-MM-DD&to=YYYY-MM-DD
app.get('/api/export-tank-status', async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const lots    = readJSON(PURCHASE_LOTS_FILE, []);
    const FUELS   = ['휘발유', '경유', '등유'];
    const CAPACITY = { '휘발유': 100000, '경유': 300000, '등유': 50000 };

    // 날짜 범위 (기본: 6/1 ~ 오늘)
    const from = req.query.from || '2026-06-01';
    const to   = req.query.to   || new Date().toISOString().slice(0, 10);

    // 날짜 목록 생성
    const dates = [];
    let cur = new Date(from);
    const end = new Date(to);
    while (cur <= end) {
      dates.push(cur.toISOString().slice(0, 10));
      cur.setDate(cur.getDate() + 1);
    }

    // 유종별 일별 BOS 판매량 맵
    const bosMap = {};
    if (fs.existsSync(DAILY_DIR)) {
      fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).forEach(f => {
        const day = readJSON(path.join(DAILY_DIR, f), {});
        if (!day.bos?.date) return;
        bosMap[day.bos.date] = day.bos.fuels || {};
      });
    }

    // 유종별로 날짜별 재고 계산 (stockCorrection FIFO)
    function calcForDate(fuel, targetDate) {
      const fuelLots = lots.filter(l => l.fuel === fuel && l.qty > 0 && l.date <= targetDate)
        .sort((a, b) => a.date.localeCompare(b.date));
      let sc = null;
      for (const l of fuelLots) if (l.stock != null) sc = l;
      if (!sc) return null;

      let soldAfterStock = 0;
      if (fs.existsSync(DAILY_DIR)) {
        fs.readdirSync(DAILY_DIR).filter(f => f.endsWith('.json')).forEach(f => {
          const day = readJSON(path.join(DAILY_DIR, f), {});
          if (!day.bos?.date || day.bos.date <= sc.date || day.bos.date >= targetDate) return;
          soldAfterStock += (day.bos.fuels?.[fuel]?.qty || 0);
        });
      }
      const lotsAfter = fuelLots.filter(l => l.date > sc.date);
      const queue = [{ qty: sc.stock, price: sc.price }, ...lotsAfter.map(l => ({ qty: l.qty, price: l.price }))];
      let toC = soldAfterStock;
      for (const q of queue) { const t = Math.min(toC, q.qty); q.qty -= t; toC -= t; if (toC <= 0) break; }
      const active = queue.filter(q => q.qty > 0);
      const total  = active.reduce((s, q) => s + q.qty, 0);
      const curP   = active[0]?.price ?? sc.price;
      let sameQ = 0, nxtP = null, nxtQ = 0;
      for (const q of active) {
        if (q.price === curP) sameQ += q.qty;
        else { if (!nxtP) nxtP = q.price; if (q.price === nxtP) nxtQ += q.qty; }
      }
      return { total: Math.round(total), curQty: Math.round(sameQ), curPrice: curP, nxtPrice: nxtP, nxtQty: Math.round(nxtQ) };
    }

    // Excel 생성
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('탱크현황');

    // 헤더
    const cols = ['날짜', '유종', '현재단가', '현재단가잔량(L)', '다음단가', '다음단가대기(L)', '총잔고(L)', '탱크용량(L)', '재고율(%)', '당일판매(L)'];
    ws.addRow(cols);
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.columns = [
      { width: 12 }, { width: 8 }, { width: 10 }, { width: 14 }, { width: 10 }, { width: 14 },
      { width: 12 }, { width: 12 }, { width: 10 }, { width: 12 },
    ];

    let rowNum = 2;
    for (const date of dates) {
      for (const fuel of FUELS) {
        const r = calcForDate(fuel, date);
        const bosSales = Math.round((bosMap[date]?.[fuel]?.qty || 0) * 10) / 10;
        const cap = CAPACITY[fuel];
        const pct = r ? Math.round(r.total / cap * 100) : 0;

        const row = ws.addRow([
          date, fuel,
          r?.curPrice ?? '-', r ? r.curQty : '-',
          r?.nxtPrice ?? '-', r ? (r.nxtQty || '-') : '-',
          r ? r.total : '-', cap, pct,
          bosSales || '-',
        ]);
        // 재고율에 따라 색상
        if (r) {
          const pctCell = row.getCell(9);
          pctCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pct < 20 ? 'FFFCA5A5' : pct < 40 ? 'FFFDE68A' : 'FFD1FAE5' } };
        }
        // 유종별 행 구분
        const bgMap = { '휘발유': 'FFFFF7ED', '경유': 'FFEFF6FF', '등유': 'FFF0FDF4' };
        row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgMap[fuel] } };
        row.fill = row.fill; // merge later per cell
        rowNum++;
      }
      // 날짜 구분선
      if (rowNum > 2) {
        for (let c = 1; c <= cols.length; c++) {
          ws.getRow(rowNum - 1).getCell(c).border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
        }
      }
    }

    // 응답
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('탱크현황_'+from+'_'+to+'.xlsx')}`);
    await wb.xlsx.write(res);
    res.end();
  } catch (e) { console.error('[export-tank-status]', e); res.status(500).send(e.message); }
});

// ── 월간 보고서 HTML 내보내기 (카카오톡 파일 공유용) ─────────────
app.get('/api/export-html/:yearMonth', (req, res) => {
  const ym = req.params.yearMonth;
  const [yy, mm] = ym.split('-');

  try {
    // ── 데이터 직접 읽기 (내부 HTTP 요청 없이) ──────────────────
    const prices    = readJSON(PURCHASE_PRICES_FILE, []);
    const fifoDaily = readJSON(FIFO_DAILY_FILE, []);
    const fifoDailyMap = {};
    for (const e of fifoDaily) { if (!fifoDailyMap[e.date]) fifoDailyMap[e.date] = e; }

    function getFifoPrice(date, fuel) {
      const fe = fifoDailyMap[date];
      if (fe && fe[fuel]?.price) return fe[fuel].price;
      const list = prices.filter(p => p.fuel === fuel && p.date <= date);
      return list.length ? list[list.length-1].price : 0;
    }

    const dailyFiles = fs.existsSync(DAILY_DIR)
      ? fs.readdirSync(DAILY_DIR).filter(f => f.startsWith(ym) && f.endsWith('.json'))
      : [];

    let totalSales = { 휘발유:0, 경유:0, 등유:0, carwash:0, others:0 };
    let totalQty   = { 휘발유:0, 경유:0, 등유:0 };
    let profitByFuel = { 휘발유:0, 경유:0, 등유:0 };
    let costByFuel   = { 휘발유:0, 경유:0, 등유:0 };
    let totalProfit  = 0;
    let totalOtherCost = 0, totalCardFee = 0;   // 영업이익 분해 표시용

    for (const f of dailyFiles) {
      const d = readJSON(path.join(DAILY_DIR, f), {});
      if (!d.bos?.date) continue;
      const date = d.bos.date;
      for (const fuel of ['휘발유','경유','등유']) {
        const fd = d.bos.fuels?.[fuel]; if (!fd) continue;
        totalSales[fuel] += fd.amount||0; totalQty[fuel] += fd.qty||0;
        const bp = getFifoPrice(date, fuel);
        if (bp) {
          const fp = (fd.amount||0) - (fd.qty||0)*bp;
          totalProfit += fp; profitByFuel[fuel] += fp; costByFuel[fuel] += (fd.qty||0)*bp;
        }
      }
      totalSales.carwash += d.bos.carwash?.amount||0;
      totalSales.others  += d.bos.others?.amount||0;
      totalOtherCost += d.otherCost||0;
      totalCardFee   += d.card?.totalFee||0;
      totalProfit += (d.bos.carwash?.amount||0) + (d.bos.others?.amount||0) - (d.otherCost||0) - (d.card?.totalFee||0);
    }

    const avgBuyByFuel = {};
    for (const fuel of ['휘발유','경유','등유']) {
      avgBuyByFuel[fuel] = totalQty[fuel]>0 ? Math.round(costByFuel[fuel]/totalQty[fuel]) : null;
    }

    const allExpenses = readJSON(EXPENSES_FILE, []).filter(e => e.month === ym);
    const totalExpense = allExpenses.reduce((s,e)=>s+(e.amount||0), 0);
    const totalRevenue = Object.values(totalSales).reduce((s,v)=>s+v, 0);
    const oilbankSupport = oilbankSupportForMonth(ym);
    const netProfit    = Math.round(totalProfit - totalExpense + oilbankSupport);
    const hasPrices    = prices.length > 0;

    const custFile = path.join(DATA_DIR, `customer_sales_${ym.replace('-','_')}.json`);
    const allCustomers = fs.existsSync(custFile) ? readJSON(custFile, []) : [];

    // 기준가 계산
    const avgBuy = {};
    for (const fuel of ['휘발유','경유','등유']) {
      avgBuy[fuel] = totalQty[fuel]>0 ? costByFuel[fuel]/totalQty[fuel] : 0;
    }
    function custProfit(c) {
      let p=0;
      for (const [fuel, fd] of Object.entries(c.fuels||{})) {
        p += (fd.amount||0) - (fd.qty||0)*(avgBuy[fuel]||0);
      }
      return Math.round(p);
    }
    const expenseTop5 = (() => {
      const m={};
      allExpenses.forEach(e=>{const k=e.subCategory||e.category||'기타';m[k]=(m[k]||0)+(e.amount||0);});
      return Object.entries(m).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([n,a])=>({name:n,amount:a}));
    })();
    const custTop5   = allCustomers.filter(c=>c.payType==='외상').map(c=>({...c,profit:custProfit(c)})).sort((a,b)=>b.totalAmount-a.totalAmount).slice(0,5);
    const cardTop5   = allCustomers.filter(c=>c.payType==='신용카드').map(c=>({...c,profit:custProfit(c)})).sort((a,b)=>b.totalAmount-a.totalAmount).slice(0,5);

    // ── 서버사이드 HTML 빌드 헬퍼 ──────────────────────────────
    const generatedAt = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
    const H  = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const W  = n => n==null?'-':Math.round(n).toLocaleString()+'원';
    const L  = n => n>0?Math.floor(n).toLocaleString()+'L':'-';

    // ── 종합 패널 ────────────────────────────────────────────────
    const cost   = hasPrices ? totalRevenue - Math.round(totalProfit) : null;
    const margin = hasPrices && totalRevenue>0 ? (netProfit/totalRevenue*100).toFixed(1)+'%' : '-';
    const kpi = [
      ['총 매출', W(totalRevenue), ''],
      ['매입원가', W(cost), ''],
      ['영업이익', W(hasPrices?Math.round(totalProfit):null), hasPrices?(totalProfit>=0?'pos':'neg'):''],
      ['지출', W(totalExpense), ''],
      ['오일뱅크 지원금', W(oilbankSupport), oilbankSupport>0?'pos':''],
      ['순이익', W(hasPrices?netProfit:null), hasPrices?(netProfit>=0?'pos':'neg'):''],
      ['순이익률', margin, hasPrices?(netProfit>=0?'pos':'neg'):''],
    ];
    let sumHtml = '<div class="kpi-grid">';
    kpi.forEach(([l,v,c])=>{ sumHtml+=`<div class="kpi-card"><div class="kpi-label">${l}</div><div class="kpi-value ${c}">${v}</div></div>`; });
    sumHtml += '</div>';

    // 유종별 판매
    const FUELS = [['경유','#60a5fa'],['휘발유','#fb923c'],['등유','#4ade80']];
    let salesRows='', totalFuelQty=0;
    for (const [fuel, color] of FUELS) {
      const amt=totalSales[fuel]||0, qty=totalQty[fuel]||0, drums=Math.floor(qty/200);
      totalFuelQty+=qty;
      const avgS=qty>0?Math.round(amt/qty):null, avgB=avgBuyByFuel[fuel];
      const fp=hasPrices?Math.round(profitByFuel[fuel]):null;
      const fpPct=fp!=null&&amt>0?(fp/amt*100).toFixed(1)+'%':'-';
      const fc=fp==null?'':fp>=0?'pos':'neg';
      salesRows+=`<tr><td style="color:${color};">${fuel}</td><td>${qty>0?qty.toLocaleString()+'L <small>('+drums+'드럼)</small>':'-'}</td><td>${avgS?avgS.toLocaleString()+'원':'-'}</td><td>${avgB?avgB.toLocaleString()+'원':'-'}</td><td class="${fc}">${fp!=null?fp.toLocaleString()+'원 <small>('+fpPct+')</small>':'-'}</td></tr>`;
    }
    const totDrums=Math.floor(totalFuelQty/200);
    const tfc=hasPrices?(totalProfit>=0?'pos':'neg'):'';
    const etcAmt=(totalSales.carwash||0)+(totalSales.others||0);
    // 유종 소계 → 세차·유외 이익 → 카드수수료 순으로 쌓아야 합계와 정확히 맞는다
    const fuelProfitSum = hasPrices ? Math.round(profitByFuel.휘발유+profitByFuel.경유+profitByFuel.등유) : null;
    const etcProfit = Math.round(etcAmt - totalOtherCost);
    salesRows+=`<tr><td style="color:#94a3b8;">유종 소계</td><td>${Math.floor(totalFuelQty).toLocaleString()}L <small>(${totDrums}드럼)</small></td><td>-</td><td>-</td><td class="${fuelProfitSum!=null?(fuelProfitSum>=0?'pos':'neg'):''}">${fuelProfitSum!=null?fuelProfitSum.toLocaleString()+'원':'-'}</td></tr>`;
    salesRows+=`<tr><td>세차+유외${totalOtherCost?` <small>(원가 ${totalOtherCost.toLocaleString()}원 차감)</small>`:''}</td><td>-</td><td>-</td><td>-</td><td class="${etcProfit>=0?'pos':'neg'}">${etcProfit.toLocaleString()}원</td></tr>`;
    salesRows+=`<tr><td style="color:#94a3b8;">카드 수수료</td><td>-</td><td>-</td><td>-</td><td class="neg">${totalCardFee?'-'+totalCardFee.toLocaleString()+'원':'-'}</td></tr>`;
    salesRows+=`<tr class="total-row"><td>영업이익 합계</td><td>-</td><td>-</td><td>-</td><td class="${tfc}">${hasPrices?Math.round(totalProfit).toLocaleString()+'원':'-'}</td></tr>`;
    sumHtml+=`<div class="card"><div class="card-head">유종별 판매 현황</div><div style="overflow-x:auto;"><table class="fuel-table"><thead><tr><th>유종</th><th>판매량</th><th>판매가</th><th>매입가</th><th>영업이익</th></tr></thead><tbody>${salesRows}</tbody></table></div>${etcAmt>0?`<div style="padding:8px 12px;font-size:12px;color:#64748b;border-top:1px solid #334155;">세차+유외상품 매출 ${etcAmt.toLocaleString()}원</div>`:''}</div>`;

    // 지출 Top5
    let expTop='<div class="card"><div class="card-head">지출 Top 5 <span class="lnk" onclick="sw(\'expense\')">전체보기 →</span></div>';
    if (expenseTop5.length) {
      const maxA=expenseTop5[0].amount;
      expenseTop5.forEach((e,i)=>{ const bp=maxA>0?(e.amount/maxA*100).toFixed(0):0; expTop+=`<div class="top5-row"><div class="top5-hd"><span class="top5-nm">${i+1}. ${H(e.name)}</span><span class="top5-am">${e.amount.toLocaleString()}원</span></div><div class="bar-bg"><div class="bar-fill" style="width:${bp}%;"></div></div></div>`; });
    } else expTop+='<div class="empty">지출 데이터 없음</div>';
    sumHtml += expTop+'</div>';

    // 고객 Top5
    function t5html(title, list, linkTab) {
      let h=`<div class="card"><div class="card-head">${title} <span class="lnk" onclick="sw('${linkTab}')">전체보기 →</span></div>`;
      if (list.length) {
        list.forEach((c,i)=>{ const cls=(c.profit||0)>=0?'pos':'neg'; const pct=c.totalAmount>0?(c.profit/c.totalAmount*100).toFixed(1)+'' : '-'; h+=`<div class="cust-row"><div class="cust-hd"><span class="cust-nm">${i+1}. ${H(c.name)}</span><span class="cust-am">${Math.round(c.totalAmount).toLocaleString()}원</span></div><div class="cust-dt"><span>${c.totalQty?Math.floor(c.totalQty).toLocaleString()+'L':'-'}</span><span class="${cls}">이익 ${c.profit!=null?c.profit.toLocaleString()+'원':'-'} (${pct}%)</span></div></div>`; });
      } else h+='<div class="empty">데이터 없음</div>';
      return h+'</div>';
    }
    sumHtml += t5html('외상 고객 Top 5', custTop5, 'customer');
    sumHtml += t5html('카드 고객 Top 5', cardTop5, 'customer');

    // ── 지출내역 패널 ───────────────────────────────────────────
    let expHtml = `<div class="sec-lbl">${yy}년 ${mm}월 · 총 ${allExpenses.length}건</div>`;
    if (allExpenses.length) {
      expHtml += `<div class="card"><div class="card-head">총 지출 <span style="color:#f87171;font-weight:700;">${totalExpense.toLocaleString()}원</span></div>`;
      const groups={};
      allExpenses.forEach(e=>{const k=e.subCategory||e.category||'기타';if(!groups[k])groups[k]={amount:0,items:[]};groups[k].amount+=e.amount||0;groups[k].items.push(e);});
      const sorted=Object.entries(groups).sort((a,b)=>b[1].amount-a[1].amount);
      const maxA=sorted[0][1].amount;
      sorted.forEach(([catName,{amount,items}],idx)=>{
        const bp=maxA>0?(amount/maxA*100).toFixed(0):0;
        const cid=`ec${idx}`;
        expHtml+=`<div style="border-bottom:1px solid #0f172a;"><div class="exp-cat-hd" onclick="tgl('${cid}',this)"><span class="exp-cat-nm">▶ ${H(catName)} <small>(${items.length}건)</small></span><span class="exp-cat-am">${amount.toLocaleString()}원</span></div><div style="padding:0 14px 6px;"><div class="bar-bg"><div class="bar-fill" style="width:${bp}%;background:#ef4444;"></div></div></div><div class="exp-items" id="${cid}">`;
        items.sort((a,b)=>b.date.localeCompare(a.date)).forEach(e=>{expHtml+=`<div class="exp-item"><div><div style="font-size:12px;color:#cbd5e1;">${H(e.vendor||'-')}</div><div style="font-size:10px;color:#475569;">${e.date}</div></div><div class="exp-item-a">${(e.amount||0).toLocaleString()}원</div></div>`;});
        expHtml+='</div></div>';
      });
      expHtml+='</div>';
    } else expHtml+='<div class="empty">지출 데이터 없음</div>';

    // ── 고객현황 패널 ────────────────────────────────────────────
    let custHtml='';
    if (allCustomers.length) {
      // 필터별 데이터를 각각 data-* 속성으로 미리 삽입 → JS로 필터링
      const custWithProfit = allCustomers.map(c=>({...c, _profit:custProfit(c)}));
      const makeRows = (list) => list.map((c,i)=>{
        const cp=c._profit, qty=c.totalQty||0;
        const avgS=qty>0?Math.round(c.totalAmount/qty):null;
        const pct=c.totalAmount>0?(cp/c.totalAmount*100).toFixed(1):'-';
        const pc=cp>=0?'pos':'neg';
        const badge=c.payType==='외상'?'<span class="badge-c">외상</span>':c.payType==='신용카드'?'<span class="badge-k">카드</span>':'<span class="badge-h">현금</span>';
        return `<tr><td>${i+1}</td><td title="${H(c.name)}">${H(c.name)}</td><td style="text-align:center;">${badge}</td><td>${qty>0?Math.floor(qty).toLocaleString()+'L':'-'}</td><td>${avgS?avgS.toLocaleString()+'원':'-'}</td><td style="font-weight:600;">${Math.round(c.totalAmount).toLocaleString()}원</td><td class="${pc}" style="font-weight:700;">${cp.toLocaleString()}원</td><td class="${pc}" style="font-size:11px;">${pct}%</td></tr>`;
      }).join('');

      const filters = ['전체','외상','카드','현금'];
      const fBtns = filters.map(f=>`<button class="m-filter${f==='전체'?' active':''}" data-f="${f}" onclick="filterCust('${f}',this)">${f}</button>`).join('');
      const tblHead=`<thead><tr><th>#</th><th>업체명</th><th>구분</th><th>판매량</th><th>판매가</th><th>매출</th><th>영업이익</th><th>이익률</th></tr></thead>`;

      // 각 필터별 rows를 data-rows attribute로 저장
      const filterData = {
        '전체': custWithProfit,
        '외상': custWithProfit.filter(c=>c.payType==='외상'),
        '카드': custWithProfit.filter(c=>c.payType==='신용카드'),
        '현금': custWithProfit.filter(c=>c.payType==='현금'),
      };
      const dataAttrs = filters.map(f=>`data-rows-${f==='전체'?'all':f}="${Buffer.from(JSON.stringify(filterData[f])).toString('base64')}"`).join(' ');

      custHtml=`<div class="filter-bar" id="cust-filter-bar">${fBtns}<span id="cust-count" style="margin-left:auto;font-size:11px;color:#475569;align-self:center;">${custWithProfit.length}개 업체</span></div><div style="overflow-x:auto;"><table class="cust-table" id="cust-tbl">${tblHead}<tbody id="cust-tbody">${makeRows(custWithProfit)}</tbody></table></div>`;

      // Base64로 필터 데이터 저장 (전역 변수로)
      const allB64 = Buffer.from(JSON.stringify(filterData)).toString('base64');
      custHtml+=`<script>var _custData=JSON.parse(atob('${allB64}'));</s`+`cript>`;
    } else {
      custHtml='<div class="empty">고객 데이터 없음</div>';
    }

    const html = `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0">
  <title>미소주유소 ${yy}년 ${mm}월 월간 보고서</title>
  <meta property="og:title" content="미소주유소 ${yy}년 ${mm}월 월간 보고서">
  <meta property="og:description" content="유종별 매출 · 지출내역 · 고객현황 종합보고">
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'Malgun Gothic','맑은 고딕',sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh;font-size:14px;padding-bottom:60px}
    header{background:#1e293b;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #334155;position:sticky;top:0;z-index:20}
    .logo{font-size:15px;font-weight:700;color:#f8fafc}
    .sub{font-size:11px;color:#64748b;text-align:right;line-height:1.4}
    .panel{display:none;padding:12px}
    .panel.active{display:block}
    .tab-nav{position:fixed;bottom:0;left:0;right:0;background:#1e293b;border-top:1px solid #334155;display:flex;z-index:30}
    .tab-nav-btn{flex:1;padding:10px 6px 8px;background:none;border:none;color:#64748b;font-size:11px;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:3px;font-family:inherit}
    .tab-nav-btn .ic{font-size:18px}
    .tab-nav-btn.active{color:#3b82f6;border-top:2px solid #3b82f6}
    .kpi-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:12px}
    .kpi-card{background:#1e293b;border-radius:10px;padding:12px;border:1px solid #334155}
    .kpi-label{font-size:11px;color:#94a3b8;margin-bottom:3px}
    .kpi-value{font-size:16px;font-weight:700;color:#f8fafc;word-break:keep-all}
    .kpi-value.pos{color:#4ade80}.kpi-value.neg{color:#f87171}
    .card{background:#1e293b;border-radius:10px;border:1px solid #334155;margin-bottom:12px;overflow:hidden}
    .card-head{padding:11px 14px 9px;font-size:13px;font-weight:700;color:#94a3b8;border-bottom:1px solid #334155;display:flex;justify-content:space-between;align-items:center}
    .card-head-link{font-size:11px;color:#475569;cursor:pointer;text-decoration:underline}
    .fuel-table{width:100%;border-collapse:collapse;font-size:12px}
    .fuel-table th{padding:7px 8px;text-align:right;color:#94a3b8;font-weight:600;border-bottom:1px solid #334155;white-space:nowrap}
    .fuel-table th:first-child{text-align:left}
    .fuel-table td{padding:8px 8px;text-align:right;border-bottom:1px solid #1e3a5f22;color:#cbd5e1;white-space:nowrap;font-size:12px}
    .fuel-table td:first-child{text-align:left;font-weight:600;color:#f8fafc}
    .fuel-table tr.total-row td{background:#334155;font-weight:700;border-top:1px solid #475569;border-bottom:none}
    .pos{color:#4ade80}.neg{color:#f87171}
    .top5-row{padding:9px 14px;border-bottom:1px solid #0f172a}
    .top5-row:last-child{border-bottom:none}
    .top5-hd{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
    .top5-nm{font-size:13px;font-weight:600;color:#e2e8f0}
    .top5-am{font-size:13px;font-weight:700;color:#60a5fa}
    .bar-bg{background:#334155;border-radius:3px;height:4px}
    .bar-fill{background:#3b82f6;border-radius:3px;height:4px}
    .cust-row{padding:9px 14px;border-bottom:1px solid #0f172a}
    .cust-row:last-child{border-bottom:none}
    .cust-hd{display:flex;justify-content:space-between;align-items:center;margin-bottom:3px}
    .cust-nm{font-size:13px;font-weight:600;color:#e2e8f0}
    .cust-am{font-size:13px;font-weight:700;color:#f8fafc}
    .cust-dt{font-size:11px;color:#64748b;display:flex;gap:8px;flex-wrap:wrap;margin-top:2px}
    .exp-cat-hd{padding:10px 14px;display:flex;justify-content:space-between;align-items:center;cursor:pointer}
    .exp-cat-nm{font-size:13px;font-weight:700;color:#e2e8f0}
    .exp-cat-am{font-size:13px;font-weight:700;color:#f87171}
    .exp-items{display:none;background:#0f172a}
    .exp-items.open{display:block}
    .exp-item{padding:7px 14px 7px 24px;display:flex;justify-content:space-between;border-top:1px solid #1e293b}
    .exp-item-l{font-size:12px;color:#94a3b8}
    .exp-item-d{font-size:10px;color:#475569}
    .exp-item-a{font-size:12px;color:#fca5a5;font-weight:600;white-space:nowrap}
    .filter-bar{padding:8px 12px;display:flex;gap:6px;border-bottom:1px solid #334155;background:#1e293b;flex-wrap:wrap}
    .m-filter{padding:4px 12px;border-radius:16px;border:1px solid #475569;background:transparent;color:#94a3b8;font-size:12px;cursor:pointer}
    .m-filter.active{background:#3b82f6;border-color:#3b82f6;color:#fff;font-weight:600}
    .cust-table{width:100%;border-collapse:collapse;font-size:12px}
    .cust-table th{padding:7px 8px;text-align:right;color:#94a3b8;font-weight:600;border-bottom:1px solid #334155;white-space:nowrap;background:#0f172a}
    .cust-table th:nth-child(1),.cust-table th:nth-child(2){text-align:center}
    .cust-table td{padding:8px 8px;text-align:right;border-bottom:1px solid #1e293b;color:#cbd5e1;white-space:nowrap;font-size:12px}
    .cust-table td:nth-child(1){text-align:center;color:#475569;font-size:11px}
    .cust-table td:nth-child(2){text-align:left;font-weight:600;color:#f8fafc;max-width:120px;overflow:hidden;text-overflow:ellipsis}
    .badge-c{background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:8px;font-size:10px;font-weight:600}
    .badge-k{background:#fce7f3;color:#9d174d;padding:1px 6px;border-radius:8px;font-size:10px;font-weight:600}
    .badge-h{background:#f3f4f6;color:#374151;padding:1px 6px;border-radius:8px;font-size:10px;font-weight:600}
    .lnk{font-size:11px;color:#475569;cursor:pointer;text-decoration:underline;font-weight:400}
    .empty{padding:24px;text-align:center;color:#475569;font-size:13px}
    .sec-lbl{padding:6px 12px 2px;font-size:11px;color:#475569}
    @media(max-width:360px){.kpi-value{font-size:14px}}
  </style>
</head>
<body>
<header>
  <div class="logo">⛽ 미소주유소</div>
  <div class="sub">${yy}년 ${mm}월 보고서<br><span style="font-size:10px;">${generatedAt}</span></div>
</header>
<!-- 서버에서 완전히 렌더링된 패널 -->
<div id="panel-summary" class="panel active">${sumHtml}</div>
<div id="panel-expense"  class="panel">${expHtml}</div>
<div id="panel-customer" class="panel">${custHtml}</div>
<nav class="tab-nav">
  <button class="tab-nav-btn active" onclick="sw('summary')"><span class="ic">📊</span>종합</button>
  <button class="tab-nav-btn"        onclick="sw('expense')"><span class="ic">💰</span>지출내역</button>
  <button class="tab-nav-btn"        onclick="sw('customer')"><span class="ic">👥</span>고객현황</button>
</nav>
<script>
/* 탭 전환 및 지출 펼치기만 JS로 처리 (데이터 렌더링은 서버에서 완료) */
function sw(tab){
  ['summary','expense','customer'].forEach(function(t){
    document.getElementById('panel-'+t).classList.toggle('active',t===tab);
  });
  var tabs=['summary','expense','customer'];
  document.querySelectorAll('.tab-nav-btn').forEach(function(b,i){b.classList.toggle('active',tabs[i]===tab);});
}
function tgl(id,btn){
  var el=document.getElementById(id);
  var op=el.classList.toggle('open');
  var nm=btn.querySelector('.exp-cat-nm');
  if(nm)nm.textContent=(op?'▼':'▶')+nm.textContent.slice(1);
}
/* 고객 필터 (서버 렌더링 데이터 기반) */
function filterCust(f,btn){
  document.querySelectorAll('.m-filter').forEach(function(b){b.classList.remove('active');});
  if(btn)btn.classList.add('active');
  if(typeof _custData==='undefined')return;
  var map={'전체':'전체','외상':'외상','카드':'카드','현금':'현금'};
  var list=_custData[f]||_custData['전체']||[];
  var tbody=document.getElementById('cust-tbody');
  var cnt=document.getElementById('cust-count');
  if(cnt)cnt.textContent=list.length+'개 업체';
  if(!tbody)return;
  var W=function(n){return n==null?'-':Math.round(n).toLocaleString()+'원';};
  var rows=list.map(function(c,i){
    var cp=c._profit||0,qty=c.totalQty||0;
    var avgS=qty>0?Math.round(c.totalAmount/qty):null;
    var pct=c.totalAmount>0?(cp/c.totalAmount*100).toFixed(1):'-';
    var pc=cp>=0?'pos':'neg';
    var badge=c.payType==='외상'?'<span class="badge-c">외상</span>':c.payType==='신용카드'?'<span class="badge-k">카드</span>':'<span class="badge-h">현금</span>';
    return '<tr><td>'+(i+1)+'</td><td>'+c.name+'</td><td style="text-align:center;">'+badge+'</td><td>'+(qty>0?Math.floor(qty).toLocaleString()+'L':'-')+'</td><td>'+(avgS?avgS.toLocaleString()+'원':'-')+'</td><td style="font-weight:600;">'+Math.round(c.totalAmount).toLocaleString()+'원</td><td class="'+pc+'" style="font-weight:700;">'+cp.toLocaleString()+'원</td><td class="'+pc+'" style="font-size:11px;">'+pct+'%</td></tr>';
  });
  tbody.innerHTML=rows.join('');
}
</script>
</body>
</html>`;

    const filename = encodeURIComponent(`미소주유소_${yy}년${mm}월_보고서.html`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    res.send(html);
  } catch(e) {
    res.status(500).send('보고서 생성 오류: ' + e.message);
  }
});

// ── 서버 IP 조회 (모바일 공유용) ──────────────────────────────
app.get('/api/server-info', (req, res) => {
  const os = require('os');
  const ifaces = os.networkInterfaces();
  let localIP = 'localhost';
  // 192.168.x.x(가정용WiFi) > 10.x.x.x > 기타 순으로 우선
  const candidates = [];
  for (const iface of Object.values(ifaces)) {
    for (const alias of iface) {
      if (alias.family !== 'IPv4' || alias.internal) continue;
      if (alias.address.startsWith('169.254.')) continue; // APIPA 제외
      candidates.push(alias.address);
    }
  }
  const wifi = candidates.find(ip => ip.startsWith('192.168.'))
            || candidates.find(ip => ip.startsWith('10.'))
            || candidates[0];
  if (wifi) localIP = wifi;
  res.json({ ok: true, ip: localIP, port: PORT, version });
});

// ── 모바일용 일마감 월별 데이터 ───────────────────────────────
app.get('/api/daily-summary', (req, res) => {
  const year  = parseInt(req.query.year)  || new Date().getFullYear();
  const month = parseInt(req.query.month) || new Date().getMonth() + 1;
  const ym    = `${year}-${String(month).padStart(2,'0')}`;

  const days = [];
  if (fs.existsSync(DAILY_DIR)) {
    fs.readdirSync(DAILY_DIR)
      .filter(f => f.startsWith(ym) && f.endsWith('.json'))
      .sort()
      .forEach(f => {
        const d = readJSON(path.join(DAILY_DIR, f), {});
        if (d.bos) days.push(d);
      });
  }

  const prices = readJSON(PURCHASE_PRICES_FILE, []);
  function getFifoPrice(date, fuel) {
    const list = prices.filter(p => p.fuel === fuel && p.date <= date);
    return list.length ? list[list.length - 1].price : 0;
  }

  const result = days.map(d => {
    const bos = d.bos;
    let profit = null;
    if (prices.length > 0 && bos) {
      profit = 0;
      ['휘발유', '경유', '등유'].forEach(fuel => {
        const f = bos.fuels?.[fuel];
        const buy = getFifoPrice(bos.date, fuel);
        if (f && buy) profit += f.amount - f.qty * buy;
      });
      profit += (bos.carwash?.amount || 0);
      profit += (bos.others?.amount  || 0) - (d.otherCost || 0);
      profit -= (d.card?.totalFee    || 0);
      profit = Math.round(profit);
    }
    return {
      date:   bos?.date,
      fuels:  bos?.fuels,
      carwash: bos?.carwash,
      others:  bos?.others,
      profit,
    };
  });

  res.json({ ok: true, year, month, days: result });
});

// ── 완료 상태 (거래명세서/이메일/세금계산서) ──────────────────────
app.get('/api/completion', (req, res) => {
  const year  = req.query.year  || new Date().getFullYear();
  const month = req.query.month || (new Date().getMonth() + 1);
  const all   = readJSON(COMPLETION_FILE, {});
  const key   = `${year}-${String(month).padStart(2, '0')}`;
  const def   = { statements: [], emails: [], taxInvoices: [] };
  res.json({ ok: true, completion: all[key] || def });
});

app.post('/api/completion', (req, res) => {
  const { year, month, completion } = req.body;
  if (!year || !month || !completion) return res.json({ ok: false, error: '잘못된 요청' });
  const all = readJSON(COMPLETION_FILE, {});
  const key = `${year}-${String(month).padStart(2, '0')}`;
  all[key]  = completion;
  fs.writeFileSync(COMPLETION_FILE, JSON.stringify(all, null, 2));
  res.json({ ok: true });
});

// ── 전역 에러 핸들러 (try-catch 없는 핸들러 오류 포착) ────────
// ══════════════════════════════════════════════════════════════
// 자료 올리기 (통합 업로드) — 파일 종류를 자동 판별해 관련 화면 전부에 반영
// ══════════════════════════════════════════════════════════════
const { detectUploadType, DEFAULT_CARD_TERMINALS } = require('./lib/uploadDetector');
const CARD_TERMINALS_FILE = path.join(DATA_DIR, 'card_terminals.json');   // { 단말기번호: 'easyshop'|'nice' }

function cardTerminalMap() { return { ...DEFAULT_CARD_TERMINALS, ...readJSON(CARD_TERMINALS_FILE, {}) }; }

function rememberTerminals(terminals, source) {
  if (!terminals?.length) return;
  const saved = readJSON(CARD_TERMINALS_FILE, {});
  terminals.forEach(t => { if (!DEFAULT_CARD_TERMINALS[t]) saved[t] = source; });
  writeJSON(CARD_TERMINALS_FILE, saved);
}

// 카드 파일 출처 결정: 통합거래조회 = 나이스 양식, 매출자료 = 단말기번호로 구분
// → 'easyshop' | 'nice' | null(사용자 선택 필요)
function resolveCardSource(det) {
  if (det.type === 'card-integrated') return 'nice';
  const map = cardTerminalMap();
  const srcs = new Set((det.terminals || []).map(t => map[t]).filter(Boolean));
  const unknown = (det.terminals || []).filter(t => !map[t]);
  if (srcs.size === 1 && !unknown.length) return [...srcs][0];
  if (!srcs.size && det.range?.to && det.range.to < NICE_START_DATE) return 'easyshop';   // 나이스 사용 전
  return null;
}

const CARD_SOURCE_NAME = { easyshop: '이지샵 (세차·유외)', nice: '나이스 (유류)' };

// 판별된 파일 1개 처리 → { ok, targets[], warnings[], months?, dates? , error?, needsChoice? }
async function ingestDetected(file, det, opts = {}) {
  const r = { ok: true, targets: [], warnings: [], months: [], dates: [] };
  const addMonths = range => { if (range) r.dates.push(range.from, range.to); };
  switch (det.type) {
    case 'bos-sales': {
      const d = await ingestBosDaily(file);
      r.targets.push(`일마감 ${d.count}일`);
      d.customerMonths.forEach(ym => r.targets.push(`고객판매현황 ${ym}`));
      r.warnings.push(...d.warnings);
      if (d.arAuto?.text) r.targets.push(d.arAuto.text);
      const v = await ingestBosVendors(file);
      v.savedMonths.forEach(ym => r.targets.push(`거래명세서·미수 ${ym}`));
      r.warnings.push(...v.warnings);
      r.months = [...new Set([...d.customerMonths, ...v.savedMonths])];
      addMonths(d.range);
      break;
    }
    case 'bos-integrated': {
      const d = await ingestBosDaily(file);
      r.targets.push(`일마감 ${d.count}일`);
      d.customerMonths.forEach(ym => r.targets.push(`고객판매현황 ${ym}`));
      r.warnings.push(...d.warnings, '이 형식(거래내역)은 업체명 칸이 달라 거래명세서·미수에는 반영되지 않습니다. 거래명세서용은 "판매전표 상세조회"로 받아 주세요.');
      addMonths(d.range);
      break;
    }
    case 'card-sales':
    case 'card-integrated': {
      const source = opts.cardSource || resolveCardSource(det);
      if (!source) {
        return { ok: false, needsChoice: 'card-source', terminals: det.terminals,
                 targets: [], warnings: [`처음 보는 단말기(${(det.terminals || []).join(', ') || '번호 없음'})입니다. 이지샵/나이스 중 골라 주세요.`] };
      }
      if (opts.cardSource) rememberTerminals(det.terminals, source);
      const c = await ingestCard(file, source);
      r.targets.push(`일마감 카드 ${CARD_SOURCE_NAME[source]} ${c.count}일`);
      if (c.arAuto?.text) r.targets.push(c.arAuto.text);
      r.cardSource = source;
      addMonths(c.range);
      break;
    }
    case 'bank': {
      const b = ingestBank(file);
      r.targets.push(`지출목록 ${b.count}건`, `미수 입금 ${b.ar.count}건`, `카드사 입금 대사 ${b.cardDeposits.dateCount}일`);
      r.warnings.push(...b.warnings);
      r.months = b.months;
      break;
    }
    case 'tank': {
      const t = ingestTank(file);
      r.targets.push(`탱크 실재고 ${t.count}일 (${t.from} ~ ${t.to})`);
      break;
    }
    case 'orders': {
      const o = ingestOrders(file);
      r.targets.push(`입고이력 신규 ${o.count}건${o.skipped ? ` (이미 있는 ${o.skipped}건 제외)` : ''}`);
      break;
    }
    case 'deposit-bos': {
      const x = ingestDepositBos(file);
      r.targets.push(`입금검증 BOS 시재 ${x.count}건`);
      break;
    }
    case 'subsidy-settlement': {
      const x = await ingestSubsidySettlement(file);
      r.targets.push(`유가보조 정산 ${x.count}행 (새로 ${x.added}행, 결제일 ${x.range.from} ~ ${x.range.to})`);
      r.targets.push(...x.lines);
      if (!x.results.length) r.warnings.push('이 파일에는 유가보조 업체(하나 3곳·한누리투어) 정산이 없습니다. 정산은 이용 다음 달 중순(하나 11~12일, 한누리투어 18~23일)쯤 들어옵니다.');
      x.results.filter(p => p.r.status === 'mismatch').forEach(p => r.warnings.push(`${p.name} ${p.ym}: 정산과 BOS 건수·주유량이 안 맞아 카드 승인 기준으로 둡니다 — BOS 확인 필요`));
      // 미수: "업체 · 주유분(유가보조)" 줄에 정산 금액 반영 (이 파일에 든 이용월만)
      {
        const yms = new Set(x.results.map(p => p.ym));
        for (const d of arSubsidyDeposits().filter(d => yms.has(d.monthAssign[0].month))) {
          const [y, m] = d.monthAssign[0].month.split('-');
          const name = d.matchedVendor.replace(require('./lib/arLedger').SUBSIDY_SUFFIX, '');
          const res = arSubsidyMonth(getVendors(y, m).find(v => v.name === name), d.monthAssign[0].month);
          const diff = d.amount - (res?.charge || 0);
          const line = `미수 ${name} ${Number(m)}월 주유분: 외상 ${(res?.charge || 0).toLocaleString()} ← 정산 ${d.amount.toLocaleString()}${diff ? ` (차이 ${diff > 0 ? '+' : ''}${diff.toLocaleString()})` : ' 받음 처리'}`;
          (diff ? r.warnings : r.targets).push(line);
        }
      }
      break;
    }
    case 'ar-bos-receipts': {
      const x = await ingestArBosReceipts(file);
      r.targets.push(`미수 BOS 입금등록 ${x.count}건 (${x.range.from} ~ ${x.range.to})`);
      break;
    }
    case 'deposit-easy': {
      const x = ingestDepositEasy(file);
      r.targets.push(`입금검증 이지샵 입금 ${x.count}건`);
      break;
    }
    case 'management':
      return { ok: false, skipped: true, targets: [], warnings: ['마감자료는 입고이력·FIFO 단가 전체를 교체하므로 자동 반영하지 않습니다. 일마감 → 입고이력의 "마감자료 업로드"를 쓰세요.'] };
    case 'customers':
      return { ok: false, skipped: true, targets: [], warnings: ['고객등록 양식은 월마감 → 고객 관리 탭의 "Excel 가져오기"로 올려 주세요.'] };
    default:
      return { ok: false, skipped: true, targets: [], warnings: ['어떤 자료인지 알 수 없는 파일입니다. 해당 탭의 개별 업로드 버튼을 쓰세요.'] };
  }
  return r;
}

// POST /api/upload/auto  files[] — 여러 파일 한꺼번에
app.post('/api/upload/auto', upload.array('files', 20), async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.json({ ok: false, error: '파일이 없습니다. (엑셀 .xlsx/.xls만 받습니다)' });
  // BOS → 카드 → 그 밖 순서로 처리 (카드 대사가 BOS를 먼저 보도록)
  const rank = { 'bos-sales': 0, 'bos-integrated': 0, 'card-sales': 1, 'card-integrated': 1 };
  const detected = [];
  for (const f of files) {
    try { detected.push({ f, det: await detectUploadType(f.path) }); }
    catch (e) { detected.push({ f, det: { type: 'error', label: '파일 열기 실패' }, error: e.message }); }
  }
  detected.sort((a, b) => (rank[a.det.type] ?? 2) - (rank[b.det.type] ?? 2));

  const results = [];
  for (const { f, det, error } of detected) {
    const base = { file: uploadOriginalName(f), saved: path.basename(f.path), type: det.type, label: det.label, range: det.range || null };
    if (error) { results.push({ ...base, ok: false, error }); continue; }
    try { results.push({ ...base, ...(await ingestDetected(f, det)) }); }
    catch (e) { results.push({ ...base, ok: false, error: e.message, targets: [], warnings: [] }); }
  }
  res.json({ ok: true, results });
});

// POST /api/upload/auto/resolve { saved, cardSource } — 단말기 선택이 필요했던 카드 파일 마저 처리
app.post('/api/upload/auto/resolve', async (req, res) => {
  const { saved, cardSource } = req.body || {};
  if (!/^upload_\d+\.xlsx$/.test(saved || '') || !['easyshop', 'nice'].includes(cardSource)) {
    return res.status(400).json({ ok: false, error: '잘못된 요청입니다.' });
  }
  const filePath = path.join(UPLOADS_DIR, saved);
  if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, error: '업로드 파일을 찾을 수 없습니다. 다시 올려 주세요.' });
  try {
    const det  = await detectUploadType(filePath);
    const file = { path: filePath, originalname: Buffer.from(req.body.file || saved, 'utf8').toString('latin1') };
    const r = await ingestDetected(file, det, { cardSource });
    res.json({ ok: true, result: { file: req.body.file || saved, saved, type: det.type, label: det.label, range: det.range || null, ...r } });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// GET /api/upload/status — 자료별 최신 기간 + 마지막 업로드
// 유가보조 정산 매칭 결과 (업체별, 건별 대조 포함)
app.get('/api/subsidy/match', (req, res) => {
  try {
    const ym = `${req.query.year}-${String(req.query.month).padStart(2, '0')}`;
    const { describeMatch } = require('./lib/subsidyMatcher');
    const vendors = [...SUBSIDY_CARD_VENDORS].map(name => {
      const r = subsidyMonthMatch(name, ym);
      return { name, status: r.status, text: describeMatch(name, r), candidates: r.candidates, candAmount: r.candAmount,
               settleCount: r.settleCount, settleLiters: r.settleLiters, settleAmount: r.settleAmount,
               matchedAmount: r.matchedAmount, amountDiff: r.amountDiff, excluded: r.excluded,
               cardDiffs: r.cardDiffs.map(d => ({ date: d.tx.date, vehicle: d.tx.vehicle, approvalNo: d.tx.approvalNo, bos: d.tx.amount, card: d.cardAmount, diff: d.diff })),
               settlements: r.settlements };
    });
    res.json({ ok: true, ym, vendors });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/upload/status', (req, res) => {
  try {
    const { getDataStatus } = require('./lib/consistencyCheck');
    res.json({ ok: true, ...getDataStatus({ dataDir: DATA_DIR }), recent: readJSON(UPLOAD_LOG_FILE, []).slice(-15).reverse() });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ── 정합성 점검 ───────────────────────────────────────────────
// 지금 데이터로 거래명세서를 만들면 나올 업체별 총합계 (/api/generate와 같은 경로)
function expectedStatementTotals(ym) {
  const [year, month] = ym.split('-');
  const vendors   = getVendors(year, month);
  const customers = readJSON(CUSTOMERS_FILE, []);
  const merges    = getStatementMerges(year, month);
  const out = new Map();
  for (const raw of vendors) {
    if (merges[raw.name]) continue;   // 다른 업체 명세서에 합산되는 업체
    const v0 = withStatementCard(raw);
    if (!v0?.hasCredit) continue;
    let v = buildStatementVendor(v0, vendors, merges);
    if (isStatementNonFuelOnly(v.name)) v = filterStatementScope(v, statementScopeOf(v.name, customers));
    if (!v.hasCredit) continue;
    out.set(v.name, { total: (v.txs || []).reduce((s, t) => s + (Number(t.amount) || 0), 0) });
  }
  return out;
}

// 생성된 거래명세서 첫 시트의 "총합계" 판매금액(P열)
async function readStatementTotal(filePath) {
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(filePath);
    // 업체별 추가 시트(제론텍 등)가 앞에 올 수 있으므로 출력방법 시트 중 첫 번째 기준
    const { ALL_PRINT_METHODS } = require('./lib/statementGenerator');
    const ws = wb.worksheets.find(w => ALL_PRINT_METHODS.includes(w.name)) || wb.worksheets[0];
    let total = null;
    ws.eachRow(row => { if (String(row.getCell(1).value || '').trim() === '총합계') total = Number(row.getCell(16).value) || 0; });
    return total;
  } catch (_) { return null; }
}

function arAllocationSummary() {
  const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
  const arMatrix = buildArMatrix(DATA_DIR);
  const alloc    = allocateArDeposits(arMatrix, loadArDepositsWithCards(), loadArManualPaidSet(), loadArDiscountVendors());
  const profiles = loadArProfiles();
  return [...arMatrix.byVendor.keys()].map(name => {
    const months = alloc[name]?.months || [];
    annotateArStatus(months, profiles[name], alloc[name]?.unresolved || []);
    return { name, months };
  });
}

// GET /api/statements/stale?year=&month= — 지금 데이터와 다른 거래명세서 파일 (발행 목록 배지용)
app.get('/api/statements/stale', async (req, res) => {
  try {
    const ym = `${req.query.year}-${String(req.query.month).padStart(2, '0')}`;
    if (!/^\d{4}-\d{2}$/.test(ym)) return res.status(400).json({ ok: false, error: 'year, month 필요' });
    const { findStaleStatements } = require('./lib/consistencyCheck');
    const { stale } = await findStaleStatements({ outputDir: OUTPUT_DIR, expectedStatements: expectedStatementTotals, readStatementTotal }, ym);
    res.json({ ok: true, stale });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// GET /api/consistency?month=YYYY-MM (없으면 이번 달)
app.get('/api/consistency', async (req, res) => {
  try {
    const now = new Date();
    const ym = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const { runConsistency } = require('./lib/consistencyCheck');
    const result = await runConsistency({
      dataDir: DATA_DIR, outputDir: OUTPUT_DIR,
      expectedStatements: expectedStatementTotals, readStatementTotal, arSummary: arAllocationSummary,
    }, ym);
    res.json({ ok: true, ...result });
  } catch (e) {
    console.error('[consistency]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});


// ══════════════════════════════════════════════════════════════
// 미수 — 업체별 점검 (결제 특징 확인·수정·확정)
// ══════════════════════════════════════════════════════════════
const AR_PROFILE_FIELDS = ['payType', 'payers', 'lagMonths', 'discount', 'payGroup', 'noteKeywords', 'installments', 'memo', 'confirmed', 'cutoffDay', 'payDay', 'splitNonFuel', 'splitDelivery', 'balanceMode', 'openingBalance', 'fuelDiscountPerL'];

app.get('/api/ar/profiles', (req, res) => {
  try { res.json({ ok: true, profiles: loadArProfiles(), ignore: readJSON(AR_IGNORE_FILE, DEFAULT_AR_IGNORE) }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// 통장 비고로 다시 학습 (점검 화면에서 고친 업체는 그대로)
app.post('/api/ar/profiles/relearn', (req, res) => {
  try {
    const { profiles, learned } = learnArProfiles();
    res.json({ ok: true, vendors: Object.keys(profiles).length, learned: learned.filter(a => a.vendor).length });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// POST /api/ar/profile { name, patch: { payType, payers, lagMonths, discount, payGroup, noteKeywords, memo, confirmed } }
app.post('/api/ar/profile', (req, res) => {
  try {
    const { name, patch } = req.body || {};
    if (!name || !patch) return res.status(400).json({ ok: false, error: 'name, patch 필요' });
    const all = loadArProfiles();
    const cur = all[name] || { payType: null, payers: [], lagMonths: null, discount: null, payGroup: null, noteKeywords: [], stats: {} };
    for (const k of AR_PROFILE_FIELDS) if (k in patch) cur[k] = patch[k];
    if (!['bank', 'card', 'other', null].includes(cur.payType)) return res.status(400).json({ ok: false, error: '결제방식 값 오류' });
    if (cur.lagMonths && !(Array.isArray(cur.lagMonths) && cur.lagMonths.length === 2 && cur.lagMonths.every(n => Number.isInteger(n) && n >= 0 && n <= 12)))
      return res.status(400).json({ ok: false, error: '입금 시기는 0~12개월' });
    for (const [k, max, label] of [['cutoffDay', 27, '마감일'], ['payDay', 28, '입금일']]) {
      if (cur[k] === '' || cur[k] === 0) cur[k] = null;
      if (cur[k] != null && !(Number.isInteger(cur[k]) && cur[k] >= 1 && cur[k] <= max))
        return res.status(400).json({ ok: false, error: `${label}은 1~${max}일` });
    }
    if (cur.openingBalance != null && cur.openingBalance !== '') {
      cur.openingBalance = Math.round(Number(String(cur.openingBalance).replace(/,/g, '')));
      if (!Number.isFinite(cur.openingBalance)) return res.status(400).json({ ok: false, error: '이월 잔액은 숫자로' });
    }
    if (cur.fuelDiscountPerL === '' || cur.fuelDiscountPerL === 0) cur.fuelDiscountPerL = null;
    if (cur.fuelDiscountPerL != null && !(Number(cur.fuelDiscountPerL) > 0 && Number(cur.fuelDiscountPerL) <= 500))
      return res.status(400).json({ ok: false, error: '유류 L당 할인은 1~500원' });
    if (cur.fuelDiscountPerL != null) cur.fuelDiscountPerL = Number(cur.fuelDiscountPerL);
    cur.edited = true;
    all[name] = cur;
    writeJSON(AR_PROFILES_FILE, all);
    res.json({ ok: true, profile: cur });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/ar/ignore-payers', (req, res) => {
  try {
    const list = (req.body?.patterns || []).map(String).map(s => s.trim()).filter(Boolean);
    for (const p of list) { try { new RegExp(p); } catch (_) { return res.status(400).json({ ok: false, error: `잘못된 패턴: ${p}` }); } }
    writeJSON(AR_IGNORE_FILE, list);
    res.json({ ok: true, patterns: list });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// 입금 한 건 직접 배정 — POST /api/ar/assign { depositId, vendor, months:[{month,amount}] } | { depositId, ignore:true } | { depositId, clear:true }
app.post('/api/ar/assign', (req, res) => {
  try {
    const { depositId, vendor, months, ignore, clear } = req.body || {};
    const list = readJSON(AR_DEPOSITS_FILE, []);
    const dep = list.find(d => d.id === depositId);
    if (!dep) return res.status(404).json({ ok: false, error: '해당 입금 건을 찾을 수 없습니다.' });
    if (clear) {
      Object.assign(dep, { matchedVendor: null, manual: false, monthAssign: null, ignoredManual: false });
    } else if (ignore) {
      Object.assign(dep, { matchedVendor: null, manual: true, monthAssign: null, ignoredManual: true, splits: [] });
    } else {
      if (!vendor) return res.status(400).json({ ok: false, error: 'vendor 필요' });
      const ms = Array.isArray(months) ? months.filter(m => /^\d{4}-\d{2}$/.test(m.month) && Number(m.amount) > 0) : [];
      const splitTotal = (dep.splits || []).reduce((s, x) => s + x.amount, 0);
      if (ms.length && Math.abs(ms.reduce((s, m) => s + Number(m.amount), 0) - (dep.amount - splitTotal)) > 1)
        return res.status(400).json({ ok: false, error: '달별 금액 합계가 입금액과 다릅니다.' });
      Object.assign(dep, { matchedVendor: vendor, manual: true, score: 1, ignoredManual: false,
        monthAssign: ms.length ? ms.map(m => ({ month: m.month, amount: Number(m.amount) })) : null });
      // 이 입금자명을 업체 입금자명으로 기억 (다음부터 자동)
      const all = loadArProfiles();
      const { stripBankSuffix } = require('./lib/bankExpenseParser');
      const payer = stripBankSuffix(dep.payer);
      if (all[vendor] && payer && !all[vendor].payers.includes(payer)) {
        all[vendor].payers.push(payer);
        writeJSON(AR_PROFILES_FILE, all);
      }
    }
    writeJSON(AR_DEPOSITS_FILE, list);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// 업체 확정 — 지금 화면에 보이는 배정(비고·자동)을 사람 확정으로 고정하고 프로필 confirmed
app.post('/api/ar/confirm-vendor', (req, res) => {
  try {
    const { name, confirmed = true } = req.body || {};
    if (!name) return res.status(400).json({ ok: false, error: 'name 필요' });
    const all = loadArProfiles();
    all[name] = { ...(all[name] || { payers: [], noteKeywords: [] }), confirmed: !!confirmed, edited: true };
    writeJSON(AR_PROFILES_FILE, all);
    let frozen = 0;
    if (confirmed) {
      const effective = new Map(loadArDepositsWithCards().filter(d => !d.isCard && !d.isExtra).map(d => [d.id, d]));
      const list = readJSON(AR_DEPOSITS_FILE, []);
      for (const d of list) {
        const e = effective.get(d.id);
        if (!e || e.matchedVendor !== name || !e.monthAssign?.length || (d.manual && d.monthAssign)) continue;
        d.matchedVendor = name; d.manual = true; d.score = 1; d.monthAssign = e.monthAssign;
        if (e.splits?.length && !(d.splits || []).some(s => s.manual)) d.splits = e.splits.map(s => ({ ...s, manual: true }));
        frozen++;
      }
      writeJSON(AR_DEPOSITS_FILE, list);
    }
    res.json({ ok: true, frozen });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// 업체별 점검 상세 — GET /api/ar/vendor-review?name=
app.get('/api/ar/vendor-review', (req, res) => {
  try {
    const name = req.query.name;
    const { buildArMatrix, allocateArDeposits } = require('./lib/arLedger');
    const { normName, monthDiff } = require('./lib/arLearn');
    const { vendorSimilarity } = require('./lib/bankExpenseParser');
    const arMatrix = buildArMatrix(DATA_DIR);
    if (!arMatrix.byVendor.has(name)) return res.status(404).json({ ok: false, error: '외상 거래가 없는 업체입니다.' });
    const deposits = loadArDepositsWithCards();
    const alloc = allocateArDeposits(arMatrix, deposits, loadArManualPaidSet(), loadArDiscountVendors())[name];
    const profiles = loadArProfiles();
    const profile = profiles[name] || null;
    annotateArStatus(alloc.months, profile, alloc.unresolved);

    const mine = deposits.filter(d => d.matchedVendor === name || (d.splits || []).some(s => s.vendorName === name));
    // 후보: 업체가 안 정해졌거나 확인 필요인 입금 중 이름이 비슷하거나, 금액이 남은 달 외상과 비슷한 것
    const n = normName(name);
    const openMonths = alloc.months.filter(m => m.remaining > AR_DONE_TOL);
    const payers = new Set((profile?.payers || []).map(normName));
    const candidates = deposits.filter(d => !d.isCard && !d.isExtra && !d.ignored && (!d.matchedVendor || d.needsReview) && !mine.includes(d))
      .map(d => {
        const pn = normName(d.payer);
        const nameScore = payers.has(pn) ? 1 : vendorSimilarity(pn, n);
        const near = openMonths.find(m => Math.abs(m.remaining - d.amount) <= Math.max(1000, m.remaining * 0.03)
          && monthDiff(m.month, d.month) >= 0 && monthDiff(m.month, d.month) <= 4);
        return { d, nameScore, near: near?.month || null };
      })
      .filter(x => x.nameScore >= 0.6 || (x.near && !x.d.matchedVendor))   // 금액만 비슷한 건 업체 모르는 입금만
      .sort((a, b) => (b.nameScore - a.nameScore) || a.d.date.localeCompare(b.d.date))
      .slice(0, 40)
      .map(x => ({ ...x.d, nameScore: x.nameScore, nearMonth: x.near }));

    // 잔액 관리 업체: 아직 어느 업체에도 안 붙은 현장 카드결제(판매와 안 맞는 결제 = 외상 결제) — 이 업체 결제로 기록할 후보
    const balanceCards = alloc.balanceMode
      ? listUnmatchedCardPayments().filter(c => c.amount >= 100000 && c.date >= alloc.months[0]?.month).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40)
      : [];
    res.json({ ok: true, name, profile, months: alloc.months, allocations: alloc.allocations, unresolved: alloc.unresolved,
      balanceMode: !!alloc.balanceMode, openingBalance: alloc.openingBalance || 0, openingLeft: alloc.openingLeft || 0, balanceCards,
      deposits: mine, candidates, otherVendors: [...arMatrix.byVendor.keys()].sort((a, b) => a.localeCompare(b, 'ko')) });
  } catch (e) {
    console.error('[ar/vendor-review]', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.use((err, req, res, next) => {
  console.error('[Express Error]', req.method, req.path, err.message);
  res.status(500).json({ ok: false, error: '서버 오류: ' + err.message });
});

// 처리되지 않은 Promise 거부 로그
process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});

// ── 입금검증 ─────────────────────────────────────────────────────
const DEPOSIT_BOS_FILE  = path.join(DATA_DIR, 'deposit_bos.json');
const DEPOSIT_EASY_FILE = path.join(DATA_DIR, 'deposit_easy.json');

// BOS 시재현황 업로드
// BOS 시재현황 → deposit_bos.json (입금검증 탭, 전체 교체) → { count, cards, from, to }
function ingestDepositBos(file) {
  const { parseBosDeposit } = require('./lib/depositVerifyParser');
  const data = parseBosDeposit(file.path);
  if (!data.length) throw new Error('BOS 시재현황 파싱 실패. 파일 형식 확인 요망.');
  writeJSON(DEPOSIT_BOS_FILE, data);
  const cards = [...new Set(data.map(r => r.card))];
  const allDates = data.map(r => r.date).filter(Boolean).sort();
  const from = allDates[0], to = allDates[allDates.length - 1];
  logUpload(file, 'deposit-bos', [`입금검증 BOS 시재 ${data.length}건`], [], { from, to });
  return { count: data.length, cards, from, to };
}

app.post('/api/deposit/upload-bos', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    res.json({ ok: true, ...ingestDepositBos(req.file) });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// 이지샵 입금내역 업로드 (여러 파일 → 누적 저장)
// 이지샵 입금내역 → deposit_easy.json 누적 (날짜+카드 기준 교체) → { count, total }
function ingestDepositEasy(file) {
  const { parseEasyshopDeposit } = require('./lib/depositVerifyParser');
  const newData = parseEasyshopDeposit(file.path);
  if (!newData.length) throw new Error('이지샵 입금내역 파싱 실패.');
  // 기존 데이터와 병합 (날짜+카드 기준 중복 제거)
  const existing = readJSON(DEPOSIT_EASY_FILE, []);
  const merged = [...existing];
  for (const row of newData) {
    const idx = merged.findIndex(r => r.date === row.date && r.card === row.card);
    if (idx >= 0) merged[idx] = row; else merged.push(row);
  }
  merged.sort((a, b) => a.date.localeCompare(b.date) || a.card.localeCompare(b.card));
  writeJSON(DEPOSIT_EASY_FILE, merged);
  const dates = newData.map(r => r.date).sort();
  logUpload(file, 'deposit-easy', [`입금검증 이지샵 ${newData.length}건`], [], { from: dates[0], to: dates[dates.length - 1] });
  return { count: newData.length, total: merged.length };
}

app.post('/api/deposit/upload-easy', upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.json({ ok: false, error: '파일이 없습니다.' });
    res.json({ ok: true, ...ingestDepositEasy(req.file) });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// 매칭 결과 조회
app.get('/api/deposit/match', (req, res) => {
  try {
    const { matchDeposits } = require('./lib/depositVerifyParser');
    const bosList  = readJSON(DEPOSIT_BOS_FILE,  []);
    let   easyList = readJSON(DEPOSIT_EASY_FILE, []);
    const month = req.query.month; // YYYY-MM
    const card  = req.query.card;
    // 이지샵은 입금일(date) 기준 필터 — BOS는 전체 범위 사용 (발생일이 전월일 수 있음)
    if (month) easyList = easyList.filter(r => r.date?.startsWith(month));
    if (card)  easyList = easyList.filter(r => r.card === card);
    const bosFiltered = card ? bosList.filter(r => r.card === card) : bosList;
    const allRows = matchDeposits(bosFiltered, easyList);
    // bos_only는 발생일 기준으로 월 필터
    const rows = month
      ? allRows.filter(r => r.status !== 'bos_only' || (r.bosFrom || '').startsWith(month))
      : allRows;
    // 요약
    const summary = {
      total:    rows.length,
      match:    rows.filter(r => r.status === 'match').length,
      warn:     rows.filter(r => r.status === 'warn').length,
      mismatch: rows.filter(r => r.status === 'mismatch').length,
      ez_only:  rows.filter(r => r.status === 'ez_only').length,
      bos_only: rows.filter(r => r.status === 'bos_only').length,
      pending:  rows.filter(r => r.status === 'pending').length,
    };
    const allEasy = readJSON(DEPOSIT_EASY_FILE, []);
    const cards = [...new Set([...bosList.map(r=>r.card), ...allEasy.map(r=>r.card)])].sort();
    const allMonths = [...new Set(allEasy.map(r=>(r.date||'').slice(0,7)).filter(Boolean))].sort();
    res.json({ ok: true, rows, summary, cards, allMonths });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// 저장된 데이터 초기화
app.delete('/api/deposit/reset', (req, res) => {
  try {
    writeJSON(DEPOSIT_BOS_FILE,  []);
    writeJSON(DEPOSIT_EASY_FILE, []);
    res.json({ ok: true });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

app.listen(PORT, () => {
  console.log('\n✅  주유소 자동화 웹앱 실행 중');
  console.log(`    브라우저에서 열기 → http://localhost:${PORT}\n`);
  // NO_SCHEDULE=1: 테스트 서버에서 오피넷 조회·카카오톡 발송 안 함
  if (!process.env.NO_SCHEDULE) opinet.scheduleDaily(DATA_DIR, kakaoDaily);
});
