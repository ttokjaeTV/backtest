/* 똑재TV 백테스트 계산기 — 화면 (계산은 engine.js 의 BT.simulate) */
'use strict';

const DATA = '/portfolio-sheet-data/data/';       // 데이터는 ttokjaeTV/portfolio-sheet-data 저장소 (같은 사이트라 CORS 없음)
const DAILY_DATA = '/backtest-daily/';            // 주요 종목 일별 데이터 — ttokjaeTV/backtest-daily (gh-pages)
const MAX_HOLDINGS = 10;
const KR_STOCK_SAFE_START = '2000-01';           // 국내 주식 2000년 이전 데이터는 불안정
const FX_START = '1990-03';
const COLORS = ['#D9542B', '#8B6F47', '#3A6F8F', '#C4A57B', '#5A6B5A', '#9C3D54', '#E89A6F', '#7A9A3A', '#7E6BA0', '#4F8A8B'];

// 검색창을 비워 두면 보여 줄 추천 종목
const RECO = [
  ['국내상장 국내 ETF', ['K:069500', 'K:161510', 'K:091170']],
  ['국내상장 해외 ETF', ['K:360750', 'K:133690', 'K:458730', 'K:441640']],
  ['국내 개별주', ['K:005930', 'K:000660', 'K:105560', 'K:033780']],
  ['미국 직투 (주식·ETF)', ['U:SPY', 'U:QQQ', 'U:SCHD', 'U:JEPI', 'U:TLT', 'U:GLD', 'U:O', 'U:KO', 'U:AAPL', 'U:MSFT']],
];

// ── 상태 ────────────────────────────────────────────────
const S = {
  holdings: [],                  // {id, key, w}
  mode: 'mix', initial: 1000, monthly: 50,
  start: '', end: '', periodAuto: true,
  reinvest: true, rebalance: false, fxKRW: true,
  est: false,                    // 상장 전 추정 (대용 상품으로 거슬러 계산, 월말 기준)
  freq: 'm', day: 'L', wd: 1,    // 일별 계산의 적립 주기 · 매월 적립일(1~28, 'L'=말일) · 매주 요일(1=월)
  roll: 10,                      // 롤링 보유 기간(년)
};
let nextId = 1;
let LAST_EST = null;             // 마지막 결과의 상장 전 추정 정보 (결과 복사용)
let searchMarket = 'ALL';
const U = new Map();             // 키 → 종목 정보
let UL = [];                     // 검색용 배열
let FX = new Map();
let FLAGS = null;                // 키 → [{m, type, val}]
let UPDATED = '';
// 이번 달 값 — 종목별 이력에는 '끝난 달'만 있고, 이번 달은 30분마다 갱신되는 시세 파일에서 붙인다
const LIVE = { month: '', fx: null, fxDate: '', files: new Map() };
const LIVE_FILE = { KE: ['etf_prices.csv', '종목코드', '현재가'], KS: ['kr_stocks.csv', '종목코드', '현재가'], U: ['us_prices.csv', '티커', '현재가USD'] };
const ASSET = new Map();         // 키 → Promise<{px, dv}>
// 일별 — 대상 종목(키 → {first, last})이 모두 들어 있으면 거래일 단위로 계산한다
const DAILY = new Map();
const DASSET = new Map();        // 키 → Promise<{px, dv}> (날짜 단위)
let DFX = null;                  // Promise<Map(날짜 → 매매기준율)>
const charts = {};

// ── 유틸 ────────────────────────────────────────────────
const $ = id => document.getElementById(id);
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const normText = s => String(s || '').toLowerCase().replace(/[\s()·.\-_&]/g, '');
const ym = n => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}`;
const mnum = m => +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1);
const fromNum = x => `${Math.floor(x / 12)}-${String(x % 12 + 1).padStart(2, '0')}`;
const maxM = (a, b) => (a > b ? a : b), minM = (a, b) => (a < b ? a : b);
function prevMonth() { const d = new Date(); return fromNum(d.getFullYear() * 12 + d.getMonth() - 1); }
function spanText(n) { const y = Math.floor(n / 12), m = n % 12; return [y ? `${y}년` : '', m ? `${m}개월` : ''].filter(Boolean).join(' ') || '0개월'; }   // 1년 미만도 앞 공백 없이 '6개월'

function fmtWon(n) {                              // 결과 카드: 1억 4,748만원
  n = Number(n); if (!isFinite(n)) return '-';
  const neg = n < 0, a = Math.abs(n);
  let s;
  if (a >= 1e4) {
    const man = Math.round(a / 1e4), eok = Math.floor(man / 10000), rem = man % 10000;
    s = eok ? `${eok.toLocaleString()}억${rem ? ' ' + rem.toLocaleString() + '만' : ''}원` : `${rem.toLocaleString()}만원`;
  } else s = `${Math.round(a).toLocaleString()}원`;
  return (neg ? '-' : '') + s;
}
function fmtWonFine(n) {                          // 월평균 배당처럼 작은 금액: 10만원 미만은 원 단위까지(33,837원 → '3만원'으로 뭉개지지 않게), 그 이상은 기존 만원 표기
  n = Number(n); if (!isFinite(n)) return '-';
  return Math.abs(n) < 1e5 ? (n < 0 ? '-' : '') + Math.round(Math.abs(n)).toLocaleString() + '원' : fmtWon(n);
}
const divAvgMonths = r => r.divMonths;             // 월평균 배당을 낸 개월 수 — 엔진 monthlyDivAvg(최근 배당 합 ÷ divMonths)와 같게
function fmtShort(n) {                            // 차트 축: 1.5억 / 3,000만
  const a = Math.abs(n), sg = n < 0 ? '-' : '';
  if (a >= 1e8) return sg + (a / 1e8).toFixed(a >= 1e9 ? 0 : 1).replace(/\.0$/, '') + '억';
  if (a >= 1e4) return sg + Math.round(a / 1e4).toLocaleString() + '만';
  return sg + Math.round(a).toLocaleString();
}
const pct = (v, d = 1) => (v == null || !isFinite(v)) ? '-' : (v > 0 ? '+' : '') + (v * 100).toFixed(d) + '%';
const pctPlain = (v, d = 1) => (v == null || !isFinite(v)) ? '-' : (v * 100).toFixed(d) + '%';
const cls = v => v > 0 ? 'up' : v < 0 ? 'down' : '';

function parseCSV(text) {
  const lines = text.replace(/\r/g, '').trim().split('\n');
  const head = lines.shift().replace(/^﻿/, '').split(',');
  return lines.map(l => { const c = l.split(','); const o = {}; head.forEach((h, i) => { o[h] = c[i]; }); return o; });
}
async function getText(path, base = DATA) {
  const r = await fetch(base + path, { cache: 'default' });
  if (!r.ok) throw new Error(`${path} ${r.status}`);
  return r.text();
}

// ── 데이터 ──────────────────────────────────────────────
async function loadIndex() {
  const idx = JSON.parse(await getText('bt/index.json'));
  UPDATED = idx.updated;
  idx.rows.forEach(([key, name, kind, s0, s1, div, q, src]) => {
    const [mk, code] = key.split(':');
    const it = { key, name, mk, code, kind: kind === 'E' ? 'ETF' : '주식', start: ym(s0), end: ym(s1), div: !!div, q, src: src || '' };
    it.norm = normText(name); it.codeNorm = normText(code);
    it.label = mk === 'U' ? `${code} · ${name}` : name;
    U.set(key, it);
  });
  UL = [...U.values()];
  const fx = parseCSV(await getText(idx.fx));
  FX = new Map(fx.map(r => [r['월'], +r['매매기준율']]));
}
// 이번 달: 매매기준율(매일) + 시장별 시세 파일(30분마다)
async function loadLiveFx() {
  try {
    const rows = parseCSV(await getText('fx_std.csv')).filter(r => r['매매기준율']);
    const last = rows[rows.length - 1];
    LIVE.fx = +last['매매기준율']; LIVE.fxDate = last['날짜'];
  } catch (e) { /* 없으면 이번 달 미국 종목은 지난달 환율로 */ }
  const d = new Date(Date.now() + 9 * 3600e3);          // 한국 시간
  LIVE.month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function liveKind(it) { return it.mk === 'U' ? 'U' : it.kind === 'ETF' ? 'KE' : 'KS'; }
function loadLive(kind) {
  if (!LIVE.files.has(kind)) {
    const [file, kcol, vcol] = LIVE_FILE[kind];
    LIVE.files.set(kind, getText(file).then(t => {
      const m = new Map(); let stamp = '';
      parseCSV(t).forEach(r => { const v = +r[vcol]; if (v > 0) m.set(r[kcol], v); if ((r['갱신시각'] || '') > stamp) stamp = r['갱신시각']; });
      return { m, stamp };
    }).catch(() => ({ m: new Map(), stamp: '' })));
  }
  return LIVE.files.get(kind);
}
// 이력이 지난달까지 차 있는 종목만 이번 달로 늘릴 수 있다
const liveOk = it => LIVE.month && it.end === fromNum(mnum(LIVE.month) - 1);
const endOf = it => (liveOk(it) ? LIVE.month : it.end);

async function loadFlags() {
  if (FLAGS) return FLAGS;
  FLAGS = new Map();
  try {
    parseCSV(await getText('history/quality_flags.csv')).forEach(r => {
      const mk = r['구분'] === 'us' ? 'U' : 'K';
      const k = `${mk}:${r['종목코드']}`;
      if (!FLAGS.has(k)) FLAGS.set(k, []);
      FLAGS.get(k).push({ m: r['월'], type: r['유형'], val: r['값'] });
    });
  } catch (e) { /* 품질표를 못 읽어도 계산은 한다 */ }
  return FLAGS;
}
// 파일명 규칙 — scripts/winsafe.py 와 같다 (Windows 예약어 CON·AUX… 뒤에 '_')
const RESERVED = new Set(['CON', 'PRN', 'AUX', 'NUL', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap(i => ['COM' + i, 'LPT' + i])]);
function toFilename(code) {
  const s = String(code).replace(/\//g, '_'), i = s.indexOf('.');
  const base = i < 0 ? s : s.slice(0, i), rest = i < 0 ? '' : s.slice(i);
  return (RESERVED.has(base.toUpperCase()) ? base + '_' : base) + rest;
}
function pricePath(it) {
  if (it.mk === 'U') return `history/us/${toFilename(it.code)}.csv`;
  if (it.kind === 'ETF') return it.src === 'n' ? `history/kr_etf/${it.code}.csv` : `history/kr_etf_krx/${it.code}.csv`;
  return `history/kr_stock/${it.code}.csv`;
}
function loadAsset(key) {
  if (!ASSET.has(key)) {
    const it = U.get(key);
    ASSET.set(key, (async () => {
      const px = new Map(parseCSV(await getText(pricePath(it))).filter(r => r['종가']).map(r => [r['월'], +r['종가']]));
      let dv = new Map();
      if (it.div) dv = new Map(parseCSV(await getText(`bt/div/${it.mk}/${toFilename(it.code)}.csv`)).map(r => [r['월'], +r['금액']]));
      return { px, dv };
    })().catch(e => { ASSET.delete(key); throw e; }));
  }
  return ASSET.get(key);
}

// ── 상장 전 추정 ────────────────────────────────────────
// [대용 종목, 이름, 대상 코드] — 같은 지수를 따르는 오래된 상품. 겹치는 기간 2년 이상·연 수익률 차 1%p 이하·
// 1년 수익률 차 표준편차 3%p 이하인 것만 넣었다(2026-12-08 점검. 빠진 것: 일부 S&P500·나스닥100, MSCI Korea TR←EWY, 니프티50, 금현물←GLD).
// 미국 대용은 그달 말 매매기준율로 원화 환산하고 배당에서 미국 원천징수 15%를 뺀다. 분배금 기록이 없는 대상(TR)은 대용의 배당 재투자 수익률을 가격에 넣는다.
const PROXY_TABLE = [
  ['U:SPY', 'SPY×환율', ['360200', '360750', '379780', '379800', '433330', '444490', '449770']],
  ['U:QQQ', 'QQQ×환율', ['133690', '367380', '368590', '379810', '476030']],
  ['U:SCHD', 'SCHD×환율', ['402970', '446720', '458730', '489250']],
  ['K:069500', 'KODEX 200', ['102110', '105190', '108590', '148020', '152100', '152870', '293180', '434960', '448100', '472840', '491700',
    '278530', '294400', '295040', '310960', '332500', '332930', '361580', '491220']],
  ['K:229200', 'KODEX 코스닥150', ['270810', '301400', '304770', '316670', '354500', '450910']],
  ['K:292050', 'RISE KRX300', ['304760']],
  ['K:226490', 'KODEX 코스피', ['277630', '302450', '305050']],
  ['K:140950', '파워 코스피100', ['153270', '159800', '237350']],
  ['K:168580', 'ACE 중국본토CSI300', ['192090', '283580', '463300']],
  ['K:152380', 'KODEX 국채선물10년', ['289670', '295000']],
  ['K:099140', 'KODEX 차이나H', ['245360']],
  ['K:139270', 'TIGER 200 금융', ['284980']],
  ['K:298340', 'PLUS 국채선물3년', ['432600']],
  ['K:277640', 'TIGER 코스피대형주', ['337140']],
  ['K:143860', 'TIGER 헬스케어', ['266420']],
  ['K:138230', 'KIWOOM 미국달러선물', ['261240']],
  ['K:328370', 'PLUS 코스피TR', ['359210']],
  ['K:148070', 'KIWOOM 국고채10년', ['365780']],
];
const PROXY = new Map(PROXY_TABLE.flatMap(([proxy, label, codes]) => codes.map(c => ['K:' + c, { proxy, label }])));
const US_WHT = 0.15;
// 추정을 켰을 때 쓸 수 있는 첫 달 (대용이 대상보다 길 때만, 미국 대용은 환율 시작 이후)
function estStartOf(key) {
  const p = PROXY.get(key), it = U.get(key), q = p && U.get(p.proxy);
  if (!it || !q) return '';
  const s = q.mk === 'U' ? maxM(q.start, FX_START) : q.start;
  return s < it.start ? s : '';
}
const PROXY_KEYS = new Set(PROXY_TABLE.map(x => x[0]));
function estReason(it) {
  if (PROXY_KEYS.has(it.key)) return '이미 같은 지수의 가장 긴 자료라 추정할 필요 없음';
  if (it.mk === 'U') return '미국 상장 종목은 추정하지 않음';
  if (it.kind !== 'ETF') return '개별 주식은 추정하지 않음';
  const n = it.name;
  if (/커버드콜|프리미엄|옵션|위클리/.test(n)) return '커버드콜·옵션형은 같은 전략의 오래된 자료가 없음';
  if (/레버리지|2X|3X|울트라/i.test(n)) return '레버리지는 추정하지 않음';
  if (/인버스|선물인버스/.test(n)) return '인버스는 추정하지 않음';
  if (/액티브/.test(n)) return '액티브는 따라가는 지수가 없어 추정하지 않음';
  if (/\(H\)|헤지/.test(n)) return '환헤지(H)는 헤지 비용을 되살릴 수 없어 추정하지 않음';
  if (/TDF|TIF|혼합|자산배분/.test(n)) return '혼합형은 추정하지 않음';
  return '같은 지수의 오래된 자료가 없거나, 겹치는 기간의 차이가 커서 추정하지 않음';
}
// 대상 실제 가격 앞에 대용 수익률을 이어 붙인 {px, dv, estFrom, estUntil, label} (추정할 게 없으면 null)
async function loadEstAsset(key) {
  const p = PROXY.get(key), it = U.get(key);
  if (!p || !estStartOf(key)) return null;
  const [t, q] = await Promise.all([loadAsset(key), loadAsset(p.proxy)]);
  const us = U.get(p.proxy).mk === 'U';
  const s = BT.spliceProxy(t, q, { fx: us ? FX : null, wht: us ? US_WHT : 0, tr: !it.div });
  return s.estFrom ? { ...s, label: p.label } : null;
}
function renderEstStatus() {
  const its = S.holdings.map(h => U.get(h.key)).filter(Boolean);
  $('est-section').style.display = its.some(it => it.mk === 'K' && it.kind === 'ETF') ? '' : 'none';
  $('est-status').innerHTML = its.map(it => {
    const s = estStartOf(it.key);
    return s ? `<div class="ok">✔ ${escapeHtml(it.label)} ← ${escapeHtml(PROXY.get(it.key).label)} (${s}부터 추정)</div>`
      : `<div class="no">추정 불가 · ${escapeHtml(it.label)}: ${estReason(it)}</div>`;
  }).join('');
}
// 대용 이름 뒤 조사 로/으로 (KODEX 200 → 으로, SPY×환율 → 로)
function ro(s) {
  const c = s.trim().slice(-1), h = c.charCodeAt(0) - 0xAC00;
  const bat = h >= 0 && h < 11172 ? h % 28 : -1;            // 받침 (8 = ㄹ)
  return s + ((bat > 0 && bat !== 8) || '036'.includes(c) ? '으로' : '로');
}
// 대용별로 언제까지 썼는지: 'SPY×환율 2020-07까지 · KODEX 200 2008-03까지' (같은 대용이 여럿이면 가장 늦은 달)
function estSpans(list) {
  const last = new Map();
  list.forEach(e => last.set(e.proxy, maxM(e.until, last.get(e.proxy) || '0000-00')));
  return [...last].map(([proxy, until]) => `${proxy} ${until}까지`).join(' · ');
}
// 결과 r 에서 추정이 들어간 마지막 달(상장 첫 달 직전)과 상장 첫 달 — 상장 첫 달 수익률까지가 추정이다
function estBounds(r) {
  if (!r.est) return null;
  return { until: r.est.until, m0: r.est.all ? '9999-12' : fromNum(mnum(r.est.until) + 1) };   // 전부 추정이면 마지막 해도 '일부'가 아니라 '추정'
}
// 그해 월 수익률 중 추정(상장 첫 달까지)이 들어 있으면 '추정'(전부)·'일부 추정'
function estYearTag(year, eb, pre = '', post = '') {
  if (!eb) return '';
  const t = `${year}-12` <= eb.m0 ? '추정' : `${year}-01` <= eb.m0 ? '일부 추정' : '';
  return t ? pre + t + post : '';
}
// 차트의 추정 구간: 0~i 번째 점(막대)까지 옅게 칠하고 '추정' 글씨. bar 면 i 번째 막대 오른쪽 끝까지
function estShade(i, bar, low) {            // low: 낙폭 차트처럼 위쪽에 선이 붙는 차트는 글자를 아래에
  return { id: 'estShade', beforeDatasetsDraw(c) {
    const { ctx, chartArea: a, scales: { x } } = c;
    const x1 = Math.min(a.right, x.getPixelForValue(i) + (bar ? (a.right - a.left) / Math.max(1, c.data.labels.length) / 2 : 0));
    if (!(x1 > a.left)) return;
    ctx.save();
    ctx.fillStyle = 'rgba(58,47,38,.07)'; ctx.fillRect(a.left, a.top, x1 - a.left, a.bottom - a.top);
    ctx.fillStyle = 'rgba(58,47,38,.6)'; ctx.font = '700 12px Pretendard, sans-serif'; ctx.textBaseline = low ? 'bottom' : 'top';
    ctx.fillText('추정', a.left + 6, low ? a.bottom - 4 : a.top + 4);
    ctx.restore();
  } };
}
// 최대 낙폭의 고점이 추정 구간에 있는지
function estPeak(r, eb) {
  if (!eb) return false;
  const t0 = r.months.indexOf(r.mddAt);
  let pk = 0; for (let t = 0; t <= t0; t++) if (r.idx[t] >= r.idx[pk]) pk = t;
  return r.months[pk] <= eb.until;
}

// ── 일별 데이터 ─────────────────────────────────────────
async function loadDailyIndex() {
  try {
    const idx = JSON.parse(await getText('index.json', DAILY_DATA));
    const d = n => `${String(n).slice(0, 4)}-${String(n).slice(4, 6)}-${String(n).slice(6, 8)}`;
    idx.rows.forEach(([key, , , s, e, div]) => DAILY.set(key, { first: d(s), last: d(e), div: !!div }));
  } catch (e) { /* 일별 목록을 못 읽으면 전부 월말 기준으로 계산한다 */ }
}
function dayMapOf(text) {
  return new Map(parseCSV(text).filter(r => r['종가'] || r['금액'] || r['매매기준율'])
    .map(r => [r['날짜'], +(r['종가'] || r['금액'] || r['매매기준율'])]));
}
function loadDaily(key) {
  if (!DASSET.has(key)) {
    const [mk, code] = key.split(':'), f = toFilename(code);
    DASSET.set(key, (async () => {
      const px = dayMapOf(await getText(`${mk}/${f}.csv`, DAILY_DATA));
      const dv = DAILY.get(key).div ? dayMapOf(await getText(`div/${mk}/${f}.csv`, DAILY_DATA)) : new Map();
      return { px, dv };
    })().catch(e => { DASSET.delete(key); throw e; }));
  }
  return DASSET.get(key);
}
function loadDailyFx() {
  if (!DFX) DFX = getText('fx.csv', DAILY_DATA).then(dayMapOf).catch(e => { DFX = null; throw e; });
  return DFX;
}
// 고른 종목이 모두 일별 대상이면 일별로 계산한다
const isDailySet = (keys = S.holdings.filter(h => h.key).map(h => h.key)) => keys.length > 0 && keys.every(k => DAILY.has(k));
// 일별 가능한 첫 달 — 상장 첫날이 그달 초가 아니면 다음 달부터 (시작 달 첫 거래일 가격이 있어야 매주·매일 적립이 된다)
function dailyStartOf(key) {
  const f = DAILY.get(key).first;
  return +f.slice(8, 10) > 7 ? fromNum(mnum(f.slice(0, 7)) + 1) : f.slice(0, 7);
}
// 이번 달 30분 시세를 일별 마지막 날 뒤에 붙일 날짜 (국내 = 갱신 날짜, 미국 = 한국 시각 14시간 전 날짜 = 미국 거래일)
function liveDay(it, stamp) {
  if (!stamp) return '';
  const t = new Date(stamp.replace(' ', 'T') + ':00Z');           // 갱신시각은 한국 시각 — UTC 로 읽고 그대로 날짜 계산
  if (isNaN(t)) return '';
  if (it.mk === 'U') t.setUTCHours(t.getUTCHours() - 14);
  const dow = t.getUTCDay();
  return dow === 0 || dow === 6 ? '' : t.toISOString().slice(0, 10);
}

// ── 검색 ────────────────────────────────────────────────
function searchUniverse(q) {
  const nq = normText(q); if (!nq) return [];
  const tokens = q.toLowerCase().split(/\s+/).map(normText).filter(Boolean);
  const reco = new Set(RECO.flatMap(g => g[1]));
  const res = [];
  for (const it of UL) {
    if (searchMarket !== 'ALL' && it.mk !== searchMarket) continue;
    let s;
    if (it.codeNorm === nq) s = 1000;
    else if (it.norm === nq) s = 900;
    else if (it.codeNorm.startsWith(nq)) s = 500;
    else if (it.norm.startsWith(nq)) s = 450;
    else if (it.norm.includes(nq)) s = 300;
    else if (tokens.length > 1 && tokens.every(t => it.norm.includes(t) || it.codeNorm.includes(t))) s = 200;
    else continue;
    if (reco.has(it.key)) s += 80;
    if (it.mk === 'K') s += 10;
    s += Math.min(40, (mnum(it.end) - mnum(it.start)) / 12);  // 이력이 긴 종목을 조금 위로
    s -= it.name.length * 0.3;
    res.push([s, it]);
  }
  res.sort((a, b) => b[0] - a[0]);
  return res.slice(0, 50).map(x => x[1]);
}
function optionHtml(key, idx) {
  const it = U.get(key); if (!it) return '';
  const badge = it.mk === 'K' ? `<span class="kbadge kr">국내 ${it.kind}</span>` : `<span class="kbadge us">미국 ${it.kind}</span>`;
  return `<div class="combo-opt" data-key="${escapeHtml(key)}" data-idx="${idx}">
    <div class="opt-name">${escapeHtml(it.mk === 'U' ? it.code + ' · ' + it.name : it.name)}${DAILY.has(key) ? '<span class="opt-daily">일별</span>' : ''}</div>
    <div class="opt-sub">${badge}<span>${escapeHtml(it.code)}</span><span>${it.start} ~</span>${it.div ? '' : '<span>배당 기록 없음</span>'}</div>
  </div>`;
}
function renderComboList(listEl, query) {
  const q = query.trim();
  const tabs = [['ALL', '전체'], ['K', '국내상장'], ['U', '미국상장']]
    .map(([v, t]) => `<button type="button" class="mkt-tab ${searchMarket === v ? 'on' : ''}" data-mkt="${v}">${t}</button>`).join('');
  let html = `<div class="combo-tabs">${tabs}</div>`, idx = 0;
  if (!UL.length) html += `<div class="combo-empty">종목 데이터를 불러오는 중입니다…</div>`;
  else if (!q) {
    html += `<div class="combo-hint">종목명이나 코드를 입력하면 <b>국내·미국 1만 6천여 종목</b>에서 찾습니다</div>`;
    RECO.forEach(([g, keys]) => {
      const ks = keys.filter(k => U.has(k) && (searchMarket === 'ALL' || k[0] === searchMarket));
      if (!ks.length) return;
      html += `<div class="combo-group">추천 · ${escapeHtml(g)}</div>`;
      ks.forEach(k => { html += optionHtml(k, idx++); });
    });
  } else {
    const r = searchUniverse(q);
    if (r.length) r.forEach(it => { html += optionHtml(it.key, idx++); });
    else html += `<div class="combo-empty">‘${escapeHtml(q)}’ 검색 결과가 없습니다</div>`;
  }
  listEl.innerHTML = html;
  listEl.dataset.active = '-1';
}
function bindCombo(input) {
  const list = input.parentElement.querySelector('.combo-list');
  const id = Number(input.dataset.id);
  let timer = null;
  const open = q => { renderComboList(list, q); list.hidden = false; };
  const close = () => { list.hidden = true; };
  const choose = opt => {
    const h = S.holdings.find(x => x.id === id);
    if (h && opt.dataset.key) { h.key = opt.dataset.key; S.periodAuto = true; }
    close(); input.blur(); renderHoldings(); schedule();
  };
  input.addEventListener('focus', () => { input.value = ''; open(''); });
  input.addEventListener('blur', () => setTimeout(() => { close(); if (document.activeElement !== input) input.value = input.dataset.shown; }, 150));
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => open(input.value), 80); });
  input.addEventListener('keydown', e => {
    const opts = [...list.querySelectorAll('.combo-opt')];
    let a = Number(list.dataset.active || -1);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (list.hidden) open(input.value);
      a = e.key === 'ArrowDown' ? Math.min(opts.length - 1, a + 1) : Math.max(0, a - 1);
      opts.forEach((o, i) => o.classList.toggle('active', i === a));
      if (opts[a]) opts[a].scrollIntoView({ block: 'nearest' });
      list.dataset.active = String(a);
    } else if (e.key === 'Enter') {
      e.preventDefault(); const pick = a >= 0 ? opts[a] : opts[0]; if (pick) choose(pick);
    } else if (e.key === 'Escape') input.blur();
  });
  list.addEventListener('mousedown', e => {
    e.preventDefault();
    const tab = e.target.closest('.mkt-tab');
    if (tab) { searchMarket = tab.dataset.mkt; open(input.value); return; }
    const opt = e.target.closest('.combo-opt'); if (opt) choose(opt);
  });
}

// ── 입력칸 단위 표시 (배당 재투자 계산기와 같은 방식) ─────────────
const unitCanvas = document.createElement('canvas').getContext('2d');
function placeUnits() {
  document.querySelectorAll('.unit-wrap input[data-unit]').forEach(inp => {
    let tag = inp.parentNode.querySelector('.input-unit');
    if (!tag) { tag = document.createElement('span'); tag.className = 'input-unit'; tag.textContent = inp.dataset.unit; inp.after(tag); }
    const cs = getComputedStyle(inp);
    if (inp.value === '' || !inp.offsetWidth || inp.scrollWidth > inp.clientWidth + 1) { tag.style.visibility = 'hidden'; return; }
    unitCanvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const w = unitCanvas.measureText(inp.value).width;
    const left = parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth) + w + 4 - inp.scrollLeft;
    tag.style.left = Math.round(left) + 'px';
    tag.style.fontSize = cs.fontSize;
    const spin = inp.type === 'number' && matchMedia('(hover: hover) and (pointer: fine)').matches ? 16 : 0;
    const limit = inp.clientWidth - parseFloat(cs.paddingRight) + (spin ? -spin : 8);
    tag.style.visibility = left + tag.offsetWidth < limit ? 'visible' : 'hidden';
  });
}

// ── 종목 행 ────────────────────────────────────────────
function holdingInfo(h) {
  const it = U.get(h.key);
  if (!it) return '<div class="bt-span">종목을 골라 주세요</div>';
  const parts = [`<b>${it.start}</b>부터 데이터`];
  if (DAILY.has(h.key)) parts.push(`일별 데이터 ${dailyStartOf(h.key)}~`);
  if (it.mk === 'U') parts.push('달러 종목');
  if (it.src === 'n') parts.push('분배금이 가격에 이미 반영된 네이버 가격');
  else if (!it.div) parts.push('배당 기록 없음');
  if (it.mk === 'K' && it.kind === '주식' && it.start < KR_STOCK_SAFE_START) parts.push('2000년 이전은 오류 가능');
  const flag = it.q ? `<span class="bt-flag">데이터 확인 구간 ${it.q}곳</span>` : '';
  return `<div class="bt-span">${parts.join(' · ')}${flag}</div>`;
}
function renderHoldings() {
  const c = $('holdings-container'); c.innerHTML = '';
  S.holdings.forEach(h => {
    const it = U.get(h.key);
    const shown = it ? it.label : (h.key ? h.key.split(':')[1] : '');
    const row = document.createElement('div');
    row.className = 'holding-row';
    row.innerHTML = `
      <div class="bt-grid">
        <div>
          <label class="label">종목 검색</label>
          <div class="combo">
            <input type="text" class="combo-input" data-id="${h.id}" value="${escapeHtml(shown)}" data-shown="${escapeHtml(shown)}"
              placeholder="종목명·코드 (예: SCHD, 삼성전자)" autocomplete="off" spellcheck="false">
            <svg class="combo-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
            <div class="combo-list" hidden></div>
          </div>
        </div>
        <div>
          <label class="label">비중</label>
          <span class="unit-wrap"><input type="number" data-id="${h.id}" data-field="w" data-unit="%" value="${h.w}" min="0" max="100" step="5" inputmode="decimal"></span>
        </div>
        <button type="button" class="btn-icon holding-del" data-del="${h.id}" title="종목 빼기" ${S.holdings.length <= 1 ? 'disabled' : ''}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      ${holdingInfo(h)}`;
    c.appendChild(row);
  });
  c.querySelectorAll('.combo-input').forEach(bindCombo);
  c.querySelectorAll('input[data-field="w"]').forEach(inp => inp.addEventListener('input', () => {
    const h = S.holdings.find(x => x.id === Number(inp.dataset.id)); h.w = Math.max(0, Number(inp.value) || 0);
    updateWeightTotal(); placeUnits(); schedule();
  }));
  c.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
    S.holdings = S.holdings.filter(x => x.id !== Number(b.dataset.del)); S.periodAuto = true;
    renderHoldings(); schedule();
  }));
  $('add-holding-btn').disabled = S.holdings.length >= MAX_HOLDINGS;
  $('fx-section').style.display = S.holdings.some(h => h.key.startsWith('U:')) ? '' : 'none';
  renderEstStatus();
  updateWeightTotal(); placeUnits();
}
function updateWeightTotal() {
  const t = Math.round(S.holdings.reduce((s, h) => s + (h.w || 0), 0) * 100) / 100;
  $('weight-total').textContent = t + '%';
  $('weight-warn').style.display = t === 100 ? 'none' : 'inline';
  $('weight-total').style.color = t === 100 ? 'var(--accent)' : '#C44';
}
function setCombo(str) {
  S.holdings = str.split(',').map(s => { const [k, w] = s.split('*'); return { id: nextId++, key: k, w: +w || 0 }; }).slice(0, MAX_HOLDINGS);
  S.periodAuto = true; renderHoldings(); schedule();
}

// ── 기간 ────────────────────────────────────────────────
function periodRange(useDaily) {              // false 를 주면 일별 대상 조합이어도 월별 데이터 기간 (롤링용)
  const its = S.holdings.map(h => U.get(h.key)).filter(Boolean);
  if (!its.length) return null;
  // 상장 전 추정은 위 결과(월별)에만 — 롤링(useDaily=false)은 실제 자료만
  const est = useDaily === undefined && S.est && its.some(it => estStartOf(it.key));
  // 추정을 켜도 시작 달이 상장(일별 첫 달) 이후면 추정이 안 쓰이니 일별 그대로 — 상장 전부터 시작할 때만 월말 계산
  // (기간 자동이면 시작 달 = 추정 포함 가장 이른 달)
  const dailyOk = isDailySet(its.map(it => it.key));
  const st = S.periodAuto || !S.start
    ? its.reduce((m, it) => maxM(m, estStartOf(it.key) || it.start), its.some(it => it.mk === 'U') ? FX_START : '0000-00') : S.start;
  const estMonthly = est && dailyOk && its.some(it => estStartOf(it.key) && st < dailyStartOf(it.key));
  const daily = useDaily ?? (dailyOk && !estMonthly);
  // 일별이면 일별 데이터 기간, 아니면 월별 데이터 기간. 추정을 켜면 추정 가능한 종목은 추정 첫 달부터 고를 수 있다
  const startOf = it => (est && estStartOf(it.key)) || (daily ? dailyStartOf(it.key) : it.start);
  const lastOf = it => (daily ? maxM(DAILY.get(it.key).last.slice(0, 7), endOf(it)) : endOf(it));
  let lo = its.reduce((m, it) => maxM(m, startOf(it)), '0000-00'), limiter = its.find(it => startOf(it) === lo);
  const hi = its.reduce((m, it) => minM(m, lastOf(it)), '9999-99');
  if (its.some(it => it.mk === 'U') && lo < FX_START) { lo = FX_START; limiter = null; }
  // 시작 달은 그 달 종가를 쓰므로 데이터 첫 달부터 가능
  const safeLo = its.some(it => it.mk === 'K' && it.kind === '주식') ? maxM(lo, KR_STOCK_SAFE_START) : lo;
  // 추정이 들어가는 마지막 달 (추정 가능한 종목 중 가장 늦은 상장 첫 달의 직전 달)
  const estUntil = est ? its.filter(it => estStartOf(it.key)).reduce((m, it) => maxM(m, fromNum(mnum(it.start) - 1)), '') : '';
  return { lo, hi, safeLo, daily, est, estDaily: estMonthly, estUntil,
    limiter: its.length > 1 ? limiter : null, limStart: limiter ? startOf(limiter) : '' };
}
function applyPeriod() {
  const r = periodRange();
  if (!r) return null;
  const $s = $('start'), $e = $('end');
  $s.min = $e.min = r.lo; $s.max = $e.max = r.hi;
  if (S.periodAuto || !S.start || !S.end) {
    S.start = r.safeLo; S.end = r.hi;
  }
  S.start = minM(maxM(S.start, r.lo), r.hi); S.end = minM(maxM(S.end, r.lo), r.hi);
  if (mnum(S.end) - mnum(S.start) < 1) { S.start = fromNum(Math.max(mnum(r.lo), mnum(r.hi) - 1)); S.end = r.hi; }
  $s.value = S.start; $e.value = S.end;
  const n = mnum(S.end) - mnum(S.start);
  $('period-hint').textContent = `${spanText(n)} · 가능 기간 ${r.lo} ~ ${r.hi}${r.estUntil && r.lo <= r.estUntil ? ` · ${r.estUntil}까지는 상장 전 추정` : ''}`;
  return r;
}
function quickPeriod(q) {
  const r = periodRange(); if (!r) return;
  const end = r.hi;
  if (q === 'max') { S.start = r.safeLo; S.end = end; }
  else if (q.includes(':')) { [S.start, S.end] = q.split(':'); }
  else { S.end = end; S.start = fromNum(mnum(end) - 12 * +q); }
  S.periodAuto = false; schedule();
}

// ── 실행 ────────────────────────────────────────────────
let timer = null, runSeq = 0;
function schedule() { clearTimeout(timer); timer = setTimeout(run, 250); }
function readInputs() {
  S.initial = Math.max(0, Number($('initial').value) || 0);
  S.monthly = Math.max(0, Number($('monthly').value) || 0);
  S.reinvest = $('reinvest').checked; S.rebalance = $('rebalance').checked; S.fxKRW = $('fxmode').checked;
  S.est = $('estimate').checked;
  S.day = $('buy-day').value === 'L' ? 'L' : +$('buy-day').value || 'L';
  S.wd = +$('buy-wd').value || 1;
  const daily = !!(periodRange() || {}).daily;
  $('initial-hint').textContent = fmtWon(S.initial * 1e4);
  $('monthly-hint').textContent = daily ? `한 달 ${fmtWon(S.monthly * 1e4)} (아래 주기로 나눠 넣음)` : `매달 말 ${fmtWon(S.monthly * 1e4)}`;
  $('initial-box').style.display = S.mode === 'dca' ? 'none' : '';
  $('monthly-box').style.display = S.mode === 'lump' ? 'none' : '';
  // 적립 주기는 일별 계산이고 적립이 있을 때만
  $('daily-box').style.display = daily && S.mode !== 'lump' ? '' : 'none';
  $('buy-day').style.display = S.freq === 'm' ? '' : 'none';
  $('buy-wd').style.display = S.freq === 'w' ? '' : 'none';
  const m = S.monthly * 1e4;
  $('freq-hint').textContent = S.freq === 'm' ? `매월 ${S.day === 'L' ? '마지막 거래일' : `${S.day}일(휴장이면 다음 거래일)`}에 ${fmtWon(m)}`
    : S.freq === 'w' ? `매주 ${'월화수목금'[S.wd - 1]}요일(휴장이면 그 주 다음 거래일)에 ${fmtWonFine(m * 12 / 52)} · 한 달 평균 ${fmtWon(m)}`
    : `매 거래일 ${fmtWonFine(m / 21)} 안팎 (그달 거래일 수로 나눔) · 한 달 ${fmtWon(m)}`;
}
// 계산 방식에 쓰는 말 — 월별 결과·안내 문구에서 같이 쓴다
function freqText() {
  return S.freq === 'm' ? `매월 ${S.day === 'L' ? '말일' : S.day + '일'}` : S.freq === 'w' ? `매주 ${'월화수목금'[S.wd - 1]}요일` : '매일';
}
function showEmpty(msg) {
  $('results-empty').style.display = msg ? '' : 'none';
  $('results-empty').innerHTML = msg || '';
  $('results-section').style.display = msg ? 'none' : '';
}
async function run() {
  const seq = ++runSeq;
  readInputs();
  const hs = S.holdings.filter(h => U.has(h.key) && h.w > 0);
  if (!UL.length) return;
  if (!hs.length) return showEmpty('종목을 하나 이상 고르고 비중을 넣어 주세요.');
  const initial = S.mode === 'dca' ? 0 : S.initial * 1e4;
  const monthly = S.mode === 'lump' ? 0 : S.monthly * 1e4;
  if (initial + monthly <= 0) return showEmpty('초기 투자금이나 월 적립액을 넣어 주세요.');
  const range = applyPeriod();
  if (range.daily) return runDaily(seq, hs, range, initial, monthly);
  let data;
  const useLive = S.end === LIVE.month;
  let live = [], ests = [];
  try {
    data = await Promise.all(hs.map(h => loadAsset(h.key)));
    await loadFlags();
    if (useLive) live = await Promise.all(hs.map(h => loadLive(liveKind(U.get(h.key)))));
    if (range.est) ests = await Promise.all(hs.map(h => loadEstAsset(h.key)));
  }
  catch (e) { return showEmpty('종목 데이터를 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.'); }
  if (seq !== runSeq) return;
  // 상장 전 추정: 대용 수익률을 붙인 가격·분배금으로 바꾼다 (끄면 ests 가 비어 기존과 같음)
  data = data.map((d, i) => ests[i] || d);
  const assets = hs.map((h, i) => {
    const it = U.get(h.key);
    let px = data[i].px;
    if (useLive && liveOk(it) && live[i].m.has(it.code)) {     // 이번 달 = 최신 시세
      px = new Map(px); px.set(LIVE.month, live[i].m.get(it.code));
    }
    return { key: h.key, name: it.label, ccy: it.mk === 'U' ? 'USD' : 'KRW', px, dv: data[i].dv, w: h.w };
  });
  const missing = useLive ? assets.filter(a => !a.px.has(LIVE.month)).map(a => a.name) : [];
  if (missing.length) return showEmpty(`${escapeHtml(missing.join(', '))}의 이번 달 시세가 아직 없습니다. 끝 월을 지난달로 바꿔 주세요.`);
  let fx = FX;
  if (useLive && LIVE.fx) { fx = new Map(FX); fx.set(LIVE.month, LIVE.fx); }
  S.liveStamp = useLive ? live.map(l => l.stamp).filter(Boolean).sort()[0] || '' : '';
  let r;
  try {
    r = BT.simulate({ assets, fx, start: S.start, end: S.end, initial, monthly, reinvest: S.reinvest,
      rebalance: S.rebalance ? 12 : 0, fxMode: S.fxKRW ? 'krw' : 'fixed' });
  } catch (e) { return showEmpty(escapeHtml(e.message)); }
  // 계산 기간 안에 추정 구간이 있는 종목만
  const used = hs.map((h, i) => ests[i] && ests[i].estUntil >= S.start
    ? { name: U.get(h.key).label, proxy: ests[i].label, from: maxM(ests[i].estFrom, S.start), until: minM(ests[i].estUntil, S.end) } : null).filter(Boolean);   // '까지'는 고른 끝 월을 넘지 않는다
  // all: 고른 끝 월까지 전부 추정 (끝 월이 상장 전이거나 상장 첫 달 — 첫 달 수익률도 추정)
  r.est = used.length ? { list: used, until: used.reduce((m, x) => maxM(m, x.until), '0000-00'), all: ests.some(e => e && e.estUntil >= fromNum(mnum(S.end) - 1)) } : null;
  showEmpty('');
  render(r, hs, range, { initial, monthly });
  syncUrl();
  loadRolling(seq, hs, initial, monthly);
}
// 일별 — 일별 데이터(어제 종가까지)에 이번 달이면 30분 시세를 오늘 값으로 붙인다
async function runDaily(seq, hs, range, initial, monthly) {
  const useLive = S.end === LIVE.month;
  let data, live = [], dfx;
  try {
    [data, dfx] = await Promise.all([Promise.all(hs.map(h => loadDaily(h.key))), loadDailyFx(), loadFlags()]);
    if (useLive) live = await Promise.all(hs.map(h => loadLive(liveKind(U.get(h.key)))));
  } catch (e) { return showEmpty('종목 데이터를 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.'); }
  if (seq !== runSeq) return;
  const stamps = [];
  const assets = hs.map((h, i) => {
    const it = U.get(h.key);
    let px = data[i].px;
    const v = useLive && live[i].m.get(it.code), day = useLive ? liveDay(it, live[i].stamp) : '';
    const lastDay = DAILY.get(h.key).last;
    // 마지막 일별 날짜보다 뒤이고 값이 바뀌었을 때만 (장 시작 전·휴장일엔 어제 종가 그대로라 붙이지 않는다)
    if (v && day > lastDay && day.slice(0, 7) === LIVE.month && v !== px.get(lastDay)) {
      px = new Map(px); px.set(day, v); stamps.push(live[i].stamp);
    }
    return { key: h.key, name: it.label, ccy: it.mk === 'U' ? 'USD' : 'KRW', px, dv: data[i].dv, w: h.w };
  });
  let fx = dfx;
  if (useLive && LIVE.fx && LIVE.fxDate && !dfx.has(LIVE.fxDate)) { fx = new Map(dfx); fx.set(LIVE.fxDate, LIVE.fx); }
  S.liveStamp = stamps.sort()[0] || '';
  let r;
  try {
    r = BT.simulateDaily({ assets, fx, start: S.start, end: S.end, initial, monthly, reinvest: S.reinvest,
      rebalance: S.rebalance ? 12 : 0, fxMode: S.fxKRW ? 'krw' : 'fixed', freq: S.freq, day: S.day, wd: S.wd });
  } catch (e) { return showEmpty(escapeHtml(e.message)); }
  showEmpty('');
  render(r, hs, range, { initial, monthly });
  syncUrl();
  loadRolling(seq, hs, initial, monthly);
}

// ── 결과 그리기 ─────────────────────────────────────────
function recovery(r) {
  // 최대 낙폭 바닥 이후 이전 고점을 처음 넘은 시점 (월별: 개월 수, 일별: 날짜 차이)
  const t0 = r.months.indexOf(r.mddAt);
  let peak = 0; for (let t = 0; t <= t0; t++) peak = Math.max(peak, r.idx[t]);
  for (let t = t0 + 1; t <= r.n; t++) if (r.idx[t] >= peak) return { m: r.months[t], text: r.daily ? daysText(r.mddAt, r.months[t]) : spanText(t - t0) };
  return null;
}
// 날짜 사이 기간: 두 달 미만은 'N일', 그 이상은 개월·년
function daysText(a, b) {
  const days = Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  return days < 60 ? `${days}일` : spanText(Math.round(days / 30.44));
}
// 급등락 표시가 있는 달 ('종목 YYYY-MM')
function flaggedIn(hs, from, to) {
  return hs.flatMap(h => (FLAGS.get(h.key) || []).filter(f => f.m >= from && f.m <= to && f.type !== 'gap').map(f => `${U.get(h.key).label} ${f.m}`));
}
function warnings(r, hs, range) {
  const out = [];
  if (r.est) r.est.list.forEach(e => out.push(`<b>상장 전 추정</b> · ${escapeHtml(e.name)}의 <b>${e.from} ~ ${e.until}</b>은 실제 거래 결과가 아니라 <b>${escapeHtml(e.proxy)}</b>의 수익률로 거슬러 계산한 추정입니다${/×환율/.test(e.proxy) ? '(그달 말 매매기준율 환산, 분배금은 미국 원천징수 15% 뺌)' : ''}. 보수 차이는 고치지 않았습니다${/×환율/.test(e.proxy) ? ' — 상장 뒤 실제 ETF가 대용보다 해마다 0.5~1%p쯤 낮았던 경우가 많아, 추정 수익률은 실제보다 높게 나올 수 있습니다' : ''}.`));
  if (range.est && range.estDaily) out.push('상장 전 추정을 켜서 일별 대신 월말 기준으로 계산했습니다.');
  if (r.est) out.push('아래 「아무 때나 시작했어도」는 추정 없이 실제 상장 후 자료만 씁니다.');
  if (range.limiter && range.lo === S.start)
    out.push(range.est && estStartOf(range.limiter.key)
      ? `가장 늦게 시작하는 <b>${escapeHtml(range.limiter.label)}</b>(상장 전 추정 포함 ${range.limStart}부터) 때문에 그보다 앞선 기간은 계산할 수 없습니다.`
      : `가장 늦게 상장한 <b>${escapeHtml(range.limiter.label)}</b>(${range.limStart}) 때문에 그보다 앞선 기간은 계산할 수 없습니다.`);
  if (r.spanMonths < 36) out.push(`기간이 <b>${spanText(r.spanMonths)}</b>밖에 안 됩니다. 짧은 기간의 결과는 우연에 크게 좌우되니 긴 기간과 함께 보세요.`);
  const krS = hs.map(h => U.get(h.key)).filter(it => it.mk === 'K' && it.kind === '주식');
  if (krS.length && S.start < KR_STOCK_SAFE_START)
    out.push('국내 주식의 <b>2000년 이전 데이터</b>에는 값이 튀는 오류가 섞여 있을 수 있습니다.');
  const flagged = flaggedIn(hs, S.start, S.end);
  if (flagged.length)
    out.push(`한 달에 5배 이상 오르거나 80% 이상 빠진 구간이 있습니다: <b>${escapeHtml(flagged.slice(0, 4).join(', '))}</b>${flagged.length > 4 ? ` 외 ${flagged.length - 4}곳` : ''}. 실제 급등락일 수도, 데이터 오류일 수도 있습니다.`);
  if (!r.daily) {
    const some = hs.filter(h => DAILY.has(h.key)).length, no = hs.filter(h => !DAILY.has(h.key)).map(h => U.get(h.key).label);
    if (some && no.length) out.push(`<b>${escapeHtml(no.slice(0, 3).join(', '))}</b>${no.length > 3 ? ` 외 ${no.length - 3}종목` : ''}에 일별 데이터가 없어 월말 기준으로 계산했습니다. 일별 표시가 있는 종목끼리 고르면 거래일 단위로 계산합니다.`);
  }
  if (r.daily && S.end === LIVE.month && S.liveStamp)
    out.push(`이번 달은 어제까지 종가에 <b>${escapeHtml(S.liveStamp)} 시세</b>를 오늘 값으로 붙여 계산했습니다.`);
  if (!r.daily && S.end === LIVE.month)
    out.push(`끝 월(${S.end})은 아직 끝나지 않은 달이라 <b>${escapeHtml(S.liveStamp || '최근')} 시세</b>로 계산했습니다${hs.some(h => h.key.startsWith('U:')) && LIVE.fxDate ? ` (환율 ${escapeHtml(LIVE.fxDate)} 매매기준율)` : ''}. 이번 달 미국 종목 배당은 매주 토요일에 반영됩니다.`);
  return out;
}
function render(r, hs, range, amt) {
  const yrs = spanText(r.spanMonths);
  const usdAny = hs.some(h => h.key.startsWith('U:'));
  const eb = estBounds(r);
  LAST_EST = r.est;
  const badge = (r.daily ? '<span class="calc-badge">일별 정밀 계산</span>' : '<span class="calc-badge monthly">월말 기준 계산</span>') +
    (eb ? `<span class="calc-badge est">${eb.until}까지 추정</span>` : '');
  const when = r.daily ? `${r.labels[0]} ~ ${r.labels[r.n]} (${yrs}) · 매 거래일 종가` + (S.mode !== 'lump' ? ` · ${freqText()} 적립` : '')
    : `${S.start} ~ ${S.end} (${yrs}) · 매달 말 종가${S.end === LIVE.month && S.liveStamp ? ` (이번 달은 ${escapeHtml(S.liveStamp)} 시세)` : ''}`;
  $('data-basis').innerHTML = badge + when +
    (usdAny ? ` · 미국 종목 ${S.fxKRW ? '원화 환산(매매기준율)' : `시작${r.daily ? '일' : ' 달'} 환율 ${r.fx0.toLocaleString()}원 고정`}` : '');
  $('bt-warnings').innerHTML = warnings(r, hs, range).map(w => `<div class="bt-warn${(w.startsWith('가장 늦게') || w.startsWith('끝 월') || w.startsWith('이번 달은') || w.includes('월말 기준으로 계산했습니다') || w.includes('「아무 때나')) ? ' soft' : w.startsWith('<b>상장 전 추정') ? ' est' : ''}">${w}</div>`).join('');
  $('group-desc').textContent = `${S.reinvest ? '배당 재투자' : '배당 현금 수령'} · ${S.rebalance ? '매년 리밸런싱' : '리밸런싱 안 함'} · 수수료·세금 제외${eb ? ` · ${eb.until}까지 상장 전 추정 포함` : ''}`;

  const gain = r.finalValue - r.invested;
  $('r-final').textContent = fmtWon(r.finalValue);
  $('r-final-sub').textContent = (S.reinvest ? `${yrs} 뒤 평가액` : `보유 ${fmtWon(r.holdings)} + 쌓인 배당 현금 ${fmtWon(r.cash)}`) + (eb ? ' · 추정 포함' : '');
  $('r-invested').textContent = fmtWon(r.invested);
  $('r-invested-sub').textContent = [amt.initial ? `처음 ${fmtWon(amt.initial)}` : '', amt.monthly ? (r.daily && S.freq !== 'm' ? `${freqText()} ${r.contribCount.toLocaleString()}번 (한 달 ${fmtWon(amt.monthly)})` : `월 ${fmtWon(amt.monthly)} × ${r.contribCount}번`) : ''].filter(Boolean).join(' + ');
  $('r-gain').textContent = (gain >= 0 ? '+' : '') + fmtWon(gain);
  $('r-gain').className = 'stat-value ' + cls(gain);
  $('r-gain-sub').textContent = `원금 대비 ${pct(gain / r.invested)}${eb ? ' · 추정 포함' : ''}`;
  // 현금 수령이면 받은 배당은 재투자되지 않으므로 '실제 내 돈' 수익률(IRR)이 대표값, 시간가중(재투자 가정)은 보조
  const cashHead = !S.reinvest && r.irr != null && r.totalDiv > 0;
  const head = cashHead ? r.irr : r.cagr;
  $('r-cagr-label').textContent = cashHead ? '실제 내 돈 기준 연수익률' : '연평균 수익률';
  $('r-cagr').textContent = pct(head);
  $('r-cagr').className = 'stat-value ' + cls(head);
  $('r-cagr-sub').textContent = cashHead ? `배당 재투자 가정 시 연 ${pct(r.cagr)} (시간가중)`
    : r.irr != null && amt.monthly ? `내 돈 기준 연 ${pct(r.irr)}` : '상품 자체 성과(배당 포함)';
  if (eb) $('r-cagr-sub').textContent += ' · 추정 포함';
  $('r-mdd').textContent = pctPlain(r.mdd);
  const rec = recovery(r);
  $('r-mdd-sub').textContent = r.mdd > -0.001 ? '빠진 적 없음' : `${r.mddAt} 바닥 · ${rec ? `${rec.text} 만에 회복` : '아직 회복 전'}${estPeak(r, eb) ? ' · 추정 구간' : ''}`;
  if (r.worst) {
    $('r-worst').textContent = pct(r.worst.ret); $('r-worst').className = 'stat-value ' + cls(r.worst.ret); $('r-worst-sub').textContent = `${r.worst.year}년${estYearTag(r.worst.year, eb, ' · ')}`;
    $('r-best').textContent = pct(r.best.ret); $('r-best').className = 'stat-value ' + cls(r.best.ret); $('r-best-sub').textContent = `${r.best.year}년${estYearTag(r.best.year, eb, ' · ')}`;
  } else {
    ['r-worst', 'r-best'].forEach(id => { $(id).textContent = '-'; $(id).className = 'stat-value'; $(id + '-sub').textContent = '1월~12월이 다 들어간 해가 없음'; });
  }
  $('r-div').textContent = fmtWon(r.totalDiv);
  // 추정 구간(상장 첫 달까지)에 받은 배당 합계 — 여러 종목이면 다른 종목의 실제 분배금도 들어가므로 기간 뜻으로 적는다
  const estDiv = eb ? r.rows.reduce((s, x) => s + (x.m <= eb.m0 ? x.div : 0), 0) : 0;
  $('r-div-sub').textContent = (r.totalDiv > 0 ? `최근 ${divAvgMonths(r)}개월 월평균 ${fmtWonFine(r.monthlyDivAvg)}` : '받은 배당 없음') +
    (estDiv > 0 ? ` · 추정 구간 중 받은 ${fmtWon(estDiv)} 포함` : '');

  drawCharts(r);
  drawTables(r, hs);
  drawInsight(r, hs, rec);
}

// ── 아무 때나 시작했어도 (롤링) ──────────────────────────
// 위 결과가 일별이어도 여기는 항상 월말 종가. 기간은 입력한 시작·끝이 아니라 조합의 전체 가능 기간.
let rollArgs = null, rollLine = '';          // 마지막 계산 조건(보유 기간 버튼은 이것만 다시 계산) · 결과 복사용 한 줄
async function loadRolling(seq, hs, initial, monthly) {
  rollArgs = null; rollLine = '';
  $('roll-body').style.opacity = .4;
  const range = periodRange(false);
  let data;
  try {
    data = await Promise.all(hs.map(h => loadAsset(h.key)));
    await new Promise(r => setTimeout(r, 30));      // 위 결과를 먼저 그린 뒤 계산
  } catch (e) { if (seq === runSeq) rollMessage('롤링 계산에 필요한 월별 데이터를 불러오지 못했습니다.'); return; }
  if (seq !== runSeq) return;
  const assets = hs.map((h, i) => {
    const it = U.get(h.key);
    return { key: h.key, name: it.label, ccy: it.mk === 'U' ? 'USD' : 'KRW', px: data[i].px, dv: data[i].dv, w: h.w };
  });
  rollArgs = { hs, limiter: range.limiter, limStart: range.limStart,
    o: { assets, fx: FX, start: range.safeLo, end: range.hi, curMonth: LIVE.month, initial, monthly, reinvest: S.reinvest,
      rebalance: S.rebalance ? 12 : 0, fxMode: S.fxKRW ? 'krw' : 'fixed' } };
  drawRolling();
}
function rollMessage(msg) {
  $('roll-msg').style.display = msg ? '' : 'none';
  $('roll-msg').textContent = msg;
  $('roll-body').style.display = msg ? 'none' : '';
  if (msg) $('roll-sub').textContent = '보유 기간을 정해 모든 시작월의 결과를 비교합니다';
}
function drawRolling() {
  if (!rollArgs) return;
  const { o, hs, limiter, limStart } = rollArgs;
  let r;
  try { r = BT.rolling(o, S.roll); } catch (e) { return rollMessage(e.message); }
  const span = Math.max(0, r.months - 1);
  document.querySelectorAll('#roll-seg button').forEach(b => {
    b.disabled = +b.dataset.v * 12 > span;
    b.classList.toggle('on', +b.dataset.v === S.roll);
    b.setAttribute('aria-pressed', +b.dataset.v === S.roll);
  });
  if (!r.worst) {
    const why = limiter ? ` (가장 늦게 상장한 종목: ${limiter.label} ${limStart}부터)` : '';
    return rollMessage(span < 60 ? `데이터가 ${spanText(span)}뿐이라 5년 롤링도 불가합니다${why}.`
      : `데이터가 ${spanText(span)}뿐이라 ${S.roll}년 롤링 불가${why}. 위에서 더 짧은 기간을 골라 주세요.`);
  }
  rollMessage('');
  $('roll-body').style.opacity = '';
  const ws = r.windows, n = ws.length, lost = ws.filter(w => w.loss).length;
  const metric = r.byMoney ? '내 돈 기준 연수익률' : '시간가중 연평균 수익률';
  const term = `${S.roll}년 ${o.monthly > 0 ? '투자' : '보유'}`;
  $('roll-sub').textContent = `${term} · 시작월 ${ws[0].start} ~ ${ws[n - 1].start}, ${n.toLocaleString()}개 구간 (데이터 ${r.first} ~ ${r.last}) · ${metric}`;
  const put = (id, v, sub) => { $(id).textContent = `연 ${pct(v)}`; $(id).className = 'stat-value ' + cls(v); $(id + '-sub').textContent = sub; };
  put('roll-worst', r.worst.rate, `${r.worst.start} 시작 → ${r.worst.end}`);
  put('roll-median', r.median, '절반은 이보다 높고 절반은 낮음');
  put('roll-best', r.best.rate, `${r.best.start} 시작 → ${r.best.end}`);
  $('roll-loss').textContent = pctPlain(r.lossRatio);
  $('roll-loss-sub').textContent = `${n.toLocaleString()}개 중 ${lost.toLocaleString()}개가 넣은 돈보다 적게 끝남`;
  const flagged = flaggedIn(hs, r.first, r.last);
  $('roll-flag').style.display = flagged.length ? '' : 'none';
  $('roll-flag').textContent = flagged.length ? `전체 기간에 급등락(또는 데이터 오류) 가능 구간이 있습니다: ${flagged.slice(0, 4).join(', ')}${flagged.length > 4 ? ` 외 ${flagged.length - 4}곳` : ''}` : '';
  const opt = baseOpts(axisPct);
  opt.plugins = { legend: { display: false }, tooltip: { callbacks: {
    title: c => `${ws[c[0].dataIndex].start} 시작 → ${ws[c[0].dataIndex].end}`,
    label: c => `연 ${axisPct(c.parsed.y)}${ws[c.dataIndex].loss ? ' · 원금 손실' : ''}` } } };
  opt.scales.y.suggestedMin = 0;
  opt.scales.y.grid = { color: c => c.tick.value === 0 ? 'rgba(58,47,38,.45)' : 'rgba(58,47,38,.07)' };
  chart('c5', { type: 'line', data: { labels: ws.map(w => w.start), datasets: [
    { label: '시작월별 연수익률', data: ws.map(w => w.rate), borderColor: COLORS[0], borderWidth: 1.8, pointRadius: n > 1 ? 0 : 4, tension: .1,
      fill: { target: 'origin', above: 'rgba(217,84,43,.10)', below: 'rgba(46,94,138,.30)' } },
  ] }, options: opt });
  rollLine = `${term}를 모든 시작월로(${n}개 구간·월말 기준): ${metric} 최악 ${pct(r.worst.rate)}(${r.worst.start} 시작) · 중간 ${pct(r.median)} · 최고 ${pct(r.best.rate)}(${r.best.start} 시작) · 손실로 끝난 비율 ${pctPlain(r.lossRatio)}`;
}

function baseOpts(yFmt) {
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { labels: { font: { family: 'Pretendard', weight: 700 }, boxWidth: 12 } },
      tooltip: { callbacks: { label: c => `${c.dataset.label}: ${yFmt(c.parsed.y)}` } } },
    scales: { x: { grid: { display: false }, ticks: { font: { family: 'Pretendard' }, maxTicksLimit: 8, autoSkip: true } },
      y: { ticks: { font: { family: 'Pretendard' }, callback: v => yFmt(v, true) }, grid: { color: 'rgba(58,47,38,.07)' } } },
  };
}
// 말풍선 제목(날짜) 뒤에 '(추정)' — 추정 가격으로 평가한 점(0~iu 번째)만. 추정이 없으면 opts 그대로
function estTip(opts, iu) {
  if (iu >= 0) opts.plugins.tooltip.callbacks.title = it => it.length ? `${it[0].label}${it[0].dataIndex <= iu ? ' (추정)' : ''}` : '';
  return opts;
}
function chart(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart($(id), cfg); }
const axisPct = (v, axis) => axis ? Math.round(v * 100) + '%' : (v * 100).toFixed(1) + '%';
// 차트용 점 줄이기 — 일별은 수천 개라 구간별 마지막 값으로 줄이되, 낙폭은 구간 최저값을 남겨 바닥이 사라지지 않게 한다
function chartSeries(r) {
  const N = r.n + 1, MAX = 900;
  const val = r.rows.map(x => x.value + x.cash), inv = r.rows.map(x => x.invested);
  if (N <= MAX * 1.5) return { labels: r.months, val, inv, dd: r.dd };
  const b = Math.ceil(N / MAX), out = { labels: [], val: [], inv: [], dd: [] };
  for (let i = 0; i < N; i += b) {
    const j = Math.min(N - 1, i + b - 1);
    let k = i; for (let t = i; t <= j; t++) if (r.dd[t] < r.dd[k]) k = t;
    out.labels.push(r.months[j]); out.val.push(val[j]); out.inv.push(inv[j]); out.dd.push(r.dd[k]);
  }
  return out;
}
function drawCharts(r) {
  const won = (v, axis) => axis ? fmtShort(v) : fmtWon(v);
  const cs = chartSeries(r);
  // 상장 전 추정: iu = 추정 가격으로 평가한 마지막 점. 그다음 점(상장 첫 달)까지 가는 선도 추정 수익률이라 점선
  const eb = estBounds(r), iu = eb ? cs.labels.reduce((k, m, i) => (m <= eb.until ? i : k), -1) : -1;
  const estPl = iu >= 0 ? [estShade(Math.min(cs.labels.length - 1, iu + 1))] : [];
  const seg = iu >= 0 ? { borderDash: c => (c.p0DataIndex <= iu ? [5, 4] : undefined) } : undefined;
  $('c1-sub').textContent = `${r.daily ? '매 거래일' : '매달 말'} 평가액 (배당을 현금으로 받으면 쌓인 현금 포함)${iu >= 0 ? ` · 회색 바탕 점선 구간(~${eb.until})은 상장 전 추정` : ''}`;
  chart('c1', { type: 'line', plugins: estPl, data: { labels: cs.labels, datasets: [
    { label: '최종 금액', data: cs.val, borderColor: COLORS[0], backgroundColor: 'rgba(217,84,43,.08)', fill: true, borderWidth: 2.2, pointRadius: 0, tension: .15, segment: seg },
    { label: '넣은 돈', data: cs.inv, borderColor: COLORS[3], borderDash: [6, 4], borderWidth: 1.8, pointRadius: 0, fill: false, stepped: true },
  ] }, options: estTip(baseOpts(won), iu) });
  const p = axisPct;
  chart('c2', { type: 'line', plugins: iu >= 0 ? [estShade(Math.min(cs.labels.length - 1, iu + 1), false, true)] : [], data: { labels: cs.labels, datasets: [
    { label: '고점 대비', data: cs.dd, borderColor: '#2E5E8A', backgroundColor: 'rgba(46,94,138,.15)', fill: true, borderWidth: 1.6, pointRadius: 0, tension: .1, segment: seg },
  ] }, options: estTip(Object.assign(baseOpts(p), { plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `고점 대비 ${p(c.parsed.y)}` } } } }), iu) });
  const ys = r.yearly;
  // 추정이 들어간 해는 막대를 옅게 + 회색 바탕
  const yt = ys.map(y => estYearTag(y.year, eb)), yu = yt.reduce((k, t, i) => (t ? i : k), -1);
  const yPl = yu >= 0 ? [estShade(yu, true)] : [], ya = i => (yt[i] ? '.4' : '.8');
  chart('c3', { type: 'bar', plugins: yPl, data: { labels: ys.map(y => y.partial ? `${y.year}*` : y.year), datasets: [
    { label: '연 수익률', data: ys.map(y => y.ret), backgroundColor: ys.map((y, i) => y.ret >= 0 ? `rgba(200,64,42,${ya(i)})` : `rgba(46,94,138,${ya(i)})`), borderRadius: 4 },
  ] }, options: Object.assign(baseOpts(p), { plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `연 수익률 ${(c.parsed.y * 100).toFixed(1)}%${yt[c.dataIndex] ? ` (${yt[c.dataIndex]})` : ''}` } } } }) });
  $('c4-card').style.display = r.totalDiv > 0 ? '' : 'none';
  if (r.totalDiv > 0) {
    $('c4-sub').textContent = S.reinvest ? '받자마자 다시 투자한 배당 (재투자 덕에 해마다 늘어나는지 보세요)' : '현금으로 받은 배당 — 이 돈을 생활비로 썼다고 보면 됩니다';
    chart('c4', { type: 'bar', plugins: yPl, data: { labels: ys.map(y => y.partial ? `${y.year}*` : y.year), datasets: [
      { label: '받은 배당', data: ys.map(y => y.div), backgroundColor: ys.map((y, i) => (yt[i] ? 'rgba(139,111,71,.35)' : 'rgba(139,111,71,.75)')), borderRadius: 4 },
    ] }, options: Object.assign(baseOpts(won), { plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `받은 배당 ${fmtWon(c.parsed.y)}${yt[c.dataIndex] ? ` (${yt[c.dataIndex]})` : ''}` } } } }) });
  }
}
function drawTables(r, hs) {
  const tot = r.perAsset.reduce((s, a) => s + a.value, 0);
  const usdAny = r.perAsset.some(a => a.ccy === 'USD');
  // 원화 환산이면 미국 종목 가격 변동도 원화 기준(환율 포함) — 평가액·배당 열과 같은 기준. 환율 고정이면 달러 기준
  const pxHead = !usdAny ? '가격 변동' : S.fxKRW ? '가격 변동<span class="sub">원화 기준</span>' : '가격 변동<span class="sub">달러 기준</span>';
  $('asset-table').innerHTML = `<thead><tr><th>종목</th><th>목표 비중</th><th>${pxHead}</th><th>받은 배당</th><th>마지막 평가액</th></tr></thead><tbody>` +
    r.perAsset.map((a, i) => {
      const it = U.get(a.key);
      const e = r.est && r.est.list.find(x => x.name === it.label);
      return `<tr><td class="name">${escapeHtml(it.label)}<span class="sub">${it.mk === 'K' ? '국내' : '미국'} ${it.kind} · ${escapeHtml(it.code)}</span>${e ? `<span class="sub est">${e.until}까지 ${escapeHtml(ro(e.proxy))} 추정</span>` : ''}</td>
        <td>${pctPlain(a.w, 0)}</td><td class="${cls(a.priceRet)}">${pct(a.priceRet)}${a.ccy === 'USD' && S.fxKRW ? `<span class="sub">달러 기준 ${pct(a.priceRetLocal)}</span>` : ''}</td><td>${fmtWon(a.div)}</td>
        <td>${fmtWon(a.value)}<span class="sub">지금 비중 ${tot ? pctPlain(a.value / tot) : '-'}</span></td></tr>`;
    }).join('') + '</tbody>';
  $('year-table').innerHTML = `<thead><tr><th>연도</th><th>수익률</th><th>연말 금액</th><th>넣은 돈(누적)</th><th>받은 배당</th></tr></thead><tbody>` +
    r.yearly.map(y => `<tr class="${[y.partial ? 'partial' : '', estYearTag(y.year, estBounds(r)) ? 'est' : ''].join(' ').trim()}"><td>${y.year}${y.partial ? '<span class="sub">1년 미만</span>' : ''}${estYearTag(y.year, estBounds(r), '<span class="sub est">', '</span>')}</td>
      <td class="${cls(y.ret)}">${pct(y.ret)}</td><td>${fmtWon(y.value)}</td><td>${fmtWon(y.invested)}</td><td>${fmtWon(y.div)}</td></tr>`).join('') + '</tbody>';
}
function drawInsight(r, hs, rec) {
  const names = hs.map(h => U.get(h.key).label);
  const who = names.length === 1 ? names[0] : `${names[0]} 등 ${names.length}종목`;
  $('insight-title').textContent = `${r.daily ? r.labels[0] : S.start}부터 ${spanText(r.spanMonths)}, 넣은 돈 ${fmtWon(r.invested)} → ${fmtWon(r.finalValue)}${r.est ? ' (상장 전 추정 포함)' : ''}`;
  let d = `${escapeHtml(who)}에 투자했다면 연평균 <strong>${pct(r.cagr)}</strong>(배당 포함, 상품 자체 성과${r.est ? ', 상장 전 추정 포함' : ''})였습니다. `;
  if (!S.reinvest && r.irr != null && r.totalDiv > 0)
    d += `다만 이 숫자는 배당을 바로 재투자했다고 가정한 값이고, 배당을 현금으로 받아 쌓아 두면 <strong>실제 내 돈 기준으로는 연 ${pct(r.irr)}</strong>입니다. `;
  const eb = estBounds(r), mddEst = estPeak(r, eb);
  if (r.mdd < -0.001) d += `하지만 그 사이 고점 대비 <strong>${pctPlain(r.mdd)}</strong>까지 빠진 적이 있고(${r.mddAt}${mddEst ? ', 추정 구간 포함' : ''}), ${rec ? `원래 수준을 되찾는 데 <strong>${rec.text}</strong>이 걸렸습니다` : '아직 그 고점을 되찾지 못했습니다'}. `;
  if (r.worst) d += `최악의 해는 ${r.worst.year}년(${pct(r.worst.ret)}${estYearTag(r.worst.year, eb, ', ')})이었습니다. `;
  d += '<br><br>최종 금액만큼 중요한 건 <strong>그 하락 구간을 실제로 버틸 수 있었는지</strong>입니다. 같은 종목도 기간을 바꾸면 결과가 크게 달라지니, 위의 빠른 기간 버튼으로 하락장 전후도 꼭 돌려 보세요.';
  if (hs.some(h => h.key.startsWith('U:')) && S.fxKRW && r.fxN) {
    const fxr = r.fxN / r.fx0 - 1;
    d += `<br><br>💱 같은 기간 원/달러 환율은 ${r.fx0.toLocaleString()}원 → ${r.fxN.toLocaleString()}원(${pct(fxr)})으로, 미국 종목 결과에 그만큼 ${fxr >= 0 ? '보탬이' : '손해가'} 됐습니다. 위 환율 스위치를 끄면 달러 기준 성과를 볼 수 있습니다.`;
  }
  if (!S.reinvest && r.totalDiv > 0) d += `<br><br>💵 배당을 현금으로 받았다면 최근 ${divAvgMonths(r)}개월 동안 한 달 평균 <strong>${fmtWonFine(r.monthlyDivAvg)}</strong>을 받은 셈입니다.`;
  if (r.est) d += `<br><br>🧭 이 결과에는 실제 거래 결과가 아닌 <strong>상장 전 추정</strong>이 들어 있습니다(${escapeHtml(estSpans(r.est.list))}). 실제 상장 후 결과만 보려면 위 추정 스위치를 끄세요.`;
  $('insight-desc').innerHTML = d;
  // 결과 들고 다음 계산기로: 이 연평균 수익률로 목표금액, 이 낙폭의 회복 (값은 주소로 넘김)
  // 상장 전 추정이 섞인 연평균은 넘기지 않는다 (목표금액 링크 숨김, 회복 링크는 수익률 없이)
  const nx = [], rateOk = !r.est && r.cagr > 0 && r.cagr * 100 <= 30;
  const yrs = Math.min(80, Math.max(1, Math.round(r.spanMonths / 12)));
  if (rateOk) {
    const g = new URLSearchParams({ mode: 'fv', rate: (r.cagr * 100).toFixed(2), years: yrs, from: 'backtest',
      current: S.mode === 'dca' ? 0 : Math.round(S.initial), monthly: S.mode === 'lump' ? 0 : Math.round(S.monthly) });
    nx.push(`<a class="cta-link secondary" href="https://ttokjaetv.github.io/goal-calc/?${g}" target="_blank" rel="noopener">연 ${pctPlain(r.cagr)}가 앞으로도 나온다면? 목표금액 계산 →</a>`);
  }
  if (r.mdd < -0.05) {
    const l = new URLSearchParams({ mode: 'rate', loss: (-r.mdd * 100).toFixed(1) });
    if (rateOk) l.set('rate', (r.cagr * 100).toFixed(2));
    nx.push(`<a class="cta-link secondary" href="https://ttokjaetv.github.io/loss-recovery/?${l}" target="_blank" rel="noopener">${pctPlain(r.mdd)}${mddEst ? '(추정 포함)' : ''} 빠지면 회복까지 얼마나? →</a>`);
  }
  $('insight-next').innerHTML = nx.join('');
}

// ── 공유 ────────────────────────────────────────────────
function stateQuery() {
  const p = new URLSearchParams();
  p.set('a', S.holdings.filter(h => h.key).map(h => `${h.key}*${h.w}`).join(','));
  p.set('mode', S.mode); p.set('i', S.initial); p.set('m', S.monthly);
  if (!S.periodAuto) { p.set('s', S.start); p.set('e', S.end); }
  p.set('r', S.reinvest ? 1 : 0); p.set('b', S.rebalance ? 1 : 0); p.set('fx', S.fxKRW ? 'krw' : 'usd');
  // 일별 적립 설정 — 기본값(매월 말일)이면 넣지 않아 예전 링크와 같은 모양
  if (S.freq !== 'm') p.set('freq', S.freq);
  if (S.freq === 'm' && S.day !== 'L') p.set('day', S.day);
  if (S.freq === 'w') p.set('wd', S.wd);
  if (S.roll !== 10) p.set('roll', S.roll);
  if (S.est) p.set('est', 1);                  // 상장 전 추정 — 켰을 때만 (예전 링크와 같은 모양)
  return p.toString();
}
function syncUrl() { try { history.replaceState(null, '', '?' + stateQuery()); } catch (e) { /* file:// 등 */ } }
function readUrl() {
  const p = new URLSearchParams(location.search);
  if (!p.get('a')) return false;
  const ok = p.get('a').split(',').filter(s => /^[KU]:[0-9A-Za-z.\-_/]+\*\d+(\.\d+)?$/.test(s));
  if (!ok.length) return false;
  S.holdings = ok.slice(0, MAX_HOLDINGS).map(s => { const [k, w] = s.split('*'); return { id: nextId++, key: k, w: +w }; });
  if (['lump', 'dca', 'mix'].includes(p.get('mode'))) S.mode = p.get('mode');
  if (p.has('i')) $('initial').value = Math.max(0, +p.get('i') || 0);
  if (p.has('m')) $('monthly').value = Math.max(0, +p.get('m') || 0);
  const re = /^\d{4}-\d{2}$/;
  if (re.test(p.get('s') || '') && re.test(p.get('e') || '')) { S.start = p.get('s'); S.end = p.get('e'); S.periodAuto = false; }
  $('reinvest').checked = p.get('r') !== '0';
  $('rebalance').checked = p.get('b') === '1';
  $('fxmode').checked = p.get('fx') !== 'usd';
  if (['m', 'w', 'd'].includes(p.get('freq'))) S.freq = p.get('freq');
  const day = p.get('day');
  if (/^\d+$/.test(day || '') && +day >= 1 && +day <= 28) S.day = +day;
  if (/^[1-5]$/.test(p.get('wd') || '')) S.wd = +p.get('wd');
  if (['5', '10', '15', '20'].includes(p.get('roll'))) S.roll = +p.get('roll');
  $('estimate').checked = p.get('est') === '1';
  return true;
}
function copyText() {
  const v = id => $(id).textContent;
  const names = S.holdings.filter(h => U.has(h.key)).map(h => `${U.get(h.key).label} ${h.w}%`).join(', ');
  return [`[백테스트] ${names}`, `${S.start} ~ ${S.end} · ${$('group-desc').textContent}`,
    `넣은 돈 ${v('r-invested')} → 최종 ${v('r-final')} (${v('r-gain-sub')})`,
    `${v('r-cagr-label')} ${v('r-cagr')}${S.reinvest ? '' : ` · ${v('r-cagr-sub')}`} · 최대 낙폭 ${v('r-mdd')}${v('r-mdd-sub').includes('추정') ? ' (추정 구간 포함)' : ''} · 최악의 해 ${v('r-worst')} (${v('r-worst-sub')})`,
    `받은 배당 ${v('r-div')}`, LAST_EST ? `※ 상장 전 추정 포함: ${estSpans(LAST_EST.list)} (실제 거래 결과 아님${LAST_EST.list.some(e => /×환율/.test(e.proxy)) ? ', 보수 차이를 빼지 않아 실제보다 높게 나올 수 있음' : ''})` : '', rollLine, location.href].filter(Boolean).join('\n');
}
async function copy(s, btn) {
  try { await navigator.clipboard.writeText(s); } catch (e) {
    const t = document.createElement('textarea'); t.value = s; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
  const o = btn.textContent; btn.textContent = '✅ 복사했습니다'; setTimeout(() => { btn.textContent = o; }, 1500);
}

// ── 시작 ────────────────────────────────────────────────
function bind() {
  $('add-holding-btn').addEventListener('click', () => {
    if (S.holdings.length >= MAX_HOLDINGS) return;
    S.holdings.push({ id: nextId++, key: '', w: 0 }); renderHoldings();
    const inputs = document.querySelectorAll('.combo-input'); inputs[inputs.length - 1].focus();
  });
  document.querySelectorAll('[data-combo]').forEach(b => b.addEventListener('click', () => setCombo(b.dataset.combo)));
  document.querySelectorAll('#mode-seg button').forEach(b => b.addEventListener('click', () => {
    S.mode = b.dataset.v; document.querySelectorAll('#mode-seg button').forEach(x => x.classList.toggle('on', x === b)); schedule();
  }));
  document.querySelectorAll('#freq-seg button').forEach(b => b.addEventListener('click', () => {
    S.freq = b.dataset.v; document.querySelectorAll('#freq-seg button').forEach(x => x.classList.toggle('on', x === b)); schedule();
  }));
  document.querySelectorAll('#roll-seg button').forEach(b => b.addEventListener('click', () => {
    S.roll = +b.dataset.v; syncUrl(); drawRolling();
  }));
  ['buy-day', 'buy-wd'].forEach(id => $(id).addEventListener('change', schedule));
  ['initial', 'monthly'].forEach(id => $(id).addEventListener('input', () => { placeUnits(); schedule(); }));
  ['reinvest', 'rebalance', 'fxmode', 'estimate'].forEach(id => $(id).addEventListener('change', schedule));
  $('start').addEventListener('change', () => { if ($('start').value) { S.start = $('start').value; S.periodAuto = false; schedule(); } });
  $('end').addEventListener('change', () => { if ($('end').value) { S.end = $('end').value; S.periodAuto = false; schedule(); } });
  document.querySelectorAll('#quick-periods [data-q]').forEach(b => b.addEventListener('click', () => quickPeriod(b.dataset.q)));
  $('share-link').addEventListener('click', e => copy(location.href, e.currentTarget));
  $('share-copy').addEventListener('click', e => copy(copyText(), e.currentTarget));
  window.addEventListener('resize', placeUnits);
}
async function init() {
  $('buy-day').innerHTML = '<option value="L">마지막 거래일</option>' +
    Array.from({ length: 28 }, (_, i) => `<option value="${i + 1}">${i + 1}일</option>`).join('');
  bind();
  if (!readUrl()) S.holdings = [{ id: nextId++, key: 'U:SCHD', w: 50 }, { id: nextId++, key: 'U:QQQ', w: 50 }];
  document.querySelectorAll('#mode-seg button').forEach(x => x.classList.toggle('on', x.dataset.v === S.mode));
  document.querySelectorAll('#freq-seg button').forEach(x => x.classList.toggle('on', x.dataset.v === S.freq));
  $('buy-day').value = String(S.day); $('buy-wd').value = String(S.wd);
  renderHoldings();
  try {
    await Promise.all([loadIndex(), loadLiveFx(), loadDailyIndex()]);
    const n = UL.length.toLocaleString();
    $('data-status').innerHTML = `<span class="ds-dot ok"></span>국내·미국 ${n}종목${DAILY.size ? ` (주요 ${DAILY.size.toLocaleString()}종목은 일별)` : ''} <span class="ds-date">· 가격 매일·배당 국내 매일/미국 매주 갱신</span>`;
  } catch (e) {
    $('data-status').innerHTML = '<span class="ds-dot"></span>종목 데이터를 불러오지 못했습니다. 새로고침해 주세요.';
    return showEmpty('종목 데이터를 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.');
  }
  S.holdings = S.holdings.filter(h => U.has(h.key));
  if (!S.holdings.length) S.holdings = [{ id: nextId++, key: 'U:SCHD', w: 50 }, { id: nextId++, key: 'U:QQQ', w: 50 }];
  renderHoldings();
  run();
}
document.addEventListener('DOMContentLoaded', init);
