(function () {
'use strict';
const E = window.Engine, DAY = 864e5;
const $ = s => document.querySelector(s);
const LS = {
  get(k, def) { try { const v = localStorage.getItem('shiome.' + k); return v ? JSON.parse(v) : def; } catch (e) { return def; } },
  set(k, v) { try { localStorage.setItem('shiome.' + k, JSON.stringify(v)); } catch (e) { /* 容量超過などは無視 */ } },
  del(k) { try { localStorage.removeItem('shiome.' + k); } catch (e) { /* noop */ } }
};
const S = { sel: 'm', range: 365, tab: 'judge', status: {}, cfg: LS.get('cfg', { src: 'auto', tdKey: '' }), stocks: {}, loading: false };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ok = x => x != null && x === x && isFinite(x);
const usd = x => ok(x) ? '$' + Math.round(x).toLocaleString('en-US') : '—';
const usd2 = x => ok(x) ? '$' + x.toFixed(2) : '—';
const kfmt = v => v >= 1e5 ? (v / 1000).toFixed(0) + 'k' : v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v.toFixed(0);
const pc = (x, dg, sign) => { if (!ok(x)) return '—'; let t = (x * 100).toFixed(dg == null ? 1 : dg); if (+t === 0) t = t.replace('-', ''); return (sign !== false && +t > 0 ? '+' : '') + t + '%'; };
const dkey = t => new Date(t).toISOString().slice(0, 10);
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate(); };
const ymd = t => { const d = new Date(t); return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate(); };
const mdw = t => { const d = new Date(t); return md(t) + '（' + WD[d.getDay()] + '）'; };
const hm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const ORDER = ['avoid', 'wait', 'try', 'buy'];

async function jget(url, ms) {
  const c = new AbortController(), id = setTimeout(() => c.abort(), ms || 15000);
  try { const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(id); }
}
async function tget(url, ms) {
  const c = new AbortController(), id = setTimeout(() => c.abort(), ms || 20000);
  try { const r = await fetch(url, { signal: c.signal, cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.text(); }
  finally { clearTimeout(id); }
}

/* ================= data loaders ================= */
const SRCNAME = { binance: 'Binance（BTC/USDT 現物）', bitstamp: 'Bitstamp（BTC/USD）', kraken: 'Kraken（BTC/USD）' };
const LOADERS = {
  async binance(cached) {
    let rows = cached ? cached.slice(0, -1) : [];
    let start = rows.length ? rows[rows.length - 1][0] + DAY : Date.UTC(2017, 7, 17);
    let lastErr;
    for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
      try {
        const add = []; let st = start;
        for (let i = 0; i < 8; i++) {
          const k = await jget(host + '/api/v3/klines?symbol=BTCUSDT&interval=1d&startTime=' + st + '&limit=1000');
          if (!Array.isArray(k)) throw new Error('形式が違います');
          k.forEach(x => add.push([+x[0], +x[1], +x[2], +x[3], +x[4], +x[5]]));
          if (k.length < 1000) break; st = +k[k.length - 1][0] + DAY;
        }
        return rows.concat(add);
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  },
  async bitstamp() {
    return (await loadCsv()).filter(p => p[0] >= '2012-01-01').map(p => [Date.parse(p[0] + 'T00:00:00Z'), +p[1], +p[2], +p[3], +p[4], +p[5]]);
  },
  async kraken() {
    const j = await jget('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440');
    const key = Object.keys(j.result || {}).find(k => k !== 'last'); if (!key) throw new Error('形式が違います');
    return j.result[key].map(x => [x[0] * 1000, +x[1], +x[2], +x[3], +x[4], +x[6]]);
  }
};
async function liveCandle(rows) { // 今日の作りかけの足。判定には使わない（今の値段と、暫定の速報だけ）。出来高は取引所で桁が違うので、Bitstampの20日平均×経過時間で置く
  const t0 = rows[rows.length - 1][0] + DAY, now = Date.now(); if (now < t0 || now >= t0 + DAY) return null;   // CSVに今朝の足がまだ無いときは足さない（他の取引所の確定足を混ぜない）
  const v20 = rows.slice(-20).reduce((a, r) => a + r[5], 0) / 20 * Math.min(1, (now - t0) / DAY);
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) { try { const k = await jget(host + '/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1', 8000); if (Array.isArray(k) && k.length && +k[0][0] === t0) return [t0, +k[0][1], +k[0][2], +k[0][3], +k[0][4], v20]; } catch (e) { /* 次へ */ } }
  try { const j = await jget('research/live.json?t=' + Math.floor(now / 6e5), 15000), h = (j.h1 || []).filter(x => x[0] * 1000 >= t0); if (h.length && j.price > 0 && now - Date.parse(j.at) < 3 * 36e5) return [t0, h[0][1], Math.max(j.price, ...h.map(x => x[2])), Math.min(j.price, ...h.map(x => x[3])), j.price, v20]; } catch (e) { /* なし */ }
  return null;
}
async function loadDaily() {
  /* 2026-12-26：判定の土台は「Bitstampの確定した日足（data/btc-usd-daily.csv、2012年〜）」だけにした。毎朝の通知・記録・過去の検証と同じデータ。
     以前はBinanceの日足＋DVOL＋資金調達率で計算していて、出来高の違いで中期の判定が通知と食い違う日が1割ほどあった（20／75の境目で動く決まりなので、1つにそろえる） */
  const cache = LS.get('daily', null), okC = cache && cache.src === 'bitstamp' && cache.v === 2 && cache.rows && cache.rows.length > 2000, errs = [];
  try {
    const due = okC && Date.now() >= cache.rows[cache.rows.length - 1][0] + 2 * DAY;   // 新しい足が出ているはずの時刻を過ぎたら、控えは使わず取りに行く
    const fresh = okC && !due && Date.now() - cache.at < 10 * 60e3;
    let rows = fresh ? cache.rows : (await LOADERS.bitstamp()).filter(r => r[0] + DAY <= Date.now());
    if (rows && rows.length > 2000) {
      const at = fresh ? cache.at : Date.now(); if (!fresh) LS.set('daily', { src: 'bitstamp', v: 2, rows, at });
      const lv = await liveCandle(rows);
      S.status.price = { ok: true, name: '価格（判定の土台）', note: 'Bitstampの確定した日足、' + rows.length + '日分（通知・検証と同じ）' + (lv ? '。今の値段は別に取得' : '') };
      return { src: 'bitstamp', rows: lv ? rows.concat([lv]) : rows, at, live: true };
    }
    errs.push('自前の日足');
  } catch (e) { errs.push('自前の日足'); }
  if (okC) { S.status.price = { ok: false, name: '価格（判定の土台）', note: '取得できません。' + ymd(cache.at) + ' に保存したデータを表示中' }; return cache; }
  for (const src of ['binance', 'kraken']) {   // 予備：値段だけは出す。中期の決まり（20／75）は出さない（p4MM が NaN を返す）
    try { const rows = await LOADERS[src](null); if (rows && rows.length > 300) { S.status.price = { ok: false, name: '価格（判定の土台）', note: '判定の土台の日足が取れず、' + SRCNAME[src] + ' の値段だけ表示中。中期の判定は出せません' }; return { src, rows, at: Date.now(), live: true }; } } catch (e) { /* 次へ */ }
  }
  throw new Error('価格データを取得できません。通信環境を確認して、右上の更新ボタンを押してください。');
}
const CSV_OWN = 'data/btc-usd-daily.csv', CSV_EXT = 'https://raw.githubusercontent.com/rcaljouw/btc-price-history/main/data/btc-usd-daily.csv';
async function loadCsv() { // 自分のリポジトリの控えを先に見て、古ければ外部の控えも見る。新しい方を使う
  const parse = txt => txt.trim().split('\n').slice(1).map(l => l.split(',')).filter(p => p.length >= 6 && +p[4] > 0);
  let a = null, b = null;
  try { a = parse(await tget(CSV_OWN + '?t=' + Math.floor(Date.now() / 3e5))); } catch (e) { /* 自前の控えなし */ }
  const fresh = a && a.length > 2000 && Date.now() - Date.parse(a[a.length - 1][0]) < 2.6 * DAY;
  if (!fresh) { try { b = parse(await tget(CSV_EXT)); } catch (e) { /* 外部も不可 */ } }
  const best = [a, b].filter(x => x && x.length > 2000).sort((x, y) => (x[x.length - 1][0] < y[y.length - 1][0] ? 1 : -1))[0];
  if (!best) throw new Error('csv');
  return best;
}
async function loadLong() {
  const c = LS.get('long', null); if (c && Date.now() - c.at < 6 * 36e5) return c.rows;
  const rows = (await loadCsv()).filter(p => p[0] >= '2012-01-01').map(p => [Date.parse(p[0] + 'T00:00:00Z'), +p[4]]);
  if (rows.length < 2000) throw new Error('short');
  LS.set('long', { at: Date.now(), rows }); return rows;
}
async function loadHourly() { // 直近8日ほどの1時間足。米国株の引けの時刻のBTC価格を知るために使う
  let lastErr;
  for (const host of ['https://data-api.binance.vision', 'https://api.binance.com']) {
    try { const k = await jget(host + '/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=200'); if (!Array.isArray(k) || !k.length) throw new Error('empty'); const m = new Map(); k.forEach(x => m.set(+x[0], +x[4])); m.rows = k.map(x => [+x[0], +x[1], +x[2], +x[3], +x[4], +x[5]]); return m; }
    catch (e) { lastErr = e; }
  }
  throw lastErr;
}
const DB = 'https://www.deribit.com/api/v2/public/';
async function loadOptions() {
  const [bs, ix] = await Promise.all([jget(DB + 'get_book_summary_by_currency?currency=BTC&kind=option', 20000), jget(DB + 'get_index_price?index_name=btc_usd')]);
  if (!bs.result || !bs.result.length) throw new Error('empty');
  return { list: bs.result, spot: ix.result.index_price };
}
async function loadDvol() {
  const c = LS.get('dvol', {}), keys = Object.keys(c).sort();
  const start = keys.length ? Date.parse(keys[keys.length - 1]) - 2 * DAY : Date.UTC(2021, 2, 1);
  let end = Date.now();
  for (let i = 0; i < 8; i++) {
    const j = await jget(DB + 'get_volatility_index_data?currency=BTC&start_timestamp=' + start + '&end_timestamp=' + end + '&resolution=1D');
    const r = j.result || {}, data = r.data || [];
    data.forEach(x => { c[dkey(x[0])] = +x[4]; });
    if (!r.continuation || !data.length || r.continuation <= start) break; end = r.continuation;
  }
  LS.set('dvol', c); return c;
}
const FB = 'https://fapi.binance.com';
async function loadFunding() {
  const c = LS.get('fund', { last: 0, days: {} });
  let start = c.last ? c.last + 1 : Date.UTC(2019, 8, 1);
  for (let i = 0; i < 12; i++) {
    const a = await jget(FB + '/fapi/v1/fundingRate?symbol=BTCUSDT&startTime=' + start + '&limit=1000');
    if (!Array.isArray(a) || !a.length) break;
    a.forEach(x => { const k = dkey(+x.fundingTime), o = c.days[k] || (c.days[k] = [0, 0]); o[0] += +x.fundingRate; o[1]++; c.last = Math.max(c.last, +x.fundingTime); });
    if (a.length < 1000) break; start = c.last + 1;
  }
  LS.set('fund', c); return c;
}
async function loadFutures() {
  const q = '?symbol=BTCUSDT&period=4h&limit=180';
  const r = await Promise.allSettled([
    jget(FB + '/fapi/v1/premiumIndex?symbol=BTCUSDT'), jget(FB + '/futures/data/openInterestHist' + q),
    jget(FB + '/futures/data/globalLongShortAccountRatio' + q), jget(FB + '/futures/data/topLongShortPositionRatio' + q)
  ]);
  const val = i => r[i].status === 'fulfilled' ? r[i].value : null, out = {};
  if (val(0) && val(0).lastFundingRate != null) { out.fundNow = +val(0).lastFundingRate; out.mark = +val(0).markPrice; }
  if (Array.isArray(val(1))) out.oi = val(1).map(x => ({ t: +x.timestamp, oi: +x.sumOpenInterest, px: +x.sumOpenInterestValue / +x.sumOpenInterest })).filter(x => x.oi > 0 && x.px > 0);
  if (Array.isArray(val(2))) out.ls = val(2).map(x => ({ t: +x.timestamp, r: +x.longShortRatio }));
  if (Array.isArray(val(3))) out.top = val(3).map(x => ({ t: +x.timestamp, r: +x.longShortRatio }));
  if (!out.oi && out.fundNow == null) throw new Error('empty');
  return out;
}
async function loadOkx() {
  const [oi, fr] = await Promise.all([jget('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP'), jget('https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP')]);
  const o = oi.data && oi.data[0], f = fr.data && fr.data[0]; if (!o) throw new Error('empty');
  let hist = null; try { const h = await jget('data/okx_oi.json?t=' + Math.floor(Date.now() / 6e5)); if (h && Array.isArray(h.rows)) hist = h.rows; } catch (e) { /* 履歴の控えなし */ }
  return { oi: +o.oiCcy, oiUsd: +o.oiUsd, t: +o.ts, fund: f ? +f.fundingRate : NaN, hist };
}
async function loadBybit() {
  const q = 'category=linear&symbol=BTCUSDT';
  const [tk, oh, ar] = await Promise.allSettled([jget('https://api.bybit.com/v5/market/tickers?' + q), jget('https://api.bybit.com/v5/market/open-interest?' + q + '&intervalTime=4h&limit=200'), jget('https://api.bybit.com/v5/market/account-ratio?' + q + '&period=4h&limit=180')]);
  const t = tk.status === 'fulfilled' && tk.value.result && tk.value.result.list && tk.value.result.list[0]; if (!t) throw new Error('empty');
  const out = { oi: +t.openInterest, oiUsd: +t.openInterestValue, fund: +t.fundingRate };
  if (oh.status === 'fulfilled' && oh.value.result) out.hist = oh.value.result.list.map(x => [+x.timestamp, +x.openInterest]);
  if (ar.status === 'fulfilled' && ar.value.result) out.ls = ar.value.result.list.map(x => ({ t: +x.timestamp, r: +x.buyRatio / Math.max(1e-9, +x.sellRatio) }));
  return out;
}
async function loadOnchain() { // 恐怖と強欲指数・MVRV・ハッシュレート・マイナー収入（リポジトリの控え＋恐怖指数の最新値）
  const j = await jget('data/onchain.json?t=' + Math.floor(Date.now() / 36e5), 30000);
  try { const f = await jget('https://api.alternative.me/fng/?limit=3'); (f.data || []).forEach(x => { const k = dkey(+x.timestamp * 1000); if (j.fng && !j.fng.some(r => r[0] === k)) j.fng.push([k, +x.value]); }); } catch (e) { /* 最新値なし */ }
  return j;
}
async function loadRepoJson(name) { return await jget('data/' + name + '?t=' + Math.floor(Date.now() / 36e5), 20000); }
async function loadFxLive() { // ドル円をその場で（Coinbaseの為替のレート、ブラウザから直接読める）
  const j = await jget('https://api.coinbase.com/v2/exchange-rates?currency=USD', 8000), r = j && j.data && j.data.rates && +j.data.rates.JPY;
  if (!(r > 50)) throw new Error('取得できません'); return { px: r, t: Date.now() };
}
async function loadTdLive() { // 米国株の今の値段（Twelve Dataの無料キーがある時だけ）。無料枠を使いすぎないよう、10分は同じ値を使う
  if (!S.cfg.tdKey) return null;
  const c = LS.get('tdp', null); if (c && Date.now() - c.t < 10 * 60e3 && c.key === S.cfg.tdKey) return c.v;
  const j = await jget('https://api.twelvedata.com/price?symbol=MSTU,CONL,ASST,MSTR,COIN&apikey=' + encodeURIComponent(S.cfg.tdKey), 12000), v = {};
  Object.keys(j || {}).forEach(k => { const p = j[k] && +j[k].price; if (p > 0) v[k] = { px: p, t: Date.now() }; });
  if (!Object.keys(v).length) throw new Error((j && j.message) || '取得できません'); LS.set('tdp', { t: Date.now(), key: S.cfg.tdKey, v }); return v;
}
function tdLiveOf(sym) { const x = S.tdLive && S.tdLive[sym]; return x && Date.now() - x.t < 30 * 60e3 ? x : null; }
async function loadLiveStocks() { // MSTR・COINのトークン化株式（24時間取引）。米国株の値段にほぼ連動し、ブラウザから直接読める
  const out = {};
  await Promise.all([['MSTR', 'MSTRX_USDT'], ['COIN', 'COINX_USDT']].map(async ([sym, pair]) => {
    try { const j = await jget('https://api.gateio.ws/api/v4/spot/tickers?currency_pair=' + pair, 8000); const x = Array.isArray(j) && j[0]; if (x && +x.last > 0) out[sym] = { px: +x.last, hi: +x.high_24h, lo: +x.low_24h, t: Date.now(), src: 'Gate（' + sym + 'x）' }; } catch (e) { /* 取れなければBTCからの換算 */ }
  }));
  if (!Object.keys(out).length) throw new Error('取得できません'); return out;
}
async function loadNews() { return await jget('data/news.json?t=' + Math.floor(Date.now() / 36e5), 20000); }
async function loadCoinbase() {
  const [tk, cd] = await Promise.all([jget('https://api.exchange.coinbase.com/products/BTC-USD/ticker'), jget('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400')]);
  const days = {}; (cd || []).forEach(x => { days[dkey(x[0] * 1000)] = +x[4]; });
  return { now: +tk.price, days };
}
async function loadDeribitPerp() {
  const j = await jget(DB + 'get_book_summary_by_currency?currency=BTC&kind=future');
  const p = (j.result || []).find(x => x.instrument_name === 'BTC-PERPETUAL'); if (!p) throw new Error('empty');
  return { fundNow: +p.funding_8h, mark: +p.mark_price };
}
async function loadStockRepo() {
  const txt = await tget('data/stocks.json?t=' + Math.floor(Date.now() / 6e5), 15000);
  const j = JSON.parse(txt); if (!j || !j.symbols) throw new Error('empty');
  return j;
}
async function loadStock(sym) {
  const today = dkey(Date.now()), c = LS.get('stk.' + sym, null);
  if (c && c.day === today && c.key === S.cfg.tdKey) return c.vals;
  const j = await jget('https://api.twelvedata.com/time_series?symbol=' + sym + '&interval=1day&outputsize=1500&apikey=' + encodeURIComponent(S.cfg.tdKey), 20000);
  if (j.status === 'error' || !Array.isArray(j.values)) throw new Error(j.message || '取得できません');
  const vals = j.values.map(x => [x.datetime.slice(0, 10), +x.close]).filter(x => x[1] > 0).sort((a, b) => a[0] < b[0] ? -1 : 1);
  LS.set('stk.' + sym, { day: today, key: S.cfg.tdKey, vals }); return vals;
}

/* ================= events ================= */
const U = (y, m, d, h, mi) => Date.UTC(y, m - 1, d, h, mi || 0);
const BUILTIN = [
  [U(2026, 12, 4, 13, 30), '米雇用統計（11月分）', 3], [U(2026, 12, 9, 19), 'FOMC 政策金利発表', 3], [U(2026, 12, 10, 13, 30), '米CPI（11月分）', 3],
  [U(2027, 1, 8, 13, 30), '米雇用統計（12月分）', 3], [U(2027, 1, 13, 13, 30), '米CPI（12月分）', 3], [U(2027, 1, 27, 19), 'FOMC 政策金利発表', 3],
  [U(2027, 2, 5, 13, 30), '米雇用統計（1月分）', 3], [U(2027, 2, 11, 13, 30), '米CPI（1月分）', 3],
  [U(2027, 3, 5, 13, 30), '米雇用統計（2月分）', 3], [U(2027, 3, 10, 13, 30), '米CPI（2月分）', 3], [U(2027, 3, 17, 18), 'FOMC 政策金利発表', 3],
  [U(2027, 4, 2, 12, 30), '米雇用統計（3月分）', 3], [U(2027, 4, 13, 12, 30), '米CPI（3月分）', 3], [U(2027, 4, 28, 18), 'FOMC 政策金利発表', 3],
  [U(2027, 5, 7, 12, 30), '米雇用統計（4月分）', 3], [U(2027, 5, 12, 12, 30), '米CPI（4月分）', 3], [U(2027, 6, 4, 12, 30), '米雇用統計（5月分）', 3], [U(2027, 6, 9, 18), 'FOMC 政策金利発表', 3], [U(2027, 6, 10, 12, 30), '米CPI（5月分）', 3],
  [U(2027, 7, 2, 12, 30), '米雇用統計（6月分）', 3], [U(2027, 7, 14, 12, 30), '米CPI（6月分）', 3], [U(2027, 7, 28, 18), 'FOMC 政策金利発表', 3],
  [U(2027, 8, 6, 12, 30), '米雇用統計（7月分）', 3], [U(2027, 8, 11, 12, 30), '米CPI（7月分）', 3], [U(2027, 9, 3, 12, 30), '米雇用統計（8月分）', 3], [U(2027, 9, 14, 12, 30), '米CPI（8月分）', 3], [U(2027, 9, 15, 18), 'FOMC 政策金利発表', 3],
  [U(2027, 10, 8, 12, 30), '米雇用統計（9月分）', 3], [U(2027, 10, 14, 12, 30), '米CPI（9月分）', 3], [U(2027, 11, 5, 12, 30), '米雇用統計（10月分）', 3], [U(2027, 11, 10, 13, 30), '米CPI（10月分）', 3], [U(2027, 11, 17, 19), 'FOMC 政策金利発表', 3],
  [U(2027, 12, 3, 13, 30), '米雇用統計（11月分）', 3], [U(2027, 12, 10, 13, 30), '米CPI（11月分）', 3]
  , [Date.UTC(2026, 10, 30, 21), 'MSTRのMSCI USA指数からの除外（米国11/30の引け）', 2]
].map(x => ({ t: x[0], title: x[1], impact: x[2], kind: 'macro' }));
function evEnd() { return Math.max(...BUILTIN.filter(x => x.kind === 'macro' && x.impact >= 3).map(x => x.t)); }   // 内蔵の予定の最後の日。近づいたら知らせる
function allEvents() {
  const now = Date.now(), custom = LS.get('events', []).map((e, i) => Object.assign({ custom: true, idx: i }, e));
  return BUILTIN.concat(E.autoExpiries(now, 4), custom).filter(e => e.t > now - 6 * 36e5).sort((a, b) => a.t - b.t);
}

/* ================= compute ================= */
function setData(rows, src, asOf) {
  // asOf: そのデータを取得した時刻。取得時点で未確定だった日足は、日付が変わっても確定扱いにしない
  // 念のため、日付の重複と順序の乱れを取り除く
  { const seen = new Map(); rows.forEach(r => { if (r && ok(r[0]) && r[4] > 0) seen.set(r[0], r); }); rows = [...seen.values()].sort((x, y) => x[0] - y[0]); }
  const now = Date.now(), cut = Math.min(now, asOf || now), done = rows.filter(r => r[0] + DAY <= cut);
  const lr = rows.length ? rows[rows.length - 1] : null, live = lr && lr[0] + DAY > cut && lr[0] <= now && lr[0] + DAY > now ? lr : null;
  const n = done.length, d = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
  done.forEach((r, i) => { d.t[i] = r[0]; d.o[i] = r[1]; d.h[i] = r[2]; d.l[i] = r[3]; d.c[i] = r[4]; d.v[i] = r[5]; });
  S.d = d; S.src = src; S.liveRow = live;
  S.stale = n ? (now - (d.t[n - 1] + DAY)) / DAY : 99;
}
function alignMap(getter) { const d = S.d, a = new Float64Array(d.c.length).fill(NaN); for (let i = 0; i < a.length; i++) { const v = getter(dkey(d.t[i])); if (ok(v)) a[i] = v; } return a; }

function compute() {
  const d = S.d; if (!d || d.c.length < 300) return;
  const n = d.c.length, now = Date.now();
  const fundD = S.fund ? alignMap(k => { const o = S.fund.days[k]; return o && o[1] ? o[0] / o[1] : NaN; }) : null;
  const ex = {};   /* DVOL・資金調達率はスコアに入れない（通知・検証と同じ計算にする）。清算の予兆には fundD を使う */
  S.cyc = null;
  if (S.longRows && S.longRows.length > 2000) {
    const lt = [], lc = [], lastL = S.longRows[S.longRows.length - 1][0];
    S.longRows.forEach(r => { lt.push(r[0]); lc.push(r[1]); });
    for (let i = 0; i < n; i++) if (d.t[i] > lastL) { lt.push(d.t[i]); lc.push(d.c[i]); }
    const L = { t: lt, c: lc }, ls = E.longSeries(L), im = new Map(); lt.forEach((t, i) => im.set(t, i));
    const al = a => { const o = new Float64Array(n).fill(NaN); for (let i = 0; i < n; i++) { const k = im.get(d.t[i]); if (k != null) o[i] = a[k]; } return o; };
    ex.pl = al(ls.resid); ex.w200 = al(ls.w200); S._L = L; S._ls = ls;
  }
  S._ex = ex;
  S.R = E.run(d, ex);
  S.price = (S.liveRow && S.liveRow[4]) || (S.optRaw && S.optRaw.spot) || (S.fut && S.fut.mark) || d.c[n - 1];
  S.opt = S.optRaw ? E.analyzeOptions(S.optRaw.list, S.optRaw.spot || S.price, now) : null;
  if (S.opt && S.dvol) { const ks = Object.keys(S.dvol).sort(), last = ks[ks.length - 1]; S.opt.dvol = S.dvol[last]; const yr = ks.slice(-365).map(k => S.dvol[k]); S.opt.dvolPct = yr.filter(x => x < S.opt.dvol).length / yr.length; }
  if (S._L && S.longRows) { try { S.cyc = E.cycleInfo(S._L, S._ls, now, S.price); } catch (e) { S.cyc = null; } }
  { const m = S.R.ind.s200; let b = 0; for (let i = n - 14; i < n; i++) if (ok(m[i]) && d.c[i] < m[i]) b++; S.below200 = b >= 14; S.above200 = b === 0; }
  S.agg = aggregateFutures();
  S.liq = E.analyzeLiq({ oi: S.agg.series || (S.fut && S.fut.oi), fundDaily: fundD, fundNow: S.fut ? S.fut.fundNow : NaN, ls: S.agg.ls || (S.fut && S.fut.ls), top: S.fut && S.fut.top }, d, S.price);
  if (S.liq) { S.liq.agg = S.agg; }
  S.cbp = coinbasePremium();
  S.zones = E.entryZones(d, S.R.ind, S.price, S.opt, S.liq);
  S.events = allEvents();
  S.prov = null;
  decide(); computeStocks(); S.up = upside(); try { S.bg = bottomGauge(); } catch (e) { S.bg = null; } S.plan = buildPlan(); S.bo = bottomOutlook(); try { S.rt = retestState(); } catch (e) { S.rt = null; } S.pick = pickStock(); S.hold = holdAll(); writeLog();
}

function actsFrom(R) { // スコアの判定に、検証結果・イベント・清算リスクによる引き下げを反映する
  const liq = S.liq, acts = {};
  E.HORIZONS.forEach(h => {
    const z = R.hz[h.k]; let a = z.verdict; const why = [];
    const down = r => { const i = ORDER.indexOf(a); if (i >= 2) { a = ORDER[i - 1]; why.push(r); } };
    if (a !== 'na') {
      if (z.ev.status === 'bad' && ORDER.indexOf(a) >= 2) { a = 'wait'; why.push('検証で優位性を確認できず'); }
      if ((h.k === 's' || h.k === 'd') && S.ev48) down('重要イベント前');
      if ((h.k === 'd' || h.k === 's' || h.k === 'm') && liq && liq.ok && liq.longRisk >= 65) down('ロング清算リスク高');
    }
    acts[h.k] = { a, why, raw: z.verdict };
  });
  return acts;
}
const MAXBUY = 2, ADD_GAP = 14, GTH = 0.50, TRIAL_STOP = 0.10;
// 買い下がり（research/final.js）：予定額の半分を4回に分け、90日ぶりの終値安値で1回目、その後は1回目の買値の-10%・-20%・-30%で買い足す。残り半分は確認買い2回
const LAD_N = 4, LAD_STEP = 0.10, LAD_SHARE = 0.5, LAD_WARN = 0.5;
function ladderLots() { const c = S.cyc, from = c ? c.cur.h + 750 * DAY : 0; return lots().filter(p => p.kind === 'ladder' && lotTime(p) >= from).sort((a, b) => lotTime(a) - lotTime(b)); }
function ladderStartDay() { // 開始の合図：直近10日のうちに、確定した終値が90日ぶりの安値を付けた日（その日を返す）。まだ始めていない人は、合図から10日以内なら始めてよい（検証では、合図の当日に始めた場合と結果は同じ。research/ladwin.js）
  const c = S.d.c, n = c.length; for (let k = n - 1; k >= n - 10 && k >= 91; k--) { let m = Infinity; for (let j = k - 90; j <= k; j++) m = Math.min(m, c[j]); if (c[k] <= m * 1.001) return k; } return -1;
}
function ladderStart() { return ladderStartDay() >= 0; }
function trialSignal(R) { // 試し買いの合図：直近20日に90日ぶりの安値（終値）を付け、その後20日線を上抜いた。上抜きから3日以内で、まだ3%以上離れていない
  const d = S.d, n = d.c.length, c = d.c, s20 = (R || S.R).ind.s20;
  for (let i = n - 1; i >= n - 3 && i > 100; i--) {
    if (!(c[i] > s20[i] && c[i - 1] <= s20[i - 1])) continue;
    let m = Infinity; for (let j = i - 90; j <= i; j++) m = Math.min(m, c[j]);
    let fresh = false; for (let j = i - 20; j <= i; j++) if (c[j] <= m * 1.001) fresh = true;
    if (fresh && c[n - 1] > s20[n - 1] && c[n - 1] <= c[i] * 1.03) return { t: d.t[i], px: c[i] };
  }
  return null;
}
const WARN_DD = 0.35;   // 本買いの「想定外」ライン：過去の買い判定の後の最大の含み損（-34%）を超える下げ
function lotTime(p) { return p.date ? Date.parse(p.date + 'T00:00:00Z') : (p.at || 0); }
function lotBtc(p) { // その玉を買ったときのBTC価格。記録がなければ買った日の終値で補う
  if (p.btc > 0) return p.btc;
  if (p.date && S.d) { const T = Date.parse(p.date + 'T00:00:00Z'); for (let i = S.d.t.length - 1; i >= 0; i--) if (S.d.t[i] <= T) return S.d.c[i]; }
  return NaN;
}
function lots() { return LS.get('pos', []); }
function trialPos() { // 試し買いの玉のうち、撤退ラインが一番高い（先に割れる）もの
  const ts = lots().filter(p => p.kind === 'trial').map(p => ({ t: lotTime(p), btc: lotBtc(p) })).filter(x => x.btc > 0), old = LS.get('trial', null); if (old && old.btc > 0) ts.push(old);
  if (!ts.length) return null; const t = ts.sort((a, b) => b.btc - a.btc)[0]; return Object.assign({ stop: t.btc * (1 - TRIAL_STOP), n: ts.length }, t);
}
function cycleBuys() { // 記録した本買いのうち、今のサイクルの底値圏以降のもの（同じ日は1回と数える）
  const c = S.cyc; if (!c) return [];
  const from = c.cur.h + 750 * DAY, seen = new Set(), out = [];
  lots().filter(p => p.kind === 'buy' && ETF[p.sym] && ETF[p.sym].L > 0).map(p => ({ t: lotTime(p), btc: lotBtc(p) })).concat(LS.get('buys', [])).filter(b => b.t >= from).sort((a, b) => a.t - b.t).forEach(b => { const k = dkey(b.t); if (!seen.has(k)) { seen.add(k); out.push(b); } });
  return out;
}
function planDecision(acts) {
  // 買う／買わない の二択。ルールは過去4回のサイクルの検証で決めたもの（research/buyrule5.js の E）：
  //   1回目：底値圏〜回復期（半減期から750日目以降）で、中期の判定が「買い好機」
  //   買い足し：前回の買いから14日以上たち、中期の判定が「打診買い」以上。合計4回まで
  const c = S.cyc, liq = S.liq || {}, chk = [], why = [];
  if (!c) { // 長期の履歴が取れずサイクルを判定できないときは、中期の判定だけで決める
    const okm = acts.m.a === 'buy'; chk.push({ ok: okm, text: '中期の判定が「買い好機」（今は「' + E.VERDICT[acts.m.a] + '」）' });
    return { a: okm ? 'buy' : 'skip', why: [okm ? '中期が買い好機' : '中期の判定が買い好機ではない'], chk, n: 0, kind: 'first' };
  }
  const inPhase = c.phase === 'bottom' || c.phase === 'recover';
  chk.push({ ok: inPhase, text: 'サイクルが底値圏〜回復期（今は' + c.name + '、半減期から' + c.day + '日目）' });
  const buys = cycleBuys(), n = buys.length, last = n ? buys[n - 1].t : 0, gap = last ? (Date.now() - last) / DAY : Infinity;
  const first = n === 0, need = first ? 'buy' : 'try', lvM = ORDER.indexOf(acts.m.a), okM = lvM >= ORDER.indexOf(need);
  chk.push({ ok: okM, text: '中期の判定が「' + (first ? '買い好機' : '打診買い') + '」以上（今は「' + E.VERDICT[acts.m.a] + '」' + (acts.m.why.length ? '、' + acts.m.why.join('・') + 'で引き下げ中' : '') + '）' });
  if (!first) chk.push({ ok: gap >= ADD_GAP, text: '前回の買いから14日以上（今は' + Math.floor(gap) + '日）' });
  chk.push({ ok: n < MAXBUY, text: '確認買いが2回未満（今は' + n + '回）' });
  const bg = S.bg; if (bg) chk.push({ ok: bg.g >= GTH, text: '底らしさが50%以上（今は' + Math.round(bg.g * 100) + '%）。値段が底から離れすぎていないことの確認' });
  const evOk = !(S.ev48 && S.bigEv); chk.push({ ok: evOk, text: evOk ? '48時間以内に重要イベントなし' : S.bigEv.title + 'が48時間以内' });
  const lqOk = !(liq.ok && liq.longRisk >= 65); chk.push({ ok: lqOk, text: lqOk ? 'ロングの清算リスクは警戒水準ではない' : 'ロングの清算リスクが警戒水準' });
  let a = chk.every(x => x.ok) ? 'buy' : 'skip';
  if (a === 'buy') why.push(first ? '底値圏で、中期の判定が買い好機になった' : '買い判定が続いている（' + (n + 1) + '回目）');
  else why.push(chk.filter(x => !x.ok).map(x => x.text).join('／'));
  // 試し買いと撤退
  const tp = trialPos(), lastClose = S.d.c[S.d.c.length - 1]; let trial = null;
  if (tp && lastClose < tp.stop) { a = 'exit'; why.length = 0; why.push('試し買いの撤退ライン ' + usd(tp.stop) + ' を終値で割りました（' + md(S.d.t[S.d.c.length - 1]) + ' の終値 ' + usd(lastClose) + '）'); }
  // 買い下がり：確認買いの条件がそろっていない日でも、底値圏で90日ぶりの安値なら1回目を買う
  const lad = ladderLots(); let ladder = null;
  const ladChk = [
    { ok: inPhase, text: 'サイクルが底値圏〜回復期（今は' + c.name + '、半減期から' + c.day + '日目）' },
    { ok: !bg || bg.g >= GTH, text: '底らしさが50%以上（今は' + (bg ? Math.round(bg.g * 100) + '%' : '—') + '）' },
    (() => { const k = ladderStartDay(); return { ok: k >= 0, text: k >= 0 ? 'BTCの終値が90日ぶりの安値（' + md(S.d.t[k]) + 'の終値 ' + usd(S.d.c[k]) + '）。合図から10日以内なら始められる' : '直近10日に、BTCの終値の90日ぶりの安値がない' }; })(),
    { ok: !lad.length, text: 'このサイクルの買い下がりがまだ始まっていない（記録 ' + lad.length + '回）' }];
  if (a === 'skip' && inPhase && (!bg || bg.g >= GTH)) {
    if (!lad.length && ladderStart()) { a = 'ladder'; ladder = { step: 1 }; why.length = 0; why.push('底値圏で、BTCの終値が90日ぶりの安値を付けました'); }
  }
  return { a, why, chk, ladChk, n, kind: first ? 'first' : 'add', trial, tp, ladder, lad };
}
function computeProv() { // 暫定：今の値段のまま今日の日足が確定した場合の判定
  S.prov = null;
  const d = S.d, lr = S.liveRow, n = d ? d.c.length : 0, ex0 = S._ex; if (!lr || !ex0 || !S.freshDaily || S.stale >= 1 || !S.R) return;
  const now = Date.now(), frac = Math.min(1, Math.max(0, (now - lr[0]) / DAY)); if (frac < 0.15) return;
  const px = S.price, d2 = {}; ['t', 'o', 'h', 'l', 'c', 'v'].forEach(k => { d2[k] = new Float64Array(n + 1); d2[k].set(d[k]); });
  d2.t[n] = lr[0]; d2.o[n] = lr[1]; d2.h[n] = Math.max(lr[2], px); d2.l[n] = Math.min(lr[3], px); d2.c[n] = px; d2.v[n] = lr[5] / frac;   // 出来高は1日分に換算
  const ext = (a, v) => { if (!a) return null; const o = new Float64Array(n + 1).fill(NaN); o.set(a); o[n] = ok(v) ? v : a[n - 1]; return o; };
  const key = dkey(lr[0]), fd = S.fund && S.fund.days[key];
  const ex2 = { dvol: ext(ex0.dvol, S.dvol ? S.dvol[key] : NaN), fund: ext(ex0.fund, fd && fd[1] ? fd[0] / fd[1] : NaN), pl: null, w200: null };
  if (S._L && ex0.pl) { const L2 = { t: S._L.t.concat([lr[0]]), c: S._L.c.concat([px]) }, l2 = E.longSeries(L2), m = L2.c.length - 1; ex2.pl = ext(ex0.pl, l2.resid[m]); ex2.w200 = ext(ex0.w200, l2.w200[m]); }
  const R2 = E.run(d2, ex2), acts = actsFrom(R2), dec = planDecision(acts), pct = {};
  E.HORIZONS.forEach(h => { pct[h.k] = R2.hz[h.k].pct; });
  S.prov = { frac, pct, acts, a: dec.a, why: dec.why, at: now };
}
function aggregateFutures() {
  // Binance先物の4時間足の建玉に、OKX・Bybitの建玉（同じ時刻に最も近い値）を足す。期間の大半をカバーできる取引所だけを合算する
  const bin = S.fut && S.fut.oi, out = { ex: [], series: null, fund: NaN, ls: null, total: NaN };
  const cur = [];
  if (S.fut && bin && bin.length) cur.push({ name: 'Binance', oi: bin[bin.length - 1].oi, fund: S.fut.fundNow });
  if (S.okx) cur.push({ name: 'OKX', oi: S.okx.oi, fund: S.okx.fund });
  if (S.bybit) cur.push({ name: 'Bybit', oi: S.bybit.oi, fund: S.bybit.fund });
  const tot = cur.reduce((a, b) => a + (ok(b.oi) ? b.oi : 0), 0); out.total = tot; out.ex = cur.map(x => Object.assign({ share: tot > 0 ? x.oi / tot : NaN }, x));
  const fw = cur.filter(x => ok(x.fund) && ok(x.oi)); if (fw.length) out.fund = fw.reduce((a, b) => a + b.fund * b.oi, 0) / fw.reduce((a, b) => a + b.oi, 0);
  if (!bin || bin.length < 12) return out;
  const near = (h, t) => { let best = null, bd = Infinity; for (const x of h) { const dd = Math.abs(x[0] - t); if (dd < bd) { bd = dd; best = x; } } return bd <= 3 * 36e5 ? best[1] : NaN; };
  const extra = [];
  if (S.okx && S.okx.hist && S.okx.hist.length) { const h = S.okx.hist.concat([[S.okx.t, S.okx.oi]]); extra.push({ name: 'OKX', h }); }
  if (S.bybit && S.bybit.hist && S.bybit.hist.length) extra.push({ name: 'Bybit', h: S.bybit.hist });
  const use = extra.filter(e => bin.filter(b => ok(near(e.h, b.t))).length >= bin.length * 0.9);
  if (use.length) {
    out.series = bin.map(b => { let v = b.oi; for (const e of use) { const x = near(e.h, b.t); if (!ok(x)) return null; v += x; } return { t: b.t, oi: v, px: b.px }; }).filter(Boolean);
    out.seriesEx = ['Binance'].concat(use.map(e => e.name));
  }
  if (S.bybit && S.bybit.ls && S.fut && S.fut.ls) { const m = new Map(S.bybit.ls.map(x => [x.t, x.r])); out.ls = S.fut.ls.filter(x => m.has(x.t)).map(x => ({ t: x.t, r: (x.r + m.get(x.t)) / 2 })); if (out.ls.length < 20) out.ls = null; }
  return out;
}
function coinbasePremium() { // コインベースとBinanceの価格差。7日平均と90日平均の差を見る（検証では7〜30日後のリターンと同じ向き）
  const c = S.cb, d = S.d; if (!c || !d) return null;
  const n = d.c.length, prem = [];
  for (let i = Math.max(0, n - 120); i < n; i++) { const k = dkey(d.t[i]); if (ok(c.days[k])) prem.push(c.days[k] / d.c[i] - 1); }
  if (prem.length < 90) return null;
  const avg = a => a.reduce((x, y) => x + y, 0) / a.length, p7 = avg(prem.slice(-7)), p90 = avg(prem.slice(-90));
  const live = ok(c.now) && S.liveRow ? c.now / S.price - 1 : NaN;
  return { p7, p90, gap: p7 - p90, live };
}
function decide() {
  const now = Date.now(), flags = [], liq = S.liq, opt = S.opt, price = S.price;
  const big = S.events.find(e => e.impact >= 3 && e.t > now), hrs = big ? (big.t - now) / 36e5 : Infinity;
  const ev48 = hrs <= 48;
  if (big && hrs <= 48) flags.push({ lv: 'warn', src: 'イベント', text: big.title + ' まであと' + (hrs < 1 ? '1時間以内' : Math.round(hrs) + '時間') + '。前後は値が飛びやすいため、短期の買い判定は一段階下げます。' });
  else if (big && hrs <= 24 * 7) flags.push({ lv: 'info', src: 'イベント', text: mdw(big.t) + ' ' + hm(big.t) + ' に ' + big.title + '。その前に全額を入れない前提で。' });
  if (liq && liq.ok) {
    if (liq.flush) flags.push({ lv: 'good', src: '清算', text: '建玉が急減しました（24時間 ' + pc(liq.oi1) + '、3日 ' + pc(liq.oi3) + '）。レバレッジの整理が進んだ直後です。' });
    if (liq.longRisk >= 65) flags.push({ lv: 'warn', src: '清算', text: 'ロングの清算リスクが高い状態（' + liq.longRisk + '/100）。買いが積み上がっており、下げ始めると連鎖しやすいため、短期・中期の買い判定は一段階下げます。' });
    else if (liq.longRisk >= 45) flags.push({ lv: 'info', src: '清算', text: 'ロングがやや積み上がっています（清算リスク ' + liq.longRisk + '/100）。' });
    if (liq.shortRisk >= 65) flags.push({ lv: 'info', src: '清算', text: 'ショートが積み上がっています（踏み上げリスク ' + liq.shortRisk + '/100）。上に動くと買い戻しで加速しやすい形です。' });
    const cb = liq.clusters && liq.clusters.below[0];
    if (cb && cb.dist > -0.06) flags.push({ lv: 'info', src: '清算', text: '下 ' + pc(cb.dist) + '（' + usd(cb.p) + ' 付近）にロング清算の集中帯（推定）。そこまで下ヒゲが伸びる展開に注意。' });
  }
  if (S.review && S.review.status === 'warn') flags.push({ lv: 'warn', src: '定期点検', text: S.review.date + ' の点検で「要確認」があります。検証タブの「定期点検」を見てください。' });
  const rt0 = (() => { try { return retestState(); } catch (e) { return null; } })();
  if (rt0 && rt0.broke) flags.push({ lv: 'warn', src: '安値割れ', text: md(rt0.loT) + ' の安値 ' + usd(rt0.lo) + ' を終値で3%以上割りました。過去は、この後さらに大きく下げてから底を付けています。' + (p4On() ? '2倍から1倍に替えるかは、中期の判定（20未満）で決めます。' : '買い判定が出るまで待ってください。') });
  else if (rt0 && rt0.retest && S.liveRow && Math.min(S.liveRow[3], S.price || Infinity) < rt0.level) flags.push({ lv: 'warn', src: '安値割れ（日中）', text: '今日、一時 ' + usd(Math.min(S.liveRow[3], S.price)) + ' まで下げて、分かれ目 ' + usd(rt0.level) + ' を割りました。朝9時の終値がこれより下なら「割った」に変わります。' });
  else if (rt0 && rt0.retest) flags.push({ lv: 'info', src: '安値の試し直し', text: md(rt0.loT) + ' の安値 ' + usd(rt0.lo) + ' を試しています。終値で ' + usd(rt0.level) + ' を割るかどうかが分かれ目です。' });
  const cp = S.cbp;
  if (cp && ok(cp.gap) && Math.abs(cp.gap) >= 0.0008) flags.push({ lv: 'info', src: '米国の需給', text: cp.gap > 0 ? '米国の取引所（Coinbase）で買いが強まっています。過去は、この状態の後1週間〜1か月が上がりやすい傾向でした。' : '米国の取引所（Coinbase）で売りが優勢です。過去は、この状態の後1週間〜1か月が弱めの傾向でした。' });
  if (opt) {
    if (ok(opt.skew) && opt.skew >= 8) flags.push({ lv: 'info', src: 'オプション', text: 'プットが割高です（スキュー ' + opt.skew.toFixed(1) + 'pt）。オプション市場は下落への備えを強めています。' });
    if (ok(opt.skew) && opt.skew <= -5) flags.push({ lv: 'info', src: 'オプション', text: 'コールが割高です（スキュー ' + opt.skew.toFixed(1) + 'pt）。上昇期待が先行しています。' });
    const nr = opt.near;
    if (nr && nr.days <= 5 && ok(nr.maxPain) && Math.abs(nr.maxPain / price - 1) >= 0.03) flags.push({ lv: 'info', src: 'オプション', text: md(nr.exp) + ' 満期のマックスペインは ' + usd(nr.maxPain) + '（現値比 ' + pc(nr.maxPain / price - 1) + '）。満期までその方向に寄りやすいとされます。' });
    if (opt.callWall && opt.callWall.K / price - 1 <= 0.05) flags.push({ lv: 'info', src: 'オプション', text: '上 ' + pc(opt.callWall.K / price - 1) + ' の ' + usd(opt.callWall.K) + ' にコール建玉の壁。上値が重くなりやすい水準です。' });
  }
  S.ev48 = ev48; S.bigEv = big;
  S.act = actsFrom(S.R);
  if (S.stkStale) flags.unshift({ lv: 'warn', src: 'データ', text: 'MSTR・COINの株価が ' + S.stkLast + ' で止まっています。株価の目安は古い終値からの換算です。' });
  if (S.status.price && !S.status.price.ok && !(S.stale > 2.5)) flags.unshift({ lv: 'warn', src: 'データ', text: '価格データを更新できていません。' + ymd(S.d.t[S.d.c.length - 1]) + ' の確定分までで表示しています。通信を確認して「いま更新する」を押してください。' });
  if (S.stale > 2.5) flags.unshift({ lv: 'warn', src: 'データ', text: '価格データが ' + Math.floor(S.stale) + ' 日前で止まっています。判定は最新ではありません。' });
  S.flags = flags;
}

/* ---------- 上値の見通し：踏み上げか、蓋か ---------- */
function upside() {
  const q = S.liq, o = S.opt, price = S.price; if (!q || !q.ok) return null;
  const all = (q.clusters && q.clusters.all) || [];
  const fuelS = all.filter(x => x.side === 'S' && x.p < price * 1.08).reduce((a, b) => a + b.w, 0);
  const fuelL = all.filter(x => x.side === 'L' && x.p > price * 0.92).reduce((a, b) => a + b.w, 0);
  const ratio = fuelS + fuelL > 0 ? fuelS / (fuelS + fuelL) : NaN;
  const sc = (q.clusters && q.clusters.above) || [];
  const nearS = sc.slice().sort((a, b) => a.p - b.p)[0], bigS = sc.filter(x => x.dist <= 0.10).sort((a, b) => b.share - a.share)[0];
  const cw = o && o.callWall && o.callWall.K / price - 1 <= 0.08 ? o.callWall : null;
  const za = (S.zones.above || []).find(z => z.strength >= 2 && z.dist <= 0.06);
  const sq = [], lid = [];
  if (q.shortRisk >= 55) sq.push('ショートが積み上がっている（踏み上げリスク ' + q.shortRisk + '）');
  if (ok(q.fund7) && q.fund7 < 0) sq.push('資金調達率がマイナス（ショートが手数料を払ってでも売っている）');
  if (ok(q.oi3) && ok(q.px1) && q.oi3 > 0.03 && q.px1 <= 0) sq.push('値下がり中に建玉が増えている（新しいショートが入っている）');
  if (ok(ratio) && ratio >= 0.6) sq.push('上の清算の燃料が下より多い');
  if (nearS && nearS.dist <= 0.04) sq.push('すぐ上 ' + pc(nearS.dist) + ' にショート清算の集中帯');
  if (cw) lid.push('上 ' + pc(cw.K / price - 1) + ' の ' + usd(cw.K) + ' にコール建玉の壁');
  if (q.longRisk >= 55) lid.push('ロングが積み上がっていて、上がると利益確定の売りが出やすい（清算リスク ' + q.longRisk + '）');
  if (ok(q.fundPct) && q.fundPct >= 0.8) lid.push('資金調達率が過去1年の上位' + pc(1 - q.fundPct, 0, false) + '（買いが混んでいる）');
  if (za) lid.push('上 ' + pc(za.dist) + ' に節目が重なる価格帯（' + [...new Set(za.items.map(i => i.label))].slice(0, 2).join('、') + '）');
  if (ok(ratio) && ratio <= 0.35) lid.push('上に清算の燃料が少なく、上げても加速しにくい');
  const sp = sq.length, lp = lid.length;
  const type = sp >= 2 && sp > lp ? 'squeeze' : lp >= 2 && lp > sp ? 'lid' : 'neutral';
  const lidLv = [cw && cw.K, za && za.lo].filter(ok).sort((a, b) => a - b)[0];
  const tgt = bigS ? bigS.p : nearS ? nearS.p : NaN;
  return { type, sq, lid, lidLv, tgt, ratio };
}
const UPS = { squeeze: ['踏み上げ型', '上がり始めたら、ショートの買い戻しで加速しやすい形です。', 'v-buy'], lid: ['蓋をされやすい', '上がっても、売りに押さえられて止まりやすい形です。', 'v-avoid'], neutral: ['どちらとも言えない', '踏み上げの材料と、蓋の材料が拮抗しているか、どちらも弱い状態です。', 'v-wait'] };
function upsideCard(full) {
  const u = S.up; if (!u) return '';
  const [lab, txt, cls] = UPS[u.type];
  const lv = [];
  if (u.type !== 'lid' && ok(u.tgt)) lv.push(['踏み上げで走りやすい先', usd(u.tgt) + '（' + pc(u.tgt / S.price - 1) + '）']);
  if (ok(u.lidLv)) lv.push(['蓋になりやすい水準', usd(u.lidLv) + '（' + pc(u.lidLv / S.price - 1) + '）']);
  ['MSTR', 'COIN'].forEach(sym => { const an = S.stocks[sym] && S.stocks[sym].an; if (!an) return; const xs = []; if (u.type !== 'lid' && ok(u.tgt)) xs.push('走る先 ' + usd2(stockAt(an, u.tgt))); if (ok(u.lidLv)) xs.push('蓋 ' + usd2(stockAt(an, u.lidLv))); if (xs.length) lv.push([sym + ' 換算', xs.join('、')]); });
  const li = (arr, c) => arr.map(x => '<li class="' + c + '">' + esc(x) + '</li>').join('');
  return '<section class="card"><div class="row"><h2>上がったらどうなる？</h2><b class="' + cls + '">' + lab + '</b></div><p>' + txt + '</p>' +
    (u.sq.length || u.lid.length ? '<ul class="why2">' + li(u.sq, 'up') + li(u.lid, 'dn') + '</ul>' : '') +
    (lv.length ? '<dl class="kv">' + lv.map(x => '<dt>' + x[0] + '</dt><dd class="num">' + x[1] + '</dd>').join('') + '</dl>' : '') +
    (full ? upRecord() : '') +
    '<p class="sub">建玉・資金調達率・ロングショート比・清算の集中帯（推定）・オプションの建玉から判定しています。長い過去データがないため、バックテストではなく、日々の記録で答え合わせをしています。</p></section>';
}
function upRecord() {
  const d = S.d, idx = new Map(); for (let i = 0; i < d.t.length; i++) idx.set(dkey(d.t[i]), i);
  let n = 0, hit = 0, pend = 0; const rows = [];
  LS.get('log', []).filter(x => x.up).forEach(x => {
    const i = idx.get(x.k); if (i == null) return; if (i + 3 >= d.c.length) { pend++; return; }
    let mx = 0; for (let j = i + 1; j <= i + 3; j++) mx = Math.max(mx, d.h[j]);
    let r = null;
    if (x.up.t === 'lid' && x.up.lid) r = mx < x.up.lid * 1.005;
    else if (x.up.t === 'squeeze' && x.up.tg) r = mx >= x.up.tg * 0.995;
    if (r === null) return; n++; if (r) hit++; rows.push(x.k.slice(5).replace('-', '/') + ' ' + UPS[x.up.t][0] + '：' + (r ? '的中' : '外れ'));
  });
  if (!n && !pend) return '';
  return '<p class="sub">これまでの答え合わせ：' + (n ? n + '回中 ' + hit + '回的中' : 'まだ判定なし') + (pend ? '（' + pend + '回が判定待ち）' : '') + '。「蓋」は3日以内に蓋の水準を超えなければ的中、「踏み上げ」は3日以内に走る先へ届けば的中。' + (rows.length ? '直近：' + rows.slice(-3).join('、') : '') + '</p>';
}

/* ---------- 今日の行動プラン ---------- */
const lvOf = k => ORDER.indexOf(S.act[k].a);
function nyDST(t) { const d = new Date(t), y = d.getUTCFullYear(); const nth = (m, k) => { const x = new Date(Date.UTC(y, m, 1)); const off = (7 - x.getUTCDay()) % 7; return Date.UTC(y, m, 1 + off + 7 * (k - 1)); }; return t >= nth(2, 2) + 7 * 36e5 && t < nth(10, 1) + 6 * 36e5; }
function usSession(now) {
  for (let k = 0; k < 8; k++) {
    const day = new Date(now + k * DAY), y = day.getUTCFullYear(), m = day.getUTCMonth(), dd = day.getUTCDate();
    const base = Date.UTC(y, m, dd), wd = new Date(base).getUTCDay(); if (wd === 0 || wd === 6) continue;
    const off = nyDST(base + 15 * 36e5) ? 4 : 5, open = base + (9.5 + off) * 36e5, close = base + (16 + off) * 36e5;
    if (now < close) return { open, close, live: now >= open };
  }
  return null;
}
// 米国株式市場の休場日と短縮取引日（2026年11月〜2027年）。日付は米国東部の日付
const US_CLOSED = ['2026-11-26', '2026-12-25', '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24', '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19', '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25', '2029-01-01', '2029-01-15', '2029-02-19', '2029-03-30', '2029-05-28', '2029-06-19', '2029-07-04', '2029-09-03', '2029-11-22', '2029-12-25'];
const US_HOL = { '2026-11-26': '感謝祭', '2026-12-25': 'クリスマス', '2027-01-01': '元日', '2027-01-18': 'キング牧師の日', '2027-02-15': '大統領の日', '2027-03-26': '聖金曜日', '2027-05-31': '戦没者追悼の日', '2027-06-18': '奴隷解放記念日の振替', '2027-07-05': '独立記念日の振替', '2027-09-06': '労働者の日', '2027-11-25': '感謝祭', '2027-12-24': 'クリスマスの振替', '2028-01-17': 'キング牧師の日', '2028-02-21': '大統領の日', '2028-04-14': '聖金曜日', '2028-05-29': '戦没者追悼の日', '2028-06-19': '奴隷解放記念日', '2028-07-04': '独立記念日', '2028-09-04': '労働者の日', '2028-11-23': '感謝祭', '2028-12-25': 'クリスマス', '2029-01-01': '元日', '2029-01-15': 'キング牧師の日', '2029-02-19': '大統領の日', '2029-03-30': '聖金曜日', '2029-05-28': '戦没者追悼の日', '2029-06-19': '奴隷解放記念日', '2029-07-04': '独立記念日', '2029-09-03': '労働者の日', '2029-11-22': '感謝祭', '2029-12-25': 'クリスマス' };
const US_HALF = ['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24', '2029-07-03', '2029-11-23', '2029-12-24'];   // 13時（東部時間）で通常取引が終わる日
function usSegments(now, count) {
  // 米国株の取引時間（ET）：夜間 20:00-翌4:00（日〜木の夜）、プレ 4:00-9:30、通常 9:30-16:00、アフター 16:00-20:00（月〜金）
  const segs = [], H = 36e5, n0 = new Date(now);
  for (let k = -2; k <= 7; k++) {
    const base = Date.UTC(n0.getUTCFullYear(), n0.getUTCMonth(), n0.getUTCDate() + k), key = dkey(base);
    const off = nyDST(base + 15 * H) ? 4 : 5, at = h => base + (h + off) * H, wd = new Date(base).getUTCDay();
    const closed = US_CLOSED.includes(key), half = US_HALF.includes(key), nextClosed = US_CLOSED.includes(dkey(base + DAY));
    if (wd >= 1 && wd <= 5 && !closed) {
      const end = half ? 13 : 16;
      segs.push({ k: 'pre', name: 'プレ', s: at(4), e: at(9.5) }, { k: 'reg', name: half ? '通常取引（短縮）' : '通常取引', s: at(9.5), e: at(end) }, { k: 'aft', name: 'アフター', s: at(end), e: at(half ? 17 : 20) });
    }
    if (wd >= 0 && wd <= 4 && !closed && !nextClosed && !half) segs.push({ k: 'ovn', name: '夜間', s: at(20), e: at(28) });
  }
  segs.sort((a, b) => a.s - b.s);
  const i = segs.findIndex(x => now < x.e); if (i < 0) return [];
  return segs.slice(i, i + (count || 4)).map(x => Object.assign(x, { live: now >= x.s }));
}
function sessionStrip() {
  const now = Date.now(), sg = usSegments(now); if (!sg.length) return '';
  const cur = sg[0].live ? sg[0] : null;
  const lead = cur ? 'いま：' + cur.name + '（' + (cur.k === 'reg' ? '' : '指値のみで。') + 'あと' + Math.max(1, Math.round((cur.e - now) / 36e5)) + '時間）' : '米国株は休場中。次は ' + mdw(sg[0].s) + ' ' + hm(sg[0].s) + ' の' + sg[0].name + 'から';
  const far = now > Date.UTC(2029, 11, 31) ? '<p class="sub">2030年以降の米国の休場日は入っていません。</p>' : '';
  return '<div class="sess"><p class="sess-now">' + lead + '</p>' + far + '<ol>' + sg.map(x => '<li class="' + (x.live ? 'on' : '') + '"><b>' + x.name + '</b><span class="num">' + hm(x.s) + '〜' + hm(x.e) + '</span></li>').join('') + '</ol></div>';
}
function todayRange() {
  // 今日（朝9時〜翌朝9時）の値幅の予測。今日の日足の始値を中心に、その日に最初に取れた値幅の見込みで一度だけ決め、翌朝9時まで変えない
  const lr = S.liveRow, f = S.R.hz.d.fc; if (!lr || !S.freshDaily) return null;
  const key = dkey(lr[0]), all = LS.get('ranges', []), have = all.find(x => x.k === key);
  if (have) return { lo: have.lo, hi: have.hi, open: have.o, src: have.src, at: have.at, fixed: true };
  const o = S.opt, m = o && ok(o.move1) ? o.move1 : f ? (f.q75 - f.q25) / 2 : NaN; if (!ok(m)) return null;
  const rec = { k: key, o: lr[1], lo: Math.round(lr[1] * (1 - m)), hi: Math.round(lr[1] * (1 + m)), m: +m.toFixed(4), src: o && ok(o.move1) ? 'オプションが織り込む1日の値幅' : '過去の1日の値動き', at: Date.now() };
  all.push(rec); LS.set('ranges', all.slice(-400));
  return { lo: rec.lo, hi: rec.hi, open: rec.o, src: rec.src, at: rec.at, fixed: true };
}
function rangeRecord() { // 確定した日について、終値が予測の値幅に収まったか
  const d = S.d, idx = new Map(); for (let i = 0; i < d.t.length; i++) idx.set(dkey(d.t[i]), i);
  let n = 0, inC = 0, inHL = 0; LS.get('ranges', []).forEach(r => { const i = idx.get(r.k); if (i == null) return; n++; if (d.c[i] >= r.lo && d.c[i] <= r.hi) inC++; if (d.h[i] <= r.hi && d.l[i] >= r.lo) inHL++; });
  return { n, inC, inHL };
}
function reachProb(target) {
  const d = S.d, n = d.c.length, dist = target / S.price - 1; if (dist >= 0) return 1;
  const a = Math.max(1, n - 730); let hit = 0, m = 0;
  for (let i = a; i < n; i++) { m++; if (d.l[i] / d.c[i - 1] - 1 <= dist) hit++; }
  return m ? hit / m : NaN;
}
function btcAtTime(ts) { // その時刻（秒）のBTC：1時間足の終値の一番近いもの
  const h = S.btcH; if (!h || !h.length) return NaN; let best = null, bd = Infinity; h.forEach(x => { const d = Math.abs(x[0] + 3600 - ts); if (d < bd) { bd = d; best = x; } }); return best && bd < 3 * 3600 ? best[4] : NaN;
}
function calibrateAnchors() { // 換算の基準を、米国の実際の最新の株価（取引時間外も含む）と、その時刻のBTCに合わせる
  if (!S.q) return;
  ['MSTR', 'COIN'].forEach(u => { const an = S.stocks[u] && S.stocks[u].an, q = S.q[u]; if (!an || !q || !ok(q.px)) return; const b = btcAtTime(q.t); if (!ok(b)) return;
    if (an.qT === q.t || q.t * 1000 <= Date.parse(an.date + 'T20:00:00Z')) return; an.px0 = an.px0 || an.px; an.btcAt0 = an.btcAt0 || an.btcAt; an.px = q.px; an.btcAt = b; an.qT = q.t; });
}
function stockAt(an, btc) { return an.px * (1 + an.beta * (btc / an.btcAt - 1)); }
function buildPlan() {
  const price = S.price, dec = planDecision(S.act);
  const zs = S.zones.below, rng = todayRange();
  const near = zs.find(z => z.strength >= 2 && z.dist > -0.08) || zs[0];
  const strong = zs.slice().sort((x, y) => y.strength - x.strength || y.dist - x.dist)[0];
  const a = dec.a, why = dec.why;
  const deep = zs.filter(z => !rng || z.hi < rng.lo).sort((x, y) => y.strength - x.strength || y.dist - x.dist)[0];
  const target = a === 'skip' ? (deep || strong) : near;
  const stocks = {};
  ['MSTR', 'COIN'].forEach(sym => {
    const an = S.stocks[sym] && S.stocks[sym].an; if (!an) return;
    let sa = a; const note = [];
    if (sa === 'buy' && ok(an.rz) && an.rz >= 1.5) note.push('この銘柄はBTCに対して割高です。もう一方を優先する材料になります');
    stocks[sym] = { a: sa, now: stockAt(an, price), lim: target ? stockAt(an, target.mid) : NaN, stop: target ? stockAt(an, target.stop) : NaN, lo: rng ? stockAt(an, rng.lo) : NaN, hi: rng ? stockAt(an, rng.hi) : NaN, note };
  });
  return { a, why, chk: dec.chk, ladChk: dec.ladChk, n: dec.n, kind: dec.kind, trial: dec.trial, tp: dec.tp, ladder: dec.ladder, lad: dec.lad || [], target, rng, reach: target ? reachProb(target.mid) : NaN, stocks, sess: usSession(Date.now()) };
}
const ETF = { MSTU: { und: 'MSTR', L: 2 }, MSTZ: { und: 'MSTR', L: -2 }, CONL: { und: 'COIN', L: 2 }, MSTR: { und: 'MSTR', L: 1 }, COIN: { und: 'COIN', L: 1 } };
function etfClose(sym, date) { // 元の株の終値と同じ日の終値を使う（日付がずれると2倍の計算が二重になる）
  const v = S.etf && S.etf[sym]; if (!v || !v.length) return null;
  for (let i = v.length - 1; i >= 0 && i >= v.length - 6; i--) if (v[i][0] === date) return v[i];
  return null;
}
function etfAt(sym, btc) { // BTCがその値段のときのETFの目安
  const e = ETF[sym], an = S.stocks[e.und] && S.stocks[e.und].an; if (!an) return NaN;
  const q = S.q && S.q[sym], qOk = an.qT && q && q.px > 0 && Math.abs(q.t - an.qT) <= 1800;   // ETFの気配は、元の株の気配と同じ時刻（30分以内）のときだけ基準にする
  let base = NaN;
  if (qOk) base = q.px;
  else { let c0 = etfClose(sym, an.date), u0 = an.px0 || an.px;
    if (!c0) { const v = S.etf && S.etf[sym], last = v && v.length ? v[v.length - 1] : null, uc = last && an.vmap ? an.vmap.get(last[0]) : NaN; if (last && ok(uc) && uc > 0) { c0 = last; u0 = uc; } }   // ETFの終値が1日遅れているときは、その日の元の株の終値と対にする
    if (c0) base = c0[1] * Math.max(0.05, 1 + e.L * (an.px / u0 - 1)); }   // 終値から今の基準（時間外の元の株）までの動きを、ETFにも掛ける
  if (!ok(base)) return NaN;
  const und = stockAt(an, btc) / an.px - 1; return base * Math.max(0.05, 1 + e.L * und);
}
const HOLD = { reinvest: ['1倍で買う', 'v-buy'], relevbuy: ['2倍で買い直す', 'v-buy'], cashwait: ['現金で待つ', 'v-wait'], hold: ['持ち続ける', 'v-buy'], add: ['買い足し可', 'v-buy'], trim: ['一部売る', 'v-wait'], sell: ['売る', 'v-avoid'], switch: ['1倍に乗り換える', 'v-wait'], relev: ['2倍に戻せる', 'v-buy'], na: ['判定できません', 'v-na'] };
const LEV_OFF = 20, LEV_ON = 75;   // 守りのルール：中期20未満で2倍→元の株、75以上で元の株→2倍（research/protect.js）
function buyTicker() { const t = (S.cfg && S.cfg.buy) || 'auto'; if (t !== 'auto') return t; return pickUnd() === 'COIN' ? 'CONL' : 'MSTU'; }
function pickUnd() { if (S.council) return S.council; const k = S.pick ? S.pick.final : null; return k === 'COIN' ? 'COIN' : 'MSTR'; }   // その日の状況（BTCに対する割安・割高など）で選んだ元の株
function prefUnd(fallback) { if (p4On()) return fallback; // 持っている玉の乗り換え先。点数がはっきり差をつけた日（2点以上）だけ別の銘柄へ、互角なら同じ元の株のまま
  const t = (S.cfg && S.cfg.buy) || 'auto'; if (t !== 'auto') return ETF[t] ? ETF[t].und : fallback;
  const k = S.pick ? S.pick.final : null; return k === 'MSTR' || k === 'COIN' ? k : fallback;
}
function cashBal() { return +LS.get('cash', 0) || 0; }
function setCash(v) { LS.set('cash', Math.max(0, Math.round(v * 100) / 100)); }
function migrateCash() { // 以前の「売ったお金」の記録を、現金の残高にまとめる
  const a = LS.get('pos', []), c = a.filter(x => x.kind === 'cash'); if (!c.length) return;
  setCash(cashBal() + c.reduce((s, x) => s + (+x.cost || 0), 0)); LS.set('pos', a.filter(x => x.kind !== 'cash'));
}
function budget() { // 今のサイクルで使う予定額＝現金＋このサイクルで買った分（買値×株数）
  const c = S.cyc, from = c ? c.cur.h + 750 * DAY : 0;
  const used = lots().filter(p => (p.kind === 'buy' || p.kind === 'trial' || p.kind === 'ladder') && p.qty > 0 && lotTime(p) >= from).reduce((s, p) => s + p.cost * p.qty, 0);
  return { cash: cashBal(), used, total: cashBal() + used };
}
function closeJST(t) { // 米国の引け（東部時間16時）を日本時間で。夏時間（3月第2日曜〜11月第1日曜）は1時間早い
  const d = new Date(t - 5 * 36e5), y = d.getUTCFullYear(), nth = (m, k) => { const f = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + ((7 - f) % 7) + 7 * (k - 1)); };
  const day = Date.UTC(y, d.getUTCMonth(), d.getUTCDate()), dst = day >= nth(2, 2) && day < nth(10, 1), c = day + (dst ? 20 : 21) * 36e5, j = new Date(c + 9 * 36e5);
  return (j.getUTCMonth() + 1) + '/' + j.getUTCDate() + ' ' + String(j.getUTCHours()).padStart(2, '0') + ':00';
}
function mdUS(t) { const d = new Date(t - 5 * 36e5); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); }   // 米国の日付（東部時間）
function usTradingDays(from, n) { // from（ミリ秒）から数えて n 営業日目（米国、土日と休場日を除く）の日付
  let t = from, k = 0; while (k < n) { t += DAY; const d = new Date(t - 5 * 36e5), w = d.getUTCDay(), key = d.toISOString().slice(0, 10); if (w !== 0 && w !== 6 && US_CLOSED.indexOf(key) < 0) k++; } return t;
}
function liveOf(und) { const l = S.live && S.live[und]; return l && Date.now() - l.t < 20 * 60e3 ? l : null; }
function priceNow(sym) { // 今の値段：米国株の今の値段（Twelve Data）＞トークン化株式とBTCからの換算
  const tl = tdLiveOf(sym); if (tl) return tl.px;
  const und = ETF[sym] ? ETF[sym].und : sym, an = S.stocks[und] && S.stocks[und].an; if (!an) return NaN; const lv = liveOf(und);
  const u = lv ? lv.px : stockAt(an, S.price); if (sym === und) return u;
  const e = ETF[sym], ec = etfAt(sym, an.btcAt); return ok(ec) ? ec * (1 + e.L * (u / an.px - 1)) : NaN;
}
function priceAtBtc(sym, btc) { // BTCがその値段になったときの株価（今の値段を起点に、BTCとの連動の強さで換算）
  const und = ETF[sym] ? ETF[sym].und : sym, an = S.stocks[und] && S.stocks[und].an; if (!an || !ok(btc)) return NaN;
  const u0 = priceNow(und), u = u0 * (1 + an.beta * (btc / S.price - 1)); if (sym === und) return u;
  const e = ETF[sym], p0 = priceNow(sym); return ok(p0) ? p0 * (1 + e.L * (u / u0 - 1)) : NaN;
}
function placedOrders() { const o = LS.get('orders', null); return o && o.rows && o.rows.length ? o : null; }
function ladderOrders(p) { // 買い下がりの指値：1回目はBTCの直近の終値の2%下に当たる株価、2〜4回目はその-10%・-20%・-30%
  // 検証（research/limit.py）：底値圏でBTCが90日ぶりの安値を付けた日（33日）に、2%下へ指値を置いて3日待つと78%が約定し、翌日に成行で買うより中央値で1.8%安い（平均では差なし）
  // 指値はその日のあいだ変わらないように、朝9時に確定したBTCの終値と、株の前日の終値だけで決める（今の値段では動かさない）
  const t = planTicker(p), c = S.d.c, btcL = c[c.length - 1] * 0.98, first = etfAt(t, btcL); if (!ok(first)) return null;
  const b = budget(), per = b.total * LAD_SHARE / LAD_N, now = Date.now(); let exp = usTradingDays(now, 3);
  // 大きく動く日（重要な発表・指数の実施日）が期限のすぐ後にあれば、避けずに期限をその翌営業日まで延ばして下げを拾う
  const evs = allEvents().filter(e => e.t > now && e.impact >= 2).map(e => ({ t: e.t, title: e.title })).concat(INDEX_EVENTS.filter(x => x.effT > now && (ETF[t] ? ETF[t].und : t) === x.sym).map(x => ({ t: x.effT, title: x.sym + 'の' + x.name })));
  const ev = evs.filter(e => e.t < exp + (/指数/.test(e.title) ? 10 : 3) * DAY).sort((a, b2) => b2.t - a.t)[0]; if (ev && ev.t + DAY > exp) exp = usTradingDays(ev.t, 1);   // 指数の実施日は日付が決まっているので、10日先まで見て待ち構える
  const rows = [first, first * 0.9, first * 0.8, first * 0.7].map((px, k) => ({ k: k + 1, px: Math.floor(px * 100) / 100, n: Math.floor(per / px) }));
  return { t, rows, per, exp, ev, btcL };
}
function planTicker(p) { // 今日買う銘柄：判定が20未満のうちは1倍で（守りのルールと同じ）
  const t0 = buyTicker(), mm = S.R.hz.m.pct; return p && (p.a === 'trial' || p.a === 'ladder') && ETF[t0].L > 1 && ok(mm) && mm < LEV_OFF ? ETF[t0].und : t0;
}
// 確かめた重要な材料（調べた日付と出どころつき）。期限を過ぎたら出さない
const PINNED = [
  { sym: 'MSTR', from: Date.UTC(2026, 10, 11), until: Date.UTC(2026, 11, 2), lv: 'warn', text: 'MSCI USA指数から外れます（11/30の引けで実施）。指数に連動するファンドの売りが、11/30の引けにかけて出やすくなります', src: 'The Block 11/11', link: 'https://www.theblock.co/news/markets/2026-11-11-strategy-metaplanet-lose-msci-index-membership-november-reshuffle-438437' },
  { sym: 'ALL', from: Date.UTC(2026, 10, 10), until: Date.UTC(2026, 11, 10, 20), lv: 'warn', text: '金利：12/9のFOMCで利上げがほぼ確実視されています（先物の織り込みは100%、0.5%の利上げを示唆する理事も）。10月の消費者物価が予想を上回ったため。12/10には11月の消費者物価も出ます', src: 'Mortgage Professional America 11/10', link: 'https://www.mpamag.com/us/mortgage-industry/industry-trends/fed-rate-hike-odds-hit-100-as-waller-floats-bigger-december-move/596880' },
  { sym: 'COIN', from: Date.UTC(2026, 9, 30), until: Date.UTC(2026, 11, 31), lv: 'info', text: '7〜9月期の決算で売上が前年比35%減。その後、モルガン・スタンレーが売り推奨に下げ、目標株価を53%引き下げ', src: 'StockStory・Stock Analysis', link: 'https://stockanalysis.com/stocks/coin/' }
];
function newsFor(k) { // 日本語の記事と、日本語に訳せた英語の記事を、新しい順に
  const I = (S.news && S.news.items) || {}, a = (I[k + '_JA'] || []).concat((I[k] || []).filter(x => x.ja));
  const seen = new Set(); return a.sort((x, y) => y.t - x.t).filter(x => { const key = (x.ja || x.title).slice(0, 18); if (seen.has(key)) return false; seen.add(key); return true; });
}
function etfState() { // 現物ETFの資金の出入り：直近5日・20日の合計と、過去の中での位置
  const f = S.etff && S.etff.flows; if (!f || f.length < 60) return null;
  if (Date.now() - Date.parse(f[f.length - 1][0] + 'T21:00:00Z') > 6 * DAY) return null;   // 更新が止まっているときは「今の流れ」として出さない
  const v = f.map(x => x[1]), n = v.length, sum = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += v[i]; return s; };
  const s5 = sum(n - 5, n), s20 = sum(n - 20, n), all = []; for (let i = 20; i <= n; i++) all.push(sum(i - 20, i));
  const rank = all.filter(x => x < s20).length / all.length;
  return { s5, s20, rank, last: f[n - 1], days: f.slice(-10) };
}
function etfCard() {
  const e = etfState(); if (!e) return '';
  const m = x => (x >= 0 ? '+' : '-') + '$' + Math.abs(Math.round(x)).toLocaleString('en-US') + 'M', mx = Math.max(...e.days.map(x => Math.abs(x[1])), 1);
  return '<section class="card"><h2>現物ETFの資金の出入り</h2><dl class="kv"><dt>直近5営業日の合計</dt><dd class="num ' + (e.s5 >= 0 ? 'up' : 'dn') + '">' + m(e.s5) + '</dd><dt>直近20営業日の合計</dt><dd class="num ' + (e.s20 >= 0 ? 'up' : 'dn') + '">' + m(e.s20) + '</dd><dt>20日合計の位置（2024年1月以降）</dt><dd class="num">下から' + pc(e.rank, 0, false) + '</dd></dl>' +
    '<ul class="flowbars">' + e.days.map(x => '<li><span>' + x[0].slice(5).replace('-', '/') + '</span><i class="' + (x[1] >= 0 ? 'fu' : 'fd') + '" style="width:' + Math.round(Math.abs(x[1]) / mx * 100) + '%"></i><b class="num">' + m(x[1]) + '</b></li>').join('') + '</ul>' +
    '<p class="sub">米国の現物ビットコインETF全体の、1日ごとの資金の出入りです（Farside Investors）。2024年以降のデータで確かめると、その後の値動きを先取りする力は弱めでした。20日合計の流出が大きい下位2割のとき、7日後に上がった割合は約4割（流入が大きい上位2割では5割台後半。2026年12月に計算し直し）。判定には入れず、需給の確認として出しています。</p></section>';
}
function concernsFor(und) {
  const now = Date.now(), out = PINNED.filter(x => (x.sym === und || x.sym === 'ALL') && now >= x.from && now < x.until).map(x => ({ lv: x.lv, text: x.text, src: x.src, link: x.link, t: x.from, pinned: true }));
  const ef = etfState(); if (ef && ef.rank <= 0.10) out.push({ lv: 'warn', text: '現物ETFから資金の流出が続いています（直近20営業日で $' + Math.abs(Math.round(ef.s20)).toLocaleString('en-US') + 'M、2024年以降で下から' + pc(ef.rank, 0, false) + '）。流出が大きい時期は、過去は7日後がやや弱めでした', src: 'Farside Investors', link: 'https://farside.co.uk/btc/', t: Date.parse(ef.last[0] + 'T00:00:00Z') });
  const it = newsFor(und);
  it.filter(x => x.concern && now - x.t < 10 * DAY).slice(0, 3).forEach(x => out.push({ lv: 'info', text: x.ja || x.title, src: x.src, link: x.link, t: x.t, tags: x.tags }));
  const ed = S.news && S.news.earn && S.news.earn[und]; if (ed) { const T = Date.parse(ed + 'T21:00:00Z'); if (T > now && T - now < 14 * DAY) out.unshift({ lv: 'warn', text: '決算発表が ' + md(T) + ' に予定されています。発表の前後は大きく動きます', src: 'Nasdaq', t: now }); }
  return out;
}
function concernList(und, max) {
  const cs = concernsFor(und).slice(0, max || 4); if (!cs.length) return '';
  return '<div class="concern"><b>' + und + ' 系と相場全体の懸念材料</b><ul>' + cs.map(c => '<li class="c-' + c.lv + '">' + esc(c.text) + '<small>' + (c.link ? '<a href="' + esc(c.link) + '" target="_blank" rel="noopener">' + esc(c.src || '出典') + '</a>' : esc(c.src || '')) + (c.t && !/\d+\/\d+/.test(c.src || '') ? '・' + md(c.t) : '') + '</small></li>').join('') + '</ul><p class="sub">指数からの除外や決算など大きく動く日は、避けずに、指値の期限をその日の後まで延ばして下げを拾う形にしています。金利の発表は、確認買いを48時間前から見送ります。それ以外のニュースは、過去データで影響を確かめられないため、判定は変えずに並べて出しています。</p></div>';
}
function moneyBox(p) { // 今日の結論に、使う金額と株数を添える
  const b = budget(), t0 = buyTicker(), t = planTicker(p);
  const px = priceNow(t), per = { buy: b.cash / Math.max(1, MAXBUY - (p.n || 0)), trial: b.total / 8, ladder: b.total * LAD_SHARE / LAD_N }[p.a];
  if (!(b.total > 0)) return '<div class="money"><b>現金：未登録</b><p>「関連株」タブの「資金」に、買うために用意している現金を入れると、買う日に金額と株数を出します。</p></div>';
  let h = '<div class="money"><div class="row"><b>現金 <span class="num">' + usd(b.cash) + '</span></b><span class="sub" style="margin:0">予定額 ' + usd(b.total) + '（使った分 ' + usd(b.used) + '）</span></div>';
  if (per) {
    const amt = Math.min(per, b.cash), n = ok(px) && px > 0 ? Math.floor(amt / px) : NaN;
    if (p.a !== 'ladder') h += '<p class="money-do">' + (p.a === 'trial' ? '試し買い' : '確認買い') + '：<b class="num">' + usd(amt) + '</b> で <b>' + t + '</b>' + (ok(n) ? ' 約<b class="num">' + n.toLocaleString('en-US') + '</b>株（目安 ' + usd2(px) + '）' : '') + '</p>';
    if (t !== t0) h += '<p class="sub">中期の判定が' + LEV_OFF + '未満なので、' + t0 + ' ではなく1倍の ' + t + ' で入ります。判定が' + LEV_ON + '以上に戻ったら2倍に替えます。</p>';
    const lo = p.a === 'ladder' ? ladderOrders(p) : null;
    if (lo) h += '<table class="tbl sm"><thead><tr><th></th><th>' + lo.t + 'の値段</th><th>株数</th><th>期限</th></tr></thead><tbody>' + lo.rows.map(r => '<tr><th>' + r.k + '本目</th><td class="num">' + usd2(r.px) + '</td><td class="num">' + r.n + '</td><td>' + (r.k === 1 ? mdUS(lo.exp) + 'の引け' : 'なし') + '</td></tr>').join('') + '</tbody></table><p class="sub">1本目は、今朝9時に確定したBTCの終値の2%下（' + usd(lo.btcL) + '）に当たる株価です。値段はその日のあいだ変わりません。明日の朝9時に計算し直すので、入れたら「4本入れた」を押して固定してください。今の ' + lo.t + ' は ' + usd2(priceNow(lo.t)) + (liveOf(ETF[lo.t] ? ETF[lo.t].und : lo.t) ? '（リアルタイム）' : '（BTCからの換算）') + '。過去の同じ場面では、3日以内に8割近くが約定し、翌日に成行で買うより中央値で約2%安く買えていました。2〜4本目は、1本目の-10%・-20%・-30%です。株価は、今の値段とBTCの動きから計算しています。moomooの気配と大きくずれていたら教えてください。</p>';
    if (per > b.cash + 1) h += '<p class="sub" style="color:var(--avoid)">現金が足りません（予定 ' + usd(per) + '）。今ある ' + usd(b.cash) + ' の範囲で買ってください。</p>';
  } else h += '<p class="sub">今日は新しく使いません。使う額の目安：買い下がり1回 ' + usd(b.total * LAD_SHARE / LAD_N) + '（4回まで）、確認買い1回 ' + usd(b.total * (1 - LAD_SHARE) / MAXBUY) + '（2回まで）。</p>';
  const und = ETF[t] ? ETF[t].und : t;
  const idd = indexDay('MSTR'); if (idd) h += '<div class="concern"><b>MSTRの指数除外の当日</b><ul><li class="c-info">指数に連動するファンドは、' + idd.eff + 'にまとめて売ります。引け成行（MOC）でMSTRを買うと、その売りの受け手になれます。研究では、除外の売り圧力は実施の後に一部戻り、40〜50日で消える傾向があります。買い下がりのMSTR分は、この引けからが狙い目です<small>McKinsey・Lynch & Mendenhall（1997）など</small></li></ul></div>';
  h += concernList(und);
  return h + '</div>';
}
const LEVOF = { MSTR: 'MSTU', COIN: 'CONL' };
function cashOne(p) { // 売ったお金（現金）。もとの2倍ETFの代わりに、どう持つか
  const e = ETF[p.sym] || { und: p.sym, L: 1 }, ph = S.cyc ? S.cyc.phase : null, mm = S.R.hz.m.pct, und = prefUnd(e.und), lev = LEVOF[und];
  let a, why = [];
  if (ph === 'top' || ph === 'down') { a = 'cashwait'; why.push('サイクルは' + S.cyc.name + 'です。買わずに現金で待ちます'); }
  else if (ok(mm) && mm >= LEV_ON) { a = 'relevbuy'; why.push('中期の判定が' + Math.round(mm) + 'まで戻りました。' + lev + 'で買い直す日です'); }
  else { a = 'reinvest'; why.push('すでに入れていたお金は、現金で待つより ' + und + '（1倍）で持つ方が、過去のサイクル全体で多く残りました。判定が' + LEV_ON + '以上に戻ったら ' + lev + ' に替えます'); }
  const an = S.stocks[und] && S.stocks[und].an, now = an ? stockAt(an, S.price) : NaN;
  return { a, why, now: NaN, cash: p.cost, und, undNow: now, alarm: null, line: null };
}
function holdOne(p) {
  if (p.kind === 'cash') return { a: 'na', why: [], now: NaN };
  const e = ETF[p.sym], c = S.cyc, ph = c ? c.phase : null, plan = S.plan, now = etfAt(p.sym, S.price); let a = 'hold'; const why = [];
  if (!ok(now)) { if (e.L > 0 && (ph === 'top' || ph === 'down')) { const a2 = ph === 'top' ? (S.below200 ? 'sell' : 'trim') : (lvOf('m') >= 2 ? 'trim' : 'sell'); return { a: a2, why: [ph === 'top' ? (S.below200 ? '天井圏で、BTCが200日線を2週間下回りました。出口の合図です' : 'サイクルは天井圏。分けて売っていく時期です') : '天井を過ぎた下落期。レバレッジETFは持ち越しません', '株価データは取得できていません（値段はmoomooで確認）'], now: NaN, pl: NaN, alarm: a2 === 'sell' ? '売る合図が出ています' : '分けて売る時期です（' + sellTxt(ph) + '）' }; }
    return { a: 'na', why: ['株価データを取得できていません'], now: NaN }; }
  if (e.L > 0) {
    if (ph === 'top') { if (S.below200) { a = 'sell'; why.push('天井圏で、BTCが200日線を2週間下回りました。出口の合図です'); } else { a = 'trim'; why.push('サイクルは天井圏（半減期から' + c.day + '日目）。分けて売っていく時期です'); } }
    else if (ph === 'down') { a = lvOf('m') >= 2 ? 'trim' : 'sell'; why.push('天井を過ぎた下落期。レバレッジETFは目減りするので持ち越しません'); }
    else if (ph === 'up' && c.day >= 300 && S.below200) { a = 'trim'; why.push('上昇期ですが、BTCが200日線を2週間下回りました'); }
    else if ((ph === 'bottom' || ph === 'recover') && plan && plan.a === 'buy') { a = 'add'; why.push('買い判定が出ています（' + plan.why.join('、') + '）'); }
    else { a = 'hold'; why.push(ph ? 'サイクルは' + c.name + '。売る合図は出ていません' : '売る合図は出ていません'); if ((ph === 'bottom' || ph === 'recover') && plan && plan.a === 'skip') why.push('買い足しは、買い判定が出るまで待ちます'); }
    // 守りのルール（天井圏・下落期の判断が優先）
    const mm = S.R.hz.m.pct, cyc2 = ph !== 'top' && ph !== 'down';
    if (cyc2 && e.L > 1 && ok(mm) && mm < LEV_OFF && (a === 'hold' || a === 'add')) { const tg = prefUnd(e.und); a = 'switch'; why.length = 0; why.push('底値圏でも、底を付けるまでは上下をくり返しながら下げることが多く、その間2倍は目減りします（過去の底値圏で、1倍の方が多く残ったのはMSTRで9回中8回）。中期の判定が' + Math.round(mm) + '（' + LEV_OFF + '未満）の今は ' + tg + ' で持ち、上向きがはっきりしたら（' + LEV_ON + '以上）' + LEVOF[tg] + ' に戻す合図を出します。売って降りるのではなく、2倍だけ外す形です'); }
    if (cyc2 && e.L === 1 && ok(mm) && mm >= LEV_ON && (ph === 'bottom' || ph === 'recover' || ph === 'up') && a === 'hold') { a = 'relev'; why.push('中期の判定が' + Math.round(mm) + 'まで戻って、上向きを確認しました。' + LEVOF[prefUnd(p.sym)] + ' に替える日です。買い下がりで1倍で買った分も、ここで2倍に替えると、過去のサイクルでは最終額が多くなりました（1倍のまま→入れ替えあり：BTC 2019年 838→1974、COIN 2023年 666→1215、MSTR 2023年 1381→1545。株は合図の翌営業日に入れ替え。research/tradelog4.js）'); }
  } else {
    if (ph === 'down' && lvOf('m') === 0 && lvOf('s') === 0) { a = 'hold'; why.push('下落期で、判定も見送り。ただし逆2倍は目減りが大きいので短期で'); }
    else { a = 'sell'; why.push('このアプリは下げを予測できません。' + (ph ? 'サイクルは' + c.name + 'で、' : '') + '逆2倍は持つほど目減りします'); }
  }
  // 玉ごとの撤退アラーム
  const eb = lotBtc(p), lastClose = S.d.c[S.d.c.length - 1]; let alarm = null, line = null;
  if (e.L > 0 && ok(eb)) {
    if (p.kind === 'ladder') { // 想定外ライン：1回目を買ったときのBTCから-50%（過去3回の底値圏では、1回目の後の下げは最大-45%）
      const l0 = ladderLots()[0], b0 = l0 ? lotBtc(l0) : eb, wl = b0 * (1 - LAD_WARN);
      line = { btc: wl, px: etfAt(p.sym, wl), label: '想定外ライン（1回目のときのBTCから-50%）' };
      if (ok(wl) && lastClose < wl) alarm = '買い下がりの1回目のときからBTCが半分以下になりました。過去3回の底値圏でもなかった下げ（最大-45%）です。作戦を見直してください'; }
    else if (p.kind === 'trial') { const st = eb * (1 - TRIAL_STOP); line = { btc: st, px: etfAt(p.sym, st), label: '撤退ライン（BTCの終値で買値の10%下）' }; if (lastClose < st) { alarm = '撤退ラインを割りました。この試し分は売ってください'; a = 'sell'; why.length = 0; why.push('試し買いの撤退ライン（BTC ' + usd(st) + '）を、終値で割りました'); } }
    else if (p.kind === 'buy') { const st = eb * (1 - WARN_DD); line = { btc: st, px: etfAt(p.sym, st), label: '想定外ライン（BTCが買ったときの35%下）' }; if (lastClose < st) alarm = '買った後の下げが、過去の買い判定の後の最大（-34%）を超えました。作戦が外れている可能性があります'; }
  }
  if (!alarm && a === 'switch') alarm = p.keep2x ? null : '2倍の分を ' + prefUnd(e.und) + ' に乗り換える合図が出ています';
  if (a !== 'switch' && p.keep2x) { try { const all = LS.get('pos', []), k = all.findIndex(x => x.sym === p.sym && x.cost === p.cost && x.qty === p.qty && x.kind === p.kind); if (k >= 0) { delete all[k].keep2x; LS.set('pos', all); } } catch (e2) { /* 次回 */ } }
  if (a === 'switch' && p.keep2x) why.push('あなたは2倍のまま持つと決めています（' + esc(p.keep2x) + '）。上向きがはっきりしたら（中期' + LEV_ON + '以上）、この表示は消えます');
  if (!alarm && a === 'sell') alarm = e.L > 0 ? '売る合図が出ています' : '逆2倍は持つほど目減りします。売る';
  if (!alarm && a === 'trim' && e.L > 0) alarm = '分けて売る時期です（' + sellTxt(ph) + '）';
  const pl = now / p.cost - 1, days = p.date ? Math.max(0, Math.round((Date.now() - Date.parse(p.date)) / DAY)) : null;
  let decay = null, undRet = null;
  if (p.date && S.etf && S.etf[p.sym] && S.etf[e.und] && e.L !== 1) {
    const ev = S.etf[p.sym], uv = S.etf[e.und], i = ev.findIndex(r => r[0] >= p.date), j = uv.findIndex(r => r[0] >= p.date);
    if (i >= 0 && j >= 0 && i < ev.length - 1) { undRet = uv[uv.length - 1][1] / uv[j][1] - 1; decay = (ev[ev.length - 1][1] / ev[i][1] - 1) - e.L * undRet; }
  }
  const an = S.stocks[e.und] && S.stocks[e.und].an;
  const need = e.L > 0 && pl < 0 ? Math.pow(p.cost / now, 1 / e.L) - 1 : null;
  const lim = a === 'add' && plan && plan.target ? etfAt(p.sym, plan.target.mid) : NaN;
  return { a, why, now, pl, plUsd: p.qty ? (now - p.cost) * p.qty : null, days, decay, undRet, need, undNeed: need != null && an ? stockAt(an, S.price) * (1 + need) : null, lim, alarm, line, eb };
}
function holdAll() { migrateCash(); return LS.get('pos', []).map((p, i) => p4Adjust(Object.assign({ i, p }, holdOne(p)))); }
function p4Adjust(h) { // 2026-12-13〜：2倍の玉は中期20未満で1倍へ、1倍の玉（MSTR・COIN）は中期75以上で2倍へ戻す。固定の値段の線・想定外ラインは使わない
  if (h.a === 'sell' || (h.a === 'trim' && S.cyc && S.cyc.phase !== 'up')) return h;   // 天井圏・下落期の売る合図は上書きしない（上昇期の「一部売る」は決まりに無いので出さない）
  const mm = p4MM(), e = ETF[h.p.sym]; if (!p4On() || !S.d || !e || e.L < 1) return h;
  if (!ok(mm)) return Object.assign(h, { a: 'na', alarm: null, line: null, lim: NaN, why: ['中期の判定を出せません（判定の土台の日足が取れていません）。朝の通知に従ってください'] });
  const r = Math.round(mm);
  if (e.L === 1) { const lv = LEVOF[h.p.sym]; if (!lv) return h;
    return Object.assign(h, { alarm: null, line: null, lim: NaN }, mm >= LEV_ON ? { a: 'relev', why: ['中期の判定が' + r + 'まで戻って、上向きを確認しました。' + nextRegTxt() + 'で、' + h.p.sym + 'を売って' + lv + 'に戻します'] } : { a: 'hold', why: ['1倍のまま。中期の判定が75以上になったら' + lv + 'に戻す（今 ' + r + '）'].concat(stopNote(h.p.sym) ? [stopNote(h.p.sym)] : []) }); }
  const und = e.und;
  if (mm < LEV_OFF) return Object.assign(h, { a: 'switch', line: null, lim: NaN, alarm: '中期の判定が' + r + '（20未満）。' + und + ' に替える合図です', why: ['中期の判定が' + r + 'まで下がりました（20未満）。' + nextRegTxt() + 'で、' + h.p.sym + 'を売って' + und + 'に替えます'] });
  { const sn = stopNote(und); return Object.assign(h, { a: 'hold', alarm: null, line: null, lim: NaN, why: ['2倍のまま持つ。逃げるのは、中期の判定が20未満になった朝（今 ' + r + '）。割ったら' + und + 'に替える'].concat(sn ? [sn] : []) }); }
}
function howMoomoo(items, p) { // その日にやることに合わせた、moomooでの注文の入れ方
  if (p4On()) { const sw = (S.hold || []).filter(h => h.a === 'switch' || h.a === 'relev'), pr = [...new Set(sw.map(h => h.p.sym + '→' + (h.a === 'switch' ? ETF[h.p.sym].und : LEVOF[h.p.sym])))]; if (!sw.length) return '';
    return '<details class="more-in hm" open><summary>moomooでの入れ方（今日やること）</summary><ol><li>' + esc(nextRegTxt()) + 'に、' + pr.map(x => esc(x.split('→')[0])).join('・') + ' を買気配に近い指値で売る</li><li>売れたらすぐ、受け取った金額で ' + pr.map(x => esc(x.split('→')[1])).join('・') + ' を売気配に近い指値で買う（' + pr.map(esc).join('、') + '）</li><li>終わったら、関連株タブで、売った玉の「売った」に受取額を入れ、買った玉を記録する</li></ol><p class="sub">夜間・プレの時間は気配の差が開きやすいので、通常取引の時間に。成行は使わない。' + (asstQ() > 0 ? 'ASSTは替えない。' : '') + '</p></details>'; }
  if (p3Plan()) { const P = p3Plan(), H2 = [['① MSTRと ② MSTUの指値', ['注文方法「指値」、値段と株数は「今日やること」のとおり', '取引時間「24時間取引」（平日の朝10時からの夜間取引でも約定する）', '期間「期間指定（GTD）」で、期限を米国の' + P.mstuUntil.slice(5).replace('-', '/') + 'に', '「本日中」で入れると、その日の米国20時（日本時間の朝10時）で消えて、夜間に引き継がれない', '入れたら「今日やること」のボタンを押す']], ['③ 12/2〜12/10に買う時', ['米国の通常取引（日本時間23:30〜）で、売気配に近い指値（成行は使わない）']], ['逃げる時（BTCの終値が' + usd(P.stop) + 'を割った日）', ['その夜の通常取引で、MSTUを買気配に近い指値で売り、売れたらすぐMSTRを売気配に近い指値で買う']]];
    return '<details class="more-in hm"><summary>moomooでの入れ方</summary>' + H2.map(h => '<p class="hm-h">' + esc(h[0]) + '</p><ol>' + h[1].map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>').join('') + '<p class="sub">画面の名前はmoomooの更新で変わることがあります。</p></details>'; }
  const H = [], lo = p && p.a === 'ladder' && !placedOrders() ? ladderOrders(p) : null, po = placedOrders();
  if (items.some(x => /売って .* に替える/.test(x.t))) H.push(['2倍を元の株に替える（売ってから買う）', ['売り：注文方法「指値」、値段は今の買い気配に近い値段、取引時間は「立会時間」（日本時間23:30〜翌6:00）がおすすめ。夜間は気配の差が開きやすい', '買い：売れたら、受け取った金額の範囲で「指値」、値段は今の売り気配に近い値段、期間「本日中」', '終わったら、アプリの「関連株」タブで株数を直して、新しい株を「以前からの保有」で記録']]);
  if (lo) H.push(['買い下がりの指値（4本）', ['注文方法「指値」、値段と株数は「今日やること」の一覧のとおり', '取引時間「24時間取引」を選ぶと、平日の朝10時からの夜間取引でも約定する', '期間：1本目は「期間指定（GTD）」で期限を ' + mdUS(lo.exp) + '（米国の日付）に。2〜4本目は選べる一番長い期間にして、期限が来たら入れ直す', '注意：「本日中」で入れると、その日の米国20時（日本時間の朝10時）で消えて、夜間に引き継がれない', '入れたら、アプリの「4本入れた」を押す']]);
  if (po && !ladderLots().length) H.push(['1本目が期限までに届かなかったとき', ['期限の日の立会時間（日本時間23:30〜翌6:00）に、1本目の指値を取り消す', '同じ株数で「引成（引けで成行）」の買い注文を入れる。選べない場合は、引けの少し前（日本時間の朝5時半ごろ）に指値を今の売り気配で入れ直す', '約定したら「関連株」タブで記録（2〜4本目の値段を出し直します）']]);
  if (p && p.a === 'buy') H.push(['確認買い', ['注文方法「指値」、値段は今の売り気配に近い値段（下で待たない）、期間「本日中」', '立会時間（日本時間23:30〜翌6:00）なら気配の差が小さく確実', '約定したら「関連株」タブで記録']]);
  if (!H.length) return '';
  return '<details class="more-in hm"><summary>moomooでの入れ方</summary>' + H.map(h => '<p class="hm-h">' + esc(h[0]) + '</p><ol>' + h[1].map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>').join('') + '<p class="sub">逆指値やトリガー注文は使いません（この買い方は損切りを置かない決まりのため）。想定外ラインや節目は、アプリの通知かmoomooの価格アラートで知らせを受けて、自分で判断してください。画面の名前はmoomooの更新で変わることがあります。</p></details>';
}
function hk(t) { let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return 'k' + h; }
function doneSet() { const k = 'done.' + dkey(Date.now()); return new Set(LS.get(k, [])); }
const BET_DEFAULT = { amt: [590, 590], until: '2026-11-28', addDate: '2026-12-02', addAmt: 1185, stop: 58500 };
function betOrders(b) { // 指値は毎朝9時の確定値で計算し直す（入れたら固定）。1本目は今朝の終値の1.5%下（撤退の線の2.5%上より下には置かない）、2本目は撤退の線の1%上に当たるMSTUの値段
  if (b.o) return b.o;
  const c = S.d.c[S.d.c.length - 1], lv = [Math.max(b.stop * 1.025, c * 0.985), b.stop * 1.01];
  return lv.map((x, k) => { const px = etfAt('MSTU', x); return ok(px) && px > 0 ? [Math.round(px * 100) / 100, Math.floor(b.amt[k] / px), x] : null; }).filter(Boolean);
}
const APP_VER = 'v136';
const P4 = { from: '2026-11-23', asst: { q: 22, c: 17.33 } };   /* 2026-11-23：現金を全部使って、MSTU 325株（平均$12.52）・CONL 4,369株（平均$4.48）・ASST 22株（平均$17.33）を持つ形に。逃げる線はBTCの朝9時の終値$58,500（割ったらMSTU→MSTR、CONL→COIN） */
/* 2026-12-27：2倍の株（MSTU・CONL）の売り方を決めた。MSTRは過去2回ともBTCより先に天井を付けた（半減期から214日目・274日目）ので、
   ①半減期から150日目以降、元の株（MSTR・COIN）が半減期の日の終値の2倍を超えた後、半減期の後の最高の終値から30%下げたら、その2倍の株の半分を売る
   ②残りは半減期から400〜550日目に6回（30日おき）に分けて売る　③天井圏でBTCが200日線を2週間下回ったら残りも売る（前からの決まり）
   通知（scripts/daily_signal.js）も同じ SELL・stopCalc を使う。自動の点検が、2つの書き方が同じことと、過去の実例（MSTR 2021年・2024年、COIN 2024年）で同じ日に出ることを確かめる */
const SELL = { arm: 150, gain: 2, dd: 0.30, from: 400, to: 550, n: 6 };
function stopCalc(rows, h) { let base = NaN, hi = 0, hit = null; for (const r of rows) { const t = Date.parse(r[0] + 'T00:00:00Z'), c = +r[1]; if (t < h || !(c > 0)) continue; if (!(base > 0)) base = c; if (c > hi) hi = c; const day = Math.floor((t - h) / 864e5); if (!hit && day >= SELL.arm && day <= SELL.to && hi >= base * SELL.gain && c <= hi * (1 - SELL.dd)) hit = { d: r[0], px: c, hi, day }; } return { base, hi, armed: base > 0 && hi >= base * SELL.gain, line: hi * (1 - SELL.dd), hit }; }
const mdS = s => +s.slice(5, 7) + '/' + +s.slice(8, 10);   // '2029-01-15' → '1/15'
function sellPlan() { const c = S.cyc; if (!c) return null; const h = exitBase(c), now = Date.now(), day = Math.floor((now - h) / DAY);
  const dates = [...Array(SELL.n)].map((_, k) => h + Math.round(SELL.from + k * (SELL.to - SELL.from) / (SELL.n - 1)) * DAY), passed = dates.filter(t => t <= now).length;
  const stops = {}; ['MSTR', 'COIN'].forEach(u => { const r = S.etf && S.etf[u]; if (day < 0) return; const st = r && r.length ? stopCalc(r, h) : { base: NaN, hi: 0, armed: false, line: NaN, hit: null }; st.last = r && r.length ? r[r.length - 1][0] : null; st.bad = !(st.base > 0) || !st.last || now - Date.parse(st.last + 'T00:00:00Z') > 6 * DAY; stops[u] = st; });   // bad＝株価の履歴が無い・6日より古い（合図を出せない）
  return { h, day, dates, passed, next: dates.find(t => t > now) || null, stops, est: h > now || !!c.estUsed }; }
function sellTxt(ph) { const sp = sellPlan(); if (ph !== 'top' || !sp) return ph === 'down' ? '天井の時期を過ぎています。持ち越さない' : '半減期から' + SELL.from + '〜' + SELL.to + '日目に' + SELL.n + '回に分けて売る';
  return sp.next ? SELL.n + '回に分けて売る。' + (sp.passed ? sp.passed + '回目の日まで来ています。' : '') + '次は ' + ymd(sp.next) : '予定の' + SELL.n + '回の日は過ぎました。残りは、BTCが200日線を2週間下回ったら売る'; }
function stopNote(und) { const sp = sellPlan(), st = sp && sp.stops[und], hit = st && st.hit; return hit && Date.now() - Date.parse(hit.d + 'T00:00:00Z') <= 21 * DAY && !(LS.get('selldone', []) || []).includes(und + ':' + hit.d) ? 'ただし、' + und + 'が半減期の後の高値から30%下げたので（' + mdS(hit.d) + '）、半分は売ります（上の「今日やること」）' : null; }
function sellItems() { // 「今日やること」に出す売りの合図：①元の株が高値から30%下げ（出てから21日間）　②出口の回（その日から7日間）
  const sp = sellPlan(); if (!sp || !p4Era()) return []; const out = [], L = p4Lots(), now = Date.now(), dn = new Set(LS.get('selldone', []) || []);
  ['MSTR', 'COIN'].forEach(u => { const st = sp.stops[u], hit = st && st.hit; if (!hit || now - Date.parse(hit.d + 'T00:00:00Z') > 21 * DAY || dn.has(u + ':' + hit.d)) return;
    const syms = [...new Set(L.all.filter(p => ETF[p.sym].und === u && ETF[p.sym].L >= 1).map(p => p.sym))]; if (!syms.length) return;
    out.push({ lv: 'alarm', t: u + 'が、半減期の後の高値 ' + usd2(hit.hi) + ' から30%下げました（' + md(Date.parse(hit.d + 'T12:00:00Z')) + 'の終値 ' + usd2(hit.px) + '）。' + syms.join('・') + 'の半分を、次の通常取引で売る。残りは出口の期間に分けて売る', btn: 'sell-done', key: u + ':' + hit.d }); });
  const k = sp.passed, all = S.cyc.phase === 'top' && S.below200;
  if (!all && sp.day >= SELL.arm && sp.day <= SELL.to) ['MSTR', 'COIN'].forEach(u => { const st = sp.stops[u]; if (st && st.bad && !st.hit && L.all.some(p => ETF[p.sym].und === u && ETF[p.sym].L >= 1)) out.push({ lv: 'warn', t: u + 'の株価が' + (st.last ? ' ' + mdS(st.last) + ' までしか' : '') + '取れていません。「高値から30%下げたら半分を売る」合図を出せないので、moomooで値段を確認してください' }); });   // 「残りも全部売る」が出ているあいだは、回の知らせを出さない
  if (!all && k >= 1 && k <= SELL.n && now - sp.dates[k - 1] < 7 * DAY && !dn.has('x:' + dkey(sp.dates[k - 1])) && (L.all.some(p => ETF[p.sym].L >= 1) || asstQ() > 0))
    out.push({ lv: 'alarm', t: '出口の' + k + '回目（' + SELL.n + '回のうち。' + ymd(sp.dates[k - 1]) + '）：持っている株' + (asstQ() > 0 ? 'とASST' : '') + 'の「残り÷' + (SELL.n - k + 1) + '」を、次の通常取引で売る', btn: 'sell-done', key: 'x:' + dkey(sp.dates[k - 1]) });
  return out; }
function timingCard() { // 買い時と売り時：割安圏かどうか（MVRVが過去の下位20%）と、売る日の予定
  const c = S.cyc, sp = sellPlan(); if (!c || !sp || !S.d || !p4Era()) return '';
  const mv = S.oc && S.oc.mvrv && S.oc.mvrv.length ? S.oc.mvrv : null, mvNow = mv ? +mv[mv.length - 1][1] : NaN, px = S.d.c[S.d.c.length - 1], h20 = p4H20();
  let rank = NaN; if (mv && ok(mvNow)) { const v = mv.map(x => +x[1]).filter(x => x > 0); if (v.length > 1000) rank = v.filter(x => x < mvNow).length / v.length; }
  const stale = mv ? Date.now() - Date.parse(mv[mv.length - 1][0] + 'T00:00:00Z') > 5 * DAY : true;
  const inBuy = c.phase === 'bottom' || c.phase === 'recover', cheap = ok(rank) && rank < 0.2, mvTxt = ok(rank) ? '割安さの指標（MVRV）は ' + mvNow.toFixed(2) + ' で、過去の下から ' + Math.round(rank * 100) + '%' + (stale ? '（' + mdS(mv[mv.length - 1][0]) + ' の値。更新が止まっています）' : '') : '割安さの指標（MVRV）が取れていません';
  const buy = !inBuy ? '<p><b>今は買い時ではありません</b>（' + c.name + '）。新しく買うのは、次の底値圏です。</p>'
    : !ok(rank) ? '<p><b>買い時かどうかを出せません。</b>' + mvTxt + '。</p>'
    : '<p><b>' + (cheap ? '今は買い時の圏内です。' : '今は買い時の圏の外です。') + '</b>' + mvTxt + '（下位20%までが圏内）。</p>' +
      '<ul class="exit"><li>圏内だった773日のうち、2年後に下がっていたのは2日だけ（−0.7%と−0.2%）。1年後は90日（12%）が下がっていて、最大は2014年の −53%</li>' +
      '<li>圏内に入ってからの追加の下げは、過去 −33〜−60%。今回は 2/5 の $62,795 から 12/5 の $43,025 まで −31%</li>' +
      '<li>圏内での引き金：20日の高値 ' + usd(h20) + ' を朝9時の終値で超える（今の終値 ' + usd(px) + '、あと ' + pc(h20 / px - 1) + '）。買い増しの合図と同じ線です</li></ul>';
  const stTxt = u => { const st = sp.stops[u]; if (!st || sp.day < SELL.arm) return ''; if (st.bad && !st.hit) return u + 'の株価が' + (st.last ? ' ' + mdS(st.last) + ' までしか' : '') + '取れていないので、この合図を出せません（moomooで値段を確認）'; return st.hit ? u + 'は ' + mdS(st.hit.d) + ' に合図が出ました' : st.armed ? u + 'の線は ' + usd2(st.line) + '（高値 ' + usd2(st.hi) + ' の30%下）' : u + 'は、まだ半減期の日の2倍（' + usd2(st.base * SELL.gain) + '）に届いていません'; };
  const stNow = ['MSTR', 'COIN'].map(stTxt).filter(Boolean).join('。');
  const sell = '<ul class="exit"><li><b>MSTU・CONLの半分</b>：' + ymd(sp.h + SELL.arm * DAY) + ' から見張ります。元の株（MSTR・COIN）が半減期の日の終値の2倍を超えた後、高値から30%下げた朝に売ります' + (stNow ? '。' + stNow : '') + '</li>' +
    '<li><b>残り</b>：' + sp.dates.map(t => ymd(t)).join('、') + ' の' + SELL.n + '回に分けて売ります' + (sp.passed ? '（' + sp.passed + '回目の日まで来ています）' : '') + '</li>' +
    '<li><b>残り全部</b>：天井の時期に、BTCが200日線を2週間下回った朝</li>' +
    '<li>BTCの天井の目安：' + ymd(sp.h + 534 * DAY) + '〜' + ymd(sp.h + 546 * DAY) + '（過去2回は、半減期から534日目と546日目）</li></ul>' +
    (sp.est ? '<p class="sub">半減期は ' + ymd(sp.h) + ' の見込みで計算しています。実際の日がずれると、上の日付も同じだけ動きます。</p>' : '');
  return '<section class="card" id="c-timing"><h2>買い時と売り時</h2><h3>買い時</h3>' + buy + '<h3>売り時</h3>' + sell +
    '<p class="sub">どちらも、アプリと朝の通知が知らせます。数字は2026年12月26日の検証（検証タブ）。MSTRは過去2回とも、BTCより9〜11か月早く天井を付けました。</p></section>'; }
function p4Era() { return Date.now() >= Date.parse(P4.from + 'T00:00:00Z'); }   // 2026-11-23以降：買い下がり・確認買いの古い案内は、どの時期でも出さない
function exitBase(c) { return c.day < 600 ? c.cur.h : c.nextHalving; }   // 出口の基準になる半減期：半減期の後600日目までは「今のサイクルの半減期」、それ以降は「次の半減期」
function p4On() { return Date.now() >= Date.parse(P4.from + 'T00:00:00Z') && !(S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down')); }   // 天井圏・下落期に入ったら、出口のルール（分けて売る・200日線）に任せる
/* 2026-12-13：固定の逃げる線（$58,500）をやめた。底が$40,782まで下がって線が付いてこなかったため。
   2倍の玉は「中期20未満で1倍へ」、1倍の玉は「中期75以上で2倍へ」（元からの検証済みのルール LEV_OFF・LEV_ON）。
   先に知らせる線は、新しい底に付いてくる「20日の高値（ヒゲ）を朝9時の終値で上抜け」 */
function p4MM() { return S.src === 'bitstamp' && S.R && S.R.hz && S.R.hz.m && ok(S.R.hz.m.pct) ? S.R.hz.m.pct : NaN; }   // 土台のデータが違うときは出さない
function dataNote() { // 判定がいつの朝のものか。古い・土台が違うときに知らせる
  const d = S.d; if (!d || !d.c.length) return null; const n = d.c.length, at = d.t[n - 1] + DAY, late = Date.now() - (at + DAY);
  if (S.src !== 'bitstamp') return { lv: 'warn', t: '判定の土台の日足が取れていません。中期の判定は出せないので、朝の通知の内容に従ってください（右上の更新で取り直せます）' };
  if (late < 0) { // 日足は来ている。毎朝の自動の判定（通知）が動いたかも見る
    const lg = S.slog && S.slog.length ? S.slog[S.slog.length - 1].d : null, bar = dkey(d.t[n - 1]);
    if (lg && lg < bar && Date.now() - at > 150 * 60e3) return { lv: 'warn', t: '毎朝の自動の判定（通知）が ' + lg.slice(5).replace('-', '/') + ' の分で止まっています。通知が来ていなくても、下の表示で判断してください' };
    return null; }
  if (late < 150 * 60e3) return { lv: 'info', t: '今朝9時の足は、まだ届いていません（毎朝の更新と通知は、ふだん10〜11時ごろ）。下の判定は、きのうの朝9時の終値（' + usd(d.c[n - 1]) + '）までのものです' };
  return { lv: 'warn', t: 'データの更新が遅れています。下の判定は ' + md(at) + ' 朝9時の終値（' + usd(d.c[n - 1]) + '）までのものです。それより後の足が、まだ入っていません（' + (late < 36 * 36e5 ? Math.max(1, Math.round(late / 36e5)) + '時間' : Math.floor(late / DAY) + '日') + '遅れ）。朝の通知も遅れているはずです' };
}
function p4BE() { // MSTUが買値に戻るときのBTC（目減りは無視した目安）：MSTU＝MSTRの2倍なので、必要なMSTRの上げは √(買値÷今)−1
  const px = priceNow('MSTU'), an = S.stocks && S.stocks.MSTR && S.stocks.MSTR.an; if (!ok(px) || !an || !ok(S.price)) return NaN;
  const cost = mstuCost(); if (!ok(cost) || !(an.beta > 0.3) || px >= cost) return NaN;   // MSTUを持っていない・連動が弱すぎるときは出さない
  return S.price * (1 + (Math.sqrt(cost / px) - 1) / an.beta); }
/* 2026-12-26：持ち物の状態を1か所で数える（2倍の玉・1倍の玉）。案内の文は必ずここから作る（持っていない株の名前を出さない） */
function cycLow() { // 今回の底の候補＝今回の天井の後の、日中の最安値の日。180日などの窓で決めると、上昇の途中の押し目が「底」になってしまう
  const d = S.d, n = d.c.length; let pk = Math.max(0, n - 180); if (S.cyc && S.cyc.cur && S.cyc.cur.peakT) { pk = 0; for (let j = 0; j < n; j++) if (d.t[j] <= S.cyc.cur.peakT) pk = j; }
  let li = n - 1; for (let k = pk; k < n; k++) if (d.l[k] < d.l[li]) li = k;
  let old = Infinity; for (let k = pk; k < n - 7; k++) old = Math.min(old, d.l[k]);   // 7日より前までの底
  return { pk, li, old }; }
function kindName(p) { return p.kind === 'cash' ? '売ったお金' : p.add ? '買い増し' + p.add + '回目' : p.kind === 'ladder' ? '買い下がり' : p.kind === 'trial' ? '試し' : p.kind === 'buy' ? '買った分' : '以前からの保有'; }
function p4Lots() { const a = (LS.get('pos', []) || []).filter(p => p.kind !== 'cash' && ETF[p.sym]), two = a.filter(p => ETF[p.sym].L === 2), one = a.filter(p => ETF[p.sym].L === 1), u = x => [...new Set(x.map(p => p.sym))];
  return { all: a, two, one, s2: u(two), s1: u(one) }; }
function asstQ() { const v = LS.get('asst', null); return v == null ? P4.asst.q : Math.max(0, +v || 0); }   // ASSTは玉として記録できないので、株数だけ別に持つ（売ったら0）
function mstuCost() { const m = p4Lots().two.filter(p => p.sym === 'MSTU' && p.qty > 0), q = m.reduce((a, p) => a + p.qty, 0); return q > 0 ? m.reduce((a, p) => a + p.cost * p.qty, 0) / q : NaN; }
function nextRegTxt() { // 次に注文が通る通常取引（休場日・土日・夏時間を見て、日付と時刻で言う）
  const sg = usSegments(Date.now(), 16).find(x => x.k === 'reg'); if (!sg) return '次の米国の通常取引';
  return sg.live ? '今の通常取引（' + hm(sg.e) + 'まで）' : '次の通常取引（' + mdw(sg.s) + ' ' + hm(sg.s) + '〜）'; }
/* 乗り換えの途中のお金：2倍↔1倍で「売った」を記録したお金は、替え先を買う分。買い増しに回さない */
function swaps() { return (LS.get('swap', []) || []).filter(x => x && x.amt >= 20 && Date.now() - x.t < 7 * DAY); }   // 端数（$20未満）は案内しない
function swapAmt() { return Math.min(cashBal(), swaps().reduce((a, x) => a + x.amt, 0)); }
/* 買い増し（現金があるとき）。合図＝中期75以上で、直近7日以内に「20日の高値を朝9時の終値で初めて上抜けた日」があり、今もその線の上（通知 daily_signal.js の addSig と同じ）。
   1回目：合図で現金の半分。2回目：1回目から14日以上あけた次の合図で残り。重要な発表の前48時間は待つ。底値圏・回復期だけ（上昇期は、ふつうの日と差がなかった）
   過去（2014年〜、確認役の計算し直し 2026-12-26）：14日あけて数えた31回は30日後に上77%、あけずに数えた59回は64%、ふつうの日57%。底値圏（半減期から1000日目まで）は6回で、90日後に上は1回 */
const P4ADD_MIN = 10;
function addSig(i) { const d = S.d, M = S.R.hz.m.sc.pct, hh = k => { let h = 0; for (let j = k - 20; j < k; j++) h = Math.max(h, d.h[j]); return h; };
  if (!(M[i] >= LEV_ON)) return null; for (let a = i; a > i - 7; a--) if (d.c[a] > hh(a) && !(d.c[a - 1] > hh(a - 1))) return d.c[i] > hh(a) ? { at: a, lv: hh(a) } : null; return null; }
function p4Add() {
  const cash = cashBal() - swapAmt(); if (!p4On() || cash < P4ADD_MIN || !S.d || !S.R || !S.cyc) return null;
  const d = S.d, n = d.c.length, mm = p4MM(), c = d.c[n - 1], ph = S.cyc.phase, next = p4H20(), o = { cash, mm, c, next };
  if (!ok(mm)) return null;
  if (S.stale >= 1) return Object.assign(o, { k: 'wait', t: '現金 ' + usd(cash) + ' の買い増しの判定は、今朝の足が届いてから出します' });   // 古い足のままでは、買いの合図を出さない
  if ((S.hold || []).some(h => h.a === 'relev' || h.a === 'switch')) return Object.assign(o, { k: 'wait', t: '現金 ' + usd(cash) + ' の買い増しは、乗り換えを終えてから' });
  if (mm < LEV_OFF) return Object.assign(o, { k: 'wait', t: '現金 ' + usd(cash) + ' は使わない。中期の判定が20未満のあいだは、買い増しをしない' });
  if (ph !== 'bottom' && ph !== 'recover') return Object.assign(o, { k: 'wait', t: '現金 ' + usd(cash) + ' の買い増しの合図は、' + S.cyc.name + 'には出しません（検証で、ふつうの日と差がなかったため）' });
  const sym = buyTicker(), px = priceNow(sym), mk = amt => ({ sym, amt, px, n: ok(px) && px > 0 ? Math.floor(amt / px) : NaN });
  const st = LS.get('p4add', null), one = st && st.t && Date.now() - st.t < 120 * DAY ? st : null, part = one ? 2 : 1, amt = one ? cash : cash / 2;
  const ev = allEvents().filter(e => e.impact >= 3 && e.t > Date.now() && e.t < Date.now() + 2 * DAY)[0], sg = addSig(n - 1);
  if (one && Date.now() < one.t + 14 * DAY) return Object.assign(o, { k: 'wait', t: '残りの現金 ' + usd(cash) + ' は、' + md(one.t + 14 * DAY) + '以降の次の合図（中期75以上＋20日の高値の上抜け）で使う' });
  if (sg && ev) return Object.assign(o, { k: 'wait', t: '買い増しの合図は出ています。' + ev.title.replace(/（.*?）/g, '') + '（' + md(ev.t) + '）が過ぎるまで待つ' });
  if (sg) return Object.assign(o, mk(amt), { k: 'buy', part, lv: sg.lv, brk: d.t[sg.at] + DAY });
  const need = []; if (!(mm >= LEV_ON)) need.push('中期の判定が75以上（今 ' + Math.round(mm) + '）'); need.push('BTCの朝9時の終値が20日の高値 ' + usd(next) + ' を超える（今の終値 ' + usd(c) + '、あと ' + pc(next / c - 1) + '）');
  return Object.assign(o, mk(amt), { k: 'wait', need, t: (one ? '残りの現金 ' : '現金 ') + usd(cash) + ' は、まだ使わない。次がそろったら、' + (one ? '残り全部' : '半分の ' + usd(amt)) + 'で ' + sym + ' を買う' });
}
function p4AddItems() { const a = p4Add(); if (!a) return [];
  if (a.k === 'wait') return [{ lv: 'info', t: a.t, sub: a.need || undefined }];
  return [{ lv: 'buy', t: '買い増し（' + a.part + '回目／2回）：' + a.sym + ' を ' + usd(a.amt) + ' 分' + (ok(a.n) ? '、約' + a.n.toLocaleString('en-US') + '株（目安 ' + usd2(a.px) + '）' : ''), sub: [nextRegTxt() + 'で、売り気配に近い指値で買う', '買ったら「関連株」タブで記録する（種類は「買った」。現金は自動で引かれます）', a.part === 1 ? '残りの半分は、14日以上あけた次の合図で使う' : 'これで買い増しは終わり', '過去、この合図の30日後に上がっていたのは約3分の2〜4分の3（数え方で64〜77%。ふつうの日は57%）' + (S.cyc.phase === 'bottom' ? '。底値圏のうちは6回だけで、90日後に上がっていたのは1回' : '')] }]; }
function swapItems() { return swaps().map(x => { const px = priceNow(x.sym), amt = Math.min(x.amt, cashBal()); return { lv: 'buy', t: '売ったお金 ' + usd(amt) + ' で ' + x.sym + ' を買う' + (ok(px) && px > 0 ? '（約' + Math.floor(amt / px).toLocaleString('en-US') + '株、目安 ' + usd2(px) + '）' : ''), sub: [nextRegTxt() + 'で、売り気配に近い指値で買う', '買ったら「関連株」タブで記録する（現金から差し引く）', '買わないと決めたら、関連株タブの「現金を直す」を押すと、この案内は消えます'] }; }); }
function p4Off() { return p4MM() < LEV_OFF; }
function p4H20() { const d = S.d; if (!d) return NaN; const n = d.c.length; let h = 0; for (let k = n - 20; k < n; k++) h = Math.max(h, d.h[k]); return h; }   /* 次の朝9時の終値で超えるべき線 */
const P3_DEFAULT = { amt: [1521, 2357, 582],   /* 2026-11-23：実際の注文（MSTR 19株×$80.07、MSTU 118株×$9.98・127株×$9.29）と、実際の現金$4,460.30に合わせた */ mstuUntil: '2026-11-27', addFrom: '2026-12-02', addTo: '2026-12-10', stop: 58500 };
function p3Plan() { if (p4On() || Date.now() >= Date.parse('2026-12-11T00:00:00Z')) return null; const v = LS.get('p3', null); if (v) return Object.assign({}, v, { amt: P3_DEFAULT.amt }); return Date.now() < Date.parse('2026-12-11T00:00:00Z') ? Object.assign({ start: '2026-11-23' }, P3_DEFAULT) : null; }
function p3Items() { // 現金を3つに分ける使い方（利用者が選んだ形）。① MSTRを今買う ② MSTUを指値2本（11/28まで、届かなければ28日の夜に気配で）③ 12/2〜12/10に材料の下げで拾う（下げなければ12/10の夜にMSTU）
  const now = Date.now(), p = p3Plan(), d = S.d, lastC = d ? d.c[d.c.length - 1] : NaN, items = [];
  if (!p) return items;
  const below = ok(lastC) && lastC < p.stop, hasMstu = p.b2 || p.b3;
  if (below && hasMstu && !p.stopped) items.push({ lv: 'alarm', t: 'BTCの朝9時の終値が ' + usd(p.stop) + ' を割りました（' + usd(lastC) + '）。今夜の通常取引で、MSTUを全部売ってMSTRに替える（MSTRは売らない）', btn: 'p3-stopped' });
  if (!p.b1) { // ① MSTRは指値で：今朝の終値の3%下に当たる値段。11/28までに届かなければ、③と一緒に12/2〜12/10に回す
    const bl = lastC * 0.97 /* MSTRは逃げる線で売らないので、線より下でも拾ってよい */, an = S.stocks.MSTR && S.stocks.MSTR.an, px = an ? stockAt(an, bl) : NaN, n = ok(px) && px > 0 ? Math.floor(p.amt[0] / px) : NaN, late = now >= Date.parse(p.mstuUntil + 'T18:00:00Z');
    if (!late) items.push({ lv: 'buy', t: '① MSTRに指値を入れる：$' + (ok(px) ? px.toFixed(2) : '—') + '×' + (ok(n) ? n + '株' : '—') + '（約$' + p.amt[0].toLocaleString('en-US') + '、BTCが' + usd(bl) + 'くらいの時）', sub: ['値段は今朝9時の確定値で計算（入れたら固定）。期間は' + p.mstuUntil.slice(5).replace('-', '/') + 'まで。届かなければ、③と一緒に12/2〜12/10に使う', '一気に下げた後は、V字で戻るより、揉み合いかもう一段の下げの方が多かった（16回中V字は2回）ので、下げた所で拾う'], btn: 'p3-b1' });
    else if (now < Date.parse(p.addTo + 'T00:00:00Z') + DAY) items.push({ lv: 'info', t: '① MSTRの約$' + p.amt[0].toLocaleString('en-US') + 'は、11/28までに届かなかったので、③と一緒に12/2〜12/10に使う（材料の下げで拾う。下げなければ12/10の夜にMSTRで）' }); }
  if (!p.b2 && !below) { const o = betOrders({ amt: [p.amt[1] / 2, p.amt[1] / 2], stop: p.stop }), late = now >= Date.parse(p.mstuUntil + 'T18:00:00Z');
    if (!late) items.push({ lv: 'buy', t: '② MSTUに指値を2本入れる（値段は今朝9時の確定値で計算、入れたら固定）', sub: o.map((x, k) => (k + 1) + '本目　$' + x[0].toFixed(2) + '　' + x[1] + '株（BTCが' + usd(x[2]) + 'くらいの時）').concat(['期間は' + p.mstuUntil.slice(5).replace('-', '/') + 'まで。届かなければ、③と一緒に12/2〜12/10に使う']), btn: 'p3-b2' });
    else if (now < Date.parse(p.addTo + 'T00:00:00Z') + DAY) items.push({ lv: 'info', t: '② MSTUの約$' + p.amt[1].toLocaleString('en-US') + 'のうち届かなかった分は、③と一緒に12/2〜12/10に使う' }); }
  const a0 = Date.parse(p.addFrom + 'T00:00:00Z'), a1 = Date.parse(p.addTo + 'T00:00:00Z') + DAY;
  if (!p.b3 && now >= a0 && now < a1) items.push({ lv: below ? 'warn' : 'buy', t: (below ? '③ 残りのお金（約$' + p.amt[2].toLocaleString('en-US') + '＋①②で届かなかった分）：BTCが逃げる線の下なので、MSTUではなくMSTRで拾う' : '③ 残りのお金（約$' + p.amt[2].toLocaleString('en-US') + '＋①②で届かなかった分）：材料（12/1の指数除外・12/9の利上げ）で下げた日は、その夜に買う（①の分はMSTR、②③の分はMSTU）。下げなければ12/10の夜に買う'), btn: 'p3-b3' });
  if (!p.b3 && now < a0) items.push({ lv: 'info', t: '③ 残り約$' + p.amt[2].toLocaleString('en-US') + '（実際の額はmoomooの買付余力で確認）は、12/2〜12/10に使う予定（材料の下げで拾う）。逃げる線：BTCの朝9時の終値 ' + usd(p.stop) + '（今の終値 ' + usd(lastC) + '）' });
  return items;
}
function betItems() {
  const b = LS.get('bet', null), now = Date.now(), d = S.d, lastC = d ? d.c[d.c.length - 1] : NaN, items = [];
  if (!b) { if (now < Date.parse('2026-11-29T00:00:00Z')) { const o = betOrders(BET_DEFAULT); items.push({ lv: 'info', t: '読みに賭ける分（MSTU）を使うなら：指値2本（今の計算で ' + o.map(x => '$' + x[0].toFixed(2) + '×' + x[1] + '株').join('・') + '、11/28まで）、12/2に約$1,185を追加、BTCの終値$58,500割れでMSTRへ。使うなら下のボタン', btn: 'bet-on' }); } return items; }
  if (b.stopped) return items;
  if (ok(lastC) && lastC < b.stop) { items.push({ lv: 'alarm', t: 'BTCの終値が ' + usd(b.stop) + ' を割りました（' + usd(lastC) + '）。今夜の通常取引で、MSTUを全部売ってMSTRに替える', btn: 'bet-stop' }); return items; }
  if (!b.placed && now < Date.parse(b.until + 'T21:00:00Z')) { const o = betOrders(b); items.push({ lv: 'buy', t: 'MSTUに指値を2本入れる（読みに賭ける分。値段は今朝9時の確定値で計算、入れたら固定）', sub: o.map((x, k) => (k + 1) + '本目　$' + x[0].toFixed(2) + '　' + x[1] + '株（BTCが' + usd(x[2]) + 'くらいの時）').concat(['期間は' + b.until.slice(5).replace('-', '/') + 'まで。撤退：BTCの朝9時の終値が' + usd(b.stop) + 'を割ったら、MSTUを全部MSTRへ']), btn: 'bet-placed' }); }
  const addT = Date.parse(b.addDate + 'T00:00:00Z');
  if (!b.added && now >= addT && now < addT + 2 * DAY) items.push({ lv: ok(lastC) && lastC >= b.stop ? 'buy' : 'warn', t: 'MSTUを追加（約$' + b.addAmt.toLocaleString('en-US') + '）：' + (ok(lastC) && lastC >= b.stop ? 'BTCの終値 ' + usd(lastC) + ' は撤退の線の上。今夜の通常取引で、気配に近い指値で' : '撤退の線を割っているので、追加しない'), btn: 'bet-added' });
  if (b.placed && !b.added && now < addT) items.push({ lv: 'info', t: 'MSTUの撤退の線：BTCの朝9時の終値 ' + usd(b.stop) + '（今の終値 ' + usd(lastC) + '）。12/2に約$' + b.addAmt.toLocaleString('en-US') + 'を追加する予定' });
  return items;
}
function planAheadCard() { // 月曜から先の予定を、日付順に。今の持ち物と合図に合わせて出す
  const p = S.plan; if (!p || !S.d) return '';
  const now = Date.now(), wd = ['日', '月', '火', '水', '木', '金', '土'], fmt = t => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + '（' + wd[d.getDay()] + '）'; };
  const items = [], po = placedOrders(), lo = p.a === 'ladder' && !po ? ladderOrders(p) : null, hasConl = (S.hold || []).some(h => h.a === 'switch' && !h.p.keep2x);
  // 次の平日の朝
  let t0 = now; for (let k = 0; k < 7; k++) { const d = new Date(t0 + k * DAY); const w = d.getDay(); if (w >= 1 && w <= 5) { t0 = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - 9 * 36e5 + 9 * 36e5; break; } }
  const first = new Date(now).getDay() >= 1 && new Date(now).getDay() <= 5 ? now : t0;
  const P3 = p3Plan();
  if (p4On()) { /* 全部買った後：予定は材料の日付だけ */ }
  else if (P3) {
    if (!P3.b1 || !P3.b2) items.push([first, fmt(first) + ' 朝9時20分以降', 'アプリの「今日やること」の値段で、① MSTRの指値と ② MSTUの指値2本を入れる（24時間取引・期間指定で' + P3.mstuUntil.slice(5).replace('-', '/') + 'まで）。入れたらボタンを押す' + (hasConl ? '。CONLはそのまま持つなら、CONLのカードの「2倍のまま持つ」を押す' : '')]);
    items.push([Date.parse(P3.mstuUntil + 'T13:30:00Z'), fmt(Date.parse(P3.mstuUntil + 'T03:00:00Z')) + ' の夜（短縮取引、朝3時まで）', '①②の指値の期限（米国の' + P3.mstuUntil.slice(5).replace('-', '/') + '）。届かなかった分は、③と一緒に12/2〜12/10に回す']);
    items.push([Date.parse(P3.addFrom + 'T00:00:00Z'), fmt(Date.parse(P3.addFrom + 'T03:00:00Z')) + '〜' + P3.addTo.slice(5).replace('-', '/'), '③の時期。材料で下げた日に、その夜に買う（①の分はMSTR、②③の分はMSTU）']);
    items.push([Date.parse(P3.addTo + 'T13:00:00Z'), fmt(Date.parse(P3.addTo + 'T03:00:00Z')) + ' 夜', 'まだ買えていないお金があれば、ここで全部買う（置いていかれないため）']);
  } else if (lo || hasConl) items.push([first, fmt(first) + ' 朝9時20分以降', (lo ? 'アプリを開いて、MSTRに指値を4本入れて「4本入れた」を押す。' : '') + (hasConl ? '夜23時30分からの通常取引で、CONLを売ってCOINに替える（2倍のまま持つなら、カードのボタンを押す）。' : '')]);
  const EV = allEvents().filter(e => e.t > now && e.t < now + 30 * DAY && e.impact >= 2).map(e => /MSCI/.test(e.title) ? Object.assign({}, e, { impact: 3, title: e.title.replace(/（.*?）$/, '') + '：指数ファンドの売りがここで出る' }) : e);
  EV.forEach(e => items.push([e.t, fmt(e.t) + ' ' + String(new Date(e.t).getHours()).padStart(2, '0') + ':' + String(new Date(e.t).getMinutes()).padStart(2, '0'), e.title.replace(/（.*?）$/, '') + (e.impact >= 3 ? (p4On() ? '。前後は値が飛びやすい（判断は翌朝の中期の判定で）' : '。前後は値が飛びやすい。指値が届いたら、その日のうちに記録') : '')]));
  US_CLOSED.forEach(k => { const t = Date.parse(k + 'T13:00:00Z'); if (t > now && t < now + 30 * DAY) items.push([t, fmt(Date.parse(k + 'T03:00:00Z')) + ' の夜', '米国株は休場（' + (US_HOL[k] || '祝日') + '）。その夜は注文が通らない']); });
  US_HALF.forEach(k => { const t = Date.parse(k + 'T13:00:00Z'); if (P3 && k === P3.mstuUntil) return; if (t > now && t < now + 30 * DAY) items.push([t, fmt(Date.parse(k + 'T03:00:00Z')) + ' の夜', '米国株は短縮取引（日本時間の朝3時で終わる）']); });
  const ex = po ? po.exp : lo ? lo.exp : null;
  if (!p4On() && !P3 && ex && !ladderLots().length) items.push([ex - 7 * 36e5, fmt(ex - 9 * 36e5) + ' 夜〜翌朝6時', '1本目の期限の日。届いていなければ、引成（引けに成行）で買う。アプリと通知でも知らせます']);
  items.sort((a, b) => a[0] - b[0]);
  const L4 = p4Lots(), tdn = S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down'), be4 = p4BE(), eb4 = S.cyc ? exitBase(S.cyc) : NaN;
  const ifs = tdn ? [['天井圏のあいだ（半減期から400〜600日目）', '分けて売っていく。新しく買わない'], ['BTCが200日線を2週間下回ったら', '残りも全部売る。アプリと通知で知らせる'], ['下落期に入ったら（600日目〜）', '2倍の株は持ち越さない。残っていれば売る']]
    : p4On() ? [L4.two.length ? ['中期の判定が20未満になったら', '次の通常取引で、2倍を1倍に替える（' + L4.s2.map(x => x + '→' + ETF[x].und).join('、') + '。ASSTは替えない）。替えた後は、中期75以上で2倍に戻す。アプリと通知で知らせる'] : L4.one.length ? ['中期の判定が75以上になったら', '次の通常取引で、1倍を2倍に戻す（' + L4.s1.filter(x => LEVOF[x]).map(x => x + '→' + LEVOF[x]).join('、') + '）。アプリと通知で知らせる'] : ['株を持っていないあいだ', '現金があれば、買い増しの合図を待つ'],
      ['20日の高値（今 ' + usd(p4H20()) + '）を朝9時の終値で抜けたら', '現金があれば、中期75以上のときに限り、半分で買い増す（底値圏・回復期だけ）。現金がなければやることはない。過去、この合図の30日後に上がっていたのは約3分の2〜4分の3（ふつうの日は57%）'],
      ['上がったら', '何もしない。' + (ok(be4) ? 'BTCが約' + usd(Math.round(be4 / 500) * 500) + 'を超えると、MSTUが買値に戻る目安（目減りがあるので、実際はもう少し上）' : '')],
      ['揉み合いなら', '何もしない。値段を見すぎない'], ['天井の時期（' + (ok(eb4) ? new Date(eb4 + 400 * DAY).getFullYear() + '年' + (new Date(eb4 + 400 * DAY).getMonth() + 1) + '月〜' : '次の半減期の400日後〜') + 'の見込み）', 'アプリの出口の合図で、分けて売る']] : P3 ? [['下がったら', '①MSTRと②MSTUの指値が届く。届いたら「今日やること」のボタンを押すだけ'], ['上がったら', '指値は届かない。その分は12/2〜12/10に回して、材料で下げなければ12/10の夜に買う。上がり始めの確認（中期75）が出たら、MSTRも全部MSTUへ'], ['BTCの朝9時の終値が' + usd(P3.stop) + 'を割ったら', 'その夜に、MSTUを全部MSTRに替える（MSTRは売らない）。アプリに警報が出る'], ['横ばいなら', '指値を置いたまま待つ。12/10の夜までに使い切る']] : [['下がったら', '2〜4本目の指値が順に届く。届いたらアプリで記録するだけ。損切りはしない'], ['上がったら', '1本目は期限に成行で買い、2〜4本目は置いたまま。上がり始めの確認（中期75）が出たら、残りの指値を取り消して確認買いと2倍への切り替え。アプリと通知で知らせます'], ['分かれ目（' + (S.rt ? usd(S.rt.level) : '前の底の3%下') + '）を終値で割ったら', '慌てて売らない。買い下がりの指値が届きやすくなる局面。2倍は持たない'], ['12/10以降に条件がそろったら', '「今どこ？」の「2倍の狙い方」の3つ（材料が過ぎた・分かれ目の上・直前20日の高値の上抜け）がそろえば、一部をMSTUで狙う。割ったらMSTRへ']];
  return '<section class="card qcard" id="c-ahead"><h2>これからの予定（あなたの場合）' + qBtn() + '</h2><ol class="ahead">' + items.slice(0, 10).map(x => '<li><b>' + esc(x[1]) + '</b><span>' + esc(x[2]) + '</span></li>').join('') + '</ol><h3>値動きごとの動き方</h3><ul class="wh">' + ifs.map(x => '<li class="ref"><b>' + esc(x[0]) + '</b><small>' + esc(x[1]) + '</small></li>').join('') + '</ul><p class="sub">どの場合も、アプリと通知が「今日やること」を出します。朝の通知（ふだん10〜11時ごろ）の後に開いて、上から順にやれば大丈夫です。</p></section>';
}
function todoCard() { // 画面を開いて最初に見る場所：今日やることを番号で並べる
  const p = S.plan; if (!p) return '';
  const items = [], al = (S.hold || []).filter(h => h.alarm), b = budget();
  const p3on = !!p3Plan();
  { const dn = dataNote(); if (dn) items.push(Object.assign({ top: 1 }, dn)); }
  sellItems().forEach(x => items.push(x));
  if (p4On()) { const c = S.d.c[S.d.c.length - 1], qa = S.q && S.q.ASST ? S.q.ASST.px : NaN, mm = p4MM(), r = Math.round(mm), h20 = p4H20(), L = p4Lots(), add = p4Add();
    const acts = (S.hold || []).some(h => ['relev', 'switch', 'sell', 'trim'].includes(h.a)) || (add && add.k === 'buy') || swaps().length > 0 || sellItems().some(x => x.btn);
    swapItems().forEach(x => items.push(x));
    if (ok(mm) && mm >= LEV_OFF) p4AddItems().forEach(x => items.push(x));
    if (!ok(mm)) { /* dataNote が理由を出している */ }
    else if (mm < LEV_OFF) items.push(L.two.length ? { lv: 'alarm', t: '中期の判定が' + r + 'まで下がりました（20未満）。' + nextRegTxt() + 'で、2倍の株を1倍に替える（' + L.s2.map(x => x + '→' + ETF[x].und).join('、') + '）' }
      : { lv: 'info', t: '中期の判定は' + r + '（20未満）。' + (L.one.length ? '1倍で持っているので、そのまま。2倍に戻すのは、75以上になった朝' : '記録した株はありません') });
    else { const be = p4BE(), mc = mstuCost(), sub = ['20日の高値 ' + usd(h20) + ' を朝9時の終値で上抜けるか（今の終値 ' + usd(c) + '、あと ' + pc(h20 / c - 1) + '）'];
      if (ok(mc) && !(priceNow('MSTU') >= mc)) sub.push('MSTUの買値（平均$' + mc.toFixed(2) + '）に戻る目安：' + (ok(be) ? 'BTC 約' + usd(Math.round(be / 500) * 500) + '（今から ' + pc(be / S.price - 1, 0) + '。目減りがあるので、実際はもう少し上）' : '株価が取れないため計算できません'));
      if (asstQ() > 0) sub.push('ASST ' + asstQ() + '株（平均$' + P4.asst.c.toFixed(2) + (ok(qa) ? '、' + (Date.now() - S.qAt < 3 * DAY ? '最新' : md(S.qAt) + 'の値') + ' $' + qa.toFixed(2) : '') + '）は替えない');
      sub.push('売るのは天井の時期（アプリと通知が知らせる）');
      items.push({ lv: 'info', t: (acts ? '' : L.all.length ? '今日は何もしなくていい日です。持っている株はそのまま。' : '記録した株はありません。') + (L.two.length ? '逃げる合図：中期の判定が20未満（今 ' + r + '）' : L.one.length ? '2倍に戻す合図：中期の判定が75以上（今 ' + r + '）' : '中期の判定は ' + r), sub }); }
  }
  if (S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down') && asstQ() > 0) items.push({ lv: 'warn', t: 'ASST ' + asstQ() + '株：' + (S.below200 || S.cyc.phase === 'down' ? '売る' : '分けて売っていく'), btn: 'asst-sold' });
  p3Items().forEach(x => items.push(x)); if (!p3on && !p4On() && Date.now() < Date.parse('2026-12-11T00:00:00Z') && LS.get('bet', null)) betItems().forEach(x => items.push(x));
  (S.hold || []).filter(h => h.a === 'relev').forEach(h => items.push({ lv: 'buy', t: h.p.sym + (h.p.qty ? ' ' + h.p.qty.toLocaleString('en-US') + '株' : '') + ' → 売って ' + LEVOF[prefUnd(h.p.sym)] + ' に替える（上向きを確認したので2倍に戻す）' }));
  al.forEach(h => { const und = ETF[h.p.sym] ? prefUnd(ETF[h.p.sym].und) : '';
    if (p3on && h.a === 'switch') { items.push({ lv: 'info', t: h.p.sym + ' はそのまま持つと決めたなら、' + h.p.sym + 'のカードの「理解したうえで2倍のまま持つ」を押してください（押すまでこの表示が出ます）' }); return; } items.push({ lv: 'warn', t: h.p.sym + (h.p.qty ? ' ' + h.p.qty.toLocaleString('en-US') + '株' : '') + ' → ' + (h.a === 'switch' ? '売って ' + und + ' に替える（2倍をやめる）' : h.a === 'sell' ? '売る' : h.alarm) }); });
  if (!p4On() && (p.a === 'ladder' || p.a === 'buy' || p.a === 'trial')) {
    const t = planTicker(p), per = { buy: b.cash / Math.max(1, MAXBUY - (p.n || 0)), trial: b.total / 8, ladder: b.total * LAD_SHARE / LAD_N }[p.a], amt = Math.min(per, b.cash), px = priceNow(t), n = ok(px) && px > 0 ? Math.floor(amt / px) : NaN;
    const po = placedOrders(), lo = p.a === 'ladder' && !po ? ladderOrders(p) : null;
    if ((p3on || p4On()) && ['ladder', 'buy', 'trial'].includes(p.a)) {} else if (b.total > 0 && lo) { const ex = new Date(lo.exp);
      items.push({ lv: 'buy', t: lo.t + ' に指値を4本入れる', sub: lo.rows.map(r => r.k + '本目　' + usd2(r.px) + '　' + r.n + '株' + (r.k === 1 ? '　期限あり' : '　期限なし')) });
      items.push({ lv: 'info', t: '入れるのは朝9時20分以降。値段は今朝9時の確定値で決めていて、今日のあいだは変わりません。moomooの24時間取引なら、平日の朝10時からの夜間取引でも約定します' });
      items.push({ lv: 'info', t: '1本目の期限：' + mdUS(lo.exp) + 'の引け（日本時間 ' + closeJST(lo.exp).replace(/ 0?(\d+):00$/, ' 朝$1時') + '）。届かなければ、引けに成行で買う' + (lo.ev ? '。' + lo.ev.title.replace(/（.*?）/g, '').replace(/^(MSTR)、/, '$1の') + 'の翌営業日まで待つため、少し先の期限です' : '') });
      items.push({ lv: 'info', t: '4本入れたら、下のボタンを押す（値段を覚えて、変える必要があるときだけ知らせます）', btn: 'ord-set' }); }
    if (p.a === 'buy' && placedOrders() && ladderLots().length < LAD_N) items.push({ lv: 'warn', t: '残っている買い下がりの指値（' + (LAD_N - ladderLots().length) + '本）を取り消す。そのお金も確認買いに回して、買い切ります', btn: 'ord-cancel' });
    else if (b.total > 0 && p.a !== 'ladder') { items.push({ lv: 'buy', t: (p.a === 'buy' ? '確認買い' : '試し買い') + '：' + t + ' を ' + usd(amt) + ' 分' + (ok(n) ? '（約' + n + '株、目安 ' + usd2(px) + '）' : '') + '、その取引時間のうちに買う（指値で待たない）' });
      items.push({ lv: 'info', t: '買ったら「関連株」タブで記録する（現金は自動で引かれます）' }); }
    else if (!(b.total > 0)) items.push({ lv: 'info', t: '「関連株」タブの「資金」に現金を入れる（金額と株数が出ます）' });
  }
  const po = p4On() ? null : placedOrders();
  if (po) { // 入れた指値の見張り
    const lads = ladderLots(), f1 = lads[0], now = Date.now();
    if (!f1 && now > po.exp) items.push({ lv: 'warn', t: '1本目の期限（' + mdUS(po.exp) + '）を過ぎました。届いていなければ、今日の取引の引けに成行で ' + po.t + ' を ' + po.rows[0].n + '株買う' });
    else if (!f1 && now > po.exp - 30 * 36e5) items.push({ lv: 'warn', t: '今日が1本目の期限（' + mdUS(po.exp) + '）。引けまでに届かなければ、引けに成行で ' + po.rows[0].n + '株' });
    if (f1) { const base = f1.cost, chg = po.rows.slice(1).map((r, k) => ({ k: k + 2, old: r.px, nw: Math.floor(base * (1 - LAD_STEP * (k + 1)) * 100) / 100, n: r.n })).filter(x => Math.abs(x.nw / x.old - 1) > 0.01 && x.k > lads.length);
      if (chg.length) items.push({ lv: 'warn', t: '1本目が ' + usd2(base) + ' で約定したので、残りの指値を変える', sub: chg.map(x => x.k + '本目　' + usd2(x.old) + ' → ' + usd2(x.nw) + '　' + x.n + '株') , btn: 'ord-fix' }); }
    if (!items.some(x => x.lv === 'warn' && /指値|期限/.test(x.t))) items.push({ lv: 'info', t: '入れた指値はそのまま（' + po.t + ' ' + po.rows.map(r => usd2(r.px)).join('・') + '）。変える必要が出たら、ここと通知で知らせます' });
  }
  const lad = p.lad || [];
  if (!p4On() && lad.length && lad.length < LAD_N && p.a !== 'ladder' && !po) { const base = lad[0].cost; items.push({ lv: 'info', t: '買い下がりの残りの指値（' + lad[0].sym + ' ' + [...Array(LAD_N - lad.length)].map((_, k) => usd2(base * (1 - LAD_STEP * (lad.length + k)))).join('・') + '）が入っているか確認する' }); }
  const nothing = !items.length;
  if (evEnd() < Date.now() + 60 * DAY) items.push({ low: 1, lv: 'warn', t: '重要な発表の予定の一覧が ' + new Date(evEnd()).getFullYear() + '/' + md(evEnd()) + (evEnd() < Date.now() ? ' で終わっています' : ' で終わります') + '。それ以降は、買い増しの「発表の前は待つ」と「あと2日」の通知が働きません（予定の追加が必要）' });
  if (nothing) items.push({ lv: 'info', t: '今日は売り買いなし。' + (b.cash > 0 ? '現金 ' + usd(b.cash) + ' はそのまま待機' : '次の合図を待つ') });
  { const rk = x => x.top ? 0 : x.low ? 3 : x.lv === 'info' ? 2 : 1; const o2 = items.map((x, k) => [x, k]).sort((a, b) => rk(a[0]) - rk(b[0]) || a[1] - b[1]).map(x => x[0]); items.length = 0; o2.forEach(x => items.push(x)); }   // やること（替える・買う・売る）を先に、説明は後に
  const cn = (() => { try { const t = planTicker(p); return concernsFor(ETF[t] ? ETF[t].und : t).length; } catch (e) { return 0; } })();
  return '<section class="todo' + (al.length ? ' has-al' : '') + '" ' + (al.length ? 'role="alert"' : '') + '><div class="row"><h2>今日やること</h2><span class="sub" style="margin:0">' + (S.at ? hm(S.at) + ' 時点' : '') + '</span></div><p class="todo-meta">現金 <b class="num">' + usd(b.cash) + '</b>' + (cn ? '　<span class="cn">懸念 ' + cn + '件</span>' : '') + '</p><ol>' + items.map((x, k) => '<li class="t-' + x.lv + (doneSet().has(hk(x.t)) ? ' done' : '') + '" data-done="' + hk(x.t) + '">' + esc(x.t) + (x.sub ? '<ul class="ord">' + x.sub.map(y => '<li class="num">' + esc(y) + '</li>').join('') + '</ul>' : '') + (x.btn === 'ord-set' ? '<button class="btn small" data-ord="set">4本入れた</button>' : x.btn === 'ord-fix' ? '<button class="btn small" data-ord="fix">変えた</button>' : x.btn === 'ord-cancel' ? '<button class="btn small" data-ord="cancel">取り消した</button>' : x.btn === 'p3-on' ? '<button class="btn small" data-p3="on">この使い方にする</button>' : x.btn === 'p3-b1' ? '<button class="btn small" data-p3="b1">買った</button>' : x.btn === 'p3-b2' ? '<button class="btn small" data-p3="b2">入れた・買った</button>' : x.btn === 'p3-b3' ? '<button class="btn small" data-p3="b3">買った</button>' : x.btn === 'sell-done' ? '<button class="btn small" data-selldone="' + esc(x.key) + '">売った</button>' : x.btn === 'asst-sold' ? '<button class="btn small" data-asst="0">ASSTは売った</button>' : x.btn === 'p3-stopped' ? '<button class="btn small" data-p3="stopped">MSTRに替えた</button>' : x.btn === 'bet-on' ? '<button class="btn small" data-bet="on">この作戦を使う</button>' : x.btn === 'bet-placed' ? '<button class="btn small" data-bet="placed">2本入れた</button>' : x.btn === 'bet-added' ? '<button class="btn small" data-bet="added">追加した</button>' : x.btn === 'bet-stop' ? '<button class="btn small" data-bet="stopped">MSTRに替えた</button>' : '') + '</li>').join('') + '</ol>' + howMoomoo(items, p) + '<p class="todo-hint">終わった項目はタップすると✓が付きます（その日だけ）</p></section>';
}
function glossary() {
  const G = [['買い増しの合図', '現金があるときだけ。中期の判定が75以上で、20日の高値を朝9時の終値で上抜けたら、現金の半分で買う。残りは14日以上あけた次の合図で'], ['20日の高値', '直前20日間の、日中の一番高い値段。朝9時の終値でここを超えると「上抜け」'],
    ['中期の判定（スコア）', '今と似た状況だった過去の日が、その後30日でどう動いたかを点数にしたもの。0〜100。75以上で上向きの確認（2倍で持つ）、20未満で2倍を1倍に替える'], ['底らしさ', '5つの指標が「過去の底の水準」までどこまで来たか。100%に近いほど底らしい'],
    ['2倍・1倍の乗り換え', 'MSTU・CONL（2倍）を、判定が弱い間だけMSTR・COIN（1倍）にしておくこと。売って降りるのではなく、2倍だけ外す'], ['分かれ目', '前の安値の3%下。日足の終値でここを割ると、過去は一段下げの形'],
    ['壁・支え・燃料', '上がったら止められやすい値段（壁）、下がったら止まりやすい値段（支え）、清算で一気に動きやすい値段（燃料・加速）'], ['想定外ライン', '過去の底値圏でもなかった下げの水準。割ったら作戦を見直す'],
    ['引けに成行', 'その日の取引の最後の値段で、値段を指定せずに買うこと'], ['MVRV', 'ビットコイン全体の時価が、みんなが買った値段の合計の何倍か。1を割ると、平均で含み損'], ['mNAV', 'MSTRの株の価値が、持っているBTCの価値の何倍か'], ['揺れ幅（σ・シグマ）', '値動きの大きさのものさし。1σの中に約7割、2σの中に約95%が収まる']];
  return '<details class="more"><summary>言葉の説明</summary><dl class="gl">' + G.map(x => '<dt>' + x[0] + '</dt><dd>' + x[1] + '</dd>').join('') + '</dl></details>';
}
function rv30() { // 30日の値動きの大きさ（日々の対数変化の二乗平均の平方根）。見込みの幅を、今の荒れ方に合わせるのに使う
  const c = S.d.c, n = c.length; if (S._rvN === n && S._rvC === c[n - 1]) return S._rv;
  const a = new Float64Array(n).fill(NaN); for (let i = 30; i < n; i++) { let s2 = 0; for (let j = i - 29; j <= i; j++) { const r = Math.log(c[j] / c[j - 1]); s2 += r * r; } a[i] = Math.sqrt(s2 / 30); }
  S._rv = a; S._rvN = n; S._rvC = c[n - 1]; return a;
}
const scaleR = (r, now, then) => then > 0 && now > 0 ? Math.exp(Math.log(1 + r) * now / then) - 1 : r;   // 過去の動きを、今の荒れ方に合わせて伸び縮みさせる（research/n7check2.js：これで10〜90%の幅に入る割合が93%→80%と設計どおりになった）
function fcAt(i, k) { // i日目の朝の時点で、その時点までのデータだけで出した見込み（engine の forecast と同じ方法）
  const d = S.d, sc = S.R.hz[k].sc, H = sc.H, now = sc.pct[i]; if (!(now === now)) return null;
  const V = rv30(); let band = 12.5, rs = []; for (let r = 0; r < 3 && rs.length < 60; r++, band *= 1.6) { rs = []; for (let t = 0; t + H <= i; t++) { const p = sc.pct[t]; if (p === p && Math.abs(p - now) <= band) rs.push(scaleR(d.c[t + H] / d.c[t] - 1, V[i], V[t])); } }
  if (!rs.length) return null; rs.sort((a, b) => a - b); const q = x => rs[Math.floor((rs.length - 1) * x)];
  return { up: rs.filter(x => x > 0).length / rs.length, q10: q(0.1), q25: q(0.25), q50: q(0.5), q75: q(0.75), q90: q(0.9) };
}
function fcPath(i) { // i日目の朝の時点で、似た状況（短期スコアが近い日）の過去から、1〜7日後の値動きの分布
  const d = S.d, pct = S.R.hz.s.sc.pct, now = pct[i]; if (!(now === now)) return null;
  let band = 12.5, idx = []; for (let r = 0; r < 3 && idx.length < 60; r++, band *= 1.6) { idx = []; for (let t = 0; t + 7 <= i; t++) { const p = pct[t]; if (p === p && Math.abs(p - now) <= band) idx.push(t); } }
  if (!idx.length) return null;
  const V = rv30();
  return [1, 2, 3, 4, 5, 6, 7].map(k => { const rs = idx.map(t => scaleR(d.c[t + k] / d.c[t] - 1, V[i], V[t])).sort((a, b) => a - b), q = x => rs[Math.floor((rs.length - 1) * x)]; return { k, up: rs.filter(x => x > 0).length / rs.length, q10: q(0.1), q25: q(0.25), q50: q(0.5), q75: q(0.75), q90: q(0.9) }; });
}
function next7Card() {
  const d = S.d; if (!d || d.c.length < 60) return '';
  const n = d.c.length, i = n - 1, base = d.c[i], P = fcPath(i); if (!P) return '';
  const wd = ['日', '月', '火', '水', '木', '金', '土'], evs = allEvents().concat(INDEX_EVENTS.map(x => ({ t: x.effT, title: x.sym + 'の' + x.name, impact: 2 })));
  const rows = P.map(p => { const t0 = d.t[i] + p.k * DAY, t1 = t0 + DAY, dt = new Date(t0), ev = evs.filter(e => e.t >= t0 && e.t < t1 && e.impact >= 2).map(e => e.title.replace(/（.*?）/g, ''));
    const usKey = new Date(t0 + 15 * 36e5).toISOString().slice(0, 10), closed = US_CLOSED.indexOf(usKey) >= 0 || [0, 6].includes(new Date(t0 + 15 * 36e5).getUTCDay());
    return '<tr><th>' + md(t0) + '<small>（' + wd[dt.getUTCDay()] + '）</small></th><td class="num">' + kfmt(base * (1 + p.q25)) + '〜' + kfmt(base * (1 + p.q75)) + '</td><td class="num sub2">' + kfmt(base * (1 + p.q10)) + '〜' + kfmt(base * (1 + p.q90)) + '</td><td class="num">' + Math.round(p.up * 100) + '%</td></tr>' + (ev.length || closed ? '<tr class="evrow"><td colspan="4">' + (ev.length ? '📅 ' + esc(ev.join('・')) : '') + (closed ? (ev.length ? '　' : '') + '米国株は休み' : '') + '</td></tr>' : ''); }).join('');
  // 小さな図：直近7日のローソク足と、この先7日の見込みの幅
  const past = []; for (let k = n - 7; k < n; k++) past.push([d.t[k], d.o[k], d.h[k], d.l[k], d.c[k]]);
  let lo = Math.min(...past.map(x => x[3]), ...P.map(p => base * (1 + p.q10))) * 0.99, hi = Math.max(...past.map(x => x[2]), ...P.map(p => base * (1 + p.q90))) * 1.01;
  const Wd = 340, Hh = 170, pl = 6, pr = 40, pt = 8, pb = 18, N = 14, step = (Wd - pl - pr) / N, sx = k => pl + step * (k + 0.5), sy = v => pt + (Math.log(hi) - Math.log(v)) / (Math.log(hi) - Math.log(lo)) * (Hh - pt - pb);
  let g = candles(past, k => sx(k), sy, step * 0.6);
  const cone = (a, b, cls) => '<polygon points="' + [[sx(6), sy(base)]].concat(P.map(p => [sx(6 + p.k), sy(base * (1 + p[a]))]), P.slice().reverse().map(p => [sx(6 + p.k), sy(base * (1 + p[b]))])).map(x => x[0].toFixed(1) + ',' + x[1].toFixed(1)).join(' ') + '" class="' + cls + '"/>';
  g += cone('q90', 'q10', 'cone1') + cone('q75', 'q25', 'cone2') + '<polyline points="' + [[sx(6), sy(base)]].concat(P.map(p => [sx(6 + p.k), sy(base * (1 + p.q50))])).map(x => x[0].toFixed(1) + ',' + x[1].toFixed(1)).join(' ') + '" class="med" fill="none"/>';
  g += '<line x1="' + (sx(6) + step / 2).toFixed(1) + '" x2="' + (sx(6) + step / 2).toFixed(1) + '" y1="' + pt + '" y2="' + (Hh - pb) + '" class="nowl"/><text x="' + sx(3).toFixed(1) + '" y="' + (Hh - 4) + '" class="ax" text-anchor="middle">直近7日</text><text x="' + sx(10).toFixed(1) + '" y="' + (Hh - 4) + '" class="ax" text-anchor="middle">この先7日</text>';
  [lo * 1.01, base, hi / 1.01].forEach(v => { g += '<text x="' + (Wd - pr + 4) + '" y="' + (sy(v) + 3).toFixed(1) + '" class="ax">' + kfmt(v) + '</text>'; });
  const soon = soonCard().replace(/^<section class="card" id="c-soon"><h2>この先数日で起きやすいこと<\/h2>/, '').replace(/<p class="sub">毎朝9時の確定データで書き直します。[^<]*<\/p><\/section>$/, '');
  return '<section class="card" id="c-next7"><h2>この先7日の見込み</h2>' + soon + '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="直近7日のローソク足と、この先7日の見込みの幅">' + g + '</svg>' +
    '<div class="xscroll"><table class="tbl sm n7"><thead><tr><th>日</th><th>半分のケース</th><th>10回に8回</th><th>今より上</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<p class="sub">今と似た状況だった過去の日の、その後1〜7日の値動きを、今の荒れ方に合わせて伸び縮みさせて出した幅です（日の区切りは日本時間の朝9時）。真ん中の線が平らなのは、向きの当たりが5割強しかなく、どちらとも言えないためです。見るべきは幅で、過去2年では「10回に8回」の幅に実際に入ったのが80%と、設計どおりでした。「今より上」は、その日の終わりに今朝の終値（' + kfmt(base) + '）より上だった割合。毎朝の幅が実際に当たっていたかは、チャートタブの「直近7日」で確かめられます。</p></section>';
}
function soonCard() { // この先数日で起きやすいこと（検証済みのことだけ確率つき、未検証は参考と明記）
  const d = S.d; if (!d || d.c.length < 30) return '';
  const n = d.c.length, i = n - 1, c = d.c, h = d.h, l = d.l, items = [];
  const f1 = (fcPath(i) || [])[0], f7 = fcAt(i, 's') || S.R.hz.s.fc;
  if (f7) items.push(['1週間の向き', (f7.up >= 0.56 ? '上がりやすい' : f7.up <= 0.44 ? '下がりやすい' : '五分五分') + '（似た状況で上がった割合 ' + pc(f7.up, 0, false) + '、半分のケースは ' + kfmt(c[i] * (1 + f7.q25)) + '〜' + kfmt(c[i] * (1 + f7.q75)) + '）', '検証済み（当たりは5割強）']);
  if (f1) items.push(['明日（朝9時まで）の幅', kfmt(c[i] * (1 + f1.q10)) + '〜' + kfmt(c[i] * (1 + f1.q90)) + '（似た状況の10回に8回はこの中）', '検証済み']);
  const l7 = Math.min(...Array.from(l).slice(i - 7, i)), h7 = Math.max(...Array.from(h).slice(i - 7, i));
  if (c[i] < l7) items.push(['1週間の安値を終値で割った後', '3〜7日のうちに戻しやすい（過去は戻した方が56〜59%）。下げが一気に続く形ではない', '検証済み']);
  else if (c[i] < l[i - 1]) items.push(['前日の安値を終値で割った後', '3〜7日のうちに戻しやすい（過去は55〜57%）', '検証済み']);
  if (c[i] > h7) items.push(['1週間の高値を終値で上抜けた後', 'その後3〜14日で上がったのは57〜58%（ふつうの日は53〜54%）。効き目は弱く、大事なのは20日の高値', '参考']);
  if (S.rt && S.rt.retest && !S.rt.broke) items.push(['前の安値の試し直し中', '朝9時の終値で ' + usd(S.rt.level) + '（分かれ目）を割ると、過去に同じ形だった6回は、その後さらに大きく下げてから底を付けた。割らずに止まれば二番底の形', '回数が少ない']);
  const u = S.up; if (u && ok(u.ratio)) items.push(['清算の偏り', u.ratio >= 0.6 ? '上側（ショート）に多い。上がり始めると、買い戻しで速く動きやすい' : u.ratio <= 0.4 ? '下側（ロング）に多い。下がり始めると、損切りで速く動きやすい' : '上下ほぼ同じ', '未検証（履歴なし）']);
  const now = Date.now(), ev = allEvents().filter(e => e.t > now && e.t < now + 5 * DAY && e.impact >= 2).concat(INDEX_EVENTS.filter(x => x.effT > now && x.effT < now + 10 * DAY).map(x => ({ t: x.effT, title: x.sym + 'の' + x.name + '（米国' + x.eff + '）' })));
  ev.slice(0, 4).forEach(e => items.push([md(e.t) + ' ' + e.title, '前後で値が飛びやすい日', '予定']));
  const ef = etfState(); if (ef && ef.rank <= 0.1) items.push(['ETFからの流出', '直近20営業日で大きな流出が続いている。過去は流出が大きい時期の7日後、上がった割合は約4割とやや弱め', '検証済み（差は小さい）']);
  return '<section class="card" id="c-soon"><h2>この先数日で起きやすいこと</h2><ul class="soon">' + items.map(x => '<li><b>' + esc(x[0]) + '</b><span>' + esc(x[1]) + '</span><small>' + esc(x[2]) + '</small></li>').join('') + '</ul><p class="sub">毎朝9時の確定データで書き直します。チャートタブの「直近7日」で、毎朝の見込みが実際どうだったかを確かめられます。</p></section>';
}
function weekCard() { // 直近7日に何が起きたか：値動き・建玉・ETF・線・ニュースから、1日ずつ理由を書く
  const d = S.d; if (!d || !d.c.length) return '';
  const n = d.c.length, hist = S.okx && S.okx.hist ? S.okx.hist.concat(ok(S.okx.oi) ? [[S.okx.t, S.okx.oi]] : []) : [];
  const oiAt = t => { let best = null, bd = Infinity; hist.forEach(x => { const dd = Math.abs(x[0] - t); if (dd < bd) { bd = dd; best = x; } }); return best && bd <= 3 * 36e5 ? best[1] : NaN; };
  const etf = {}; ((S.etff && S.etff.flows) || []).forEach(x => { etf[x[0]] = x[1]; });
  const allNews = ['MSTR', 'COIN', 'REG'].flatMap(k => newsFor(k).map(x => Object.assign({ k }, x)));
  const days = []; for (let i = Math.max(1, n - 7); i < n; i++) days.push({ t: d.t[i], o: d.o[i], h: d.h[i], l: d.l[i], c: d.c[i], ph: d.h[i - 1], pl: d.l[i - 1], h7: Math.max(...Array.from(d.h).slice(Math.max(0, i - 7), i)), l7: Math.min(...Array.from(d.l).slice(Math.max(0, i - 7), i)) });
  const lr = S.liveRow; if (lr && lr[0] > d.t[n - 1]) days.push({ t: lr[0], o: lr[1], h: Math.max(lr[2], S.price), l: Math.min(lr[3], S.price), c: S.price, ph: d.h[n - 1], pl: d.l[n - 1], h7: Math.max(...Array.from(d.h).slice(n - 7)), l7: Math.min(...Array.from(d.l).slice(n - 7)), live: true });
  const wd = ['日', '月', '火', '水', '木', '金', '土'];
  const dIdx = new Map(Array.from(d.t).map((t, k) => [t, k])); let hit = 0, tot = 0;
  const rows = days.reverse().map(x => {
    const k0 = dIdx.has(x.t) ? dIdx.get(x.t) - 1 : n - 1, f = k0 >= 0 ? (fcPath(k0) || [])[0] : null, base = k0 >= 0 ? d.c[k0] : NaN;
    let pred = '';
    if (f && ok(base)) { const lo = base * (1 + f.q10), hi = base * (1 + f.q90), inside = x.c >= lo && x.c <= hi; if (!x.live) { tot++; if (inside) hit++; }
      pred = '<p class="pred">その朝の見込み：' + kfmt(lo) + '〜' + kfmt(hi) + ' → ' + (x.live ? '途中' : inside ? '<b class="up">範囲内で終わった</b>' : '<b class="dn">' + (x.c < lo ? '下に外れた' : '上に外れた') + '</b>') + (x.l < lo && !x.live && inside ? '（日中は下に外れた）' : '') + '</p>'; }
    const ch = x.c / x.o - 1, o0 = oiAt(x.t), o1 = oiAt(Math.min(Date.now(), x.t + DAY)), oc = ok(o0) && ok(o1) ? o1 / o0 - 1 : NaN, key = dkey(x.t), ef = etf[key];
    const why = [];
    if (ok(oc) && Math.abs(ch) >= 0.01) why.push(ch < 0 ? (oc > 0.02 ? '下げながら建玉が増えた＝新しい売りが積み上がった' : oc < -0.02 ? '下げながら建玉が減った＝買いの損切り・清算が出た' : '建玉はあまり動かず、現物の売りが中心') : (oc > 0.02 ? '上げながら建玉が増えた＝新しい買いが入った' : oc < -0.02 ? '上げながら建玉が減った＝売りの買い戻し（踏み上げ気味）' : '建玉はあまり動かず、現物の買いが中心'));
    if (ok(ef) && Math.abs(ef) >= 300) why.push('ETFから' + (ef < 0 ? '大きな流出' : '大きな流入') + '（' + (ef < 0 ? '-' : '+') + '$' + Math.abs(Math.round(ef)) + 'M）');
    const lines = [];
    if (x.h > x.ph) lines.push(x.c > x.ph ? '前日の高値を終値で上抜け' : '前日の高値を一時上抜けたが押し戻された');
    if (x.l < x.pl) lines.push(x.c < x.pl ? '前日の安値を終値で割った' : '前日の安値を一時割ったが戻した');
    if (x.l < x.l7) lines.push(x.c < x.l7 ? '1週間の安値を終値で割った' : '1週間の安値を一時割ったが戻した');
    if (x.h > x.h7) lines.push(x.c > x.h7 ? '1週間の高値を終値で上抜け' : '1週間の高値を一時上抜けたが押し戻された');
    if (S.rt && (S.rt.retest || S.rt.broke)) { if (x.l < S.rt.level) lines.push(x.c < S.rt.level ? '分かれ目（' + kfmt(S.rt.level) + '）を割った' : '分かれ目（' + kfmt(S.rt.level) + '）を一時割ったが戻した'); }
    const nw = allNews.filter(nn => nn.t >= x.t && nn.t < x.t + DAY).sort((a, b) => (b.concern ? 1 : 0) - (a.concern ? 1 : 0)).slice(0, 2);
    if (ok(oc) && Math.abs(ch) < 0.01 && Math.abs(oc) >= 0.04) why.push('値動きは小さいが、建玉が大きく' + (oc < 0 ? '減った＝ポジションの整理（手じまい）が進んだ' : '増えた＝次の大きな動きに向けてポジションが積み上がった'));
    if (!why.length) why.push(Math.abs(ch) < 0.01 ? '小さな動き' : (ch < 0 ? '下げ' : '上げ') + '（建玉の記録なし）');
    return '<li><details><summary><div class="wk-h"><b>' + md(x.t) + '（' + wd[new Date(x.t).getUTCDay()] + '）' + (x.live ? ' 今日（途中）' : '') + '</b><b class="num ' + (ch >= 0 ? 'up' : 'dn') + '">' + pc(ch) + '</b></div><small class="num">' + kfmt(x.o) + '→' + kfmt(x.c) + '（安値 ' + kfmt(x.l) + '・高値 ' + kfmt(x.h) + '）' + (ok(oc) ? '　建玉 ' + pc(oc, 0) : '') + (ok(ef) ? '　ETF ' + (ef < 0 ? '-' : '+') + '$' + Math.abs(Math.round(ef)) + 'M' : '') + '</small><p class="wk-why">' + esc(why.join('。')) + '</p>' + pred + '</summary><div class="story">' + (lines.length ? '<p><b>線：</b>' + esc(lines.join('、')) + '</p>' : '') + (nw.length ? nw.map(nn => '<p><b>ニュース：</b><a href="' + esc(nn.link) + '" target="_blank" rel="noopener">' + esc(nn.ja || nn.title) + '</a></p>').join('') : '<p class="muted">この日の目立ったニュースは取り込めていません</p>') + '</div></details></li>';
  }).join('');
  return '<section class="card" id="c-week"><h2>直近7日：見込みは当たっていたか</h2>' + (tot ? '<p>毎朝の「明日の幅」の見込みに、終値が入ったのは <b>' + tot + '日中 ' + hit + '日</b>（見込みの設計では10回に8回）。</p>' : '') + '<ul class="wk">' + rows + '</ul><p class="sub">日の区切りは日本時間の朝9時。建玉はOKXの先物（4時間ごとの記録）で、取引所全体の清算の額ではありません。値動きと建玉の増減の組み合わせから、何が起きていたかを推し量っています。タップすると、その日に抜けた線とニュースが開きます。</p></section>';
}
function tilesCard() {
  if (!S.R) return '';
  const fs = fcAt(S.d.c.length - 1, 's') || S.R.hz.s.fc, fm = fcAt(S.d.c.length - 1, 'm') || S.R.hz.m.fc, c = S.cyc, bg = S.bg, p = S.plan || {};
  const arrow = f => !f ? ['—', 'v-na'] : f.up >= 0.56 ? ['↗', 'v-buy'] : f.up <= 0.44 ? ['↘', 'v-avoid'] : ['→', 'v-wait'];
  const [a7, c7] = arrow(fs), [a30, c30] = arrow(fm);
  const g = bg ? Math.round(bg.g * 100) : null, ring = v => '<svg viewBox="0 0 36 36" class="ring"><circle cx="18" cy="18" r="15" class="rg-bg"/><circle cx="18" cy="18" r="15" class="rg-fg" stroke-dasharray="' + (v * 0.942).toFixed(1) + ' 94.2" transform="rotate(-90 18 18)"/></svg>';
  const span = c ? Math.max(1460, Math.round((c.nextHalving - c.cur.h) / DAY)) : 1460, cyc = c ? Math.min(1, c.day / span) : 0, t = planTicker(p), und = ETF[t] ? ETF[t].und : t, cn = concernsFor(und).length;
  const tile = (go, head, body, foot) => '<button class="tile" data-go="' + go + '"><span class="t-h">' + head + '</span><span class="t-b">' + body + '</span><span class="t-f">' + foot + '</span></button>';
  return '<section class="tiles">' +
    tile('dir', '方向', '<b class="' + c7 + ' big">' + a7 + '</b><b class="' + c30 + ' big">' + a30 + '</b>', '1週間 ' + (fs ? Math.round(fs.up * 100) + '%' : '—') + '・1か月 ' + (fm ? Math.round(fm.up * 100) + '%' : '—')) +
    tile('bottom', '底らしさ', (g != null ? ring(g) + '<b class="ringv num">' + g + '%</b>' : '—'), g == null ? '' : g >= 50 ? '底値圏の水準' : 'まだ高い') +
    tile('long', '4年サイクルの今', '<span class="cseg">' + [[400, 'up'], [200, 'top'], [150, 'down'], [250, 'bottom'], [span - 1000, 'recover']].map(x => '<i class="cs-' + x[1] + '" style="flex:' + x[0] + '"></i>').join('') + '<b style="left:' + (cyc * 100).toFixed(1) + '%"></b></span><span class="clab">' + [[400, '上昇'], [200, '天井'], [150, '下落'], [250, '底'], [span - 1000, '回復']].map(x => '<span style="flex:' + x[0] + '">' + x[1] + '</span>').join('') + '</span>', c ? c.name + '・半減期から' + c.day + '日目' : '—') +
    tile('concern', '懸念', '<b class="big ' + (cn ? 'v-avoid' : 'v-buy') + '">' + cn + '</b>', und + '系と相場全体') + '</section>' + miniGrid();
}
function nasdaqWeekly() { // ナスダックの週足（各週の最後の終値）から、RSI(14)とCCI(14、終値で計算)
  const r = S.nas; if (!r || r.length < 200) return null;
  const wk = new Map(); r.forEach(([d, c]) => { const t = Date.parse(d + 'T00:00:00Z'), dd = new Date(t), mon = t - ((dd.getUTCDay() + 6) % 7) * DAY; wk.set(mon, [d, c]); });
  const W = [...wk.keys()].sort((a, b) => a - b).map(k => wk.get(k)), C = W.map(x => x[1]), n = C.length;
  let g = 0, l = 0; for (let i = 1; i <= 14; i++) { const ch = C[i] - C[i - 1]; g += Math.max(ch, 0); l += Math.max(-ch, 0); } g /= 14; l /= 14;
  for (let i = 15; i < n; i++) { const ch = C[i] - C[i - 1]; g = (g * 13 + Math.max(ch, 0)) / 14; l = (l * 13 + Math.max(-ch, 0)) / 14; }
  const rsi = l > 0 ? 100 - 100 / (1 + g / l) : 100, w = C.slice(-14), m = w.reduce((a, b) => a + b, 0) / 14, md = w.reduce((a, b) => a + Math.abs(b - m), 0) / 14, cci = md > 0 ? (C[n - 1] - m) / (0.015 * md) : 0;
  return { d: W[n - 1][0], rsi, cci };
}
function qBtn() { return '<button class="qbtn" data-q="1" aria-label="説明を開く">?</button>'; }
function fxJPY() { if (S.fxLive && Date.now() - S.fxLive.t < 60 * 60e3) return S.fxLive.px; const q = S.q && S.q['JPY=X']; return q && ok(q.px) && q.px > 50 ? q.px : NaN; }
function yen(usdV) { const r = fxJPY(); if (!ok(r) || !ok(usdV)) return ''; const v = usdV * r, a = Math.abs(v); return (v < 0 ? '-' : '') + (a >= 1e8 ? (a / 1e8).toFixed(2) + '億円' : a >= 1e4 ? Math.round(a / 1e4).toLocaleString('ja-JP') + '万円' : Math.round(a).toLocaleString('ja-JP') + '円'); }
function bentoBanner() { // タイル型のまとめ（2026-11-29）：今の状態・中期のメーター・逃げる線までの棒・持ち物。下に反転のチェックの進み具合
  const t0 = S._turn; if (!S.d) return '';
  const ph0 = S.cyc ? S.cyc.phase : null, simple = !t0 || ph0 === 'up' || ph0 === 'top' || ph0 === 'down', t = t0 || { stage: 0, names: ['', '', '', ''], name: '', m: NaN, g: NaN, negN: 0, low: NaN, maxSince: NaN };
  const c = S.d.c[S.d.c.length - 1], stop = null, dist = NaN, pm = p4On() ? p4MM() : NaN;
  let tot = 0, ok2 = true; (LS.get('pos', []) || []).forEach(p => { const px = priceNow(p.sym); if (ok(px)) tot += px * p.qty; else ok2 = false; }); tot += budget().cash || 0;
  const cl = Array.from(S.d.c).slice(-30), mn = Math.min(...cl), mx = Math.max(...cl), sp = cl.map((v, i) => (i / 29 * 140).toFixed(1) + ',' + (30 - (v - mn) / (mx - mn || 1) * 28).toFixed(1)).join(' ');
  // 1. 今の状態：4段階の点
  const dots = t.names.map((nm, k) => '<i class="bd' + (k < t.stage ? ' done' : k === t.stage ? ' now' : '') + '"></i>').join('');
  const tile1 = '<div class="tile"><span class="tag tg1">01</span><span class="tl">今の状態</span><b class="tv s' + t.stage + '">' + esc(t.name) + '</b><div class="bdots">' + dots + '</div><small class="ts">' + (t.stage + 1) + '／4 段階</small></div>';
  // 2. 反転の材料（4つ）：中期だけで決めない
  const d = S.d, n = d.c.length, wk = (() => { const H = (S.bg && S.bg.hist) || []; return NaN; })();
  const priceOk = t.negN === 0;
  const F = (S.etff && S.etff.flows) || [], f5 = F.slice(-5).reduce((a, x) => a + x[1], 0), efOk = !!etfState();
  let cbUp = false; if (S.cb && S.cb.days) { const ps = []; for (let k = n - 4; k < n; k++) { const kk = dkey(d.t[k]); if (ok(S.cb.days[kk])) ps.push(S.cb.days[kk] / d.c[k] - 1); } cbUp = ps.length >= 2 && ps[ps.length - 1] > ps[0]; }
  const money = efOk && f5 > 0 ? 2 : 0;   /* 2026-12-02 検証：Coinbaseの価格差の改善は7日後むしろ逆（39%）なので材料にしない。ETFも1日の流入は弱く、5日の合計で見る */
  let hx = 0; for (let k = n - 21; k < n - 1; k++) hx = Math.max(hx, d.h[k]); const up20 = d.c[n - 1] > hx;
  /* 2026-12-26：底らしさは外した（暴落の前から高いままで、向きの材料にならない）。代わりに検証で一番効いている20日の高値を入れた。中期の緑は「確認」の75以上だけ */
  const M4 = [['中期', t.m >= 75 ? 2 : t.m >= 20 ? 1 : 0, Math.round(t.m) + (t.m >= 75 ? '・確認' : '／75')], ['20日の高値', up20 ? 2 : p4H20() / d.c[n - 1] - 1 <= 0.03 ? 1 : 0, up20 ? '上抜けた' : 'あと ' + pc(p4H20() / d.c[n - 1] - 1)], ['値段', priceOk ? 2 : t.negN === 1 ? 1 : 0, (priceOk ? '底から ' + pc(d.c[n - 1] / t.low - 1, 0) : '崩れる合図 ' + t.negN + '／3')], ['お金の流れ', money, efOk ? (f5 > 0 ? 'ETF 5日で流入' : 'ETF 5日で流出') : F.length ? 'ETFは' + F[F.length - 1][0].slice(5).replace('-', '/') + 'で更新が停止' : '—']];
  const nOk = M4.filter(x => x[1] === 2).length;
  const tile2 = '<div class="tile"><span class="tag tg2">02</span><span class="tl">反転の材料</span><b class="tv num">' + nOk + '<small class="of">／4</small></b><ul class="m4">' + M4.map(x => '<li class="m' + x[1] + '"><i></i><span>' + x[0] + '</span><em>' + esc(x[2]) + '</em></li>').join('') + '</ul></div>';
  // 3. 逃げる線まで：-5%〜+10%の棒
  let tile3 = '';
  if (stop) { const lo = -0.05, hi = 0.10, x = Math.max(0, Math.min(1, (dist - lo) / (hi - lo))) * 100, z = (0 - lo) / (hi - lo) * 100;
    tile3 = '<div class="tile"><span class="tag tg3">03</span><span class="tl">逃げる線まで</span><b class="tv num ' + (dist < 0 ? 'neg' : dist < 0.02 ? 'warn' : 'pos') + '">' + pc(dist) + '</b><div class="sbar"><i class="sz" style="left:' + z.toFixed(1) + '%"></i><i class="sm" style="left:' + x.toFixed(1) + '%"></i></div><small class="ts">線 ' + usd(stop) + '・終値 ' + usd(c) + '</small></div>'; }
  if (ok(pm)) { const x = Math.max(0, Math.min(100, pm));
    tile3 = '<div class="tile"><span class="tag tg3">03</span><span class="tl">中期（20未満で1倍へ）</span><b class="tv num ' + (pm < 20 ? 'neg' : pm < 30 ? 'warn' : 'pos') + '">' + Math.round(pm) + '</b><div class="sbar"><i class="sz" style="left:20%"></i><i class="sz" style="left:75%"></i><i class="sm" style="left:' + x.toFixed(1) + '%"></i></div><small class="ts">20未満で1倍へ・75以上で2倍へ</small></div>'; }
  if (!tile3) { const gp = Math.round(t.g); tile3 = '<div class="tile"><span class="tag tg3">03</span><span class="tl">底らしさ</span><b class="tv num">' + gp + '%</b><div class="gbar"><i style="width:' + gp + '%"></i></div><small class="ts">70%以上で底の水準</small></div>'; }
  // 4. 持ち物とBTC 30日
  // 4. 持ち物：合計・損益・今日の増減・中身の割合（線ではなく、数字と割合の帯で）
  const items = []; (LS.get('pos', []) || []).forEach(p => { const px = priceNow(p.sym), q = S.q && S.q[p.sym]; if (ok(px) && p.qty > 0) items.push({ sym: p.sym, px, qty: p.qty, live: !!tdLiveOf(p.sym), v: px * p.qty, cost: p.cost * p.qty, d: q && ok(q.reg) && q.reg > 0 ? (px - q.reg) * p.qty : NaN }); });
  if (asstQ() > 0 && S.q && S.q.ASST && ok(S.q.ASST.px)) { const q0 = S.q.ASST, tl = tdLiveOf('ASST'), q = tl ? Object.assign({}, q0, { px: tl.px }) : q0; items.push({ sym: 'ASST', px: q.px, qty: asstQ(), live: !!tl, v: q.px * asstQ(), cost: P4.asst.c * asstQ(), d: ok(q.reg) ? (q.px - q.reg) * asstQ() : NaN }); }
  const cashV = budget().cash || 0, V = items.reduce((a, x) => a + x.v, 0) + cashV, Cst = items.reduce((a, x) => a + x.cost, 0), pl = V - cashV - Cst, dd = items.every(x => ok(x.d)) ? items.reduce((a, x) => a + x.d, 0) : NaN;
  const COL = { MSTU: '#0f766e', CONL: '#b45309', ASST: '#6d28d9', MSTR: '#14b8a6', COIN: '#f59e0b', MSTZ: '#64748b' };
  const seg = items.sort((a, b) => b.v - a.v).map(x => '<i style="width:' + (x.v / V * 100).toFixed(1) + '%;background:' + (COL[x.sym] || '#64748b') + '"></i>').join('');
  const p2 = v => v < 10 ? v.toFixed(3) : v.toFixed(2);
  const leg = items.map(x => '<div class="lgr"><span class="lg"><i style="background:' + (COL[x.sym] || '#64748b') + '"></i>' + x.sym + ' <b class="num">' + usd(x.v) + '</b> <small>' + (yen(x.v) ? yen(x.v) + '・' : '') + Math.round(x.v / V * 100) + '%・' + pc(x.v / x.cost - 1, 0) + '</small></span><span class="lgp num">' + x.qty.toLocaleString('en-US') + '株 × <b>$' + p2(x.px) + '</b>（買値 $' + p2(x.cost / x.qty) + '）<em class="' + (x.live ? 'lv1' : 'lv0') + '">' + (x.live ? '実際の値段' : '目安（換算）') + '</em></span></div>').join('');
  const tile4 = items.length ? '<div class="tile wide"><span class="tag tg4">04</span><span class="tl">持ち物</span><div class="pv"><b class="tv num">' + usd(V) + '</b><span class="yen">' + yen(V) + '</span></div><div class="pv"><span class="pl num ' + (pl >= 0 ? 'pos' : 'neg') + '">' + (pl >= 0 ? '+' : '-') + usd(Math.abs(pl)) + (yen(pl) ? '・' + yen(pl) : '') + '（' + pc(pl / Cst) + '）</span></div>' +
    (ok(dd) ? '<small class="pday">米国の前の引けから ' + (dd >= 0 ? '+' : '-') + usd(Math.abs(dd)) + (yen(dd) ? '（' + yen(dd) + '）' : '') + '</small>' : '') + '<div class="mix">' + seg + '</div><div class="lgs">' + leg + '</div><small class="ts">損益は買値から。値段は今の目安（MSTR・COINは24時間取引のトークン化株式、2倍は米国の最新の値段から換算）' + (ok(fxJPY()) ? '。1ドル' + fxJPY().toFixed(1) + '円' : '') + '。正確な値段はmoomooで</small></div>' : '';
  // 底の出口の3段階：下げ止まり（値段）→ 上抜け（値段）→ 確認（中期75）
  let h7 = 0, h20 = 0; for (let k = n - 8; k < n - 1; k++) h7 = Math.max(h7, d.h[k]); for (let k = n - 21; k < n - 1; k++) h20 = Math.max(h20, d.h[k]); const nx20 = p4H20();   /* h20は今朝の判定用、nx20は次の朝9時の判定で使う線 */
  /* 2026-12-02 検証（2014年以降の日足）：20日の高値の終値上抜けだけが3・7・14日後のどれでも有意（62〜63%、ふつう53〜54%）。1週間の高値は57〜58%で有意でないので参考に下げた */
  const st3 = [['上抜け', c > h20, c > h20 ? '20日の高値 ' + usd(h20) : '20日の高値 ' + usd(nx20)], ['確認', t.m >= 75, '中期75']];
  const ck = st3.map(x => '<span class="ck' + (x[1] ? ' on' : '') + '"><i></i>' + x[0] + '</span>').join('<b class="ckl"></b>');
  const pipe = '<div class="tile wide"><span class="tag tg5">05</span><span class="tl">底の出口</span><div class="ckrow">' + ck + '</div><small class="ts">' + (!st3.find(x => !x[1]) ? '2つともそろいました。' : !st3[0][1] ? '次の線：' + st3[0][2] + '（朝9時の終値で、今から ' + pc(nx20 / c - 1) + '）。' : '上抜けは済み。次は確認（中期75以上）。') + '上抜けた最初の日から3〜14日後に上がっていた割合は58〜60%（ふつうの日は53〜54%。2020年以降は差が小さい）。崩れる合図 ' + t.negN + '／3</small></div>';
  const dn0 = dataNote(), stale = dn0 ? '<p class="sub" style="margin:0 0 6px;color:var(--avoid)">' + esc(dn0.t) + '</p>' : '';
  if (simple) { const cy = S.cyc, f = tt => { const x = new Date(tt); return x.getFullYear() + '年' + (x.getMonth() + 1) + '月'; };
    const head = !cy ? ['', '', ''] : ph0 === 'top' ? [cy.name + '（売る時期）', 'neg', '半減期から' + cy.day + '日目。' + (S.below200 ? 'BTCが200日線を2週間下回っています。残りも売る合図です' : '分けて売っていく時期です。BTCが200日線を2週間下回ったら、残りも売ります')]
      : ph0 === 'down' ? [cy.name + '（買わない時期）', 'neg', '半減期から' + cy.day + '日目。2倍の株は持ち越さない時期です']
      : ph0 === 'up' ? [cy.name + '（持つ時期）', 'pos', '半減期から' + cy.day + '日目。売り始めの目安は ' + f(exitBase(cy) + 400 * DAY) + '〜（400日目）。それまでは、中期の判定（20未満で1倍、75以上で2倍）だけで動きます']
      : [cy.name, '', '半減期から' + cy.day + '日目'];
    return stale + '<section class="bento"><div class="tile wide"><span class="tag tg1">01</span><span class="tl">今の状態</span><b class="tv ' + head[1] + '">' + esc(head[0]) + '</b><small class="ts">' + esc(head[2]) + '</small></div>' + (ok(pm) ? tile3.replace('class="tile"', 'class="tile wide"') : '') + tile4 + '</section>'; }
  return stale + '<section class="bento">' + tile1 + tile2 + (tile3 ? tile3.replace('class="tile"', 'class="tile wide"') : '') + tile4 + pipe + '</section>';
}
function stateBanner() { // 判定タブの一番上：今の状態をひと目で（4段階・反転の否定の危険度・逃げる線までの距離）
  const t = S._turn; if (!t || !S.d) return '';
  const c = S.d.c[S.d.c.length - 1], stop = null, dist = NaN, pm = p4On() ? p4MM() : NaN;
  const rc = ['r0', 'r1', 'r2', 'r3'][t.negN];
  let tot = 0, ok2 = true; (LS.get('pos', []) || []).forEach(p => { const px = priceNow(p.sym); if (ok(px)) tot += px * p.qty; else ok2 = false; }); const cash = budget().cash || 0; tot += cash;
  const cl = Array.from(S.d.c).slice(-30), mn = Math.min(...cl), mx = Math.max(...cl), sp = cl.map((v, i) => (i / 29 * 120).toFixed(1) + ',' + (28 - (v - mn) / (mx - mn || 1) * 26).toFixed(1)).join(' ');
  const spark = '<svg viewBox="0 0 120 30" class="bn-spark" aria-label="BTCの30日"><polyline fill="none" points="' + sp + '"/></svg>';
  return '<section class="banner"><div class="bn-top"><div class="bn-main"><span class="bn-lab">今の状態</span><b class="bn-state s' + t.stage + '">' + esc(t.name) + '</b></div><div class="bn-btc"><span class="bn-lab">BTC 30日</span>' + spark + '</div></div>' +
    (tot > 1 && ok2 ? '<p class="bn-tot">持ち物の合計 <b>' + usd(tot) + '</b></p>' : '') + '<div class="bn-row">' +
    '<span class="bn-chip"><i>中期</i><b>' + Math.round(t.m) + '</b><small>75で上がり始め</small></span>' +
    '<span class="bn-chip ' + rc + '"><i>反転は崩れた？</i><b>' + t.risk + '</b><small>崩れる合図 ' + t.negN + '／3 点いた</small></span>' +
    (ok(pm) ? '<span class="bn-chip ' + (pm < 20 ? 'r3' : pm < 25 ? 'r2' : pm < 35 ? 'r1' : 'r0') + '"><i>逃げる合図</i><b>中期 ' + Math.round(pm) + '</b><small>20未満で1倍へ</small></span>' : '') +
    '</div></section>';
}
function turnCard() { // 底から反転までの位置：底らしさ（底の水準にどこまで近いか）と中期の判定（上向きに変わったか）の、毎日の変化
  S._turn = null;
  if (S.cyc && (S.cyc.phase === 'up' || S.cyc.phase === 'top' || S.cyc.phase === 'down')) return '';   // 底から反転までの位置は、底値圏・回復期だけのカード
  const bg = S.bg; if (!bg || !bg.hist || bg.hist.length < 20 || !S.R) return '';
  const pct = S.R.hz.m.sc.pct, mIdx = new Map(Array.from(S.d.t).map((t, i) => [dkey(t), i]));
  const H = bg.hist.slice(-60).map(([t, g, c]) => { const i = mIdx.get(dkey(t)); return { t, g: g * 100, m: i != null && ok(pct[i]) ? pct[i] : NaN, c }; }).filter(x => ok(x.m));
  if (H.length < 10) return '';
  const cur = H[H.length - 1], wkAgo = H[Math.max(0, H.length - 8)], CL = cycLow(), ph = S.cyc ? S.cyc.phase : null;
  const brk = (() => { const c = S.d.c, k = c.length; let b = Infinity; for (let j = k - 7; j < k; j++) b = Math.min(b, c[j]); return b < CL.old; })();   // この7日で、終値がそれまでの底を割ったか
  let confI = -1; for (let j = CL.li; j < pct.length; j++) if (pct[j] >= 75) { confI = j; break; }   // 底の候補の後、中期が75に届いた最初の日（上向きの確認）
  /* 2026-12-26：確認（中期75）が済んだ後は、中期が75を切っても「下げの途中」「底の近く」に戻さない（回復期のふつうの日が「下げの途中」になっていた）。戻すのは、底を割ったとき・中期が20未満まで崩れたとき */
  const conf = confI >= 0 && !brk, stage = brk && cur.m < 75 ? 0 : cur.m >= 75 ? 3 : conf && cur.m >= 20 ? 3 : conf ? 0 : cur.m >= 20 && cur.m - wkAgo.m >= 10 && cur.g >= 60 ? 2 : cur.g >= 70 ? 1 : 0;
  const ST = [['下げの途中', brk ? '終値でそれまでの底を割ったばかり。新しい安値が止まるのを待つ' : conf ? '上向きの確認の後、中期の判定が20未満まで崩れた（今 ' + Math.round(cur.m) + '）' : ph === 'down' || ph === 'bottom' ? '底の水準にはまだ遠い' : '底の水準からは離れている。上向きの確認（中期75）はまだ'], ['底の近く', '底らしさが70%以上。値段は底の水準に近い'], ['反転の始まり', '中期の判定が20を超えて、1週間で10以上上がった。上向きに変わりかけている'], cur.m >= 75 ? ['上がり始め', '中期の判定が75以上。上向きを確認'] : ['上がり始め（確認済み）', '上向きの確認は ' + (confI >= 0 ? md(S.d.t[confI] + DAY) : '') + ' に済み。今の中期は ' + Math.round(cur.m) + '（20未満まで崩れたら、2倍を1倍に替える）']];
  const steps = ST.map((x, k) => '<div class="ts' + (k < stage ? ' done' : k === stage ? ' now' : '') + '"><b>' + (k + 1) + '. ' + x[0] + '</b></div>').join('');
  // 図：底らしさ（茶）と中期の判定（緑）、0〜100
  const Wd = 340, Hh = 150, pl = 26, pr = 8, pt = 8, pb = 16, N = H.length, sx = i => pl + i / (N - 1) * (Wd - pl - pr), sy = v => pt + (100 - v) / 100 * (Hh - pt - pb);
  let g = '<rect x="' + pl + '" y="' + sy(100) + '" width="' + (Wd - pl - pr) + '" height="' + (sy(70) - sy(100)) + '" class="tz-bot"/><rect x="' + pl + '" y="' + sy(100) + '" width="' + (Wd - pl - pr) + '" height="' + (sy(75) - sy(100)) + '" class="tz-up"/>';
  [0, 25, 50, 75, 100].forEach(v => { g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + sy(v) + '" y2="' + sy(v) + '" class="grid"/><text x="2" y="' + (sy(v) + 3) + '" class="ax">' + v + '</text>'; });
  const line = (k, cls) => '<polyline fill="none" class="' + cls + '" points="' + H.map((x, i) => sx(i).toFixed(1) + ',' + sy(x[k]).toFixed(1)).join(' ') + '"/>';
  g += line('g', 'tl-g') + line('m', 'tl-m') + '<circle cx="' + sx(N - 1) + '" cy="' + sy(cur.g) + '" r="3" class="tl-gd"/><circle cx="' + sx(N - 1) + '" cy="' + sy(cur.m) + '" r="3" class="tl-md"/>';
  g += '<text x="' + pl + '" y="' + (Hh - 3) + '" class="ax">' + md(H[0].t) + '</text><text x="' + (Wd - pr) + '" y="' + (Hh - 3) + '" class="ax" text-anchor="end">' + md(cur.t) + '</text>';
  const tbl = H.slice(-7).reverse().map(x => '<tr><th>' + md(x.t) + '</th><td class="num">' + kfmt(x.c) + '</td><td class="num">' + Math.round(x.g) + '%</td><td class="num">' + Math.round(x.m) + '</td></tr>').join('');
  // 反転のチェック：直近30日の安値（日中）の日を「底の候補」として、過去の底の後の中期の判定の動き（20超えは1〜7日、50超えは5〜10日〔2018年だけ108日〕）と比べる
  const d = S.d, n = d.c.length, li = CL.li, oldLow = CL.old;
  let c14 = Infinity; for (let k = n - 15; k < n - 1; k++) c14 = Math.min(c14, d.c[k]);                                   // きのうまで14日の、終値の一番安い所
  let c7 = Infinity; for (let k = n - 7; k < n; k++) c7 = Math.min(c7, d.c[k]);
  let maxSince = -Infinity; for (let j = li; j < pct.length; j++) if (pct[j] > maxSince) maxSince = pct[j];   // 60日の窓で切らず、底の候補から今日までの最高
  const bT = d.t[li], days = Math.floor((Date.now() - bT) / DAY), mNow = cur.m;
  const chk = [['中期が20を超える', 20, 7], ['中期が50を超える', 50, 14], ['中期が75に届く（上がり始め）', 75, 60]].map(([nm, v, dl]) => { const done = maxSince >= v, late = !done && days > dl; return '<li class="' + (done ? 'ok' : late ? 'ng' : 'ref') + '"><b>' + nm + '</b><span class="num">' + (done ? '済み' : late ? '遅れている' : 'まだ') + '</span><small>目安：底の候補から' + dl + '日以内（' + md(bT + dl * DAY) + 'ごろまで）。過去3回の底と今年6月（後で割れた）では' + (v === 20 ? 'どれも1〜7日' : v === 50 ? '4回中3回が5〜10日（2018年だけ108日）' : '12〜108日') + '</small></li>'; }).join('');
  const verdict = maxSince >= 50 ? '底の後の形に沿っています' : days > 7 && maxSince < 20 ? '底の後の形より遅れています。底はまだ先かもしれません' : mNow < 10 && days > 3 ? '中期が一桁に戻っています。底はまだ先かもしれません' : 'まだ見極め中です';
  // 反転が否定される合図（重さの順）
  const lastClose = d.c[n - 1], neg = [
    ['終値が直近14日の終値の安値（' + usd(c14) + '）を割る', lastClose < c14, '弱い合図。過去は、その後30日以内に底を割ったのが17%（点いていない日は8%）'],
    ['中期の判定が一桁に戻る（10未満）', days > 3 && mNow < 10, '中ぐらいの合図。上向きの動きが消えて、底がまだ先だった可能性'],
    ['終値が底（' + usd(oldLow) + '）を割る、または分かれ目を割る', c7 < oldLow || !!(S.rt && S.rt.broke), '強い合図。底の候補が崩れて、新しい安値。反転はいったん否定（割ってから7日間は点いたまま）']];
  const negBox = '<h3>反転が否定される合図</h3><ul class="wh">' + neg.map(x => '<li class="' + (x[1] ? 'ng' : 'ref') + '"><b>' + esc(x[0]) + '</b><span class="num">' + (x[1] ? '点いた' : 'まだ') + '</span><small>' + esc(x[2]) + '</small></li>').join('') + '</ul>';
  const checkBox = '<h3>反転のチェック（底の候補：' + md(bT) + 'の安値 ' + usd(d.l[li]) + '、今日で' + days + '日目）</h3><ul class="wh">' + chk + '</ul><p><b>' + verdict + '</b>。今の中期は ' + Math.round(mNow) + '、底の候補からの最高は ' + Math.round(maxSince) + '。</p>' + negBox;
  const negN = neg.filter(x => x[1]).length;
  S._turn = { stage, names: ST.map(x => x[0]), maxSince, days, name: ST[stage][0], low: d.l[li], lowT: bT, m: cur.m, g: cur.g, negN, close: lastClose, risk: ['崩れていない', '少し怪しい', 'かなり怪しい', '反転は否定'][negN] };
  return '<section class="card qcard" id="c-turn"><h2>底から反転までの位置' + qBtn() + '</h2><div class="tsteps">' + steps + '</div>' + checkBox + '<p><b>今は「' + ST[stage][0] + '」</b>：' + ST[stage][1] + '。底らしさ ' + Math.round(cur.g) + '%（1週間前 ' + Math.round(wkAgo.g) + '%）、中期の判定 ' + Math.round(cur.m) + '（1週間前 ' + Math.round(wkAgo.m) + '）。</p>' +
    '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart turn-svg" data-pl="' + pl + '" data-pr="' + pr + '" data-w="' + Wd + '" data-pts="' + esc(JSON.stringify(H.map(x => [md(x.t), Math.round(x.c), Math.round(x.g), Math.round(x.m)]))) + '" role="img" aria-label="底らしさと中期の判定の毎日の変化">' + g + '<line class="tcur" x1="-10" x2="-10" y1="' + pt + '" y2="' + (Hh - pb) + '"/></svg><p class="tread">図を指で押すと、その日の値が出ます</p><p class="keys"><span><i class="k-tg"></i>底らしさ（値段が下がるほど上がる）</span><span><i class="k-tm"></i>中期の判定（75で上がり始め）</span></p>' +
    '<div class="xscroll"><table class="tbl sm"><thead><tr><th>日</th><th>BTC</th><th>底らしさ</th><th>中期</th></tr></thead><tbody>' + tbl + '</tbody></table></div>' +
    '<p class="sub">流れの見方：底らしさが上がる（底に近づく）→ 横ばいのまま中期の判定が上がり始める（反転の始まり）→ 中期が75に届く（上がり始め）。底らしさは値段が下がると上がり、戻ると下がるので、「底を付けた」の合図は中期の判定の方で見ます。</p></section>';
}
function flowNowCard() { // 相場の中身：直近の上げ下げは何だったか（建玉）、本物の買いは来ているか（ETF・Coinbase）、清算はどこに残っていそうか（推定）
  const hist = S.okx && S.okx.hist ? S.okx.hist.map(x => [x[0] > 1e11 ? x[0] : x[0] * 1000, x[1]]).concat(ok(S.okx.oi) ? [[S.okx.t, S.okx.oi]] : []) : [];
  if (hist.length < 10 || !S.d) return '';
  const H = (S.btcH || []).map(x => [x[0] * 1000, x[2], x[3], x[4]]), d = S.d, now = Date.now();
  const dayIdx = t => { const k = dkey(t); for (let i = d.t.length - 1; i >= 0; i--) if (dkey(d.t[i]) === k) return i; return -1; };
  const pxAt = t => { let best = null, bd = Infinity; H.forEach(x => { const dd = Math.abs(x[0] + 36e5 - t); if (dd < bd) { bd = dd; best = x; } }); if (best && bd < 3 * 36e5) return best[3]; const i = dayIdx(t); return i >= 0 ? d.c[i] : S.price; };
  const extAfter = t => { let hi = S.price, lo = S.price; H.forEach(x => { if (x[0] >= t) { hi = Math.max(hi, x[1]); lo = Math.min(lo, x[2]); } }); for (let i = 0; i < d.t.length; i++) if (d.t[i] + DAY > t && d.t[i] < (H.length ? H[0][0] : now)) { hi = Math.max(hi, d.h[i]); lo = Math.min(lo, d.l[i]); } return [hi, lo]; };
  // 1. 直近24時間：値段と建玉
  const last = hist[hist.length - 1], prev = hist.reduce((b, x) => Math.abs(x[0] - (last[0] - DAY)) < Math.abs(b[0] - (last[0] - DAY)) ? x : b, hist[0]);
  const oiOld = Math.abs(prev[0] - (last[0] - DAY)) > 4 * 36e5 || now - last[0] > 6 * 36e5;   // 24時間前の記録が無い・最後の記録が古い
  const oc = last[1] / prev[1] - 1, p0 = pxAt(prev[0]), pc24 = S.price / p0 - 1;
  let spike = null;
  const hr = H.filter(x => x[0] > now - 1.5 * DAY); for (let k = 1; k < hr.length; k++) { const r = hr[k][3] / hr[k - 1][3] - 1; if (r >= 0.03 && (!spike || r > spike.r)) spike = { r, t: hr[k][0] }; }
  const kind = pc24 >= 0.01 ? (oc <= -0.02 ? ['売りの買い戻しで上がった', '値段が上がりながら建玉が減った。売っていた人の買い戻し・清算が中心で、新しい買いが続いているわけではない。燃料が尽きると戻りやすい'] : oc >= 0.02 ? ['新しい買いで上がった', '値段も建玉も増えた。新しく買う人が入ってきている'] : ['現物の買いで上がった', '建玉はあまり動かず、先物の賭けではなく現物の買いが中心']) : pc24 <= -0.01 ? (oc <= -0.02 ? ['買いの手じまい・清算で下がった', '値段が下がりながら建玉が減った。借金で買っていた人の損切り・清算'] : oc >= 0.02 ? ['新しい売りで下がった', '値段が下がりながら建玉が増えた。新しく売る人が入ってきている'] : ['現物の売りで下がった', '建玉はあまり動かず、現物の売りが中心']) : ['大きな動きなし', '値段は横ばい'];
  const rows = [];
  if (oiOld) rows.push(['直近24時間', '—', '建玉の記録が古いため出せません', '最後の記録は ' + md(last[0]) + ' ' + hm(last[0])]); else rows.push(['直近24時間', pc(pc24) + '（建玉 ' + pc(oc, 0) + '）', kind[0], kind[1] + (spike ? '。' + md(spike.t) + ' ' + String(new Date(spike.t).getHours()).padStart(2, '0') + '時台に1時間で' + pc(spike.r) + 'の急な上げがあった' : '')]);
  // 2. 本物の買いは来ているか
  const F = (S.etff && S.etff.flows) || [], f5 = F.slice(-5).reduce((a, x) => a + x[1], 0), fl = F.length ? F[F.length - 1] : null;
  if (F.length) rows.push(['米国のETF', '直近5日 ' + (f5 < 0 ? '-' : '+') + '$' + Math.abs(Math.round(f5)) + 'M', f5 < 0 ? 'まだ売り' : '流入', '最新（' + fl[0].slice(5).replace('-', '/') + '）' + (fl[1] < 0 ? '-' : '+') + '$' + Math.abs(Math.round(fl[1])) + 'M。過去の底では、値段が安値から+6〜12%戻った後に流入に戻っていた']);
  if (S.cb && S.cb.days) { const ps = []; for (let i = d.c.length - 4; i < d.c.length; i++) { const k = dkey(d.t[i]); if (ok(S.cb.days[k])) ps.push(S.cb.days[k] / d.c[i] - 1); }
    if (ps.length >= 2) rows.push(['Coinbaseの価格差（米国の現物の買い）', ps.map(x => pc(x, 2)).join(' → '), ps[ps.length - 1] > 0 ? '買いが強い' : ps[ps.length - 1] > ps[0] ? 'まだ売り。ただ改善' : 'まだ売り', 'プラスになれば、米国の現物の買いが戻った合図']); }
  // 3. 清算の推定：建玉が増えた時の値段に、10倍・20倍の買い（上げの時）か売り（下げの時）が入ったとして、まだ届いていない清算の位置
  const cl = {}; let tot = 0;
  for (let k = 1; k < hist.length; k++) { if (hist[k][0] < now - 7 * DAY) continue; const dOI = hist[k][1] - hist[k - 1][1]; if (dOI <= 0) continue;
    const p1 = pxAt(hist[k][0]), pp = pxAt(hist[k - 1][0]), long = p1 >= pp, [hiA, loA] = extAfter(hist[k][0]);
    [10, 20].forEach(L => { const lv = long ? p1 * (1 - 0.9 / L) : p1 * (1 + 0.9 / L); if (long ? loA <= lv : hiA >= lv) return; const key = Math.round(lv / 500) * 500; cl[key] = (cl[key] || 0) + dOI / 2; tot += dOI / 2; }); }
  const ks = Object.keys(cl).map(Number), up = ks.filter(k => k > S.price), dn = ks.filter(k => k < S.price), wU = up.reduce((a, k) => a + cl[k], 0), wD = dn.reduce((a, k) => a + cl[k], 0);
  const near = (arr, dir) => { const big = arr.filter(k => cl[k] >= tot * 0.08).sort((a, b) => dir > 0 ? a - b : b - a); return big[0]; };
  const nu = near(up, 1), nd = near(dn, -1);
  let liqTxt = '', liqDir = '';
  if (tot > 0) { liqTxt = (nd ? '下：' + usd(nd) + 'あたり（' + pc(nd / S.price - 1, 0) + '）' : '下：近くに目立った集まりなし') + '／' + (nu ? '上：' + usd(nu) + 'あたり（' + pc(nu / S.price - 1, 0) + '）' : '上：近くに目立った集まりなし');
    const dD = nd ? S.price / nd - 1 : Infinity, dU = nu ? nu / S.price - 1 : Infinity; liqDir = dD < dU ? '下の集まりの方が近い。一度ヒゲで下を試してから、上に向かうことがある' : dU < dD ? '上の集まりの方が近い。上に引っぱられやすい' : 'どちらも遠い';
    rows.push(['清算が残っていそうな所（推定）', liqTxt, liqDir, '直近7日に建玉が増えた時の値段に、10倍・20倍の賭けが入ったとして、まだ値段が届いていない清算の位置を集めたもの。上の分 ' + Math.round(wU / (wU + wD || 1) * 100) + '%・下の分 ' + Math.round(wD / (wU + wD || 1) * 100) + '%。正確な地図はCoinGlassの清算ヒートマップで']); }
  return '<section class="card qcard" id="c-flownow"><h2>相場の中身（買いか売りか・清算の方向）' + qBtn() + '</h2><ul class="wh">' + rows.map(r => '<li class="ref"><b>' + esc(r[0]) + '</b><span class="num">' + esc(r[1]) + '</span><span class="vd">' + esc(r[2]) + '</span><small>' + esc(r[3]) + '</small></li>').join('') + '</ul>' +
    (p4On() ? '<p class="sub"><b>大事：</b>2倍から逃げる判断は、毎朝の中期の判定（20未満。通知はふだん10〜11時ごろ）です。日中のヒゲでは替えません。</p>' : '') + '</section>';
}
function whereCard() { // 今どこ？：底値圏で一番大事な判断。いくつもの物差しを、6つのまとまりに分けて並べ、段階と「底までの見込み」を出す
  if (!S.R || !S.cyc || !S.d || !S._L || !S._ls) return '';
  const c = S.cyc, d = S.d, n = d.c.length, i = n - 1, L = S._L, ls = S._ls, nL = L.c.length, P = S.price;
  if (c.phase === 'up' || c.phase === 'top' || c.phase === 'down') { // 底の物差しは、底値圏・回復期だけのもの。ほかの時期は、時期とやることだけを出す
    const f = tt => { const x = new Date(tt); return x.getFullYear() + '年' + (x.getMonth() + 1) + '月'; }, eb = exitBase(c);
    const v = c.phase === 'up' ? ['上昇期（持つ時期）', 'v-buy', '半減期から' + c.day + '日目です。売り始めの目安は ' + f(eb + 400 * DAY) + '〜（400日目から）。それまでは、中期の判定（20未満で1倍、75以上で2倍）だけで動きます。']
      : c.phase === 'top' ? ['天井圏（分けて売る時期）', 'v-avoid', '半減期から' + c.day + '日目です。分けて売っていく時期で、新しく買いません。' + (S.below200 ? 'BTCが200日線を2週間下回っています。残りも売る合図です。' : 'BTCが200日線を2週間下回ったら、残りも売ります。')]
      : ['下落期（買わない時期）', 'v-avoid', '半減期から' + c.day + '日目です。2倍の株は持ち越さず、新しく買いません。底の物差しは、底値圏（750日目〜）に入ってから出します。'];
    return '<section class="card qcard" id="c-where"><h2>今どこ？' + qBtn() + '</h2><p class="phase-lab ' + v[1] + '">' + v[0] + '</p><p>' + v[2] + '</p></section>'; }
  const groups = [];
  const G = (title, note) => { const g = { title, note, rows: [] }; groups.push(g); return g; };
  const row = (g, nm, now, st, why) => g.rows.push({ nm, now, st, why });   // st: 'ok'（底の水準）, 'ng'（まだ）, 'ref'（参考）
  const trendNext = a => { const k = a.length, mx = (k - 1) / 2, my = a.reduce((x, y) => x + y, 0) / k; let sxy = 0, sxx = 0; a.forEach((v, j) => { sxy += (j - mx) * (v - my); sxx += (j - mx) ** 2; }); return my + sxy / sxx * (k - mx); };
  // 1. 時期
  const g1 = G('時期（サイクル）', '');
  const lowDays = c.past.map(p => p.lowDay), nextLow = Math.round(trendNext(lowDays)), nextLowT = c.cur.h + nextLow * DAY;
  { const dTop = Math.round((Date.now() - c.cur.peakT) / DAY); row(g1, '天井からの日数', dTop + '日', dTop >= 364 ? 'ok' : 'ng', '過去の天井から底までは 406・364・378日（説の検証で当たり）。今回の天井は ' + md(c.cur.peakT)); }
  if (c.phase === 'bottom') row(g1, '中間選挙の後', '11/3から' + Math.round((Date.now() - Date.UTC(2026, 10, 3)) / DAY) + '日', 'ref', '参考。過去の底は中間選挙の71・39・13日後。4年サイクルと同じ時期なので、別の理由とは言い切れない');
  row(g1, '半減期から', c.day + '日目', c.day >= Math.min(...lowDays) ? 'ok' : 'ng', '過去の底は ' + lowDays.join('・') + ' 日目と、回を追って遅くなっている。延ばすと今回は ' + nextLow + ' 日目ごろ（' + md(nextLowT) + 'ごろ）');
  // 1b. 底の時期の予測：4つの別々の物差しで、過去の日数の幅を今回に当てはめる（research/bottomtime.py）
  const gT = G('底の時期の予測', '過去3回の日数の幅を、今回に当てはめたもの');
  const W = [['天井（2025/10/6）から底まで', '364〜406日', '2026/10/5〜11/16', '過去は406・364・378日'], ['半減期（2024/4/20）から底まで', '777〜924日', '2026/6/6〜10/31', '過去は777・889・924日。流れを延ばすと2027/1/25ごろ'], ['底から次の半減期（2028年4月ごろ）まで', '513〜542日', '2026/10/21〜11/19', '過去は542・513・516日'], ['中間選挙（2026/11/3）から底まで', '13〜71日', '2026/11/16〜2027/1/13', '過去は71・39・13日']];
  W.forEach(x => row(gT, x[0] + '：' + x[1], x[2], 'ref', x[3]));
  { // 今回の底の候補（終値の一番安い日）が、4つの予測の幅に入っているか
    let ci = -1, pi = -1; for (let j = 0; j < n; j++) if (d.t[j] <= c.cur.peakT) pi = j; for (let j = Math.max(0, pi); j < n; j++) if (ci < 0 || d.c[j] < d.c[ci]) ci = j;
    const bt = d.t[ci], dn = t => Math.round((bt - t) / DAY), v = [[dn(Date.UTC(2025, 9, 6)), 364, 406, '天井から'], [dn(Date.UTC(2024, 3, 20)), 777, 924, '半減期から'], [Math.round((c.nextHalving - bt) / DAY), 513, 542, '次の半減期まで'], [dn(Date.UTC(2026, 10, 3)), 13, 71, '中間選挙から']];
    const inn = v.filter(x => x[0] >= x[1] && x[0] <= x[2]).length;
    row(gT, '今回の底の候補（' + md(bt) + '）は幅の中か', '4つのうち' + inn + 'つ', inn >= 2 ? 'ok' : 'ref', v.map(x => x[3] + x[0] + '日（過去は' + x[1] + '〜' + x[2] + '日' + (x[0] >= x[1] && x[0] <= x[2] ? '・中' : '・外れ') + '）').join('、') + '。過去3回だけの幅なので、1か月ほどのずれはあり得ます'); }
  // 2. 値段の深さと価値の物差し
  const g2 = G('値段の深さ・価値の物差し', '');
  const bgp = nm => (S.bg ? S.bg.parts : []).find(x => x.nm.indexOf(nm) === 0);
  const dd = bgp('天井からの下落'); if (dd) row(g2, '天井からの下げ', dd.now, dd.p >= 0.9 ? 'ok' : 'ng', '過去の底は ' + dd.bots + '。浅くなる傾向を延ばした今回の目安は ' + dd.tgt);
  const mv = bgp('MVRV'); const mvNow = S.oc && S.oc.mvrv && S.oc.mvrv.length ? +S.oc.mvrv[S.oc.mvrv.length - 1][1] : NaN, mvK = ok(mvNow) ? L.t.findIndex(tt => dkey(tt) === S.oc.mvrv[S.oc.mvrv.length - 1][0]) : -1, realized = mvK >= 0 ? L.c[mvK] / mvNow : NaN;   // MVRVと同じ日の終値で割る（MVRVが古いとき、今日の終値で割ると実現価格がずれる）
  if (mv) row(g2, 'MVRV（みんなの平均の買値との比）', mv.now, mv.p >= 0.9 ? 'ok' : 'ng', '過去の底は ' + mv.bots + '（平均の買値より下まで売られた）。今回の目安は ' + mv.tgt + (ok(realized) ? '。今の平均の買値（実現価格）は ' + usd(realized) : ''));
  const w2now = ok(ls.w200[nL - 1]) ? L.c[nL - 1] / Math.exp(ls.w200[nL - 1]) : NaN;
  if (ok(w2now)) { const r = L.c[nL - 1] / w2now; row(g2, '200週線との比', r.toFixed(2), 'ref', '参考。過去の底は 0.89・1.00・0.66 とばらつき、時点ごとの検証で安定しなかったので数に入れていません。今の200週線は ' + usd(w2now)); }
  const w200d = bgp('200日線比'); if (w200d) row(g2, '200日線との比', w200d.now, w200d.p >= 0.9 ? 'ok' : 'ng', '過去の底は ' + w200d.bots + '。今回の目安は ' + w200d.tgt);
  const fr = L.c[nL - 1] / Math.exp(ls.resid[nL - 1]); row(g2, '長期成長線との比', '×' + (L.c[nL - 1] / fr).toFixed(2), L.c[nL - 1] / fr <= 0.5 ? 'ok' : 'ng', '過去の底は ×0.15・×0.49・×0.36');
  // 3. 気持ち
  const g3 = G('売られすぎ・気持ち', '');
  const rsi = bgp('週足RSI'); if (rsi) row(g3, '週足RSI', rsi.now, rsi.p >= 0.9 ? 'ok' : 'ng', '過去の底は ' + rsi.bots);
  const fg = S.oc && S.oc.fng && S.oc.fng.length ? S.oc.fng[S.oc.fng.length - 1][1] : null; if (fg != null) row(g3, '恐怖指数', fg, 'ref', '参考。極度の恐怖は底以外でもよく出る');
  // 4. 値動きの形
  const g4 = G('値動きの形', '');
  let last90 = -1; for (let k = n - 1; k >= n - 30; k--) { let m = Infinity; for (let j = k - 90; j < k; j++) m = Math.min(m, d.c[j]); if (d.c[k] <= m) { last90 = k; break; } }
  let pkI = -1; for (let j = 0; j < n; j++) if (d.t[j] <= c.cur.peakT) pkI = j; let cycLo = Infinity, cycLoI = -1; for (let j = Math.max(0, pkI); j < n - 1; j++) if (d.c[j] < cycLo) { cycLo = d.c[j]; cycLoI = j; }
  const newCyc = d.c[n - 1] < cycLo;   // 確定した終値が、天井の後の最安（それまでの終値）を割ったか
  row(g4, '天井の後の安値（終値）の更新', newCyc ? md(d.t[n - 1]) + 'に更新' : 'していない', newCyc ? 'ng' : 'ok', '天井の後の終値の最安は ' + (newCyc ? md(d.t[n - 1]) + ' ' + usd(d.c[n - 1]) : md(d.t[cycLoI]) + ' ' + usd(cycLo)) + '。' + (newCyc ? '底を割り込んでいる最中' : '直近の終値 ' + usd(d.c[n - 1]) + ' はその ' + pc(d.c[n - 1] / cycLo - 1) + '。' + md(d.t[cycLoI]) + 'が底だった可能性は残っている'));
  const since = last90 >= 0 ? i - last90 : 99; row(g4, '終値で90日ぶりの安値から', since === 99 ? '30日以上' : md(d.t[last90]) + 'の終値' + (since === 0 ? '（直近の確定日）' : '・' + since + '日前'), since >= 10 ? 'ok' : 'ng', '確定した終値（朝9時）で見ています。新しい安値を付けているうちは、まだ下げの途中');
  // 今日の足（まだ確定していない）
  const lrw = S.liveRow && S.liveRow[0] > d.t[n - 1] ? S.liveRow : null;
  if (lrw) { const o = lrw[1], h = Math.max(lrw[2], P), l = Math.min(lrw[3], P), chg = P / o - 1, wick = (Math.min(o, P) - l) / o, pos = h > l ? (P - l) / (h - l) : 0.5;
    const shape = wick >= 0.04 && pos >= 0.7 ? '長い下ヒゲで戻している' : (h - Math.max(o, P)) / o >= 0.04 && pos <= 0.3 ? '長い上ヒゲで押し戻されている' : chg <= -0.03 ? '大きく下げている' : chg >= 0.03 ? '大きく上げている' : '小さな動き';
    const flags2 = []; if (P > d.h[n - 1]) flags2.push('前日の高値（' + kfmt(d.h[n - 1]) + '）を上抜け中'); if (l < d.l[n - 1]) flags2.push('前日の安値（' + kfmt(d.l[n - 1]) + '）を一時割った'); if (S.rt && l < S.rt.level && P > S.rt.level) flags2.push('分かれ目（' + kfmt(S.rt.level) + '）を一時割って戻した');
    row(g4, '今日の足（途中・朝9時に確定）', pc(chg) + '（安値 ' + kfmt(l) + '→今 ' + kfmt(P) + '）', 'ref', shape + (flags2.length ? '。' + flags2.join('、') : '') + '。過去の底値圏では、長い下ヒゲの日の後90日で上がったのは23%だけで、これだけで底とは言えません。確定した終値が分かれ目の上なら、二番底の見方が残ります'); }
  let wickNew = false;
  if (S.rt) {
    const lr = S.liveRow && S.liveRow[0] > d.t[n - 1] ? Math.min(S.liveRow[3], P) : Infinity; let l10 = lr; for (let j = n - 10; j < n; j++) l10 = Math.min(l10, d.l[j]);
    let ki = -1; for (let j = n - 1; j >= 0; j--) if (Math.abs(d.c[j] - S.rt.lo) < 0.5) { ki = j; break; }
    let wPrev = S.rt.lo, wDay = ki; if (ki >= 0) for (let j = Math.max(0, ki - 5); j <= Math.min(n - 11, ki + 5); j++) if (d.l[j] < wPrev) { wPrev = d.l[j]; wDay = j; }
    wickNew = l10 < wPrev;
    row(g4, '前の底（終値 ' + kfmt(S.rt.lo) + '・日中 ' + kfmt(wPrev) + '）', S.rt.broke ? '終値で割った' : wickNew ? '日中で割った' : S.rt.retest ? '試している' : '上', !S.rt.broke && !S.rt.retest && !wickNew ? 'ok' : 'ng', (wickNew && !S.rt.broke ? '日中は ' + usd(l10) + ' まで下げて前の底を更新、終値ではまだ。' : '') + '終値で ' + usd(S.rt.level) + '（分かれ目）を割ると、過去は一段下げの形');
  }
  const mm = S.R.hz.m.pct;
  // 底の出口：兆し（30日間 終値の新安値なし＋終値が直近1週間の高値を上抜け）と、確認（中期75以上）
  let q30 = true; for (let k = n - 30; k < n; k++) { let m = Infinity; for (let j = Math.max(0, pkI); j < k; j++) m = Math.min(m, d.c[j]); if (d.c[k] < m) { q30 = false; break; } }   // 30日間、天井の後の安値（終値）を更新していない
  let h7 = 0; for (let j = n - 8; j < n - 1; j++) h7 = Math.max(h7, d.h[j]); const exit1 = q30 && d.c[n - 1] > h7;
  let h20 = 0; for (let j = n - 21; j < n - 1; j++) h20 = Math.max(h20, d.h[j]); const exit2 = q30 && d.c[n - 1] > h20;
  // このまま横ばい（今の値段より上の高値を付けない）なら、線が今の値段の+5%以内まで下がるのはいつか
  const lineDrop = N => { const hs = Array.from(d.h).slice(n - N), base = Math.max(P, d.h[n - 1]); for (let k = 1; k <= N; k++) { const w = hs.slice(k).concat(Array(k).fill(base)); const m = Math.max(...w); if (m <= P * 1.05) return { t: d.t[n - 1] + (k + 1) * DAY, m }; } return null; };
  const ld7 = lineDrop(7), ld20 = lineDrop(20);
  const g7 = G('底の出口（ここが「底の90日前」の見分け）', '底の近さが高くても、底の前後90日には「底の前」も入ります。底を抜けたかは、この3段階で見ます。早い段階ほど、だましが多い');
  row(g7, '1. 下げ止まり：30日間 安値の更新なし＋直前1週間の高値を終値で上抜け', exit1 ? '点いた' : q30 ? '安値の更新は止まっている（' + usd(h7) + 'の上抜け待ち）' : 'まだ', exit1 ? 'ok' : 'ng', (ld7 && !exit1 ? 'このまま横ばいなら、' + md(ld7.t) + '朝の確定分で線は ' + usd(ld7.m) + ' まで下がる。' : '') + '下げが止まったという意味で、上がり始めではない。1週間の高値は日がたつと下がるので、横ばいでも点くことがある。過去3回の本物は底から30〜55日後、だまし7回');
  row(g7, '2. 上抜け：30日間 安値の更新なし＋直前20日の高値を終値で上抜け', exit2 ? '点いた' : d.c[n - 1] > h20 ? '高値は抜けた（安値の更新なし30日を待つ）' : '次の線 ' + usd(p4H20()) + '（今から ' + pc(p4H20() / d.c[n - 1] - 1) + '）', exit2 ? 'ok' : 'ng', (ld20 && !exit2 && !(d.c[n - 1] > h20) ? 'このまま横ばいなら、' + md(ld20.t) + '朝の確定分で線は ' + usd(ld20.m) + ' まで下がる（底固めの横ばいの上の端を抜ける、という意味になる）。' : '') + '下げの途中の戻りの高値を抜けて、上に向き始めた形。過去3回の本物は底から48〜114日後（底値の+9〜42%）、だまし5回。ただし、ここで半分を2倍にしても、確認（中期75）まで待つ場合と比べた最終額は、何日の高値を使っても平均-5〜+3%（5回中1〜2回だけ勝ち）で、有利とは言えない（research/lookback.js）');
  row(g7, '3. 確認：中期の判定75以上', Math.round(mm), mm >= 75 ? 'ok' : 'ng', '過去3回の本物は、底から52〜152日後（底値の+20〜54%）。だましは2回と少ない。ここで1倍の玉を2倍へ');
  // 5. 需給（ETFの時代の構造）
  const g5 = G('需給（ETFの時代の構造）', '現物ETFは2024年から。過去のサイクルにはなかった買い手と売り手なので、効き目は検証できていません');
  const ef = etfState(); if (ef) row(g5, 'ETFの資金の出入り（20日）', (ef.s20 < 0 ? '-' : '+') + '$' + (Math.abs(ef.s20) / 1000).toFixed(1) + 'B', ef.s20 < 0 ? 'ng' : 'ok', '2024年以降で下から' + pc(ef.rank, 0, false) + '。流出が止まって流入に変わるのが、底を付けた後の形');
  if (S.etff && S.etff.flows) { const idx = new Map(Array.from(L.t).map((t, k) => [dkey(t), k])); let u = 0, b = 0; S.etff.flows.forEach(([dd2, f]) => { const k = idx.get(dd2); if (k != null) { u += f; b += f / L.c[k]; } }); if (b > 0) { const cost = u / b; row(g5, 'ETFの買い手の平均の買値（推定）', usd(cost), P < cost ? 'ng' : 'ok', '今は平均の買値の ' + pc(P / cost - 1, 0) + '。含み損の人が多いほど、戻るたびに売りが出やすい（やれやれ売り）'); } }
  { const nw = nasdaqWeekly(); if (nw) row(g5, 'ナスダックの売られすぎ（週足CCI・RSI）', 'CCI ' + Math.round(nw.cci) + '・RSI ' + Math.round(nw.rsi), nw.cci < -200 ? 'ok' : 'ref', (nw.cci < -200 ? '数年に一度の売られすぎ。' : '') + '2014年以降、週足CCIが-200を下回った7回のうち5回は、半年後にBTCが+29〜116%（中央+46%）。外れた2回（2018年10月、2022年1月）は、BTCがまだ下げ相場の途中で、さらに-38〜41%。BTCとナスダックの月ごとの連動は2020年以降0.55前後（' + nw.d + '時点）'); }
  row(g5, 'Strategy（MSTR）の買い', '弱い（2026年12月時点のメモ）', 'ref', '自動では更新していません。2026年12月の時点では、株価が保有BTCの価値に近づき、増資でBTCを買う力が落ちている。前のサイクルの終わりにはなかった大口の買い手が、今は止まりかけている');
  // 6. 参考
  const g6 = G('参考（構造が変わっている可能性）', '');
  const mr = bgp('マイナー収入'); if (mr) row(g6, 'マイナー収入（1年平均比）', mr.now, 'ref', '過去の底は ' + mr.bots + '。マイナーがAI向けのデータセンターに収入を広げていて、昔ほど売りに追い込まれにくい可能性');
  // 段階
  const all = groups.flatMap(g => g.rows), nOk = all.filter(x => x.st === 'ok').length, nAll = all.filter(x => x.st !== 'ref').length;
  // 底の近さ（重みづけ）：過去に底の前後90日を言い当てた強さで重みをつける。週足RSI 3.0、長期成長線 1.2、底らしさ 0.9、時期 0.4（research/whereweights2.js）
  const clamp = x => Math.max(0, Math.min(1, x)), rsiNow = rsi ? +rsi.now : NaN, growR = L.c[nL - 1] / fr, th = Math.min(...lowDays);
  const parts = [[3.0, ok(rsiNow) ? clamp((50 - rsiNow) / (50 - 34)) : 0], [1.2, clamp((1 - growR) / 0.5)], [0.9, S.bg ? S.bg.g : 0], [0.4, clamp((c.day - 600) / (th - 600))]];
  const near = parts.reduce((a, p) => a + p[0] * p[1], 0) / parts.reduce((a, p) => a + p[0], 0);
  const stillFalling = newCyc || (S.rt && S.rt.broke);   // 6月のような前の底を、終値で割り込んだときだけ「下げの途中」。90日ぶりの安値やヒゲだけでは決めつけない
  const retesting = !stillFalling && (since < 10 || wickNew || (S.rt && S.rt.retest));
  let mxS = -Infinity; { const pq = S.R.hz.m.sc.pct; for (let j = cycLow().li; j < pq.length; j++) if (pq[j] > mxS) mxS = pq[j]; }
  const recov = mm < 75 && mm >= 20 && mxS >= 75 && !stillFalling && d.c[n - 1] >= cycLo * 1.3;
  const phase = recov ? ['回復中（上向きの確認は済み）', 'v-buy', md(d.t[cycLoI]) + ' の底（終値 ' + usd(cycLo) + '）から ' + pc(d.c[n - 1] / cycLo - 1, 0) + '。上向きの確認（中期75）は済んでいて、今の中期は ' + Math.round(mm) + ' です。20未満まで崩れたら、2倍を1倍に替えます。'] : mm >= 75 ? ['上がり始め', 'v-buy', p4On() ? '上向きを確認しました。もう2倍で持っているなら、やることはありません（1倍に替えていた分があれば、2倍に戻します）。' : '上向きを確認しました。1倍の玉を2倍に替える日です。'] : exit2 && !stillFalling ? ['上抜け（上に向き始めた）', 'v-buy', '安値の更新が30日止まって、直前20日の高値を上に抜けました。2倍の狙い方の条件の1つがそろいました。全部の2倍への切り替えは確認（中期75）を待ちます。'] : exit1 && !stillFalling ? ['下げ止まり', 'v-wait', '安値の更新が30日止まって、直前1週間の高値を上に抜けました。下げは止まった形ですが、上がり始めではありません。'] : retesting ? ['前の底の試し直し（' + md(d.t[cycLoI]) + 'が底だった可能性も残る）', 'v-wait', '終値では、まだ ' + md(d.t[cycLoI]) + ' の底（' + usd(cycLo) + '）を割っていません。ここで止まれば二番底で、' + md(d.t[cycLoI]) + 'が今回の底だったことになります。終値で ' + (S.rt ? usd(S.rt.level) + '（分かれ目）' : 'その底') + 'を割ると、過去は一段下げの形です。どちらになるかは、まだ分かりません。'] : stillFalling ? (near >= 0.8 ? ['底の近く（まだ安値を更新中）', 'v-wait', '底の近くにいる可能性は高い（底の近さ ' + Math.round(near * 100) + '%）一方で、まだ新しい安値を付けています。底を付けたかどうかは、新しい安値が止まるまで分かりません。'] : ['底値圏の中の下げの途中', 'v-avoid', '底値圏の時期ですが、まだ新しい安値を付けています。底を付けたかどうかは、まだ分かりません。']) : ['底固め', 'v-wait', '新しい安値が止まって、底を固めている形です。上向きの確認（中期75）を待つ段階です。'];
  // 底の値段の物差し
  const scen = [];
  { const k0 = cycLow().li; scen.push(['今回の底の候補（' + md(d.t[k0]) + '・日中）', d.l[k0]]); }
  if (ok(realized)) { scen.push(['みんなの平均の買値（実現価格）', realized]); if (mv) scen.push(['実現価格×今回の目安（' + mv.tgt + '）', realized * +mv.tgt]); }
  if (ok(w2now)) scen.push(['200週線×0.66（2022年型）', w2now * 0.66]);
  if (dd) { const pk = c.cur.peak; scen.push(['天井から' + dd.tgt + '（浅くなる傾向を延ばす）', pk * (1 + parseFloat(dd.tgt) / 100)]); }
  const sc2 = scen.filter(x => ok(x[1])).sort((a, b) => b[1] - a[1]);
  return '<section class="card qcard" id="c-where"><h2>今どこ？' + qBtn() + '</h2><p class="phase-lab ' + phase[1] + '">' + phase[0] + '</p><p>' + phase[2] + '</p>' +
    '<div class="near"><span>底の近さ（重みづけ）<br><small style="grid-column:auto">底らしさ（5つの指標）とは別の点数</small></span><b class="num">' + Math.round(near * 100) + '%</b><small>過去の底の日は 84%・100%・99%。この点数が80%以上だった日の71%は、底の前後90日以内でした。全部の物差しがそろうのを待つ必要はありません（過去の底の日も、そろっていない物差しがありました）</small></div>' +
    '<p class="sub">底の近さは「底の前後にいるか」を見る点数で、底を付けたかどうかは値動きの形（新しい安値が止まったか）で確かめます。底の時期の目安は、過去の傾向を延ばすと ' + md(nextLowT) + 'ごろ（' + (nextLowT > Date.now() ? '今から約' + Math.round((nextLowT - Date.now()) / DAY) + '日' : Math.round((Date.now() - nextLowT) / DAY) + '日前に過ぎた') + '）。重みは過去3回のサイクルから決めたので、当てはめすぎの心配はあります。</p>' +
    groups.filter(g => g.rows.length).map(g => '<h3 class="wh-g">' + esc(g.title) + '</h3>' + (g.note ? '<p class="sub" style="margin:0 0 4px">' + esc(g.note) + '</p>' : '') + '<ul class="wh">' + g.rows.map(x => '<li class="' + x.st + '"><b>' + esc(x.nm) + '</b><span class="num">' + esc(String(x.now)) + '</span><small>' + esc(x.why) + '</small></li>').join('') + '</ul>').join('') +
    (sc2.length ? '<h3 class="wh-g">底の値段の物差し</h3><ul class="wh">' + sc2.map(x => '<li class="ref"><b>' + esc(x[0]) + '</b><span class="num">' + usd(x[1]) + '</span><small>今から ' + pc(x[1] / P - 1, 0) + '</small></li>').join('') + '</ul><p class="sub">どれが当たるかは分かりません。ETFが入ってからは値動きが穏やかになっていて、浅い方で止まる可能性もあれば、ETFの買い手の含み損が売りを呼んで深くなる可能性もあります。' + (p4On() ? '' : '買い下がりの指値（-10%ずつ）は、この幅に備えるためのものです。') + '</p>' : '') +
    (() => { // 途中から始める人の「2倍の狙い撃ち（守りつき）」。決まりではなく、選べる作戦として、今の状況と過去のデータを並べる
      if (!S.rt || mm >= 75 || p4On()) return '';
      const now = Date.now(), evs = allEvents().filter(e => e.impact >= 3 && e.t > now && e.t < now + 21 * DAY).concat(INDEX_EVENTS.filter(x => x.effT > now).map(x => ({ t: x.effT, title: x.sym + 'の' + x.name })));
      const lastEv = evs.sort((x, y) => y.t - x.t)[0], evDone = !lastEv, above = d.c[n - 1] > S.rt.level;
      const st = [['大きな材料（指数除外・FOMC・CPI）が過ぎた', evDone, lastEv ? md(lastEv.t) + 'の' + lastEv.title.replace(/（.*?）/g, '') + 'まで待つ' : '過ぎた'], ['終値が分かれ目（' + usd(S.rt.level) + '）の上', above, '今の終値 ' + usd(d.c[n - 1])], ['上抜け（30日間 安値の更新なし＋直前20日の高値の上抜け）', exit2, exit2 ? '点いた' : '線は ' + usd(h20)]];
      return '<details class="more-in"><summary>途中から始める人の、2倍の狙い方（選べる作戦）</summary><p class="sub">前の底を試し直している今、ダブルボトムに賭けて2倍で入るなら、次の形です。アプリの決まり（2倍は中期75で）とは別の、選べる作戦です。</p><ul class="wh">' +
        st.map(x => '<li class="' + (x[1] ? 'ok' : 'ng') + '"><b>' + esc(x[0]) + '</b><span class="num">' + (x[1] ? 'そろった' : 'まだ') + '</span><small>' + esc(x[2]) + '</small></li>').join('') + '</ul>' +
        '<p class="sub"><b>データの結論</b>：上抜けの日に半分を2倍にする作戦は、5〜60日のどの線を使っても、確認（中期75）まで待つ場合と比べて最終額は平均-5〜+3%で、2019年は+15〜51%と勝ち、2023年は-14〜-26%と負けました。平均すると得でも損でもない、読みに賭ける作戦です。<b>入る</b>：上の3つがそろった日に、予定額の一部（買い下がりの1本分くらい）で2倍を買う。<b>逃げる</b>：終値で分かれ目を割ったら、その日のうちに1倍へ替える。<b>過去のデータ（BTC）</b>：BTCの全期間で、大きく下げた局面で前の底を試し直した完了済みの例は8回（2014年に4回、2018年に3回、2022年5月）。8回とも、120日以内に前の底を割りました（今回の6月の試し直しも割った）。「割ったら1倍へ逃げる」を守っていれば、1年後の差は1倍で入った場合と比べて-5〜-20%で済んでいます。日中だけ前の底を3%以上割って終値で戻した（ヒゲだけの）回は4回あり、そのうち3回は、その後3〜11か月でさらに-51〜-65%下げてから本当の底を付けました（残り1回は今回の6月で、その後25日で終値の安値を付けた）。終値でも割った回は5回すべて、1〜7か月で-43〜-54%下げてから底でした。利上げの日の後は、底値圏でもその後60日で-8〜-22%の安値がありました（4回）。当たればダブルボトムの上げを2倍で取れますが、BTCの過去の例では、試し直しがそのままダブルボトムになった回はまだありません。</p></details>';
    })() +
    '<details class="more-in"><summary>2倍にするのはいつか</summary><p class="sub">過去の検証では、「中期75以上（上がり始め）」で2倍に替えるのが一番安定していました。60や50で早めに替えると、2023年はBTC 1231→752・756、MSTR 1545→1061・890、COIN 1215→670・433と大きく悪化しました（2015年・2019年は60の方が良かったが、ばらつきが大きい。株は翌営業日に入れ替えて計算）。セリクラ（大きな下げ＋出来高の急増）や長い下ヒゲの日も、過去の底値圏では、その後90日で上がったのは23〜42%だけで、底の合図にはなっていません。</p></details></section>';
}
function councilCard() { // 大事な判断は、いつも5人（奇数）で意見を出し合い、多い方に決める。5人は、それぞれ別の物差しだけを見る
  if (!S.R || !S.cyc || !S.d) return '';
  if (S.cyc.phase === 'up' || S.cyc.phase === 'top' || S.cyc.phase === 'down') return '';   // 5人の会議は、底値圏・回復期の判断（買い始め・1倍か2倍か）のためのもの
  const c = S.cyc, d = S.d, n = d.c.length, P = S.price, mm = S.R.hz.m.pct, ef = etfState(), bg = S.bg;
  const lowDays = c.past.map(p => p.lowDay), late = c.day >= Math.min(...lowDays);
  let last90 = -1; for (let k = n - 1; k >= n - 30; k--) { let m = Infinity; for (let j = k - 90; j < k; j++) m = Math.min(m, d.c[j]); if (d.c[k] <= m) { last90 = k; break; } }
  let pkI2 = -1; for (let j = 0; j < n; j++) if (d.t[j] <= c.cur.peakT) pkI2 = j; let cl2 = Infinity; for (let j = Math.max(0, pkI2); j < n - 1; j++) cl2 = Math.min(cl2, d.c[j]);
  const falling = d.c[n - 1] < cl2 || (S.rt && S.rt.broke), retestNow = !falling && last90 >= 0 && n - 1 - last90 < 10;
  const rsi = bg && bg.parts.find(x => /週足RSI/.test(x.nm)), fg = S.oc && S.oc.fng && S.oc.fng.length ? S.oc.fng[S.oc.fng.length - 1][1] : null, fear = (rsi && rsi.p >= 0.9) || (fg != null && fg <= 25);
  const outflow = ef && ef.s20 < 0 && ef.rank <= 0.2, p = S.plan || {}, ladOn = p.a === 'ladder' || (p.lad || []).length > 0;
  const pk = S.pick || {}, scM = pk.sc ? pk.sc.MSTR : 0, scC = pk.sc ? pk.sc.COIN : 0, cnM = concernsFor('MSTR').length, cnC = concernsFor('COIN').length;
  const V = (who, side, why) => ({ who, side, why });
  const D = [
    { q: '今、買い始めるか', A: '指値で買い始める', B: '底固めまで待つ', v: [
      V('時期の人（サイクル）', late ? 'A' : 'B', late ? '半減期から' + c.day + '日目で、過去の底（' + lowDays.join('・') + '日目）を過ぎている。底値圏の終わり際' : 'まだ過去の底の時期の前'),
      V('形の人（値動き）', falling || retestNow ? 'B' : 'A', falling ? 'まだ終値で前の底を割り込んでいる' : retestNow ? '前の底を試し直している最中。過去に同じ形だった5回は、すべてもう一度割っていた（2015年8月のように底を切り上げた回は、試し直しの値段が前の底より2割以上上だった）' : '新しい安値が止まっている'),
      V('需給の人（ETF・資金）', outflow ? 'B' : 'A', outflow ? 'ETFからの流出が大きく（2024年以降で下から' + pc(ef.rank, 0, false) + '）、ETFの買い手の多くが含み損' : !ef ? 'ETFのデータが取れていない（判断の材料なし）' : 'ETFの流出は落ち着いている'),
      V('検証の人（過去のルール）', ladOn ? 'A' : 'B', ladOn ? '買い下がりの合図が出ている。「もっと弱いときまで待つ」条件を足すと、2019年は2割悪化した' : 'ルール上はまだ買い下がりの合図が出ていない'),
      V('気持ちの人（売られすぎ）', fear ? 'A' : 'B', fear ? '週足RSI ' + (rsi ? rsi.now : '—') + '・恐怖指数 ' + (fg != null ? fg : '—') + '。みんなが投げているときに少しずつ拾う' : 'まだ悲観が足りない')] },
    { q: '1倍か2倍か', A: '1倍（MSTR・COIN）', B: '2倍（MSTU・CONL）', v: [
      V('時期の人（サイクル）', c.day >= 900 ? 'B' : 'A', c.day >= 900 ? '底値圏の終わり際。この時期から始めた過去の例では、2倍で持つ方が1倍で持ち続けるより良かった' : 'まだ底値圏の途中'),
      V('形の人（値動き）', mm >= 75 ? 'B' : 'A', mm >= 75 ? '上がり始めを確認した' : '底値圏は行ったり来たり（方向のはっきりさ0.05〜0.11）。この間、2倍は1倍より3〜5割多く削られた'),
      V('需給の人（ETF・資金）', outflow || !ef ? 'A' : 'B', outflow ? '売りの流れが止まっていないうちは、揺れが大きい' : !ef ? 'ETFのデータが取れていない（判断の材料なし）' : ef.s20 < 0 ? '流出は続いているが、大きくはない' : '流れが買いに変わっている'),
      V('検証の人（過去のルール）', mm >= 75 ? 'B' : 'A', mm >= 75 ? '中期75以上。2倍で持つ形' : '上がり始めの前から2倍にすると、完了した5ケースの平均で約3割少なく終わった'),
      V('気持ちの人（売られすぎ）', fear ? 'B' : 'A', fear ? '極度の悲観の後は大きく戻ることが多い。逆張りで2倍' : '悲観が足りない')] },
    { q: 'MSTR系かCOIN系か', A: 'MSTR系', B: 'COIN系', v: [
      V('時期の人（サイクル）', 'A', '前回のサイクルでは、底値圏の入り口・底・底の出口のどこから買っても、天井までの伸びはMSTRが上（MSTR ×17〜24、COIN ×7〜10）'),
      (() => { const r = sym => { const v = S.stocks[sym] && S.stocks[sym].vals; if (!v || v.length < 10) return NaN; return v[v.length - 1][1] / v[Math.max(0, v.length - 21)][1] - 1; }; const m = r('MSTR'), cc = r('COIN'); const side = scC > scM || (ok(m) && ok(cc) && cc > m + 0.05) ? 'B' : 'A';
        return V('形の人（値動き）', side, 'その日の点数：MSTR ' + scM + '・COIN ' + scC + (ok(m) && ok(cc) ? '。直近20営業日の値動き：MSTR ' + pc(m, 0) + '・COIN ' + pc(cc, 0) + '（強い方を選ぶ）' : '')); })(),
      V('需給の人（ETF・資金）', cnM > cnC ? 'B' : 'A', '懸念材料：MSTR ' + cnM + '件・COIN ' + cnC + '件' + (cnM > cnC ? '（指数除外・増資・利上げはMSTRに逆風）' : '')),
      V('検証の人（過去のルール）', 'A', '迷ったらMSTR。2021年以降、6か月後にMSTRがCOINを上回った割合63%'),
      (() => { const dd60 = sym => { const v = S.stocks[sym] && S.stocks[sym].vals; if (!v || v.length < 60) return NaN; const a = v.slice(-60).map(x => x[1]); return a[a.length - 1] / Math.max(...a) - 1; }; const m = dd60('MSTR'), cc = dd60('COIN'); const side = ok(m) && ok(cc) ? (m < cc ? 'A' : 'B') : 'A';
        return V('気持ちの人（売られすぎ）', side, '直近60営業日の高値からの下げ：MSTR ' + pc(m, 0) + '・COIN ' + pc(cc, 0) + '。より投げられている方を拾う'); })()] }];
  // 票の重み：買い始めと1倍・2倍は、過去の検証で確かめた決まり（検証の人）を3票にする（合計7票、奇数）。1人1票だと、過去のサイクルで今のルールに勝ったのは5回中2回で、結果のぶれが大きかった（research/council_bt4.js）。銘柄は長い検証ができないので1人1票
  const wOf = (x, v) => (x.q !== 'MSTR系かCOIN系か' && /検証の人/.test(v.who)) ? 3 : 1;
  if (p4On()) D.splice(0, 1);
  const out = D.map(x => { const a = x.v.filter(v => v.side === 'A').reduce((t, v) => t + wOf(x, v), 0), tot = x.v.reduce((t, v) => t + wOf(x, v), 0), b = tot - a, win = a > b ? 'A' : 'B'; return Object.assign(x, { a, b, win }); });
  const qS = out.find(x => x.q === 'MSTR系かCOIN系か'), newC = qS && qS.win === 'A' ? 'MSTR' : 'COIN'; if (S.council !== newC) { S.council = newC; setTimeout(() => { S.plan = buildPlan(); S.hold = holdAll(); render(); }, 0); }
  return '<section class="card qcard" id="c-council"><h2>5人の会議' + qBtn() + '</h2>' + (p4On() ? '<p class="sub" style="margin-top:0"><b>参考：あなたは11/23に、2倍で持つと決めています。12/13からは、中期20未満で1倍へ、75以上で2倍へ戻します。下の会議の結果より、その決まりを優先します。</b></p>' : '') + '<p class="sub" style="margin-top:0">大事な判断は、見る物差しの違う5人に意見を出させて、多い方に決めます。買い始めと1倍・2倍は、過去のデータで確かめた決まりを持つ「検証の人」を3票（合計7票）にしています。銘柄は1人1票です。どちらも奇数なので必ず決まります。</p>' +
    out.map(x => '<div class="cq"><div class="row"><b>' + esc(x.q) + '</b><b class="' + (x.win === 'A' ? 'v-buy' : 'v-wait') + '">' + esc(x.win === 'A' ? x.A : x.B) + '（' + Math.max(x.a, x.b) + '対' + Math.min(x.a, x.b) + '）</b></div><details class="more-in"><summary>5人の意見</summary><ul class="cv">' + x.v.map(v => '<li class="' + (v.side === x.win ? 'win' : 'lose') + '"><b>' + esc(v.who) + '</b><span>' + esc(v.side === 'A' ? x.A : x.B) + (wOf(x, v) > 1 ? '（' + wOf(x, v) + '票）' : '') + '</span><small>' + esc(v.why) + '</small></li>').join('') + '</ul></details></div>').join('') +
    '<p class="sub">票の差が小さいときは、負けた側の心配も残っているということです。' + (p4On() ? '' : '「状況で選ぶ」設定のとき、新しく買う銘柄はこの会議の結果に従います（今日やることの指値も同じ銘柄）。') + '会議の結果は毎朝9時の確定データで出し直します。</p></section>';
}
function miniGrid() { // 1か所で全部見えるように：大事な数字を小さな札で並べる（緑＝買いの材料、赤＝注意、灰＝参考）
  const R = []; const add = (go, name, val, tone, note) => R.push('<button class="mini m-' + tone + '" data-go="' + go + '"><span class="mn">' + name + '</span><b class="num">' + val + '</b><span class="mt">' + note + '</span></button>');
  const f1 = S.d && S.d.c.length > 30 ? (fcPath(S.d.c.length - 1) || [])[0] : null, c0 = S.d ? S.d.c[S.d.c.length - 1] : NaN;
  { const fw = fcAt(S.d.c.length - 1, 's'); if (fw) add('dir', '1週間の向き', fw.up >= 0.56 ? '上がりやすい' : fw.up <= 0.44 ? '下がりやすい' : '五分五分', fw.up >= 0.56 ? 'g' : fw.up <= 0.44 ? 'r' : 'n', '似た状況で上がった割合 ' + Math.round(fw.up * 100) + '%'); }
  if (S.bg && S.cyc && (S.cyc.phase === 'bottom' || S.cyc.phase === 'recover' || S.cyc.phase === 'down')) add('where', '底らしさ', Math.round(S.bg.g * 100) + '%', S.bg.g >= 0.7 ? 'g' : 'n', S.bg.g >= 0.7 ? '底の水準（70%以上）' : S.bg.g >= 0.5 ? '底に近い' : '底の水準からは遠い');
  if (S.cyc) add('where', 'サイクル', S.cyc.name, 'n', '半減期から' + S.cyc.day + '日目');
  if (f1) add('soon', '明日の幅', kfmt(c0 * (1 + f1.q10)) + '〜' + kfmt(c0 * (1 + f1.q90)), 'n', '10回に8回はこの中');
  const wr = S.bg && S.bg.parts.find(x => /週足RSI/.test(x.nm)); if (wr) add('bottom', '売られすぎ（週足RSI）', wr.now, +wr.now <= 35 ? 'g' : 'n', +wr.now <= 35 ? '過去の底と同じ水準' : '底の水準ではない');
  const fg = S.oc && S.oc.fng && S.oc.fng.length ? S.oc.fng[S.oc.fng.length - 1][1] : null; if (fg != null) add('bottom', '恐怖指数', fg, 'n', (fg <= 25 ? '極度の恐怖' : fg >= 75 ? '極度の強欲' : '中間') + '・参考（効き目なし）');
  const zA = (S.zones && S.zones.above || []).map(z => z.items.filter(x => x.kind !== 'opt')).filter(a => a.length)[0], zB = (S.zones && S.zones.below || []).map(z => z.items.filter(x => x.kind !== 'opt')).filter(a => a.length)[0];
  if (zA) { const p = zA.reduce((a, x) => a + x.p, 0) / zA.length; add('dir', '上の節目', kfmt(p), 'r', pc(p / S.price - 1) + '・上がってもここで止まりやすい'); }
  if (zB) { const p = zB.reduce((a, x) => a + x.p, 0) / zB.length; add('dir', '下の節目', kfmt(p), 'g', pc(p / S.price - 1) + '・下げが止まりやすい'); }
  if (S.rt && (S.rt.retest || S.rt.broke)) add('dir', '分かれ目', kfmt(S.rt.level), S.price < S.rt.level ? 'r' : 'n', S.price < S.rt.level ? '今は下・割れたまま（一段下げの形）' : '今は上・終値で割るかを見る');
  const ef = etfState(); if (ef) add('soon', 'ETF（20日）', (ef.s20 < 0 ? '-' : '+') + '$' + (Math.abs(ef.s20) / 1000).toFixed(1) + 'B', ef.s20 < 0 ? 'r' : 'g', (ef.s20 < 0 ? '売りが続いている・' : '買いが続いている・') + '2024年以降で下から' + pc(ef.rank, 0, false));
  const mm = S.R.hz.m.pct; if (ok(mm)) add('today', '中期の判定', Math.round(mm), mm >= 75 ? 'g' : mm < 20 ? 'r' : 'n', mm >= 75 ? '上向きを確認（2倍で持つ水準）' : mm < 20 ? 'まだ下げの流れ・2倍は1倍に替える水準' : '20未満で1倍へ・75以上で上向きの確認');
  const now = Date.now(), ev = allEvents().filter(e => e.t > now && e.impact >= 3).sort((a, b) => a.t - b.t)[0]; if (ev) add('events', '次の大きな発表', md(ev.t), 'n', ev.title.replace(/（.*?）/g, '')); else add('events', '次の大きな発表', '—', 'r', '予定の一覧が切れています');
  return '<section class="minis">' + R.join('') + '</section><p class="mini-key"><span class="nw"><span class="mk g"></span>追い風（上がる材料）</span> <span class="nw"><span class="mk r"></span>向かい風（下がる材料・急がない）</span> <span class="nw"><span class="mk n"></span>どちらでもない</span> <span class="nw">タップでくわしく</span></p>';
}
function alarmBanner() { // 買った玉のどれかにアラームが出ていたら、画面の一番上に出す
  const al = (S.hold || []).filter(h => h.alarm); if (!al.length) return '';
  return '<section class="alarm-top" role="alert"><b>アラーム ' + al.length + '件</b><ul>' + al.map(h => '<li><b>' + h.p.sym + '</b>（' + kindName(h.p) + (h.p.date ? ' ' + esc(h.p.date.slice(5).replace('-', '/')) : '') + '、買値 ' + usd2(h.p.cost) + '）：' + esc(h.alarm) + '</li>').join('') + '</ul></section>';
}
function holdCards() {
  const hs = S.hold || []; if (!hs.length) return '';
  return '<h2 class="sec">買った玉</h2>' + hs.map(h => {
    if (h.p.kind === 'cash') { const [lb, cl] = HOLD[h.a]; return '<div class="plan-stock"><div class="row"><b class="sym">' + usd(h.cash) + '<small>' + esc(h.p.sym) + 'を売ったお金' + (h.p.date ? '・' + esc(h.p.date.slice(5).replace('-', '/')) : '') + '</small></b><b class="' + cl + ' plan-v">' + lb + '</b></div><p class="sub" style="margin-top:4px">' + esc(h.why.join('。')) + '</p>' + (h.a === 'reinvest' && ok(h.undNow) ? '<dl class="kv"><dt>' + h.und + ' の今の目安</dt><dd class="num">' + usd2(h.undNow) + '（約' + Math.floor(h.cash / h.undNow) + '株）</dd></dl>' : '') + '<p class="sub">買ったら、この記録を削除して、買った株を記録してください。</p></div>'; }
    const [lab, cls] = h.a === 'switch' && h.p.keep2x && !p4On() ? ['2倍のまま（あなたの判断）', 'v-wait'] : HOLD[h.a], e = ETF[h.p.sym], kv = [], kn = kindName(h.p);
    if (h.line && ok(h.line.px)) kv.push([h.line.label, usd2(h.line.px) + (ok(h.line.btc) ? '（BTC ' + usd(h.line.btc) + '）' : '')]);
    if (ok(h.now)) { kv.push(['いまの目安 / 買値', usd2(h.now) + ' / ' + usd2(h.p.cost)]); kv.push(['損益', pc(h.pl) + (h.plUsd != null ? '（' + (h.plUsd < 0 ? '-' : '+') + '$' + Math.abs(Math.round(h.plUsd)).toLocaleString('en-US') + '）' : '')]); }
    if (ok(h.lim)) kv.push(['買い足しの指値', usd2(h.lim)]);
    if (h.days != null) kv.push(['持っている日数', h.days + '日']);
    if (h.decay != null) kv.push(['2倍の計算との差', pc(h.decay) + (h.decay < 0 ? '（目減り）' : '')]);
    if (h.need != null) kv.push(['買値に戻るには', e.und + 'が ' + pc(h.need) + (h.undNeed ? '（' + usd2(h.undNeed) + '）' : '') + ' 以上']);
    return '<div class="plan-stock' + (h.alarm ? ' alarm' : '') + '"><div class="row"><b class="sym">' + h.p.sym + '<small>' + kn + (h.p.date ? '・' + esc(h.p.date.slice(5).replace('-', '/')) : '') + '</small></b><b class="' + cls + ' plan-v">' + lab + '</b></div>' + (h.alarm ? '<p class="alarm-t">アラーム：' + esc(h.alarm) + '</p>' : '') + '<dl class="kv">' + kv.slice(0, 3).map(l => '<dt>' + l[0] + '</dt><dd class="num">' + l[1] + '</dd>').join('') + '</dl><details class="more-in"><summary>理由と詳しい数字</summary><p class="sub" style="margin-top:4px">' + esc(h.why.join('。')) + '</p><dl class="kv">' + kv.slice(3).map(l => '<dt>' + l[0] + '</dt><dd class="num">' + l[1] + '</dd>').join('') + '</dl>' + (h.need != null && e.L > 1 ? '<p class="sub">「買値に戻るには」は目減りを無視した最低ラインです。時間がかかるほど、必要な上昇は大きくなります。</p>' : '') + '</details>' + (h.a === 'switch' && !p4On() ? (h.p.keep2x ? '<button class="link" data-keep="' + h.i + '">2倍のまま持つのをやめる（合図を出し直す）</button>' : '<button class="link" data-keep="' + h.i + '">理解したうえで2倍のまま持つ（毎日の合図を止める）</button>') : '') + '</div>';
  }).join('');
}
function cycleStrip() {
  const c = S.cyc; if (!c) return '';
  const act = { up: '持つ時期', top: '売っていく時期', down: '買わない時期', bottom: '仕込む時期', recover: '持つ時期' }[c.phase];
  return '<p class="cyc"><b>サイクル：' + c.name + '（' + act + '）</b><span class="num">' + c.day + '日目' + (c.phase === 'bottom' || c.phase === 'down' ? '・底値圏の条件 ' + c.score + '/3' : '') + '</span></p>';
}
function cycleCard() {
  const c = S.cyc; if (!c) return '';
  const rows = c.cyc.map(x => '<tr><th>' + new Date(x.h).getUTCFullYear() + '年</th><td class="num">' + x.peakDay + '</td><td class="num">' + x.lowDay + (x.done ? '' : '※') + '</td><td class="num">' + pc(x.dd, 0) + '</td></tr>').join('');
  const nh = exitBase(c), f = t => { const d = new Date(t); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月'; };
  return '<section class="card"><div class="row"><h2>ビットコインのサイクル</h2><b class="' + ({ bottom: 'v-buy', recover: 'v-buy', up: 'v-buy', top: 'v-wait', down: 'v-avoid' }[c.phase]) + '">' + c.name + '</b></div>' +
    '<h3>' + (c.phase === 'up' || c.phase === 'top' ? '天井圏の条件' : '底値圏に入る条件') + '（' + c.checks.filter(x => x.ok).length + '/' + c.checks.length + '）</h3><ul class="why2">' + c.checks.map(x => '<li class="' + (x.ok ? 'up' : 'dn') + ' chk">' + esc(x.text) + '</li>').join('') + '</ul><p class="sub">「底値圏に入ったか」の条件です。底を付けたかどうかは、判定タブの「今どこ？」で、もっと厳しい物差しで見ています。</p>' +
    '<table class="tbl"><thead><tr><th>半減期</th><th>天井（日目）</th><th>底（日目）</th><th>下落率</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<p class="sub">日数は半減期から数えた日数。※は今のサイクルのここまでの安値で、まだ確定していません。</p><h3>出口の目安</h3><ul class="exit"><li>' + (c.day < 600 ? '今のサイクルの半減期（' + f(nh) + '）' : '次の半減期（' + f(nh) + 'ごろの見込み）') + 'から400〜550日目、' + f(nh + 400 * DAY) + '〜' + f(nh + 550 * DAY) + 'ごろに分けて売る</li><li>その時期に入ってからBTCが200日線を2週間下回ったら、残りも売る</li><li>レバレッジETFは天井を過ぎて持たない。過去の検証では、売らなかった場合に利益の大半が消えました</li></ul>' +
    '<p class="sub">時期の区切りは、半減期から400日目まで上昇期、600日目まで天井圏、750日目まで下落期、1000日目まで底値圏、その後が回復期です。過去3回のサイクルだけが根拠で、上昇幅は回を追うごとに小さくなっています。次も同じになる保証はありません。</p></section>';
}
// 指数からの除外：発表から実施日の翌営業日までは、その銘柄を新しく買わない（研究では、除外の売り圧力は一時的で、実施後に一部戻る。research/events.py）
const INDEX_EVENTS = [{ sym: 'MSTR', name: 'MSCI USA指数からの除外', ann: Date.UTC(2026, 10, 11), until: Date.UTC(2026, 10, 30, 14, 30), effT: Date.UTC(2026, 10, 30, 21), eff: '11/30の引け' }];
function indexDay(und) { const now = Date.now(); return INDEX_EVENTS.find(x => x.sym === und && now >= x.until && now < x.effT + 3 * DAY) || null; }   // 実施日の取引時間〜その後3日：売りの受け手になれる時間
function indexBlock(und) { const now = Date.now(); return INDEX_EVENTS.find(x => x.sym === und && now >= x.ann && now < x.until) || null; }
function pickStock() {
  const A = S.stocks.MSTR && S.stocks.MSTR.an, B = S.stocks.COIN && S.stocks.COIN.an; if (!A || !B) return null;
  const sc = { MSTR: 0, COIN: 0 }, why = [], pz = pairZ(), ph = S.cyc ? S.cyc.phase : null;
  // 割安・割高は、その銘柄で実際に効いていたか（全期間と直近2年の両方）を毎回確かめてから点数にする
  [['MSTR', A, 'COIN'], ['COIN', B, 'MSTR']].forEach(([k, an, other]) => {
    const r = an.rel; if (!ok(an.rz) || !r) return;
    const f = x => pc(x.mean) + '、' + x.n + '日';
    if (an.rz <= -1.5) {
      if (r.lo.n >= 30 && r.lo2.n >= 15 && r.lo.mean > 0 && r.lo2.mean > 0) { sc[k] += 2; why.push({ s: k, t: k + 'がBTCに対して割安（' + an.rz.toFixed(1) + 'σ）。同じ状況の後3か月は、BTCを上回っていました（全期間 ' + f(r.lo) + '／直近2年 ' + f(r.lo2) + '）' }); }
      else why.push({ s: null, t: k + 'もBTCに対して割安（' + an.rz.toFixed(1) + 'σ）ですが、その後BTCを上回る傾向が安定していないため、材料にしていません（全期間 ' + f(r.lo) + '／直近2年 ' + f(r.lo2) + '）' });
    }
    if (an.rz >= 1.5) {
      if (r.hi.n >= 30 && r.hi.mean < 0 && (r.hi2.n < 15 || r.hi2.mean < 0)) { sc[k] -= 2; why.push({ s: other, t: k + 'がBTCに対して割高（+' + an.rz.toFixed(1) + 'σ）。同じ状況の後3か月は、BTCに負けていました（全期間 ' + f(r.hi) + '）' }); }
      else why.push({ s: null, t: k + 'はBTCに対して割高（+' + an.rz.toFixed(1) + 'σ）ですが、その後の傾向が安定していないため、材料にしていません' });
    }
  });
  if (ok(pz) && pz >= 1) { sc.COIN += 1; why.push({ s: 'COIN', t: 'MSTRがCOINに対して割高（+' + pz.toFixed(1) + 'σ）' }); }
  if (ok(pz) && pz <= -1) { sc.MSTR += 1; why.push({ s: 'MSTR', t: 'MSTRがCOINに対して割安（' + pz.toFixed(1) + 'σ）' }); }
  // 指数からの除外は避けない。売りが集まる実施日は、指値で待ち構える（ladderOrders）
  if (ph === 'bottom' || ph === 'recover' || ph === 'up') { sc.MSTR += 1; why.push({ s: 'MSTR', t: 'サイクルの上昇局面では、MSTRの方が大きく動きます（前回の底からBTC天井まで MSTR +2188%、COIN +836%）' }); }
  ['MSTR', 'COIN'].forEach(k => { const an = k === 'MSTR' ? A : B, b = an.bt.l; if (b && b.sig.n >= 30 && ok(b.sig.mean) && ok(b.all.mean)) { if (b.sig.mean > b.all.mean) { sc[k] += 1; why.push({ s: k, t: k + 'は長期の買い判定が当たっている（買い判定の日の平均 ' + pc(b.sig.mean) + '、全日 ' + pc(b.all.mean) + '）' }); } } });
  // 手持ち
  const ex = { MSTR: 0, COIN: 0 }; let haveQty = false, lossy = [];
  (S.hold || []).forEach(h => { const e = ETF[h.p.sym]; if (e.L < 0) return; if (h.p.qty && ok(h.now)) { ex[e.und] += h.p.qty * h.now * Math.abs(e.L); haveQty = true; } if (h.pl <= -0.4) lossy.push(h.p.sym); });
  const tot = ex.MSTR + ex.COIN, hold = [];
  let tilt = null;
  if (haveQty && tot > 0) { const sh = ex.MSTR / tot; if (sh >= 0.7) tilt = 'COIN'; else if (sh <= 0.3) tilt = 'MSTR'; hold.push('手持ちのレバレッジ込みの金額は MSTR系 ' + pc(sh, 0, false) + '、COIN系 ' + pc(1 - sh, 0, false) + '。' + (tilt ? '偏っているので、新しく買うなら ' + tilt + '系で偏りを減らせます' : '偏りは大きくありません')); }
  else if ((S.hold || []).length) hold.push('保有銘柄に株数を入れると、どちらに偏っているかも見ます');
  if (lossy.length) hold.push(lossy.join('・') + 'は含み損が大きいですが、それを理由に同じ銘柄を選ぶことはしていません。取り返しやすさは、どちらを買っても変わらないためです');
  const diff = sc.MSTR - sc.COIN;
  let pick = diff >= 2 ? 'MSTR' : diff <= -2 ? 'COIN' : 'even';   // 互角のときは MSTR（サイクルの上昇局面での伸びが大きかった）
  let final = pick;
  // 手持ちの偏りで選び直すことはしない（利用者の方針）
  return { pick, final, sc, why, hold, tilt };
}
function pickCard() {
  const k = S.pick; if (!k) return '';
  const skip = S.plan && S.plan.a === 'skip', lev = { MSTR: 'MSTU', COIN: 'CONL' };
  const fin = k.final === 'even' ? 'MSTR' : k.final, title = fin + '（' + lev[fin] + '）';
  const li = k.why.map(w => '<li class="' + (w.s === 'MSTR' ? 'pm' : w.s === 'COIN' ? 'pc' : 'pn') + '">' + (w.s ? '<b>' + w.s + '</b> ' : '') + esc(w.t) + '</li>').join('');
  return '<section class="card"><div class="row"><h2>' + (skip ? '買うときに選ぶなら' : 'どっちを買うか') + '</h2><b class="v-buy">' + title + '</b></div>' +
    '<p class="sub" style="margin-top:4px">点数：MSTR ' + k.sc.MSTR + ' ／ COIN ' + k.sc.COIN + (k.final === 'even' ? '（差が2点未満なので、サイクルの上昇局面で伸びが大きかったMSTRにしています）' : '') + '</p>' +
    '<ul class="why3">' + li + '</ul>' + '' +
    '<p class="sub">差が2点以上なら点の高い方、それ未満ならMSTRです。手持ちの銘柄やバランスは見ていません。新しく買う日、2倍から1倍に乗り換える日、1倍から2倍に戻す日に、その日の結果で銘柄を決めます。割安・割高は、株価とBTCの比率が直近90日の平均からどれだけ離れているかです。割安・割高を点数に入れるのは、過去の全期間と直近2年の両方で実際に効いていた場合だけで、開くたびに確かめ直しています。</p></section>';
}
const PLAN = { buy: ['買う', 'v-buy'], limit: ['指値で待つ', 'v-wait'], skip: ['買わない', 'v-avoid'], trial: ['試し買い', 'v-wait'], exit: ['試し分を撤退', 'v-avoid'], ladder: ['買い下がりを始める', 'v-buy'] };
function planLabel(a) {
  if (a !== 'buy') return PLAN[a][0];
  const v = S.plan && S.plan.kind === 'add' ? '買い足す' : '買う';
  const now = Date.now(), reg = usSegments(now, 12).find(x => x.k === 'reg'); if (!reg) return v;
  if (reg.live) return 'いま' + v;
  const hrs = (reg.s - now) / 36e5;
  return hrs <= 14 ? '今夜' + v : mdw(reg.s) + 'の取引で' + v;
}

/* ---------- live log (forward verification) ---------- */
function writeLog() {
  if (!S.freshDaily || S.stale > 1.5) return;   // 保存データや古いデータからは記録しない
  const d = S.d, n = d.c.length, key = dkey(d.t[n - 1]), log = LS.get('log', []);
  const old = log.find(x => x.k === key);
  const liq = S.liq || {}, opt = S.opt || {};
  const pct = {}, act = {}; E.HORIZONS.forEach(h => { pct[h.k] = Math.round(S.R.hz[h.k].pct); act[h.k] = S.act[h.k].a; });
  const pl = S.plan, sp = {}; if (pl) Object.keys(pl.stocks).forEach(sym => { const x = pl.stocks[sym]; sp[sym] = { a: x.a, px: +x.now.toFixed(2), lim: ok(x.lim) ? +x.lim.toFixed(2) : null }; });
  const up = S.up && S.up.type !== 'neutral' ? { t: S.up.type, lid: ok(S.up.lidLv) ? Math.round(S.up.lidLv) : null, tg: ok(S.up.tgt) ? Math.round(S.up.tgt) : null } : null;
  const pk = S.pick ? S.pick.final : null;
  const hv = (S.hold || []).filter(h => ok(h.now)).map(h => ({ s: h.p.sym, a: h.a, px: +h.now.toFixed(2) }));
  const rec = { k: key, t: d.t[n - 1], px: d.c[n - 1], pct, act, pa: pl ? pl.a : null, sp, up, hv, pk, cy: S.cyc ? S.cyc.phase : null, lr: ok(liq.longRisk) && liq.ok ? liq.longRisk : null, sr: ok(liq.shortRisk) && liq.ok ? liq.shortRisk : null, fl: !!liq.flush, sk: ok(opt.skew) ? +opt.skew.toFixed(1) : null, pcr: ok(opt.pcrOI) ? +opt.pcrOI.toFixed(2) : null, rt: S.rt ? (S.rt.broke ? 'broke' : S.rt.retest ? 'retest' : null) : null, bg: S.bg ? Math.round(S.bg.g * 100) : null, st: (() => { try { return stageOf().k; } catch (e) { return null; } })(), bo: S.bo ? { zl: S.bo.zone ? Math.round(S.bo.zone.lo) : null, zh: S.bo.zone ? Math.round(S.bo.zone.hi) : null, e1: S.bo.eta ? dkey(S.bo.eta.from) : null, e2: S.bo.eta ? dkey(S.bo.eta.to) : null } : null, ev: !!S.ev48, cbp: S.cbp && ok(S.cbp.gap) ? +S.cbp.gap.toFixed(5) : null };
  const pv = S.prov ? { a: S.prov.a, f: +S.prov.frac.toFixed(2), s: Math.round(S.prov.pct.s), m: Math.round(S.prov.pct.m), l: Math.round(S.prov.pct.l) } : null;
  if (pv) rec.pv = pv;
  if (!old) { log.push(rec); LS.set('log', log.slice(-900)); return; }
  // その日の最初の判定は書き換えない。取得できていなかった項目だけを後から埋める
  let ch = false;
  if (pv) { old.pv = pv; ch = true; }
  if ((!old.sp || !Object.keys(old.sp).length) && Object.keys(sp).length) { old.sp = sp; old.pa = rec.pa; ch = true; }
  if (!old.up && up && old.lr == null) { old.up = up; ch = true; }
  if (old.lr == null && rec.lr != null) { old.lr = rec.lr; old.sr = rec.sr; old.fl = rec.fl; ch = true; }
  if (old.sk == null && rec.sk != null) { old.sk = rec.sk; old.pcr = rec.pcr; ch = true; }
  if (!old.pk && pk) { old.pk = pk; ch = true; }
  if (!old.cy && rec.cy) { old.cy = rec.cy; ch = true; }
  const have = new Set((old.hv || []).map(x => x.s)); hv.forEach(x => { if (!have.has(x.s)) { (old.hv = old.hv || []).push(x); ch = true; } });
  if (ch) LS.set('log', log);
}
function evalLog() {
  const d = S.d, log = LS.get('log', []), idx = new Map(); for (let i = 0; i < d.t.length; i++) idx.set(dkey(d.t[i]), i);
  const res = { n: log.length, first: log.length ? log[0].t : null, hz: {}, risk: null };
  E.HORIZONS.forEach(h => {
    let buyN = 0, buyHit = 0, avN = 0, avHit = 0, pend = 0;
    log.forEach(x => { const i = idx.get(x.k); if (i == null || !x.act[h.k]) return; const j = i + h.d; if (j >= d.c.length) { pend++; return; } const r = d.c[j] / d.c[i] - 1, a = x.act[h.k]; if (a === 'buy' || a === 'try') { buyN++; if (r > 0) buyHit++; } else if (a === 'avoid') { avN++; if (r < 0) avHit++; } });
    res.hz[h.k] = { buyN, buyHit, avN, avHit, pend };
  });
  const hi = [], lo = [];
  log.forEach(x => { const i = idx.get(x.k); if (i == null || x.lr == null || i + 7 >= d.c.length) return; (x.lr >= 65 ? hi : lo).push(d.c[i + 7] / d.c[i] - 1); });
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  if (hi.length >= 5 && lo.length >= 5) res.risk = { hiN: hi.length, hi: mean(hi), loN: lo.length, lo: mean(lo) };
  return res;
}

/* ---------- stocks ---------- */
function pairZ() {
  const a = S.stocks.MSTR && S.stocks.MSTR.an, b = S.stocks.COIN && S.stocks.COIN.an; if (!a || !b) return NaN;
  const ds = [...a.vmap.keys()].filter(k => b.vmap.has(k)).sort().slice(-90); if (ds.length < 60) return NaN;
  const r = ds.map(k => Math.log(a.vmap.get(k) / b.vmap.get(k))), mu = r.reduce((x, y) => x + y, 0) / r.length, sd = Math.sqrt(r.reduce((x, y) => x + (y - mu) ** 2, 0) / r.length);
  return sd > 0 ? (r[r.length - 1] - mu) / sd : NaN;
}
function computeStocks() {
  const d0 = S.d, idx = new Map(); for (let i = 0; i < d0.t.length; i++) idx.set(dkey(d0.t[i]), i);
  // 米国株の終値（21時UTC）が出た時点では、同じ日付のBTC日足はまだ確定していない。その日はBTCの現在値で対応させる
  const n0 = d0.c.length, nextKey = dkey(d0.t[n0 - 1] + DAY), ext = S.stale < 1 && ok(S.price);
  const d = { c: ext ? Float64Array.from([...d0.c, S.price]) : d0.c }; if (ext) idx.set(nextKey, n0);
  ['MSTR', 'COIN'].forEach(sym => {
    const st = S.stocks[sym]; if (!st || !st.vals) return;
    const v = st.vals.filter(x => idx.has(x[0])), m = v.length; if (m < 120) { st.an = null; return; }
    const sc = Float64Array.from(v, x => x[1]), bi = v.map(x => idx.get(x[0]));
    const rs = [], rb = [];
    for (let i = Math.max(1, m - 90); i < m; i++) { rs.push(Math.log(sc[i] / sc[i - 1])); rb.push(Math.log(d.c[bi[i]] / d.c[bi[i - 1]])); }
    const mu = a => a.reduce((s, x) => s + x, 0) / a.length, ms = mu(rs), mb = mu(rb);
    let cov = 0, vb = 0, vs = 0; for (let i = 0; i < rs.length; i++) { cov += (rs[i] - ms) * (rb[i] - mb); vb += (rb[i] - mb) ** 2; vs += (rs[i] - ms) ** 2; }
    const beta = cov / vb, corr = cov / Math.sqrt(vb * vs);
    const ratio = []; for (let i = Math.max(0, m - 90); i < m; i++) ratio.push(Math.log(sc[i] / d.c[bi[i]]));
    const rm = mu(ratio), rsd = Math.sqrt(mu(ratio.map(x => (x - rm) ** 2))), rz = rsd > 0 ? (ratio[ratio.length - 1] - rm) / rsd : NaN;
    const r14 = E.rsi(sc, 14), s50 = E.sma(sc, 50), s200 = E.sma(sc, 200);
    const bt = {};
    E.HORIZONS.forEach(h => {
      const td = Math.round(h.d * 252 / 365), pctA = S.R.hz[h.k].sc.pct, all = [], sig = [], av = [];
      for (let i = 0; i + td < m; i++) { const p = pctA[bi[i] - 1]; if (!ok(p)) continue; const r = sc[i + td] / sc[i] - 1; all.push(r); if (p >= E.TH.try_) sig.push(r); else if (p < E.TH.wait) av.push(r); }
      bt[h.k] = { td, all: E.summarize(all), sig: E.summarize(sig), avoid: E.summarize(av) };
    });
    // BTCに対する割安・割高（90日）の後、63営業日でBTCをどれだけ上回ったか
    const rel = { lo: [], hi: [], lo2: [], hi2: [] }, lrb = Array.from(sc, (x, i) => Math.log(x / d.c[bi[i]]));
    for (let i = 90; i + 63 < m; i++) {
      let s1 = 0, s2 = 0; for (let j = i - 89; j <= i; j++) { s1 += lrb[j]; s2 += lrb[j] * lrb[j]; }
      const mu9 = s1 / 90, sd9 = Math.sqrt(Math.max(0, s2 / 90 - mu9 * mu9)); if (!(sd9 > 0)) continue;
      const z = (lrb[i] - mu9) / sd9, r = (sc[i + 63] / sc[i]) / (d.c[bi[i + 63]] / d.c[bi[i]]) - 1;
      if (z <= -1.5) { rel.lo.push(r); if (i >= m - 504 - 63) rel.lo2.push(r); } else if (z >= 1.5) { rel.hi.push(r); if (i >= m - 504 - 63) rel.hi2.push(r); }
    }
    Object.keys(rel).forEach(k => { rel[k] = E.summarize(rel[k]); });
    // 換算の誤差：直近2年、その時点で分かっていたベータで「BTCの動き×ベータ」を当てはめたときの、実際の終値とのずれ（平均）
    let errSum = 0, errN = 0;
    { const R1 = [], B1 = []; for (let i = 1; i < m; i++) { R1.push(Math.log(sc[i] / sc[i - 1])); B1.push(Math.log(d.c[bi[i]] / d.c[bi[i - 1]])); }
      for (let i = Math.max(90, R1.length - 504); i < R1.length; i++) { let a = 0, b = 0, ab = 0, bb = 0; for (let j = i - 90; j < i; j++) { a += R1[j]; b += B1[j]; } a /= 90; b /= 90; for (let j = i - 90; j < i; j++) { ab += (R1[j] - a) * (B1[j] - b); bb += (B1[j] - b) ** 2; } if (!(bb > 0)) continue; errSum += Math.abs(Math.exp(ab / bb * B1[i]) - Math.exp(R1[i])); errN++; } }
    const estErr = errN >= 100 ? errSum / errN : NaN;
    // 株の終値が付いた時刻（米国東部16時、短縮日は13時）のBTC価格。1時間足があればそれを使い、なければ日足の終値で代用
    let btcAt = d.c[bi[m - 1]];
    { const base = Date.parse(v[m - 1][0] + 'T00:00:00Z'), off = nyDST(base + 15 * 36e5) ? 4 : 5, ct = base + ((US_HALF.includes(v[m - 1][0]) ? 13 : 16) + off) * 36e5, hv = S.hourly && S.hourly.get(ct - 36e5); if (ok(hv)) btcAt = hv; }
    st.an = { rel, vmap: new Map(v), px: sc[m - 1], date: v[m - 1][0], chg: sc[m - 1] / sc[m - 2] - 1, beta, corr, rz, rsi: r14[m - 1], s50: s50[m - 1], s200: s200[m - 1], bt, btcAt, estErr };
  });
}

/* ================= refresh ================= */
async function refreshAll() {
  if (S.loading) return; S.loading = true; S.fatal = null; renderTop();
  S.freshDaily = false;
  try { const dd = await loadDaily(); setData(dd.rows, dd.src, dd.at); S.freshDaily = !!dd.live; } catch (e) { if (!S.d) S.fatal = e.message; }
  const mark = (k, name, p, okNote, ngNote) => p.then(v => { S.status[k] = { ok: true, name, note: typeof okNote === 'function' ? okNote(v) : okNote }; return v; }, () => { S.status[k] = { ok: false, name, note: ngNote }; return null; });
  const tasks = [
    mark('opt', 'オプション', loadOptions(), v => 'Deribit、' + v.list.length + '銘柄', 'Deribit から取得できません。オプション関連は非表示です').then(v => { S.optRaw = v || null; }),
    mark('dvol', 'インプライドボラ履歴', loadDvol(), v => 'Deribit DVOL、' + Object.keys(v).length + '日分', '取得できません（スコアには使っていません）').then(v => { if (v) S.dvol = v; else S.dvol = Object.keys(LS.get('dvol', {})).length ? LS.get('dvol', {}) : null; }),
    mark('fund', '資金調達率の履歴', loadFunding(), v => 'Binance先物、' + Object.keys(v.days).length + '日分', '取得できません（スコアには使っていません。清算の予兆だけに使います）').then(v => { if (v) S.fund = v; else { const c = LS.get('fund', null); S.fund = c && c.last ? c : null; } }),
    mark('fut', '建玉・ロングショート比', loadFutures(), v => 'Binance先物' + (v.oi ? '、直近30日' : '（建玉履歴なし）'), '').then(async v => {
      if (v) { S.fut = v; return; }
      try { S.fut = await loadDeribitPerp(); S.status.fut = { ok: false, name: '建玉・ロングショート比', note: 'Binance先物に接続できません。Deribitの資金調達率のみ表示（清算の集中帯は推定不可）' }; }
      catch (e) { S.fut = null; S.status.fut = { ok: false, name: '建玉・ロングショート比', note: '取得できません。清算の予兆は表示できません' }; }
    })
  ];
  tasks.push(Promise.allSettled([loadOkx(), loadBybit()]).then(([a, b]) => {
    S.okx = a.status === 'fulfilled' ? a.value : null; S.bybit = b.status === 'fulfilled' ? b.value : null;
    const got = ['Binance先物'].concat(S.okx ? ['OKX'] : [], S.bybit ? ['Bybit'] : []), miss = [].concat(S.okx ? [] : ['OKX'], S.bybit ? [] : ['Bybit']);
    S.status.agg = { ok: !miss.length, name: '建玉の合算', note: got.join('・') + (miss.length ? '（' + miss.join('・') + ' は取得できず）' : '') };
  }));
  tasks.push(loadOnchain().then(v => { S.oc = v; S.status.oc = { ok: true, name: 'オンチェーン・恐怖指数', note: 'MVRV・マイナー収入・ハッシュレート・恐怖と強欲指数' }; }, () => { S.oc = null; S.status.oc = { ok: false, name: 'オンチェーン・恐怖指数', note: '取得できません。底らしさの一部が出ません' }; }));
  tasks.push(loadFxLive().then(v => { S.fxLive = v; }, () => { S.fxLive = null; }));
  tasks.push(loadTdLive().then(v => { S.tdLive = v; if (v) S.status.td = { ok: true, name: '米国株の今の値段（Twelve Data）', note: 'MSTU・CONL・ASST・MSTR・COIN。10分ごとに取り直し' }; }, e => { S.tdLive = null; if (S.cfg.tdKey) S.status.td = { ok: false, name: '米国株の今の値段（Twelve Data）', note: '取得できません：' + e.message }; }));
  tasks.push(loadLiveStocks().then(v => { S.live = v; S.status.live = { ok: true, name: '株価（リアルタイム）', note: 'MSTR・COINのトークン化株式（Gate、24時間）。MSTU・CONLはその動きの2倍で換算。指値の計算の基準は、米国の実際の最新の株価（取引時間外も含む、1時間ごと）' }; }, () => { S.live = null; S.status.live = { ok: false, name: '株価（リアルタイム）', note: '取得できません。BTCからの換算で表示します' }; }));
  tasks.push(loadRepoJson('nasdaq.json').then(v => { S.nas = v && v.rows ? v.rows : null; }, () => { S.nas = null; }));
  tasks.push(loadRepoJson('lines.json?v=' + Math.floor(Date.now() / 6e5)).then(v => { if (v && v.lines) v.lines = v.lines.filter(l => l.kind !== 'round'); S.lines = v; }, () => { S.lines = null; }));
  tasks.push(loadRepoJson('review.json').then(v => { S.review = v; }, () => { S.review = null; }));
  tasks.push(loadRepoJson('signal_log.json').then(v => { S.slog = v; }, () => { S.slog = null; }));
  tasks.push(loadRepoJson('etf_flows.json').then(v => { S.etff = v; S.status.etff = { ok: true, name: 'ETFの資金の出入り', note: '米国の現物ビットコインETF（Farside、毎日）' }; }, () => { S.etff = null; }));
  tasks.push(loadRepoJson('mnav.json').then(v => { S.mnav = v; }, () => { S.mnav = null; }));
  tasks.push(loadNews().then(v => { S.news = v; S.status.news = { ok: true, name: 'ニュース', note: 'MSTR・COIN・規制の見出し（毎日更新）' }; }, () => { S.news = null; S.status.news = { ok: false, name: 'ニュース', note: '取得できません' }; }));
  tasks.push(loadCoinbase().then(v => { S.cb = v; S.status.cb = { ok: true, name: 'コインベース・プレミアム', note: 'Coinbase BTC-USD' }; }, () => { S.cb = null; S.status.cb = { ok: false, name: 'コインベース・プレミアム', note: '取得できません' }; }));
  tasks.push(loadHourly().then(m => { S.hourly = m; }, () => { S.hourly = null; }));
  tasks.push(mark('long', '長期の価格履歴（サイクル用）', loadLong(), v => 'Bitstamp、' + v.length + '日分', '取得できません。サイクルの表示と長期要因は使えません').then(v => { if (v) S.longRows = v; else { const c = LS.get('long', null); S.longRows = c ? c.rows : null; } }));
  tasks.push((async () => {
    let repo = null; try { repo = await loadStockRepo(); } catch (e) { /* リポジトリ版がない */ }
    if (repo) S.etf = repo.symbols;
    for (const sym of ['MSTR', 'COIN']) {
      const v = repo && repo.symbols[sym];
      if (v && v.length > 120) { S.stocks[sym] = { vals: v }; const ld = v[v.length - 1][0]; S.stkLast = ld; S.stkSrc = '毎日自動取得（' + (repo.source || 'Yahoo Finance') + '、' + ld.slice(5).replace('-', '/') + ' の終値まで）'; continue; }
      if (S.cfg.tdKey) { try { S.stocks[sym] = { vals: await loadStock(sym) }; S.stkSrc = 'Twelve Data'; } catch (e) { S.stocks[sym] = { err: e.message }; } }
      else S.stocks[sym] = { err: '株価データがまだ用意されていません（毎日の自動取得を待っています）' };
    }
  })());
  tasks.push(loadRepoJson('quotes.json').then(v => { S.q = v && v.q ? v.q : null; S.qAt = v && v.at ? Date.parse(v.at) : NaN; S.status.quotes = S.q && Date.now() - S.qAt < 3 * DAY ? { ok: true, name: '株価の控え（時間外も含む）', note: md(S.qAt) + ' ' + hm(S.qAt) + ' の値' } : { ok: false, name: '株価の控え（時間外も含む）', note: S.q ? md(S.qAt) + ' で止まっています。ASSTの値段と「前の引けから」は古い値です' : '取得できません' }; }, () => { S.q = null; S.status.quotes = { ok: false, name: '株価の控え（時間外も含む）', note: '取得できません' }; }));
  tasks.push(jget('research/live.json?t=' + Math.floor(Date.now() / 6e5), 15000).then(v => { S.btcH = v && v.h1 ? v.h1 : null; S.liveAt = v && v.at ? Date.parse(v.at) : NaN; }, () => { S.btcH = null; }));
  await Promise.allSettled(tasks);
  { const er = ['MSTR', 'COIN'].filter(s => S.stocks[s] && S.stocks[s].err), old = S.stkLast ? (Date.now() - Date.parse(S.stkLast)) / DAY : 0;
    S.stkStale = !er.length && old > 5.5;
    S.status.stk = { ok: !er.length && !S.stkStale, name: '関連株（MSTR・COIN）', note: er.length ? er.join('・') + '：' + S.stocks[er[0]].err : S.stkSrc + (S.stkStale ? '。株価の自動取得が ' + Math.floor(old) + ' 日止まっています' : '') }; }
  try { compute(); calibrateAnchors(); } catch (e) { S.fatal = '計算中にエラーが起きました：' + e.message; }
  S.loading = false; S.at = Date.now(); render();
  setTimeout(() => { try { computeProv(); if (S.prov) { writeLog(); render(); } } catch (e) { S.prov = null; } }, 50);
}

/* ================= charts ================= */
const path = pts => pts.length ? 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') : '';
function logTicks(lo, hi, k) {
  const out = [], a = Math.log(lo), b = Math.log(hi);
  for (let i = 0; i < k; i++) { let v = Math.exp(a + (b - a) * (i + 0.5) / k); const mag = Math.pow(10, Math.floor(Math.log10(v)) - 1); v = Math.round(v / mag) * mag; if (!out.includes(v)) out.push(v); }
  return out;
}
function priceChart() {
  const d = S.d, n = d.c.length, N = Math.min(S.range, n), a = n - N, hz = S.R.hz[S.sel], fc = fcAt(n - 1, S.sel) || hz.fc, H = hz.sc.H, ind = S.R.ind, price = S.price;
  const fut = Math.max(H, Math.round(N * 0.1)), Wd = 360, Hh = 230, pl = 4, pr = 44, pt = 10, pb = 30;
  let lo = Infinity, hi = -Infinity; for (let i = a; i < n; i++) { lo = Math.min(lo, d.l[i]); hi = Math.max(hi, d.h[i]); }
  if (fc) { lo = Math.min(lo, price * (1 + fc.q10)); hi = Math.max(hi, price * (1 + fc.q90)); }
  const dv = S.opt && ok(S.opt.dvol) ? S.opt.dvol / 100 : NaN, sgm = ok(dv) ? dv * Math.sqrt(H / 365) : NaN;   // オプションが織り込む変動幅（年率）をH日に直す
  if (ok(sgm)) { lo = Math.min(lo, price * Math.exp(-2 * sgm)); hi = Math.max(hi, price * Math.exp(2 * sgm)); }
  const nz = z => { const it = z.items.filter(x => x.kind !== 'opt'); return it.length ? { mid: it.reduce((a, x) => a + x.p, 0) / it.length } : null; };
  const lvA = (S.zones && S.zones.above || []).map(nz).filter(Boolean).slice(0, 2), lvB = (S.zones && S.zones.below || []).map(nz).filter(Boolean).slice(0, 2);
  // トレンドの通り道：直近60日の終値の対数に直線を当て、その上下2標準偏差
  const TN = Math.min(60, N - 1), xs = [], ys = []; for (let i = n - TN; i < n; i++) { xs.push(i); ys.push(Math.log(d.c[i])); }
  const mxs = xs.reduce((a, b) => a + b, 0) / TN, mys = ys.reduce((a, b) => a + b, 0) / TN; let sxy = 0, sxx = 0; xs.forEach((x, k) => { sxy += (x - mxs) * (ys[k] - mys); sxx += (x - mxs) ** 2; });
  const tb = sxy / sxx, ta = mys - tb * mxs, tsd = Math.sqrt(ys.reduce((s2, y, k) => s2 + (y - (ta + tb * xs[k])) ** 2, 0) / TN), tr = (i, k) => Math.exp(ta + tb * i + k * tsd);
  const zs = [];
  lo *= 0.98; hi *= 1.02;
  const sy = v => pt + (Math.log(hi) - Math.log(v)) / (Math.log(hi) - Math.log(lo)) * (Hh - pt - pb), sx = i => pl + (i - a) / (N - 1 + fut) * (Wd - pl - pr);
  const line = arr => { const p = []; for (let i = a; i < n; i++) if (ok(arr[i])) p.push([sx(i), sy(arr[i])]); return path(p); };
  let g = '';
  logTicks(lo, hi, 4).forEach(v => { g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + sy(v).toFixed(1) + '" y2="' + sy(v).toFixed(1) + '" class="grid"/><text x="' + (Wd - pr + 4) + '" y="' + (sy(v) + 3).toFixed(1) + '" class="ax">' + kfmt(v) + '</text>'; });
  zs.forEach(z => { const y0 = sy(z.hi * 1.004), y1 = sy(z.lo * 0.996); g += '<rect x="' + pl + '" y="' + y0.toFixed(1) + '" width="' + (Wd - pr - pl) + '" height="' + Math.max(2, y1 - y0).toFixed(1) + '" class="zone"/>'; });
  if (fc) {
    const x0 = sx(n - 1), x1 = sx(n - 1 + H), y0 = sy(price), P = q => sy(price * (1 + q));
    g += '<polygon points="' + [x0, y0, x1, P(fc.q90), x1, P(fc.q10)].map(v => v.toFixed(1)).join(' ') + '" class="cone1"/>';
    g += '<polygon points="' + [x0, y0, x1, P(fc.q75), x1, P(fc.q25)].map(v => v.toFixed(1)).join(' ') + '" class="cone2"/>';
    g += '<line x1="' + x0.toFixed(1) + '" y1="' + y0.toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + P(fc.q50).toFixed(1) + '" class="med"/>';
    g += '<line x1="' + x0.toFixed(1) + '" x2="' + x0.toFixed(1) + '" y1="' + pt + '" y2="' + (Hh - pb) + '" class="nowl"/>';
  }
  [-2, 0, 2].forEach(k => { const i0 = n - TN, i1 = n - 1 + H; g += '<line x1="' + sx(i0).toFixed(1) + '" y1="' + sy(tr(i0, k)).toFixed(1) + '" x2="' + sx(i1).toFixed(1) + '" y2="' + sy(Math.max(lo, Math.min(hi, tr(i1, k)))).toFixed(1) + '" class="' + (k ? 'tr-b' : 'tr-c') + '"/>'; });
  lvA.forEach(z => { const y = sy(z.mid).toFixed(1); g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + y + '" y2="' + y + '" class="ln-warn"/><text x="' + (pl + 2) + '" y="' + (sy(z.mid) - 3).toFixed(1) + '" class="ax">上値 ' + kfmt(z.mid) + '</text>'; });
  lvB.forEach(z => { const y = sy(z.mid).toFixed(1); g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + y + '" y2="' + y + '" class="ln-buy"/><text x="' + (pl + 2) + '" y="' + (sy(z.mid) + 10).toFixed(1) + '" class="ax">下値 ' + kfmt(z.mid) + '</text>'; });
  if (ok(sgm)) { const x0 = sx(n - 1), x1 = sx(n - 1 + H); [1, 2, -1, -2].forEach(k => { g += '<line x1="' + x0.toFixed(1) + '" y1="' + sy(price).toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + sy(price * Math.exp(k * sgm)).toFixed(1) + '" class="' + (Math.abs(k) === 1 ? 'iv1' : 'iv2') + '"/>'; }); g += '<text x="' + (sx(n - 1 + H) + 2).toFixed(1) + '" y="' + (sy(price * Math.exp(2 * sgm)) + 3).toFixed(1) + '" class="ax">' + kfmt(price * Math.exp(2 * sgm)) + '</text><text x="' + (sx(n - 1 + H) + 2).toFixed(1) + '" y="' + (sy(price * Math.exp(-2 * sgm)) + 3).toFixed(1) + '" class="ax">' + kfmt(price * Math.exp(-2 * sgm)) + '</text>'; }
  g += '<path d="' + line(ind.s200) + '" class="ma200"/><path d="' + line(ind.s50) + '" class="ma50"/>';
  if (N <= 120) { const rowsD = []; for (let i = a; i < n; i++) rowsD.push([d.t[i], d.o[i], d.h[i], d.l[i], d.c[i]]); const st = (sx(n - 1) - sx(a)) / Math.max(1, N - 1); g += candles(rowsD, k => sx(a + k), sy, Math.max(1.5, st * 0.62)) + wickNote(rowsD, k => sx(a + k), sy, 0.03); }
  else g += '<path d="' + line(d.c) + '" class="px"/>';
  g += '<circle cx="' + sx(n - 1).toFixed(1) + '" cy="' + sy(price).toFixed(1) + '" r="3" class="dot"/>';
  // signal ribbon
  const pctA = hz.sc.pct; let run = null; const yb = Hh - pb + 4;
  const flush = (end) => { if (run && run.v !== 'na') g += '<rect x="' + sx(run.s).toFixed(1) + '" y="' + yb + '" width="' + Math.max(0.6, sx(end) - sx(run.s)).toFixed(1) + '" height="5" class="rb-' + run.v + '"/>'; };
  for (let i = a; i < n; i++) { const v = E.verdictOf(pctA[i]); if (!run || run.v !== v) { flush(i); run = { v, s: i }; } }
  flush(n - 1);
  const xl = [[a, ymd(d.t[a])], [n - 1, '現在']]; if (fc) xl.push([n - 1 + H, H + '日後']);
  xl.forEach((x, k) => { g += '<text x="' + sx(x[0]).toFixed(1) + '" y="' + (Hh - 4) + '" class="ax" text-anchor="' + (k === 0 ? 'start' : k === 1 ? 'end' : 'middle') + '">' + x[1] + '</text>'; });
  return '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="BTC価格、移動平均、過去の判定、予測レンジ">' + g + '</svg>';
}
function equityChart() {
  const sim = S.R.hz[S.sel].sim, n = sim.T.length; if (n < 10) return '';
  const Wd = 360, Hh = 170, pl = 4, pr = 44, pt = 8, pb = 18; let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { lo = Math.min(lo, sim.E[i], sim.B[i]); hi = Math.max(hi, sim.E[i], sim.B[i]); }
  const sy = v => pt + (Math.log(hi) - Math.log(v)) / (Math.log(hi) - Math.log(lo)) * (Hh - pt - pb), sx = i => pl + i / (n - 1) * (Wd - pl - pr), step = Math.max(1, Math.floor(n / 500));
  const ln = arr => { const p = []; for (let i = 0; i < n; i += step) p.push([sx(i), sy(arr[i])]); p.push([sx(n - 1), sy(arr[n - 1])]); return path(p); };
  let g = '';
  logTicks(lo, hi, 3).forEach(v => { g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + sy(v).toFixed(1) + '" y2="' + sy(v).toFixed(1) + '" class="grid"/><text x="' + (Wd - pr + 4) + '" y="' + (sy(v) + 3).toFixed(1) + '" class="ax">' + (v >= 10 ? v.toFixed(0) : v.toFixed(1)) + '倍</text>'; });
  g += '<path d="' + ln(sim.B) + '" class="ma200"/><path d="' + ln(sim.E) + '" class="px"/>';
  g += '<text x="' + pl + '" y="' + (Hh - 3) + '" class="ax">' + ymd(sim.T[0]) + '</text><text x="' + (Wd - pr) + '" y="' + (Hh - 3) + '" class="ax" text-anchor="end">' + ymd(sim.T[n - 1]) + '</text>';
  return '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="シグナルに従った場合と持ち続けた場合の資産推移">' + g + '</svg>';
}
function strikeChart() {
  const o = S.opt.main, price = S.price, ks = o.strikes.filter(k => k.K > price * 0.65 && k.K < price * 1.45 && (k.c + k.p) > 0); if (ks.length < 3) return '';
  const Wd = 360, Hh = 180, pl = 4, pr = 4, mid = 84, mx = Math.max(...ks.map(k => Math.max(k.c, k.p))), lo = ks[0].K, hi = ks[ks.length - 1].K;
  const sx = K => pl + 8 + (K - lo) / (hi - lo) * (Wd - pl - pr - 16), bw = Math.max(2, Math.min(10, (Wd - 24) / ks.length - 1.5));
  let g = '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + mid + '" y2="' + mid + '" class="grid"/>';
  ks.forEach(k => { const x = sx(k.K) - bw / 2; g += '<rect x="' + x.toFixed(1) + '" y="' + (mid - k.c / mx * 70).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + (k.c / mx * 70).toFixed(1) + '" class="bar-c"/><rect x="' + x.toFixed(1) + '" y="' + mid + '" width="' + bw.toFixed(1) + '" height="' + (k.p / mx * 70).toFixed(1) + '" class="bar-p"/>'; });
  const vline = (K, cls, label, up) => { if (K < lo || K > hi) return; const x = sx(K); g += '<line x1="' + x.toFixed(1) + '" x2="' + x.toFixed(1) + '" y1="10" y2="158" class="' + cls + '"/><text x="' + x.toFixed(1) + '" y="' + (up ? 8 : 168) + '" class="ax" text-anchor="middle">' + label + '</text>'; };
  vline(price, 'nowl', '現値', true); vline(o.maxPain, 'med', 'マックスペイン', false);
  g += '<text x="' + pl + '" y="178" class="ax">' + kfmt(lo) + '</text><text x="' + (Wd - pr) + '" y="178" class="ax" text-anchor="end">' + kfmt(hi) + '</text>';
  return '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="権利行使価格ごとの建玉。上がコール、下がプット">' + g + '</svg>';
}
function clusterChart() {
  const cl = S.liq.clusters; if (!cl || !cl.all.length) return '';
  const price = S.price, rows = []; for (let k = -15; k < 15; k++) rows.push({ k, L: 0, S: 0 });
  cl.all.forEach(x => { const k = Math.floor((x.p / price - 1) * 100); if (k >= -15 && k < 15) rows[k + 15][x.side] += x.w; });
  const mx = Math.max(...rows.map(r => Math.max(r.L, r.S))) || 1, Wd = 360, rh = 6, Hh = 30 * rh + 16, pl = 60;
  let g = '';
  rows.forEach((r, i) => { const y = 8 + (29 - i) * rh, w = (r.k < 0 ? r.L : r.S) / mx * (Wd - pl - 8); if (w > 0.3) g += '<rect x="' + pl + '" y="' + y + '" width="' + w.toFixed(1) + '" height="' + (rh - 1.5) + '" class="' + (r.k < 0 ? 'bar-p' : 'bar-c') + '"/>'; });
  [-15, -10, -5, 0, 5, 10, 15].forEach(p => { const y = 8 + (15 - p) * rh; g += '<text x="' + (pl - 6) + '" y="' + (y + 3) + '" class="ax" text-anchor="end">' + (p === 0 ? '現値 ' : (p > 0 ? '+' : '') + p + '% ') + kfmt(price * (1 + p / 100)) + '</text>'; if (p === 0) g += '<line x1="' + pl + '" x2="' + (Wd - 4) + '" y1="' + y + '" y2="' + y + '" class="nowl"/>'; });
  return '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="現値の上下15%にある清算の集中帯の推定">' + g + '</svg>';
}
function spark(vals, cls) {
  const v = vals.filter(ok); if (v.length < 3) return '';
  const lo = Math.min(...v), hi = Math.max(...v), Wd = 120, Hh = 28, p = v.map((x, i) => [i / (v.length - 1) * Wd, 2 + (hi - x) / ((hi - lo) || 1) * (Hh - 4)]);
  return '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="spark" aria-hidden="true"><path d="' + path(p) + '" class="' + (cls || 'px') + '"/></svg>';
}

/* ================= render ================= */
const railHTML = h => {
  const z = S.R.hz[h.k], a = S.act[h.k], p = z.pct, fc = z.fc, st = z.ev.status;
  const sub = !ok(p) ? '履歴が足りず判定できません' : fc ? '同じ水準だった過去 ' + fc.n + ' 日では、' + h.d + '日後に上昇 ' + pc(fc.up, 0, false) + '、中央値 ' + pc(fc.q50) : '';
  const note = a.why.length ? '<span class="rail-why">スコア上は「' + E.VERDICT[a.raw] + '」ですが引き下げています（' + a.why.join('、') + '）</span>' : '';
  const warn = st === 'warn' ? '<span class="rail-why">直近2年はこの時間軸のシグナルが平均を下回っています</span>' : st === 'bad' && !a.why.length ? '<span class="rail-why">この時間軸は検証で優位性を確認できていません</span>' : '';
  return '<button class="rail' + (S.sel === h.k ? ' on' : '') + '" data-h="' + h.k + '" aria-pressed="' + (S.sel === h.k) + '">' +
    '<span class="rail-head"><span class="rail-name">' + h.name + '<small>' + h.span + '</small></span><span class="rail-verdict v-' + a.a + '">' + E.VERDICT[a.a] + '</span></span>' +
    '<span class="track"><i class="z za"></i><i class="z zw"></i><i class="z zt"></i><i class="z zb"></i>' + (S.prov && ok(S.prov.pct[h.k]) && Math.abs(S.prov.pct[h.k] - p) >= 3 ? '<b class="needle pv" style="left:' + S.prov.pct[h.k].toFixed(1) + '%" title="暫定"></b>' : '') + (ok(p) ? '<b class="needle" style="left:' + p.toFixed(1) + '%"><em class="num">' + Math.round(p) + '</em></b>' : '') + '</span>' +
    (S.prov && ok(S.prov.pct[h.k]) && Math.abs(S.prov.pct[h.k] - p) >= 3 ? '<span class="rail-sub">暫定（今日がこのまま終わった場合）：<span class="num">' + Math.round(S.prov.pct[h.k]) + '</span>　' + E.VERDICT[S.prov.acts[h.k].a] + '</span>' : '') +
    '<span class="rail-sub">' + sub + '</span>' + note + warn + '</button>';
};
function provBox() {
  const v = S.prov, p = S.plan; if (!v || !p) return S.liveRow && S.freshDaily ? '<p class="prov same">暫定の判定は、今日の日足が15%進んでから出します（朝9時が0%）。</p>' : '';
  const el = Math.round(v.frac * 100), nm = { buy: '買う', limit: '指値で待つ', skip: '買わない', trial: '試し買い', exit: '試し分を撤退', ladder: '買い下がり開始' };
  const chg = E.HORIZONS.filter(h => h.k !== 'd' && v.acts[h.k].a !== S.act[h.k].a).map(h => h.name + 'が「' + E.VERDICT[S.act[h.k].a] + '」→「' + E.VERDICT[v.acts[h.k].a] + '」');
  if (v.a === p.a) return '<p class="prov same">暫定：今の値段のまま今日が終わっても、結論は同じです' + (chg.length ? '（' + chg.join('、') + '）' : '') + '。今日の日足は ' + el + '% 経過。</p>';
  const up = ORDERP.indexOf(v.a) > ORDERP.indexOf(p.a);
  return '<div class="prov chg ' + (up ? 'pu' : 'pd') + '"><b>暫定：このまま今日が終わると、明日朝9時の結論は「' + nm[v.a] + '」に変わります</b><p>' + (chg.length ? chg.join('、') + '。' : '') + '今日の日足は ' + el + '% 経過' + (el < 60 ? '。まだ変わりやすい時間帯です' : '。残りが少ないので、確定に近い値です') + '。</p><p>' +
    (up ? '置いていかれたくない場合は、確定を待たずに予定の一部だけ先に入れる方法があります。暫定は確定までに元に戻ることもあります。' : '買いを考えていた場合は、確定を待つか、量を減らす判断材料になります。') + '</p></div>';
}
const ORDERP = ['exit', 'skip', 'trial', 'limit', 'ladder', 'buy'];
/* ---------- 底と買い場の見込み ---------- */
// 過去3回の底値圏（半減期から750〜1100日目）で、中期スコアが20以下だった日から「買い好機」が出るまで（research/wait.js）
const WAIT = { med: 106, q25: 52, q75: 170, dnMed: -0.19, dnQ25: -0.49, pxMed: 0.0, pxQ25: -0.16, pxQ75: 0.29 };
function bottomOutlook() {
  const c = S.cyc, L = S._L, ls = S._ls; if (!c || !L || !ls || !S.R) return null;
  const n = L.c.length, px = L.c[n - 1], peak = c.cur.peak, now = Date.now();
  const daysTop = Math.floor((now - c.cur.peakT) / DAY), past = c.past;
  const r = ls.resid[n - 1], w = ls.w200[n - 1], w200 = px / Math.exp(w), atResid = q => px * Math.exp(q - r);
  // 値段のシナリオ
  const lowSoFar = c.cur.low, pastDD = past.map(x => x.dd), pastResid = past.map(x => { let k = 0; for (let i = 0; i < n; i++) if (L.t[i] >= x.lowT) { k = i; break; } return ls.resid[k]; });
  const pastW = past.map(x => { let k = 0; for (let i = 0; i < n; i++) if (L.t[i] >= x.lowT) { k = i; break; } return ok(ls.w200[k]) ? Math.exp(ls.w200[k]) - 1 : NaN; }).filter(ok);
  const lev = [];
  lev.push({ p: peak * 0.4, why: '天井から-60%' });
  if (pastW.length) lev.push({ p: w200 * (1 + Math.min(...pastW)), why: '200週線の' + pc(Math.min(...pastW), 0) + '（前回の底）' });
  const rMid = pastResid.slice(1).reduce((a, b) => a + b, 0) / Math.max(1, pastResid.length - 1); lev.push({ p: atResid(rMid), why: '長期成長線に対して、直近2回の底と同じ位置' });
  const below = lev.filter(x => x.p < px * 0.97), above = lev.filter(x => x.p >= px * 0.97);
  const zone = below.length ? { lo: Math.min(...below.map(x => x.p)), hi: Math.max(...below.map(x => x.p)), lev: below, above } : null;
  const deep = peak * (1 + Math.max(...pastDD));
  // 時期
  const tdays = past.map(x => Math.round((x.lowT - x.peakT) / DAY)), hdays = past.map(x => x.lowDay);
  const timeDone = daysTop >= Math.max(...tdays) && c.day >= Math.max(...hdays);
  // 数週間の下値（30日）
  const fm = S.R.hz.m.fc, near = [];
  if (fm) { near.push({ p: S.price * (1 + fm.q25), why: '30日以内：似た状況の過去で、4回に1回はここまで下げた' }); near.push({ p: S.price * (1 + fm.q10), why: '30日以内：10回に1回はここまで下げた' }); }
  const cl = S.liq && S.liq.clusters && S.liq.clusters.below && S.liq.clusters.below[0]; if (cl) near.push({ p: cl.p, why: 'ロング清算の集中帯（推定）。下ヒゲで突きやすい' });
  if (S.opt && S.opt.putWall) near.push({ p: S.opt.putWall.K, why: 'プット建玉の壁' });
  // 買い判定までの見込み
  const mNow = S.R.hz.m.pct, lowScore = ok(mNow) && mNow <= 20;
  const eta = lowScore ? { from: now + WAIT.q25 * DAY, to: now + WAIT.q75 * DAY, med: now + WAIT.med * DAY } : null;
  return { px, peak, daysTop, day: c.day, dd: px / peak - 1, w200, wr: Math.exp(w) - 1, valPct: c.valPct, lowSoFar, lowT: c.cur.lowT, zone, deep, tdays, hdays, timeDone, near: near.filter(x => ok(x.p) && x.p < S.price).sort((a, b) => b.p - a.p), mNow, eta };
}
function bottomGauge() {
  // 底らしさ：いくつかの指標が、今のサイクルの天井の日から「過去の底の水準」までのどこまで来たか。過去の底の値のうち一番穏やかなものを目標にする（research/botind.py）
  const c = S.cyc, L = S._L, ls = S._ls; if (!c || !L || !ls) return null;
  const n = L.c.length, t = L.t, C = L.c, idx = new Map(); t.forEach((x, i) => idx.set(dkey(x), i));
  const at = T => { let k = -1; for (let i = 0; i < n; i++) { if (t[i] <= T) k = i; else break; } return k; };
  const mk = () => new Array(n).fill(NaN), fromOc = key => { const a = mk(); ((S.oc && S.oc[key]) || []).forEach(([d, v]) => { const i = idx.get(d); if (i != null) a[i] = +v; }); return a; };
  const ff = a => { let last = NaN, gap = 0; for (let i = 0; i < n; i++) { if (a[i] === a[i]) { last = a[i]; gap = 0; } else if (last === last && ++gap <= 3) a[i] = last; } return a; };
  const mvrv = ff(fromOc('mvrv')), mr = fromOc('minerrev'), fng = ff(fromOc('fng')), hr = fromOc('hash');
  const sm = (a, w) => { const o = mk(); let s = 0, q = 0; for (let i = 0; i < n; i++) { const x = a[i]; if (x === x) { s += x; q++; } if (i >= w) { const y = a[i - w]; if (y === y) { s -= y; q--; } } if (i >= w - 1 && q >= w * 0.9) o[i] = s / q; } return o; };
  const m200 = sm(C, 200), mr365 = sm(mr, 365), f30 = sm(fng, 30), h30 = sm(hr, 30), h60 = sm(hr, 60);
  const wk = []; for (let i = n - 1; i >= 0; i -= 7) wk.unshift(i); const wr = E.rsi(Float64Array.from(wk.map(i => C[i])), 14), wrsi = mk(); wk.forEach((i, k) => { for (let j = i; j < Math.min(n, i + 7); j++) wrsi[j] = wr[k]; });
  let mx = 0; const dd = C.map(x => { mx = Math.max(mx, x); return x / mx - 1; });
  const w2 = Array.from(ls.w200, x => Math.exp(x));
  const SER = [['MVRV（時価総額÷実現時価総額）', mvrv, 0.60, x => x.toFixed(2)], ['マイナー収入（1年平均比）', mr.map((x, i) => x / mr365[i]), 0.63, x => x.toFixed(2)], ['週足RSI', wrsi, 0.59, x => x.toFixed(0)], ['天井からの下落', dd, 0.56, x => pc(x, 0)], ['200日線比', C.map((x, i) => x / m200[i]), 0.45, x => x.toFixed(2)]];
  const pk = at(c.cur.peakT), lows = c.past.map(p => at(p.lowT)).filter(i => i >= 0), i0 = n - 1, parts = [], used = []; let tot = 0, ws = 0;
  SER.forEach(([nm, a, w, fmt]) => {
    const bots = lows.map(i => a[i]).filter(ok), now = a[i0], top = a[pk]; if (!bots.length || !ok(now) || !ok(top)) return;
    // 回を追って底が浅くなっている指標は、その縮み方を次の回まで延ばした値を目標にする（直線で延長。延ばした方が穏やかなときだけ使う）
    let tgt = Math.max(...bots), trend = null;
    if (bots.length >= 3) { const k = bots.length, xs = bots.map((_, j) => j), mx = (k - 1) / 2, my = bots.reduce((a2, b2) => a2 + b2, 0) / k; let sxy = 0, sxx = 0; xs.forEach((x, j) => { sxy += (x - mx) * (bots[j] - my); sxx += (x - mx) ** 2; }); const pred = my + sxy / sxx * (k - mx); if (pred > tgt && pred < top) { trend = pred; tgt = pred; } }
    if (!(top > tgt)) return;
    const p = Math.min(1, Math.max(0, (top - now) / (top - tgt))); tot += p * w; ws += w; used.push([a, w, top, tgt]);
    parts.push({ nm, p, now: fmt(now), bots: bots.map(fmt).join('・'), tgt: fmt(tgt), trend: trend != null });
  });
  const extra = [];
  if (ok(w2[i0])) extra.push('200週線比 ' + w2[i0].toFixed(2) + '。過去の底の目安として有名ですが、点いたのは2022年だけで、時点ごとの検証で安定しなかったため、底らしさから外しました');
  const fgL = S.oc && S.oc.fng && S.oc.fng.length ? S.oc.fng[S.oc.fng.length - 1][1] : NaN;
  if (ok(fgL)) extra.push('恐怖と強欲指数 ' + fgL + (ok(f30[i0]) ? '（30日平均 ' + Math.round(f30[i0]) + '）' : '') + '。極度の恐怖（25以下）は底の近く以外でもよく出るため、底らしさには入れていません');
  if (ok(h30[i0]) && ok(h60[i0])) extra.push('ハッシュレートの30日平均は60日平均の' + pc(h30[i0] / h60[i0] - 1, 1) + (h30[i0] < h60[i0] ? '（マイナーの撤退中。回復すると「ハッシュリボン」の買いの合図）' : ''));
  const hist = []; for (let i = Math.max(pk, n - 120); i < n; i++) { let t2 = 0, w2s = 0; used.forEach(([a, w, top, tgt]) => { if (ok(a[i])) { t2 += Math.min(1, Math.max(0, (top - a[i]) / (top - tgt))) * w; w2s += w; } }); if (w2s) hist.push([t[i], t2 / w2s, C[i]]); }
  return ws ? { g: tot / ws, parts, extra, hist } : null;
}
function stageOf() { // まだ／準備／買い の3段階
  if (S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down')) return S.cyc.phase === 'top' ? { k: 'top', name: '売る時期', cls: 'v-avoid', text: 'サイクルは天井圏です。分けて売っていく時期で、新しく買いません。' } : { k: 'down', name: '買わない時期', cls: 'v-avoid', text: 'サイクルは下落期です。2倍の株は持ち越さず、新しく買いません。' };
  if (p4On()) { const mm = p4MM(), r = Math.round(mm), L = p4Lots(), add = p4Add(), tail = add ? (add.k === 'buy' ? '買い増しの合図も出ています。' : add.t + '。') : '';
    if (!ok(mm)) return { k: 'na', name: '判定できません', cls: 'v-na', text: '判定の土台の日足が取れていません。朝の通知に従ってください。' };
    const keep = L.two.length ? '2倍のまま持ちます。' : L.one.length ? '1倍の分は、2倍に戻します。' : '';
    return mm >= LEV_ON ? { k: 'up', name: '上向き確認', cls: 'v-buy', text: '中期の判定が' + r + 'で、上向きを確認しています。' + keep + tail } : mm < LEV_OFF ? { k: 'off', name: '1倍で守る', cls: 'v-avoid', text: '中期の判定が' + r + '（20未満）です。' + (L.two.length ? '2倍は1倍に替えて持つ時期です。' : L.one.length ? '1倍のまま持ちます。' : '') } : { k: 'mid', name: L.all.length ? '持ち続ける' : '待つ', cls: 'v-wait', text: '中期の判定は' + r + 'です。75以上で上向きの確認、20未満で2倍を1倍に替えます。' + tail }; }
  const p = S.plan, m = S.R.hz.m.pct, ph = S.cyc ? S.cyc.phase : null, inPhase = ph === 'bottom' || ph === 'recover';
  if (p && p.a === 'buy') return { k: 'buy', name: '買い', cls: 'v-buy', text: '買い判定が出ています。上の「今日どうするか」のとおりに買ってください。' };
  if (p && p.a === 'ladder') return { k: 'ladder', name: '買い下がり', cls: 'v-buy', text: '買い下がりを始める合図が出ています。' };
  if (p && p.a === 'trial') return { k: 'trial', name: '試し買い', cls: 'v-wait', text: '試し買いの合図が出ています。少額で、撤退ラインを決めて入る段階です。' };
  if (p && p.a === 'exit') return { k: 'exit', name: '撤退', cls: 'v-avoid', text: '試し買いの撤退ラインを割りました。' };
  if (inPhase && ok(m) && m >= 40) return { k: 'ready', name: '準備', cls: 'v-wait', text: '中期の判定が持ち直してきました（今 ' + Math.round(m) + '、買い好機は75）。過去の底値圏では、この段階から半分くらいの確率で、1か月前後で買い判定が出ています（残りは、いったん弱まりました）。予定額を手元に用意して、毎日見てください。' };
  return { k: 'wait', name: 'まだ', cls: 'v-avoid', text: inPhase ? '中期の判定はまだ弱いままです（今 ' + (ok(m) ? Math.round(m) : '—') + '）。40を超えると「準備」に変わります。' : 'サイクルは' + (S.cyc ? S.cyc.name : '不明') + 'です。' };
}
// 「安値→3割以上の戻り→前の安値を終値で3%以上割る」が起きた過去の例（research/analog.js）。[日付, 天井からの日数, 割った後さらに下げた幅, 底までの日数]
const BREAKS = [['2014/4/3', 120, -0.62, 286], ['2014/10/4', 304, -0.47, 102], ['2014/12/18', 379, -0.45, 27], ['2018/6/13', 179, -0.50, 185], ['2018/11/14', 333, -0.43, 31], ['2022/5/8', 181, -0.54, 197], ['2026/6/6', 243, -0.04, 24], ['2026/12/3', 423, -0.18, 2]];
function retestState() { // 今の形：前の安値を試し直しているか（確定した日足で判定）
  const c = S.cyc, L = S._L; if (!c || !L) return null;
  const n = L.c.length, C = L.c, t = L.t, last = n - 1; let pk = -1; for (let i = 0; i < n; i++) if (t[i] <= c.cur.peakT) pk = i;
  if (pk < 0 || last - pk < 120) return null;
  let lo = Infinity, li = -1; for (let j = pk; j < last - 59; j++) if (C[j] < lo) { lo = C[j]; li = j; }
  if (li < 0) return null;
  /* 2026-12-26：前の安値を割って付けた新しい底（終値）が10日以上守られたら、基準をその底に移す。移さないと、終わった話（6/30の$58,526割れ）が何か月も「下げの途中」として残る */
  let ni = -1; for (let j = li + 1; j <= last; j++) if (C[j] < lo * 0.97 && (ni < 0 || C[j] < C[ni])) ni = j;
  const moved = ni >= 0 && last - ni >= 10;   // 割った後の最安の終値が10日守られたら、基準をそこへ移す（守られる前は、割ったままの扱い）
  if (moved) { lo = C[ni]; li = ni; }
  let hi = 0; for (let j = li; j < last; j++) hi = Math.max(hi, C[j]);
  const rally = hi / lo - 1, px = C[last], level = lo * 0.97;
  /* 2026-12-26：以前は「30%以上の戻りの後」だけ判定していたので、底から60日たつと割っても何も点かなかった。lo は今回の天井の後の終値の最安なので、常に判定する */
  return { lo, loT: t[li], rally, px, level, moved, retest: px <= lo * 1.05, broke: px < level, days: last - pk };
}
function crossNeed() { // 明日の朝9時の確定で20日線を上抜くのに必要な終値（今日の終値で20日線の上に出る値）
  const c = S.d.c, n = c.length; let s = 0; for (let i = n - 19; i < n; i++) s += c[i]; return s / 19;
}
function intradayBreak() { // 確定前の今日の日足で、分かれ目を一時的に割ったか
  const r = S.rt, lr = S.liveRow; if (!r || !lr || !(r.retest || r.broke)) return null;
  const lowToday = Math.min(lr[3], S.price);
  return !r.broke && lowToday < r.level ? { low: lowToday, level: r.level } : null;
}
function retestBlock() {
  const r = S.rt; if (!r || !(r.retest || r.broke)) return '';
  const late = BREAKS.filter(x => x[1] >= 300 && x[0].slice(0, 4) !== '2026'), all = BREAKS.filter(x => x[0].slice(0, 4) !== '2026');
  const rng = a => pc(Math.max(...a.map(x => x[2])), 0) + '〜' + pc(Math.min(...a.map(x => x[2])), 0), dys = a => Math.min(...a.map(x => x[3])) + '〜' + Math.max(...a.map(x => x[3])) + '日';
  const ib = intradayBreak();
  return '<h3>今の形：前の安値の試し直し</h3>' + (ib ? '<p class="note good" style="border-left-color:var(--wait)">今日（朝9時から）、一時 ' + usd(ib.low) + ' まで下げて分かれ目を割りました。判定は終値で決めるので、朝9時の確定で ' + usd(ib.level) + ' より上で終われば「割った」には数えません。過去の検証も終値で行っています。</p>' : '') + '<p>' + md(r.loT) + ' の安値 <span class="num">' + usd(r.lo) + '</span> から' + pc(r.rally, 0) + '戻した後、また同じ水準まで下げています（天井から' + r.days + '日）。' + (r.broke ? '<b>終値で前の安値を3%以上割りました。</b>' : '見るべき値段は <b class="num">' + usd(r.level) + '</b>（前の安値の3%下）です。終値でここを割るかどうかで、見込みが分かれます。') + '</p>' +
    '<ul class="exit"><li><b>割らずに止まる場合</b>：二番底の形です。買い判定が出るのを待ちます</li><li><b>割った場合</b>：過去のサイクルでは' + all.length + '回あり、割った後さらに' + rng(all) + '下げ、底まで' + dys(all) + 'かかりました。天井から300日以上たってから割った' + late.length + '回に限ると、底まで' + dys(late) + 'でした。今に当てはめると ' + usd(r.level * (1 + Math.max(...all.map(x => x[2])))) + ' 以下です</li><li><b>今回のサイクルは浅い</b>：6月に同じ形で前の安値を割ったときは、さらに-4%、12月は-18%（終値）で止まりました。下落率が回を追って浅くなっている流れと合います</li></ul>' +
    '<p class="sub">割った場合は「底は近づくが、値段はまだ深くなりやすい局面」です。どちらの場合も、買うのは買い判定が出てからです。</p>';
}
function candles(rows, sx, sy, bw) { // ローソク足：細い線が上ヒゲ・下ヒゲ（高値〜安値）、太い部分が始値〜終値。上げは緑、下げは赤
  let g = '';
  rows.forEach((x, i) => {
    const up = x[4] >= x[1], cx = sx(i), top = sy(Math.max(x[1], x[4])), bot = sy(Math.min(x[1], x[4]));
    g += '<line x1="' + cx.toFixed(1) + '" x2="' + cx.toFixed(1) + '" y1="' + sy(x[2]).toFixed(1) + '" y2="' + sy(x[3]).toFixed(1) + '" class="' + (up ? 'wk-u' : 'wk-d') + '"/>';
    g += '<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(1, bot - top).toFixed(1) + '" class="' + (up ? 'cd-u' : 'cd-d') + '"/>';
  });
  return g;
}
function wickNote(rows, sx, sy, minPct) { // いちばん長い下ヒゲと上ヒゲに印をつける
  let bl = null, bu = null;
  rows.forEach((x, i) => { const body = Math.abs(x[4] - x[1]), lw = Math.min(x[1], x[4]) - x[3], uw = x[2] - Math.max(x[1], x[4]);
    if (lw / x[4] >= minPct && lw >= body * 1.5 && (!bl || lw > bl.w)) bl = { i, w: lw, p: x[3] };
    if (uw / x[4] >= minPct && uw >= body * 1.5 && (!bu || uw > bu.w)) bu = { i, w: uw, p: x[2] }; });
  let g = '';
  if (bl) g += '<text x="' + sx(bl.i).toFixed(1) + '" y="' + (sy(bl.p) + 11).toFixed(1) + '" class="ax wk-lab" text-anchor="middle">下ヒゲ ' + kfmt(bl.p) + '</text>';
  if (bu) g += '<text x="' + sx(bu.i).toFixed(1) + '" y="' + (sy(bu.p) - 4).toFixed(1) + '" class="ax wk-lab" text-anchor="middle">上ヒゲ ' + kfmt(bu.p) + '</text>';
  return g;
}
function intradayChart() {
  const m = S.hourly, rows = m && m.rows; if (!rows || rows.length < 24) return '';
  // 1時間足を4時間足にまとめる（日本時間の9時・13時・17時…で区切る）
  const buckets = new Map(); rows.forEach(x => { const k = x[0] - (x[0] % (4 * 36e5)); const b = buckets.get(k); if (!b) buckets.set(k, [k, x[1], x[2], x[3], x[4], x[5] || 0]); else { b[2] = Math.max(b[2], x[2]); b[3] = Math.min(b[3], x[3]); b[4] = x[4]; b[5] += x[5] || 0; } });
  const R0 = [...buckets.values()].sort((a, b) => a[0] - b[0]).slice(-42), N = R0.length, price = S.price, r = S.rt, need = crossNeed();
  if (N) { const last = R0[N - 1]; last[4] = price; last[2] = Math.max(last[2], price); last[3] = Math.min(last[3], price); }
  const lines = [];
  if (r && (r.retest || r.broke)) { lines.push({ p: r.level, lab: '分かれ目 ' + kfmt(r.level), cls: 'ln-warn' }); lines.push({ p: r.lo, lab: (r.moved ? '今回の底（終値） ' : '前の安値 ') + kfmt(r.lo), cls: 'ln-mute' }); }
  const tp = trialPos(); if (tp) lines.push({ p: tp.stop, lab: '撤退 ' + kfmt(tp.stop), cls: 'ln-warn' });
  // 買い下がりの目安：始める前は「90日ぶりの安値」（終値でここ以下なら1回目）。始めた後は、残りの指値をBTCの値段に直した目安
  const lad = ladderLots();
  if (!lad.length && !p4Era()) { const cc = S.d.c, nn = cc.length; let m90 = Infinity; for (let j = nn - 90; j < nn; j++) m90 = Math.min(m90, cc[j]); lines.push({ p: m90, lab: '買い下がりの目安 ' + kfmt(m90) + ' 以下', cls: 'ln-buy' }); }
  else { const l0 = lad[0], e = ETF[l0.sym], an = S.stocks[e.und] && S.stocks[e.und].an;
    if (an) for (let k = lad.length; k < LAD_N; k++) { const tgt = l0.cost * (1 - LAD_STEP * k), undMove = (tgt / etfAt(l0.sym, S.price) - 1) / e.L, undPx = stockAt(an, S.price) * (1 + undMove), btc = an.btcAt * (1 + (undPx / an.px - 1) / an.beta); if (ok(btc) && btc > 0) lines.push({ p: btc, lab: '買い下がり' + (k + 1) + '回目 ≈' + kfmt(btc), cls: 'ln-buy' }); } }
  let lo = Infinity, hi = -Infinity; R0.forEach(x => { lo = Math.min(lo, x[3]); hi = Math.max(hi, x[2]); });
  const vis = lines.filter(l => l.p > lo * 0.92 && l.p < hi * 1.10); vis.forEach(l => { lo = Math.min(lo, l.p); hi = Math.max(hi, l.p); });
  lo *= 0.99; hi *= 1.01;
  const Wd = 360, Hh = 210, pl = 4, pr = 4, pt = 10, pb = 18, step = (Wd - pl - pr) / N, sx = i => pl + step * (i + 0.5), sy = v => pt + (hi - v) / (hi - lo) * (Hh - pt - pb);
  let g = '';
  R0.forEach((x, i) => { if (new Date(x[0]).getUTCHours() === 0) { const X = (sx(i) - step / 2).toFixed(1); g += '<line x1="' + X + '" x2="' + X + '" y1="' + pt + '" y2="' + (Hh - pb) + '" class="grid"/><text x="' + (+X + 2) + '" y="' + (Hh - 5) + '" class="ax">' + md(x[0]) + '</text>'; } });
  vis.forEach(l => { const y = sy(l.p).toFixed(1); g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + y + '" y2="' + y + '" class="' + l.cls + '"/><text x="' + (pl + 2) + '" y="' + (sy(l.p) - 3).toFixed(1) + '" class="ax">' + l.lab + '</text>'; });
  const vmax = Math.max(...R0.map(x => x[5] || 0)), vh = 26; // 出来高（下の棒）。大きな下げと出来高の急増が重なると投げ売り
  if (vmax > 0) R0.forEach((x, i) => { const hh = (x[5] || 0) / vmax * vh; g += '<rect x="' + (sx(i) - step * 0.31).toFixed(1) + '" y="' + (Hh - pb - hh).toFixed(1) + '" width="' + Math.max(2, step * 0.62).toFixed(1) + '" height="' + hh.toFixed(1) + '" class="' + (x[4] >= x[1] ? 'vb-u' : 'vb-d') + '"/>'; });
  g += candles(R0, sx, sy, Math.max(2, step * 0.62)) + wickNote(R0, sx, sy, 0.012);
  return '<section class="card"><div class="row"><h2>直近7日の動き</h2><span class="sub" style="margin:0">4時間足</span></div><svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="BTCの4時間足のローソク足、直近7日。分かれ目などの水準の線つき">' + g + '</svg>' +
    '<p class="keys"><span><i class="k-cu"></i>上げ</span><span><i class="k-cd"></i>下げ</span><span>細い線が上ヒゲ・下ヒゲ</span><span>下の薄い棒は出来高</span></p>' +
    '<p class="sub">日付の縦線は朝9時（日足の区切り）。下ヒゲは、いったん売られた後に買い戻された跡です。判定は朝9時の終値で決めるので、ヒゲで線を割っても、それだけでは判定は変わりません。</p></section>';
}
// 次の天井の見込み（research/top.py）：3つの見方の幅。株は前回サイクルのBTCに対する伸び方（対数の比）で換算
const TOPS = [{ k: '控えめ', p: 125000, why: '前回の天井と同じ。天井どうしの倍率は17倍→3.5倍→1.85倍と縮んでいる' }, { k: '中くらい', p: 175000, why: '底から次の天井までの倍率（112倍→21倍→7.9倍）がさらに半分ほどに縮む場合' }, { k: '強め', p: 230000, why: '長期成長線に対する天井の上振れ（10.6倍→6.4倍→3.0倍→1.3倍）の縮み方が続く場合' }];
const ELAS = { MSTR: 1.5, COIN: 1.1 };
function longChart() {
  const L = S._L, ls = S._ls, c = S.cyc; if (!L || !ls || !c) return '';
  const t = L.t, C = L.c, n = C.length, T0 = Date.UTC(2012, 0, 1), T1 = Date.UTC(2030, 5, 1);
  const pts = []; for (let i = 0; i < n; i += 7) if (t[i] >= T0) pts.push(i); if (pts[pts.length - 1] !== n - 1) pts.push(n - 1);
  const fair = i => C[i] / Math.exp(ls.resid[i]), w2 = i => ok(ls.w200[i]) ? C[i] / Math.exp(ls.w200[i]) : NaN;
  // 成長線を未来に伸ばす：直近2年の成長線の伸び方（対数の傾き）で延長
  const i2 = n - 1, i1 = Math.max(0, n - 730), slope = (Math.log(fair(i2)) - Math.log(fair(i1))) / ((t[i2] - t[i1]) / DAY);
  const fairAt = T => fair(i2) * Math.exp(slope * (T - t[i2]) / DAY);
  const lo = 2, hi = 400000, Wd = 360, Hh = 250, pl = 30, pr = 6, pt = 8, pb = 18;
  const sx = T => pl + (T - T0) / (T1 - T0) * (Wd - pl - pr), sy = v => pt + (Math.log(hi) - Math.log(Math.max(lo, v))) / (Math.log(hi) - Math.log(lo)) * (Hh - pt - pb);
  let g = '';
  [10, 100, 1000, 10000, 100000].forEach(v => { g += '<line x1="' + pl + '" x2="' + (Wd - pr) + '" y1="' + sy(v).toFixed(1) + '" y2="' + sy(v).toFixed(1) + '" class="grid"/><text x="' + (pl - 3) + '" y="' + (sy(v) + 3).toFixed(1) + '" class="ax" text-anchor="end">' + (v >= 1000 ? (v / 1000) + 'k' : v) + '</text>'; });
  for (let y = 2013; y <= 2030; y += 2) { const X = sx(Date.UTC(y, 0, 1)); g += '<text x="' + X.toFixed(1) + '" y="' + (Hh - 4) + '" class="ax" text-anchor="middle">' + String(y).slice(2) + '</text>'; }
  // 半減期
  E.HALVINGS.concat([c.nextHalving]).forEach((h, k, a) => { const X = sx(h).toFixed(1); g += '<line x1="' + X + '" x2="' + X + '" y1="' + pt + '" y2="' + (Hh - pb) + '" class="ln-half"/><text x="' + (+X + 2) + '" y="' + (Hh - pb - 3) + '" class="ax">' + (k === a.length - 1 ? '半減期?' : '半減期') + '</text>'; });
  // 次の天井の時期と見込み
  const w0 = exitBase(c) + 520 * DAY, w1 = exitBase(c) + 560 * DAY;
  g += '<rect x="' + sx(w0).toFixed(1) + '" y="' + pt + '" width="' + Math.max(3, sx(w1) - sx(w0)).toFixed(1) + '" height="' + (Hh - pt - pb) + '" class="zone"/>';
  { const y0 = sy(TOPS[2].p), y1 = sy(TOPS[0].p), x0 = sx(Date.now()); g += '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (sx(w1) - x0).toFixed(1) + '" height="' + (y1 - y0).toFixed(1) + '" class="topband"/>'; }
  TOPS.forEach(T => { const y = sy(T.p).toFixed(1); g += '<line x1="' + (sx(w0) - 6).toFixed(1) + '" x2="' + (sx(w1) + 6).toFixed(1) + '" y1="' + y + '" y2="' + y + '" class="ln-buy"/>'; });
  g += '<text x="' + (sx(w0) - 4).toFixed(1) + '" y="' + (pt + 9) + '" class="ax" text-anchor="end">次の天井 ' + kfmt(TOPS[0].p) + '〜' + kfmt(TOPS[2].p) + '</text>';
  // 長期成長線（実線は過去、点線は延長）と200週線
  const pf = 'M' + pts.filter(i => ok(fair(i)) && t[i] >= Date.UTC(2015, 0, 1)).map(i => sx(t[i]).toFixed(1) + ' ' + sy(fair(i)).toFixed(1)).join('L'), fut = []; for (let T = t[i2]; T <= T1; T += 30 * DAY) fut.push(sx(T).toFixed(1) + ' ' + sy(fairAt(T)).toFixed(1));
  g += '<path d="' + pf + '" class="ma50"/><path d="M' + fut.join('L') + '" class="ma50" stroke-dasharray="3 3"/>';
  const p2 = pts.filter(i => ok(w2(i))); g += '<path d="M' + p2.map(i => sx(t[i]).toFixed(1) + ' ' + sy(w2(i)).toFixed(1)).join('L') + '" class="ma200"/>';
  g += '<path d="M' + pts.map(i => sx(t[i]).toFixed(1) + ' ' + sy(C[i]).toFixed(1)).join('L') + '" class="px"/>';
  // 過去の天井と底
  const idxAt = T => { let k = -1; for (let i = 0; i < n; i++) { if (t[i] <= T) k = i; else break; } return k; };
  const mult = (T, p) => { const k = idxAt(T); return k >= 0 && ok(fair(k)) ? p / fair(k) : NaN; };
  c.cyc.forEach(x => { const mt = mult(x.peakT, x.peak); g += '<circle cx="' + sx(x.peakT).toFixed(1) + '" cy="' + sy(x.peak).toFixed(1) + '" r="2.5" class="dot-top"/>' + (ok(mt) ? '<text x="' + sx(x.peakT).toFixed(1) + '" y="' + (sy(x.peak) - 5).toFixed(1) + '" class="ax lt" text-anchor="middle">×' + (mt >= 2 ? mt.toFixed(1) : mt.toFixed(2)) + '</text>' : '');
    if (x.done) { const ml = mult(x.lowT, x.low); g += '<circle cx="' + sx(x.lowT).toFixed(1) + '" cy="' + sy(x.low).toFixed(1) + '" r="2.5" class="dot-low"/>' + (ok(ml) ? '<text x="' + sx(x.lowT).toFixed(1) + '" y="' + (sy(x.low) + 11).toFixed(1) + '" class="ax lb" text-anchor="middle">×' + ml.toFixed(2) + '</text>' : ''); } });
  // 今
  const X = sx(t[i2]), Y = sy(C[i2]); g += '<circle cx="' + X.toFixed(1) + '" cy="' + Y.toFixed(1) + '" r="4" class="dot"/><text x="' + (X + 2).toFixed(1) + '" y="' + (Y + 26).toFixed(1) + '" class="ax wk-lab now-lab" text-anchor="end">今 ' + kfmt(C[i2]) + '（×' + (C[i2] / fair(i2)).toFixed(2) + '）</text>';
  const ratio = C[i2] / fair(i2), fmtM = m => '×' + (m >= 2 ? m.toFixed(1) : m.toFixed(2));
  const topsM = c.cyc.map(x => mult(x.peakT, x.peak)).filter(ok), lowsM = c.cyc.filter(x => x.done).map(x => mult(x.lowT, x.low)).filter(ok);
  return '<section class="card" id="c-long"><h2>長期チャートで今どこか</h2><svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="chart" role="img" aria-label="2012年からのBTCの長期チャート（対数目盛）。半減期、過去の天井と底、長期成長線、200週線、次の天井の見込みつき">' + g + '</svg>' +
    '<p class="keys"><span><i class="k-px"></i>BTC（週ごと）</span><span><i class="k-50"></i>長期成長線（点線は延長）</span><span><i class="k-200"></i>200週線</span><span><i class="k-cu" style="border-radius:50%"></i>底</span><span><i class="k-cd" style="border-radius:50%"></i>天井</span><span><i class="k-zone"></i>次の天井の時期</span><span><i class="k-top"></i>次の天井の見込み</span></p>' +
    '<p>半減期から' + c.day + '日目の' + c.name + '。値段は長期成長線の<b>' + (ratio).toFixed(2) + '倍</b>です。</p>' +
    '<p class="sub">これはレインボーチャートと同じ考え方（長期の成長の線からどれだけ上か下か）ですが、色の帯の代わりに、過去の天井と底が成長線の何倍だったかを点の横に書いています。天井は ' + topsM.map(fmtM).join(' → ') + ' と回を追って下がっていて、昔の天井の倍率をそのまま上の範囲にすると高すぎます。なので上の範囲は、この縮み方から出した「次の天井の見込み」（赤い帯、' + kfmt(TOPS[0].p) + '〜' + kfmt(TOPS[2].p) + '）で見てください。底は ' + lowsM.map(fmtM).join('・') + ' で、今の ×' + ratio.toFixed(2) + ' は' + (ratio <= Math.max(...lowsM) ? 'その範囲の中' : 'それより上') + 'です。成長線は、その時点までのデータだけで引いた線です。</p></section>';
}
function topCard() {
  const c = S.cyc; if (!c || !ok(S.price)) return '';
  const nh = exitBase(c), f = t => { const d = new Date(t); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月'; };
  const b0 = S.price, cash = cashBal(), hs = (S.hold || []).filter(h => h.p.kind !== 'cash' && ok(h.now) && h.p.qty > 0 && ETF[h.p.sym] && ETF[h.p.sym].L > 0);
  const val = hs.reduce((s, h) => s + h.now * h.p.qty, 0), tot = val + cash, pu = pickUnd();
  const proj = T => { const m = T.p / b0; let v = cash * Math.pow(m, ELAS[pu] || 1.3); hs.forEach(h => { const u = ETF[h.p.sym].und; v += h.now * h.p.qty * Math.pow(m, ELAS[u] || 1.3); }); return v; };
  const rows = TOPS.map(T => '<tr><th>' + T.k + '</th><td class="num">' + usd(T.p) + '</td><td class="num">' + (T.p / b0).toFixed(1) + '倍</td>' + (tot > 0 ? '<td class="num">' + usd(proj(T)) + '</td>' : '') + '</tr>').join('');
  return '<section class="card"><h2>次の天井の見込み</h2><p>時期は' + f(nh + 520 * DAY) + '〜' + f(nh + 560 * DAY) + 'ごろ（過去の天井は半減期から' + c.past.map(x => x.peakDay).filter(ok).join('・') + '日目）。値段は3つの見方で幅を出しています。</p>' +
    '<table class="tbl sm"><thead><tr><th></th><th>BTCの天井</th><th>今から</th>' + (tot > 0 ? '<th>あなたの資産</th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table>' +
    '<details class="more-in"><summary>見込みの根拠と計算の前提</summary><ul class="why3">' + TOPS.map(T => '<li class="pn"><b>' + T.k + '</b> ' + esc(T.why) + '</li>').join('') + '</ul>' +
    (tot > 0 ? '<p class="sub">あなたの資産は、今の評価額 ' + usd(val) + '＋現金 ' + usd(cash) + '＝' + usd(tot) + ' から計算。株は前回のサイクルでのBTCに対する伸び方（MSTRはBTCの1.5乗、COINは1.1乗）で換算し、現金は今の値段で ' + pu + ' に入れた場合です。2倍の玉も、守りのルールで1倍と2倍を行き来する前提で1倍として計算しています。' + (p4On() ? 'ASST（22株）は、伸び方の実績が短いので入れていません。' : '') + '</p>' : '') +
    '<p class="sub">あくまで過去3〜4回の延長です。MSTRは直近2年、BTCより弱い動きが続いていて、前回ほど伸びない可能性があります。</p></details></section>';
}
const STORY = [
  [/出来高最多|出来高の厚い/, 'この値段でたくさん売り買いされた。', '戻ってくると、ここで買って含み損だった人が「やっと戻った」と売りやすい（やれやれ売り）。', '下がってくると、ここを安いと見ていた人の買いが入りやすい。'],
  [/20日線|50日線|200日線/, '平均の値段の線。', '下げの流れの中では、平均まで戻ると戻り売りが出やすい。上に抜けて定着すると、流れが変わったと見る人が増える。', '上げの流れの中では、平均まで下げると押し目買いが入りやすい。割って定着すると、流れが弱ったと見る人が増える。'],
  [/30日高値|90日高値|前日の高値/, '前に上げが止められた値段。', 'そこで売った人や空売りした人がいて、もう一度売られやすい。抜けると、空売りの損切りの買いも重なりやすい。', ''],
  [/30日安値|90日安値|前日の安値/, '前に下げが止まった値段。', '', 'そこで買った人が守ろうとして、買いが入りやすい。割ると、その人たちの損切りが出やすい。'],
  [/前の安値/, '前の安値。', '割った後は上値に変わる。戻ると「買値まで戻ったら逃げたい」売りが出やすい。', '二番底になるかの境目。ここで止まれば下げ止まりの形。'],
  [/ボリンジャー/, '値動きの幅から見た、行き過ぎの目安。', '上の端では買われすぎで、いったん止まりやすい。', '下の端では売られすぎで、いったん止まりやすい。'],
  [/コール建玉/, 'オプションの「上がる方に賭ける権利」が集まる値段。', '売り手が損をしないよう、その手前で上値を抑える動きをしやすい。', ''],
  [/プット建玉/, 'オプションの「下がる方に賭ける権利」が集まる値段。', '', '売り手が損をしないよう、その手前で下値を支える動きをしやすい。'],
  [/マックスペイン/, 'オプションの満期に、売り手の損が一番小さくなる値段。', '満期に向けて、この値段に引き寄せられやすいと言われる。', '満期に向けて、この値段に引き寄せられやすいと言われる。'],
  [/ショート清算/, 'レバレッジの空売りの損切り（強制決済）が集まる値段（推定）。', '届くと買い戻しが連鎖して、一気に上がりやすい（踏み上げ）。抜けた後は燃料が減るので、勢いは続きにくい。', ''],
  [/ロング清算/, 'レバレッジの買いの損切り（強制決済）が集まる値段（推定）。', '', '割ると売りが連鎖して、下げが速くなりやすい。出し切った後は、反発しやすい。']];
function storyOf(labels, up) { const out = []; STORY.forEach(([rx, what, u, d]) => { if (labels.some(l => rx.test(l)) && (up ? u : d)) out.push(what + (up ? u : d)); }); return out; }
function dirCard() {
  if (!S.R || !S.zones) return '';
  const fs = fcAt(S.d.c.length - 1, 's') || S.R.hz.s.fc, fm = fcAt(S.d.c.length - 1, 'm') || S.R.hz.m.fc, price = S.price;
  const vd = f => !f ? ['—', 'v-na'] : f.up >= 0.56 ? ['上がりやすい', 'v-buy'] : f.up <= 0.44 ? ['下がりやすい', 'v-avoid'] : ['五分五分', 'v-wait'];
  const hzRow = (nm, f) => { const [v, cl] = vd(f); return '<tr><th>' + nm + '</th><td><b class="' + cl + '">' + v + '</b></td><td class="num">' + (f ? pc(f.up, 0, false) : '—') + '</td><td class="num">' + (f ? pc(f.q25, 0) + '〜' + pc(f.q75, 0) : '—') + '</td></tr>'; };
  const WALL = /20日線|50日線|200日線|ボリンジャー上限|30日高値|90日高値|出来高|コール建玉|マックスペイン|前の安値/, SUP = /90日安値|30日安値|ボリンジャー下限|出来高|プット建玉|マックスペイン|20日線|50日線|200日線/;
  const noOpt = z => { const it = z.items.filter(x => x.kind !== 'opt'); return it.length ? { p: it.reduce((a, x) => a + x.p, 0) / it.length, labels: [...new Set(it.map(x => x.label))] } : null; };
  const ab = (S.zones.above || []).map(noOpt).filter(z => z && z.p < price * 1.25).slice(0, 4);
  if (S.rt && S.rt.lo > price) ab.push({ p: S.rt.lo, labels: ['前の安値（割った後は上値になる）'] });
  ab.sort((a, b) => a.p - b.p);
  const be = (S.zones.below || []).map(noOpt).filter(z => z && z.p > price * 0.75).slice(0, 4);
  const kindUp = z => { const fuel = z.labels.some(l => /ショート清算/.test(l)), wall = z.labels.some(l => WALL.test(l)); return fuel && wall ? ['↑止まりやすいが、抜けると加速', '止められやすいが、抜けるとショートの損切りで加速しやすい', 'k-mix'] : fuel ? ['↑ここから上に加速', 'ショートの損切りの買いが出て、一気に抜けやすい', 'k-fuel'] : ['↑ここで上げが止まりやすい', '売りが出やすく、止められやすい', 'k-wall']; };
  const kindDn = z => { const acc = z.labels.some(l => /ロング清算/.test(l)), sup = z.labels.some(l => SUP.test(l)); return acc && sup ? ['↓止まりやすいが、割ると加速', '止まりやすいが、割るとロングの損切りで下げが速くなりやすい', 'k-mix'] : acc ? ['↓割ると下に加速', 'ここを割るとロングの損切りで下げが速くなりやすい', 'k-fuel'] : ['↓ここで下げが止まりやすい', '買いが入りやすく、止まりやすい', 'k-sup']; };
  const t1 = buyTicker(), u1 = ETF[t1] ? ETF[t1].und : t1, eq = p => [u1, t1].filter((x, i, a) => a.indexOf(x) === i).map(x => x + ' ' + usd2(priceAtBtc(x, p))).join('／');
  const row = (z, k, up, nxt) => { const st = storyOf(z.labels, up); return '<li class="' + k[2] + '"><details><summary><div><b class="num">' + usd(z.p) + '</b><span class="num dist">' + pc(z.p / price - 1) + '</span><b class="tag">' + k[0] + '</b></div><small class="num">' + eq(z.p) + '　▸ ストーリー</small></summary><div class="story"><p><b>何の値段か：</b>' + esc(z.labels.join('・')) + '</p>' + st.map(x => '<p>' + esc(x) + '</p>').join('') + (nxt ? '<p><b>' + (up ? '抜けたら' : '割ったら') + '：</b>次の節目は ' + usd(nxt.p) + '（' + pc(nxt.p / price - 1) + '）。そこまで目立った節目がないので、' + (up ? '抜けると' : '割ると') + 'そこまで一気に進みやすい。</p>' : '<p><b>' + (up ? '抜けたら' : '割ったら') + '：</b>その' + (up ? '上' : '下') + 'の近くには、目立った節目がありません。</p>') + '</div></details></li>'; };
  const u = S.up, liqTxt = u && ok(u.ratio) ? (u.ratio >= 0.6 ? '清算は上側（ショート）に多めです。上がり始めると、ショートの損切りの買いで動きが速くなりやすい状態です' : u.ratio <= 0.4 ? '清算は下側（ロング）に多めです。下がり始めると、ロングの損切りの売りで動きが速くなりやすい状態です' : '清算は上と下でほぼ同じくらいです。どちらかに抜けた方へ、動きが速くなりやすい状態です') : '';
  const w1 = ab.find(z => /止まり/.test(kindUp(z)[0])), f1 = ab.find(z => /加速/.test(kindUp(z)[0])), s1 = be.find(z => /止まり/.test(kindDn(z)[0])), a1 = be.find(z => /加速/.test(kindDn(z)[0]));
  const sum = '1週間は' + vd(fs)[0] + '。' + (w1 ? '上は ' + usd(w1.p) + ' で止められやすい' + (f1 && f1.p > w1.p ? '（抜けると ' + usd(f1.p) + ' まで行きやすい）' : '') + '。' : '') + (s1 ? '下は ' + usd(s1.p) + ' で止まりやすい' + (a1 && a1.p < s1.p ? '（割ると ' + usd(a1.p) + ' まで速く下げやすい）' : '') + '。' : '');
  // 値段のはしご：今の値段を真ん中に、上の節目と下の節目を縦に並べる
  const ladderSvg = (() => { const all = ab.slice(0, 3).map(z => ({ z, up: true, k: kindUp(z) })).concat(be.slice(0, 3).map(z => ({ z, up: false, k: kindDn(z) })));
    if (!all.length) return ''; const ps = all.map(x => x.z.p).concat([price]), hi = Math.max(...ps) * 1.01, lo = Math.min(...ps) * 0.99, Wd = 340, Hh = 26 * (all.length + 1) + 48, sy = v => 24 + (Math.log(hi) - Math.log(v)) / (Math.log(hi) - Math.log(lo)) * (Hh - 48);
    const col = k => k[2] === 'k-fuel' ? 'var(--brass)' : k[2] === 'k-sup' ? 'var(--buy)' : k[2] === 'k-mix' ? 'var(--wait)' : 'var(--avoid)';
    let g = '<line x1="60" x2="60" y1="6" y2="' + (Hh - 6) + '" class="lad-ax"/>';
    const used = []; all.sort((a, b) => b.z.p - a.z.p).forEach(x => { let y = sy(x.z.p); while (used.some(u => Math.abs(u - y) < 18)) y += 18; used.push(y);
      g += '<line x1="52" x2="68" y1="' + sy(x.z.p).toFixed(1) + '" y2="' + sy(x.z.p).toFixed(1) + '" stroke="' + col(x.k) + '" stroke-width="3"/><text x="74" y="' + (y + 4).toFixed(1) + '" class="lad-t"><tspan class="num" font-weight="700">' + kfmt(x.z.p) + '</tspan>  ' + pc(x.z.p / price - 1) + '  <tspan fill="' + col(x.k) + '" font-weight="700">' + ({ 'k-wall': '止まる↑', 'k-fuel': '加速↑', 'k-mix': '止まる→抜けたら加速', 'k-sup': '止まる↓' }[x.k[2]] === undefined ? x.k[0] : (x.up ? { 'k-wall': '上げが止まる', 'k-fuel': '上に加速', 'k-mix': '止まる／抜けたら加速' } : { 'k-sup': '下げが止まる', 'k-fuel': '下に加速', 'k-mix': '止まる／割ったら加速' })[x.k[2]]) + '</tspan><tspan class="lad-s">  ' + u1 + ' ' + usd2(priceAtBtc(u1, x.z.p)) + '</tspan></text>'; });
    const yp = sy(price); g += '<circle cx="60" cy="' + yp.toFixed(1) + '" r="6" class="dot"/><text x="4" y="' + (yp + 4).toFixed(1) + '" class="lad-now num">今 ' + kfmt(price) + '</text>';
    g += '<text x="4" y="14" class="lad-h">▲上がったら</text><text x="4" y="' + (Hh - 4) + '" class="lad-h">▼下がったら</text>';
    return '<svg viewBox="0 0 ' + Wd + ' ' + Hh + '" class="lad" role="img" aria-label="今の値段と、上下の節目">' + g + '</svg>'; })();
  return '<section class="card" id="c-dir"><h2>上がる？下がる？どこで止まる？</h2><p class="dir-sum">' + esc(sum) + '</p>' + ladderSvg +
    '<p class="keys lk"><span><i class="lk-w"></i>上げが止まりやすい</span><span><i class="lk-s"></i>下げが止まりやすい</span><span><i class="lk-f"></i>抜けると、その向きに加速（清算）</span></p>' +
    (S.lines && S.lines.lines && S.lines.lines.length ? '<div class="watch"><b>通知で見張っている線</b><ul>' + S.lines.lines.map(l => '<li><span class="num">' + usd(l.p) + '</span><span>' + esc(l.name) + '</span><span class="' + (S.price >= l.p ? 'up' : 'dn') + '">' + (S.price >= l.p ? '今は上' : '今は下') + '</span></li>').join('') + '</ul><p class="sub">BTCの1時間足の終値がこの線を上下に抜けたら、スマホに通知します（ヒゲでは鳴りません）。' + (S.lines.d ? '線は ' + S.lines.d.slice(5).replace('-', '/') + ' の日足（翌朝9時の終値）で引いたもの。' : '') + (ok(S.liveAt) ? '見張りの最終実行は ' + (Date.now() - S.liveAt < 90 * 60e3 ? '1時間以内' : Math.round((Date.now() - S.liveAt) / 36e5) + '時間前') + '（1時間ごとの予定ですが、数時間あくことがあります）。' : '') + '日中の通知は知らせるだけで、判断は朝9時の終値で決めます。</p></div>' : '') +
    '<details class="more-in" open><summary>節目ごとのストーリー</summary>' +
    '<table class="tbl sm"><thead><tr><th></th><th>見立て</th><th>上がった割合</th><th>半分のケース</th></tr></thead><tbody>' + hzRow('1週間', fs) + hzRow('1か月', fm) + '</tbody></table><p class="sub">今と似た状況の過去の日の、その後です。1週間の方向の当たりは5割強で、これだけで決められる力はありません。</p>' +
    '<h3>▲ 上がったら（今より上の節目）</h3><ul class="lv">' + ab.slice(0, 4).map((z, i, a) => row(z, kindUp(z), true, a[i + 1])).join('') + '</ul>' +
    '<h3>▼ 下がったら（今より下の節目）</h3><ul class="lv">' + be.slice(0, 4).map((z, i, a) => row(z, kindDn(z), false, a[i + 1])).join('') + '</ul><p class="sub">それぞれタップすると、その値段で何が起きやすいか（ストーリー）が開きます。</p>' +
    (liqTxt ? '<p class="sub">' + esc(liqTxt) + '。</p>' : '') +
    '<p class="sub">節目は、移動平均・高値と安値・出来高の厚い価格帯・清算の集中帯（推定）を重ねたものです。オプションの建玉の壁は、行使価格がキリのいい値段に集まるうえ効き目を検証できないので、ここには入れていません（需給タブで見られます）。株価はBTCがその値段になったときの換算。</p></details></section>';
}
function bottomCard() {
  const b = S.bo; if (!b) return '';
  const f = t => { const d = new Date(t); return (d.getMonth() + 1) + '月' + (d.getDate() <= 10 ? '上旬' : d.getDate() <= 20 ? '中旬' : '下旬'); };
  const scen = [
    ['底はもう付けた', usd(b.lowSoFar) + '（' + md(b.lowT) + '）', b.timeDone ? '時期は過去の底をすべて過ぎている（天井から' + b.daysTop + '日、過去は' + b.tdays.join('・') + '日）' : '時期はまだ過去の底の範囲内'],
    b.zone ? ['もう一段下げて底', usd(b.zone.lo) + '〜' + usd(b.zone.hi), b.zone.lev.map(x => x.why + ' ' + usd(x.p)).join('、') + (b.zone.above.length ? '。なお' + b.zone.above.map(x => x.why).join('、') + 'の水準（' + b.zone.above.map(x => usd(x.p)).join('、') + '）には、もう届いています' : '')] : ['もう一段下げて底', '—', '過去の底の基準になる水準には、すでにすべて届いています'],
    ['過去並みの深い下げ', usd(b.deep) + '前後', '天井から' + pc(b.deep / b.peak - 1, 0) + '（過去の底の下落率のうち一番浅い値）。下落率は回を追って浅くなっていて、可能性は低め']
  ];
  const near = b.near.slice(0, 4).map(x => '<li><b class="num">' + usd(x.p) + '</b><span class="num dist">' + pc(x.p / S.price - 1) + '</span><span>' + esc(x.why) + '</span></li>').join('');
  const sg = stageOf(), gg = S.bg;
  const gauge = gg ? '<h3>底らしさ <span class="num">' + Math.round(gg.g * 100) + '%</span></h3><p class="sub" style="margin-top:0">天井の日を0%、今回の底の目安を100%として、今どこまで来たか（' + gg.parts.length + 'つの指標の加重平均' + (gg.parts.length < 5 ? '。本来は5つですが、マイナー収入はデータの更新が止まっているため外れています' : '') + '）。回を追って底が浅くなっている指標は、その傾向を延ばした値を目安にしています。</p><ul class="gauge">' + gg.parts.map(x => '<li><span>' + esc(x.nm) + '</span><span class="gbar"><b style="width:' + Math.round(x.p * 100) + '%"></b></span><span class="num">' + Math.round(x.p * 100) + '%</span><span class="sub2">今 ' + x.now + '／過去の底 ' + x.bots + '／今回の目安 ' + x.tgt + (x.trend ? '（浅くなる傾向を延ばした値）' : '') + '</span></li>').join('') + '</ul><details class="more-in"><summary>底らしさの説明</summary>' + gg.extra.map(x => '<p class="sub">' + esc(x) + '</p>').join('') + '<p class="sub">過去の検証では、この数字が高まるのは底の数か月前からで、「あと何日」を当てる力はありません。底値圏にいることの確認に使い、買う日は判定で決めます。</p></details>' : '';
  const P0 = S.plan || {}, c0 = S.cyc, ladn = (P0.lad || []).length, nb0 = P0.n || 0, f2 = t => { const d = new Date(t); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月'; };
  const tmap = c0 ? '<h3>時間軸ごとの今</h3><table class="tbl sm tmap"><tbody>' +
    '<tr><th>今日〜数日</th><td>' + (S.rt && S.rt.broke ? '前の安値を割った' : S.rt && S.rt.retest ? '前の安値を試している（分かれ目 ' + usd(S.rt.level) + '）' : '特になし') + '</td></tr>' +
    (S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down') ? '' : p4On() ? '<tr><th>数週間</th><td>20日の高値 ' + usd(p4H20()) + ' を朝9時の終値で抜けるか</td></tr><tr><th>数か月</th><td>中期の判定 ' + Math.round(b.mNow) + '（20未満で1倍へ、75以上で2倍へ）</td></tr>' : '<tr><th>数週間</th><td>買い下がり ' + ladn + '／4回' + (P0.a === 'ladder' ? '（' + (ladderStartDay() >= 0 ? md(S.d.t[ladderStartDay()]) + 'の合図で、始められる' : '始められる') + '）' : ladn ? '（指値で待つ）' : '（終値が90日ぶりの安値を付けたら開始）') + '</td></tr>' +
    '<tr><th>数か月</th><td>確認買い ' + nb0 + '／2回。' + (b.eta ? '見込みは' + f(b.eta.from) + '〜' + f(b.eta.to) : '中期の判定 ' + Math.round(b.mNow) + '（75で合図）') + '</td></tr>') +
    '<tr><th>数年</th><td>' + c0.name + '（半減期から' + c0.day + '日目）。売り始めの目安は ' + f2(exitBase(c0) + 400 * DAY) + '〜</td></tr></tbody></table>' : '';
  return '<section class="card" id="c-bottom"><div class="row"><h2>底と買い場の見込み</h2><b class="' + sg.cls + '">' + sg.name + '</b></div><p>' + esc(sg.text) + '</p>' + tmap + gauge +
    '<details class="more-in"><summary>底の値段のシナリオ・下値の目安</summary><p>今は天井から <b class="num">' + pc(b.dd, 0) + '</b>、' + b.daysTop + '日。半減期から' + b.day + '日目。200週線の' + pc(b.wr, 0) + '、長期成長線に対して過去の下位' + pc(b.valPct, 0, false) + 'の安さです。</p>' +
    '<p class="sub">底の値段の物差し（実現価格、200週線、天井からの下げの傾向など）は、判定タブの「今どこ？」に1か所にまとめています。</p>' +
    '<p class="sub">前の安値の試し直しと分かれ目は判定タブの「今どこ？」に、この先7日の値段の幅は「この先7日の見込み」に、まとめています。</p>' +
    (p4Era() ? '' : '<h3>確認買いが出るまでの見込み</h3>') + (p4Era() ? '' : b.eta ? '<p>中期の判定が今と同じくらい弱かった日から、過去3回の底値圏で買い判定が出るまでは、中央値で' + WAIT.med + '日、半分のケースが' + WAIT.q25 + '〜' + WAIT.q75 + '日でした。今日から数えると <b>' + f(b.eta.from) + '〜' + f(b.eta.to) + '</b>（中心は' + f(b.eta.med) + '）です。</p><p class="sub">その間にさらに下げた幅は中央値で' + pc(WAIT.dnMed, 0) + '、悪い方の4回に1回は' + pc(WAIT.dnQ25, 0) + '。買い判定が出た日の値段は、今日の値段と比べて中央値で' + pc(WAIT.pxMed, 0) + '（' + pc(WAIT.pxQ25, 0) + '〜' + pc(WAIT.pxQ75, 0) + '）でした。底で買うのではなく、底を打って上向いたのを確認した値段で買う、という見込みです。</p>' : '<p>中期の判定はすでに弱い水準を抜けています（今は' + Math.round(b.mNow) + '、買い好機は75以上）。買い判定は近いうちに出る可能性があります。上の「今日どうするか」と暫定の枠を毎日見てください。</p>') +
    (p4Era() ? '' : '<p class="sub">準備の目安：買い下がりは、底値圏で90日ぶりの安値を付けた日に始まります（予定額の半分を4回）。確認買い（残り半分を2回）は、上の時期が目安です。</p>') +
    '<p class="sub">この見込みは毎朝9時の確定データで計算し直します。根拠は過去3回のサイクルだけなので、時期も値段も幅を持って見てください。</p></details></section>';
}
function todayCard() {
  const p = S.plan; if (!p) return '';
  const cls = PLAN[p.a][1], t = p.target, lab = p.a === 'ladder' ? (() => { const k = ladderStartDay(); return k >= 0 && k < S.d.c.length - 1 ? '買い下がりを始める（' + md(S.d.t[k]) + 'の合図）' : '買い下がりを始める'; })() : planLabel(p.a);

  const nb = p.n || 0;
  let lead = p.a === 'buy'
    ? (p.kind === 'add' ? '上向きの確認が続いています。予定額の4分の1で ' + buyTicker() + ' を買い足します（確認買い2回目／2回）。' : '上向きを確認しました。予定額の4分の1で ' + buyTicker() + ' を買います（確認買い1回目／2回）。もう1回は、14日以上あけて判定が続いていれば買います。')
    : p.a === 'ladder' ? '予定額の半分を、4本の指値で買い下がります。残り半分は、上向きを確かめてから。'
    : p.a === 'trial' ? '本格的な買い判定の前の、試し買いの合図です。入れるのは予定額の8分の1まで。撤退ラインは買値の10%下（BTCの終値）で、割ったら必ず降ります。'
    : p.a === 'exit' ? '試し買いの撤退ラインを割りました。試し分は売って、次の合図を待ちます。'
    : (p.lad || []).length ? '今日は新しく買いません。買い下がりの残りの指値はそのまま置いておき、確認買いは下の条件がそろった日に出ます。' : '今日は買いません。買い下がりは、底値圏でBTCの終値が90日ぶりの安値を付けた日に始まります。確認買いは、下の条件がすべてそろった日に出ます。';
  const priceRows = [['MSTR', 'MSTU'], ['COIN', 'CONL']].map(([u, l]) => { const an = S.stocks[u] && S.stocks[u].an; if (!an) return ''; const ln = etfAt(l, S.price);
    const lv = liveOf(u), lnow = priceNow(l);
    return '<tr><th>' + u + '</th><td class="num">' + usd2(an.px0 || an.px) + '</td><td class="num">' + usd2(priceNow(u)) + (lv ? '' : ok(an.estErr) ? '<small> ±' + (an.estErr * 100).toFixed(0) + '%</small>' : '') + '</td><td class="num">' + (ok(lnow) ? l + ' ' + usd2(lnow) : '—') + '</td></tr>'; }).join('');
  const an0 = S.stocks.MSTR && S.stocks.MSTR.an;
  const rows = priceRows ? '<table class="tbl sm"><thead><tr><th></th><th>終値' + (an0 ? '（' + an0.date.slice(5).replace('-', '/') + '）' : '') + '</th><th>今</th><th>2倍（今）</th></tr></thead><tbody>' + priceRows + '</tbody></table><p class="sub">「今」は24時間取引のトークン化株式（Gate）のリアルタイムの値段で、米国株とほぼ同じ動きをします。取れないときはBTCから換算した目安（±は平均的なずれ）。2倍は元の株の動きの2倍で換算。正確な値段はmoomooで確認してください。</p>' : '';
  const btc = [];
  if (p.a === 'buy') btc.push('下に指値を置いて待たず、この取引時間のうちに買ってください。過去の買い判定の日に4%下へ指値を置いて2週間待つと、届いたのは3回に1回で、届かずに上で買い直した分、平均で約7%高い買値になりました');
  if (p.rng) { const rr = rangeRecord(); btc.push('今日（朝9時〜翌朝9時）のBTCの予測値幅 <span class="num">' + usd(p.rng.lo) + '〜' + usd(p.rng.hi) + '</span>。今日の始値 ' + usd(p.rng.open) + ' を中心に、' + p.rng.src + 'で ' + hm(p.rng.at) + ' に決めた値で、翌朝9時まで変えません' + (rr.n >= 5 ? '。これまで終値がこの幅に収まったのは ' + rr.n + '日中 ' + rr.inC + '日' : '')); }
  const fd = S.R.hz.d, u = S.up;
  if (u && u.type === 'lid' && p.a !== 'skip' && ok(u.lidLv)) btc.push('上は ' + '<span class="num">' + usd(u.lidLv) + '</span> 付近で蓋をされやすい形です。買った後はそこで一部の利益確定を考えます');
  if (u && u.type === 'squeeze' && ok(u.tgt)) btc.push('踏み上げ型です。上がり始めたら <span class="num">' + usd(u.tgt) + '</span> 付近まで走りやすく、指値が置いていかれることもあります');
  const ul = a => '<ul class="why2 chks">' + a.map(x => '<li class="' + (x.ok ? 'up' : 'dn') + ' chk">' + esc(x.text) + '</li>').join('') + '</ul>';
  const ladChk = (p.ladChk || []).length ? ul(p.ladChk) : '';
  const chk = (p.chk || []).length ? '<p class="chk-h">確認買い（残り半分）の条件</p><ul class="why2 chks">' + p.chk.map(x => '<li class="' + (x.ok ? 'up' : 'dn') + ' chk">' + esc(x.text) + '</li>').join('') + '</ul>' : '';
  const tp = p.tp, stopNow = tp ? tp.stop : (p.a === 'trial' ? S.price * (1 - TRIAL_STOP) : NaN);
  const stocksStop = ok(stopNow) ? ['MSTR', 'COIN'].filter(x => S.stocks[x] && S.stocks[x].an).map(x => x + ' ' + usd2(stockAt(S.stocks[x].an, stopNow)) + '、' + (x === 'MSTR' ? 'MSTU' : 'CONL') + ' ' + usd2(etfAt(x === 'MSTR' ? 'MSTU' : 'CONL', stopNow))).join('／') : '';
  const trialBox = (p.a === 'trial' || tp) ? '<div class="prov chg ' + (p.a === 'exit' ? 'pd' : 'pu') + '"><b>' + (tp ? '試し買い中：撤退ライン BTC ' + usd(tp.stop) + '（終値）' : '撤退ライン：BTCの終値で ' + usd(stopNow) + '（買値の10%下）') + '</b><p>' + (tp ? md(tp.t) + ' にBTC ' + usd(tp.btc) + ' で記録。' : '') + (stocksStop ? '株価の目安：' + stocksStop + '。' : '') + '過去4回のサイクルでこの合図は7回出て、4回はそのまま本格的な買い判定につながり（その時点で+8〜+34%）、3回は撤退（-10〜-19%）でした。</p><p>' + (tp ? '<button class="link" data-rec="list">' + (p.a === 'exit' ? '売ったら「関連株」タブで玉の「売った」に受取額を入れる' : '記録した玉を見る') + '</button>' : '<button class="link" data-rec="trial">試し買いをしたら記録する</button>') + '</p></div>' : '';
  const lad = p.lad || [];
  let ladBox = '';
  if (lad.length) { const first = lad[0], base = first.cost, sym = first.sym, done = lad.length, b0 = budget();
    const rest = []; for (let k = done; k < LAD_N; k++) rest.push(usd2(base * (1 - LAD_STEP * k)) + '（-' + (LAD_STEP * 100 * k) + '%）');
    ladBox = '<div class="prov chg pu"><b>買い下がり中：' + done + '／4回（' + sym + '、1回目 ' + usd2(base) + '）</b><p>' + (rest.length ? '残りの指値：' + rest.join('、') + '。1本 ' + usd(b0.total * LAD_SHARE / LAD_N) + ' ずつ。約定したら「買い下がり」で記録してください。' : '4回とも買い終えました。あとは持ち続けて、確認買いと出口の合図を待ちます。') + '</p></div>'; }
  const buys = cycleBuys(), rec = '<div class="buyrec"><span>買い下がり <b class="num">' + (p.lad || []).length + '</b>／4、確認買い <b class="num">' + buys.length + '</b>／2' + (buys.length ? '（最後は ' + md(buys[buys.length - 1].t) + '、BTC ' + usd(buys[buys.length - 1].btc) + '）' : '') + '</span><span><button class="link" data-rec="buy">買った玉を記録する</button></span></div>';
  if (p4On()) { const mm = p4MM(), r = Math.round(mm), L = p4Lots(), H0 = S.hold || [], sw = H0.filter(h => h.a === 'switch'), rl = H0.filter(h => h.a === 'relev'), add = p4Add(), nr = nextRegTxt(), u = a => [...new Set(a)].join('、');
    const own = L.s2.concat(L.s1).concat(asstQ() > 0 ? ['ASST'] : []).join('・');
    const st4 = !ok(mm) ? ['v-na', '判定できません', '判定の土台の日足が取れていません。朝の通知の内容に従ってください。']
      : H0.some(h => h.a === 'sell') ? ['v-avoid', '売る', u(H0.filter(h => h.a === 'sell').map(h => h.p.sym)) + ' に、売る合図が出ています。' + nr + 'で。']
      : sellItems().some(x => x.btn) ? (x => ['v-avoid', x.key.slice(0, 2) === 'x:' ? '分けて売る日' : '半分を売る', x.t + '。' + nr + 'で。'])(sellItems().find(x => x.btn))
      : swaps().length ? ['v-buy', '替え先を買う', swapItems().map(x => x.t).join('。') + '。' + nr + 'で。']
      : sw.length ? ['v-avoid', '1倍に替える日', '中期の判定が' + r + 'まで下がりました（20未満）。' + nr + 'で、' + u(sw.map(h => h.p.sym + '→' + ETF[h.p.sym].und)) + 'に替えます。']
      : rl.length ? ['v-buy', '2倍に戻す日', '中期の判定が' + r + 'になり、上向きを確認しました。' + nr + 'で、' + u(rl.map(h => h.p.sym + '→' + LEVOF[h.p.sym])) + 'に戻します。']
      : add && add.k === 'buy' ? ['v-buy', '買い増しの合図', p4AddItems()[0].t + '。' + (add.part === 2 ? '1回目から14日以上たち、もう一度' : '') + '中期の判定が75以上で、20日の高値を終値で上抜けました。' + (L.all.length ? '今ある株はそのまま持ちます。' : '')]
      : !L.all.length ? ['v-wait', add ? '現金で待つ' : '持っている株なし', (add ? add.t + (add.need ? '（' + add.need.join('、') + '）' : '') + '。' : '記録した株も現金もありません。') + '中期の判定は' + r + 'です。']
      : mm < LEV_OFF ? ['v-wait', '1倍で持つ', '中期の判定は' + r + '（20未満）です。' + own + 'はそのまま。2倍に戻すのは、中期の判定が75以上になった朝です。']
      : ['v-buy', '持ち続ける', (add ? add.t + (add.need ? '（' + add.need.join('、') + '）' : '') + '。' : '') + own + 'はそのまま持ちます。' + (L.two.length ? '中期の判定が20未満になった朝に、2倍を1倍に替えます' : '中期の判定が75以上になった朝に、2倍に戻します') + '（今 ' + r + '）。'];
    return '<section class="today">' + cycleStrip() + '<h1 class="' + st4[0] + '">' + st4[1] + '</h1><p class="today-lead">' + st4[2] + '</p>' +
      (rows ? '<details class="more-in"><summary>MSTR・COIN・MSTU・CONLの今の値段</summary>' + rows + '</details>' : '') + sessionStrip() + '</section>'; }
  { const sl = (S.hold || []).filter(h => h.a === 'sell' || h.a === 'trim'); if (sl.length && S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down')) return '<section class="today">' + cycleStrip() + '<h1 class="v-avoid">' + (sl.some(h => h.a === 'sell') ? '売る' : '分けて売る') + '</h1><p class="today-lead">' + esc(sl[0].why[0] || '') + '</p>' + (rows ? '<details class="more-in"><summary>MSTR・COIN・MSTU・CONLの今の値段</summary>' + rows + '</details>' : '') + sessionStrip() + '</section>'; }
  if (p4Era() && S.cyc && (S.cyc.phase === 'top' || S.cyc.phase === 'down')) return '<section class="today">' + cycleStrip() + '<h1 class="v-wait">新しく買わない</h1><p class="today-lead">サイクルは' + S.cyc.name + 'です。' + (S.cyc.phase === 'top' ? '売っていく時期で、新しく買いません。' : '2倍の株は持ち越さず、新しく買いません。') + (asstQ() > 0 ? 'ASST ' + asstQ() + '株が残っていれば、' + (S.below200 || S.cyc.phase === 'down' ? '売ります。' : '分けて売っていきます。') : '') + '</p>' + (rows ? '<details class="more-in"><summary>MSTR・COIN・MSTU・CONLの今の値段</summary>' + rows + '</details>' : '') + sessionStrip() + '</section>';
  return '<section class="today">' + cycleStrip() + '<h1 class="' + cls + '">' + lab + '</h1><p class="today-lead">' + lead + '</p>' + ladBox + trialBox + provBox() +
    (rows ? '<details class="more-in"><summary>MSTR・COIN・MSTU・CONLの今の値段</summary>' + rows + '</details>' : '') +
    '<details class="more-in mb"><summary>金額の内訳と懸念材料</summary>' + moneyBox(p) + '</details>' +
    (ladChk ? '<details class="more-in"><summary>買い下がりの条件' + (p.a === 'ladder' ? '（今日の判定の根拠）' : '') + '</summary>' + ladChk + '<p class="sub">買い下がりには、中期の判定は使っていません。この4つがそろった日に始まります。</p></details>' : '') +
    '<details class="more-in"><summary>確認買い（残り半分）の条件' + (p.a === 'buy' ? '（今日の判定の根拠）' : '') + '</summary>' + chk.replace('<p class="chk-h">確認買い（残り半分）の条件</p>', '') + '<p class="sub">確認買いは、上向きを確かめてから残り半分を使う買い方です。ここでだけ、中期の判定（30日先の見立て）を使います。</p>' + rec + '<ul class="today-btc">' + btc.map(x => '<li>' + x + '</li>').join('') + '</ul><p class="sub">買い方：予定額の半分は、底値圏で90日ぶりの安値から4本の指値で買い下がる（-10%ごと、弱い間は1倍）。残りは上向きを確認してから2回、2倍で買い切る。上向きを確認した日に1倍の玉も2倍へ。過去に完了した5つのケースでは、予定額100が出口で1,215〜59,415になりました（検証タブ）。</p></details>' +
    sessionStrip() + '</section>';
}
function viewJudge() {
  if (!S.R) return '<section class="card"><p class="muted">データを読み込んでいます…</p></section>';
  const hz = S.R.hz[S.sel], H = E.HORIZONS.find(h => h.k === S.sel), price = S.price;
  const lv = { warn: '注意', info: '参考', good: '好材料' };
  const flags = S.flags.length ? '<ul class="flags">' + S.flags.map(f => '<li class="f-' + f.lv + '"><b>' + f.src + '</b><span>' + esc(f.text) + '</span><i>' + lv[f.lv] + '</i></li>').join('') + '</ul>' : '';
  const cats = Object.keys(E.CATS).map(k => { const p = hz.sc.catPct[k]; return '<div class="cat"><span>' + E.CATS[k] + '</span><span class="cat-bar">' + (ok(p) ? '<b style="width:' + p.toFixed(0) + '%" class="cb-' + E.verdictOf(p) + '"></b>' : '') + '</span><span class="num">' + (ok(p) ? Math.round(p) : '—') + '</span></div>'; }).join('');
  const fs = hz.sc.factors.filter(f => f.contrib).sort((x, y) => Math.abs(y.contrib) - Math.abs(x.contrib)).slice(0, 6);
  const facts = fs.length ? '<ul class="facts">' + fs.map(f => '<li><span class="' + (f.contrib > 0 ? 'up' : 'dn') + '">' + (f.contrib > 0 ? '押し上げ' : '押し下げ') + '</span><span>' + f.label + '</span><span class="num">' + f.text + '</span></li>').join('') + '</ul>' : '';
  const stockCols = ['MSTR', 'COIN'].filter(s => S.stocks[s] && S.stocks[s].an);
  const zrow = (z, up) => '<li class="zrow"><div><b class="num">' + (z.hi / z.lo - 1 > 0.002 ? usd(z.lo) + '〜' + usd(z.hi) : usd(z.mid)) + '</b><span class="num dist">' + pc(z.dist) + '</span>' + (!up ? '<span class="str" title="根拠の重なり">' + '●'.repeat(Math.min(4, z.strength)) + '</span>' : '') + '</div><p>' + [...new Set(z.items.map(i => i.label))].join('、') + '</p>' +
    (!up ? '<p class="sub">割れたら撤退を考える目安 <span class="num">' + usd(z.stop) + '</span>' + stockCols.map(s => { const an = S.stocks[s].an; return '　' + s + ' 換算 <span class="num">' + usd2(an.px * (1 + an.beta * (z.mid / an.btcAt - 1))) + '</span>'; }).join('') + '</p>' : '') + '</li>';
  const below = S.zones.below.slice(0, 5).map(z => zrow(z, false)).join('') || '<li class="muted">現値より下に目立った節目がありません。</li>';
  const above = S.zones.above.slice(0, 3).map(z => zrow(z, true)).join('');
  const fcRows = E.HORIZONS.map(h => { const f = S.R.hz[h.k].fc; return f ? '<tr><th>' + h.d + '日後</th><td class="num">' + usd(price * (1 + f.q25)) + '〜' + usd(price * (1 + f.q75)) + '</td><td class="num">' + usd(price * (1 + f.q50)) + '</td><td class="num">' + pc(f.up, 0, false) + '</td></tr>' : ''; }).join('');
  const im = S.opt && ok(S.opt.move7) ? '<p class="sub">オプション市場が織り込む変動幅（1標準偏差）：7日で ±' + pc(S.opt.move7, 1, false) + '、30日で ±' + pc(S.opt.move30, 1, false) + '</p>' : '';
  const stat = Object.keys(S.status).map(k => { const s = S.status[k]; return '<li class="' + (s.ok ? 'ok' : 'ng') + '"><b>' + s.name + '</b><span>' + esc(s.note || '') + '</span></li>'; }).join('');
  const warn = S.flags.filter(f => f.lv === 'warn'), info = S.flags.filter(f => f.lv !== 'warn');
  const fl = a => a.length ? '<ul class="flags">' + a.map(f => '<li class="f-' + f.lv + '"><b>' + f.src + '</b><span>' + esc(f.text) + '</span><i>' + lv[f.lv] + '</i></li>').join('') + '</ul>' : '';
  const turnHtml = turnCard();
  const fold = (t, sub, html) => html ? '<details class="fold"><summary><b>' + t + '</b><small>' + sub + '</small></summary>' + html + '</details>' : '';
  return (LS.get('ui', 'bento') === 'bento' ? bentoBanner() : stateBanner()) + todoCard() + holdCards() + turnHtml +
    fold('買い時と売り時', '割安圏かどうか・売る日の予定', timingCard()) +
    fold('相場の中身と見通し', '買いか売りか・清算・この先7日・札', flowNowCard() + dirCard() + next7Card() + miniGrid()) +
    fold('根拠と予定', '今どこ？・5人の会議・結論・これからの予定', whereCard() + councilCard() + todayCard() + fl(warn) + planAheadCard()) +
    '<a class="to-chart" href="#chart">チャートと振り返り（4時間足・直近7日の答え合わせ・底の見込み・長期チャート・次の天井）→</a>' +
    (info.length ? '<details class="more"><summary>参考の注意（' + info.length + '件）</summary>' + fl(info) + '</details>' : '') +
    glossary() + '<p class="uisw"><button class="btn small" data-ui="' + (LS.get('ui', 'bento') === 'bento' ? 'old' : 'bento') + '">' + (LS.get('ui', 'bento') === 'bento' ? '一番上を前の見た目に戻す' : '一番上をタイルの見た目にする') + '</button></p><p class="disc">（アプリの版：' + APP_VER + '）過去データの統計にもとづく目安で、将来の値動きを保証するものではありません。投資の判断はご自身の責任で行ってください。</p>';
}

function ladderCard() {
  const R = [['前の方式', '5627', '781', '481', '1091', '544', '89', '85'], ['半分ずつ（1倍）', '6131', '842', '499', '1108', '666', '80', '78'], ['全部買い下がり', '6412', '888', '478', '1025', '750', '75', '76']];
  return '<section class="card"><h2>買い下がりと確認買いの比較</h2><p>予定額100で、次の天井の出口まで持った場合の最終額です。</p><div class="xscroll"><table class="tbl sm wide"><thead><tr><th></th><th>BTC 2015</th><th>BTC 2019</th><th>BTC 2023</th><th>MSTR 2023</th><th>COIN 2023</th><th>MSTR 今回（11/20時点）</th><th>COIN 今回（11/20時点）</th></tr></thead><tbody>' + R.map(x => '<tr><th>' + x[0] + '</th>' + x.slice(1).map(v => '<td class="num">' + v + '</td>').join('') + '</tr>').join('') + '</tbody></table></div><p class="sub">前の方式＝試し買い＋確認買い4回。半分ずつ（1倍）＝予定額の半分を買い下がり、半分を確認買い、どちらも1倍で比べた場合。</p>' +
    '<p class="sub">「今までの方式」は、11月に変える前の買い方（試し買い＋確認買い4回）です。半分ずつにすると、完了した5つのケースすべてで今までの方式を上回りました（+2〜+22%）。一方、今回のサイクルでは、2026年11月20日の時点で下回っていました（6月の安値から買い下がって、含み損になる計算のため）。</p>' +
    '<p class="sub">買い下がりに損切り（最後の買い足しからさらに-15%）を付けると、BTCの2015年は底の直前で損切りになり、最終額が半分以下（6164→2722）になりました。損切りの位置を少し変えるだけで結果が大きく変わったため、買い下がりには損切りを置かず、1回目の買値の半分を割ったらアラームを出す形にしています。</p>' +
    '<p class="sub">128通りの設定を試し、過去のサイクルだけで選んだ設定が次のサイクルでも上位に入ることを確かめています。株の買いを「合図の翌営業日」で計算すると、MSTRでの差はほぼなく、差が大きいのはCOINとBTCです。</p></section>';
}
function theoriesCard() { // よく言われるビットコインの説を、過去のデータで確かめた結果（2026年11月22日時点。research/theories.py ほか）
  const T = [
    ['サイクル', '4年サイクル（半減期の1〜1.5年後に天井）', '当たり', '天井は半減期の371・525・546日後、今回も534日後（2025年10月）'],
    ['サイクル', '天井から約1年で底', '当たり', '406・364・378日。今回の底の候補（2026/12/5）は425日後で、少し長い'],
    ['サイクル', '天井からの下げは-75〜-85%', '当たり（浅くなっている）', '-85%・-83%・-77%と浅くなる流れ。今回は2026/12/5の終値で-66%。流れを延ばすと-73%前後'],
    ['サイクル', '回を追って上げ幅が小さくなる', '当たり', '底から天井まで ×112 → ×21 → ×7.9'],
    ['サイクル', '底から天井まで約3年', '当たり', '1067・1059・1050日'],
    ['サイクル', '半減期の直後に上がる', '外れ', '半減期の90日後は -5%〜+155%とばらばら。2016年・2024年はほぼ横ばい'],
    ['選挙', '中間選挙の後に底', '当たり（ただし4年サイクルと同じ時期）', '中間選挙の71・39・13日後に底。今回の底の候補は中間選挙（11/3）の32日後'],
    ['選挙', '中間選挙の翌年は上がる', '当たり（4年サイクルと同じ時期）', '2015年 +38%、2019年 +88%、2023年 +166%'],
    ['季節', '10月は上がる（Uptober）', '当たり寄り', '13年中10年で上昇、中央値 +19%'],
    ['季節', '8〜9月は弱い', '当たり寄り', '8月は13年中4年、9月は5年しか上がっていない'],
    ['季節', '5月に売れ（Sell in May）', '外れ', '5月は13年中8年上昇、中央値 +10%'],
    ['曜日', '週末は値動きが小さい', '当たり', '土曜の値動きの大きさは平日の半分ほど（1.35%対2.3〜2.7%）'],
    ['曜日', '月曜に上がる', '外れ', '月曜に上がった割合は50%で、他の曜日と差なし'],
    ['金利', '利上げで下がる・材料出尽くしで上がる', '外れ', '利上げの20回の後、上がった割合はふだんとほぼ同じ。底値圏の利上げの後60日は -8〜-22%の安値'],
    ['株', 'ナスダックと連動する', '当たり（2020年から）', '月ごとの連動（相関）は2019年まで0.08、2020年以降は0.55前後。ナスダックが月-5%以上下げた13回のうち12回でBTCも下げた'],
    ['株', '今回の下げはAI株に資金が移ったから', '一部だけ', 'NVIDIAとの連動は2024年以降0.58と強まった。2025年10月の天井から2026/11/22まで、NVIDIA -32%、ナスダック -1%、BTC -53%。AI株も下げていて、単純な乗り換えではない'],
    ['金・ドル', 'デジタルゴールド（金と同じ動き）', '外れ', '金との連動はどの時代も0.0〜0.2。天井から2026/11/22まで 金 -12%、BTC -53%'],
    ['金・ドル', 'ドル高で下がる', '弱い', 'ドル指数との連動は -0.04〜-0.27と弱い'],
    ['戦争', '戦争が始まると下がる', '外れ', '6つの出来事の30日後は -6%〜+34%。当日の下げも0〜-5%で、1か月後には戻ったことが多い'],
    ['時代', 'ETFが入って値動きが穏やかになった', '当たり', '年率の値動きの大きさ 74%（2014〜17年）→ 79% → 55% → 47%（2024年以降）'],
    ['オンチェーン', 'MVRVが1を割ると底', '当たり', '過去の底は0.56〜0.78。今回は2026/12/5に0.83まで下がった。浅くなる流れを延ばすと0.89前後'],
    ['オンチェーン', 'マイナーの投げ売り（ハッシュリボン）で底', '弱い', '底の近く以外でもよく点く。マイナーはAI向けの事業に広がっていて、構造も変わっている'],
    ['オンチェーン', '200週線が底の床', '不安定', '過去の底は200週線の0.89・1.00・0.66倍とばらばら'],
    ['チャート', 'セリクラや長い下ヒゲで底', '外れ', '底値圏のセリクラの後、90日で上がったのは42%、長い下ヒゲの後は23%'],
    ['チャート', 'ダブルボトム（前の底の試し直し）で底', '外れ', 'BTCの全期間で、大きく下げた局面の試し直し9回は、すべてもう一度前の底を割った（9回目は今回の2026/12/3）'],
    ['チャート', 'キリのいい値段で止まる', '外れ', '5千・1万ドル刻みの値段も、半端な値段も、止まりやすさは同じ'],
    ['チャート', 'オプションの満期で荒れる', '外れ', '満期の日の値動きは、普段の金曜より小さいくらい'],
    ['モデル', 'ストック・トゥ・フロー（S2F）', '外れ', '2021年以降、モデルの値段を大きく下回り続けている（広く知られた外れ）'],
    ['モデル', 'レインボーチャート・成長線', '半分', '底の位置（成長線の0.15〜0.49倍）は今も当たる。天井の倍率は回を追って縮んでいて、昔の帯は上に外れる'],
    ['検証できない', '量子コンピューターやAIが鍵を破る', '—', '過去のデータがない。報道で懸念が出ている（ニュース欄）'],
    ['検証できない', '米国の戦略的備蓄・規制（CLARITY法など）', '—', '過去に同じ出来事がなく、データで確かめられない']];
  const cls = v => /^当たり/.test(v) ? 'v-buy' : /^外れ/.test(v) ? 'v-avoid' : 'v-wait';
  return '<section class="card" id="c-theories"><h2>ビットコインの説を確かめた結果</h2><p class="sub" style="margin-top:0">よく言われる説を、BTCの2012年以降のデータ（株・金・ドルは2014年以降）で確かめました（検証は2026年11月22日時点、今回の底の数字は12月26日に更新）。</p><ul class="th">' +
    T.map(x => '<li><span class="th-c">' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b><span class="' + cls(x[2]) + ' th-v">' + esc(x[2]) + '</span><small>' + esc(x[3]) + '</small></li>').join('') + '</ul>' +
    '<p class="sub">「当たり」でも、回数は3〜13回ほどで、次も同じになる保証はありません。中間選挙や季節の説は、半減期の4年サイクルと時期が重なっているので、別の理由とは言い切れません。</p></section>';
}
function reviewCard() {
  const r = S.review; if (!r) return '<section class="card"><h2>定期点検</h2><p class="muted">まだ点検の結果がありません。毎月1日に自動で点検します。</p></section>';
  return '<section class="card"><div class="row"><h2>定期点検</h2><b class="' + (r.status === 'ok' ? 'v-buy' : 'v-avoid') + '">' + (r.status === 'ok' ? '問題なし' : '要確認') + '</b></div><p class="sub" style="margin-top:2px">' + esc(r.date) + ' に実施（毎月1日に自動）' + (Date.now() - Date.parse(r.date) > 35 * DAY ? '。<b class="v-avoid">点検が35日以上動いていません</b>' : '') + '</p><ul class="rv">' + r.items.map(x => '<li class="' + (x.st === 'ok' ? 'ok' : 'ng') + '"><b>' + esc(x.name) + '</b><span class="num">' + esc(String(x.value)) + '</span><small>' + esc(x.note) + '</small></li>').join('') + '</ul><p class="sub">「要確認」が出たら、ルールを変えるかどうかを考えるタイミングです。私に結果を見せてもらえれば、過去のデータで確かめ直します。</p></section>';
}
function slogCard() {
  const lg = S.slog; if (!lg || !lg.length || !S._L) return '';
  const L = S._L, idx = new Map(L.t.map((t, i) => [dkey(t), i])), f = (d, h) => { const i = idx.get(d); return i != null && i + h < L.c.length ? L.c[i + h] / L.c[i] - 1 : NaN; };
  const ph = { up: '上昇期', top: '天井圏', down: '下落期', bottom: '底値圏', recover: '回復期' };
  const rows = lg.slice(-20).reverse().map(x => '<tr><th>' + x.d.slice(5).replace('-', '/') + '</th><td>' + (x.exit ? '出口' : x.add === 2 ? '買い増し' : x.add === 1 ? '買い増し（発表待ち）' : x.lev === 'off' ? '1倍へ' : x.lev === 'on' ? '2倍へ' : '—') + '</td><td class="num">' + (x.m == null ? '—' : x.m) + '</td><td class="num">' + (x.g == null ? '—' : x.g + '%') + '</td><td class="num">' + pc(f(x.d, 7), 0) + '</td><td class="num">' + pc(f(x.d, 30), 0) + '</td></tr>').join('');
  return '<section class="card"><h2>毎日の判定の記録（自動）</h2><p>GitHubが毎日、確定した日足で判定を出して記録しています。アプリを開かなかった日も残り、後からその後の値動きと照らし合わせます。</p><div class="xscroll"><table class="tbl sm"><thead><tr><th>日付</th><th>知らせ</th><th>中期</th><th>底らしさ</th><th>7日後</th><th>30日後</th></tr></thead><tbody>' + rows + '</tbody></table></div><p class="sub">' + lg.length + '日分（' + lg[0].d + '〜）。「知らせ」は、その朝の状態です（1倍へ＝中期20未満、2倍へ＝中期75以上）。アプリの画面も同じBitstampの日足で計算しているので、中期は記録と同じ値になります。</p></section>';
}
function e2eCard() {
  const rows = [['BTC', '59415／75', '1974／85', '1231／85', '99／99'], ['MSTR系', '—', '—', '1545／91', '93／90'], ['COIN系', '—', '—', '1215／69', '74／74']];   /* 「今回」は11/20時点。12/26のデータでは BTC 95／82、MSTR 93／72、COIN 79／69 */
  return '<section class="card"><h2>以前の買い方の通しの検証（2026年11月20日時点・更新していません）</h2><p>予定額を100として、以前の買い方（買い下がり＋確認買い）をすべて合図どおりに行い、天井の出口で売った場合です。数字は「最後の金額／途中でいちばん減ったときの金額」。</p>' +
    '<table class="tbl sm"><thead><tr><th></th><th>2015年</th><th>2019年</th><th>2023年</th><th>今回（11/20時点）</th></tr></thead><tbody>' + rows.map(x => '<tr><th>' + x[0] + '</th>' + x.slice(1).map(v => '<td class="num">' + v + '</td>').join('') + '</tr>').join('') + '</tbody></table>' +
    '<p class="sub">入っているルール：買い下がり（予定額の半分、-10%ごとに4回、中期20未満の間は1倍）、確認買い（残りを2回、2倍で。約定していない買い下がりの分も回して買い切る）、守り（中期20未満で2倍を1倍に、75以上で1倍を2倍に）、天井の出口。列は底の年、「今回」は2026年11月20日時点。株は、朝9時の合図を見てからの次の米国の取引日の終値で売買（入れ替えも同じ）。2倍は元の株の日々の動きの2倍から経費を引いた計算です（実物のCONLは2024年1月まで1.5倍）。株で確かめられた完了済みのサイクルは1回だけです（research/fullrules.js）。</p></section>';
}
function wfCard() {
  return '<section class="card"><h2>確認買いの数字は、先の情報なしでも選べるか</h2><p>確認買いのルールの数字（何日目から、判定がいくつ以上、何日あけるか、底らしさは何%以上か）を540通り用意し、「それ以前のサイクルだけで一番良かった設定」を選んで、次のサイクルで試しました。</p>' +
    '<div class="xscroll"><table class="tbl wide"><thead><tr><th>試したサイクル</th><th>過去だけで選んだ設定</th><th>今の設定</th><th>全候補の真ん中</th></tr></thead><tbody>' +
    [['2019年の底', '7.1倍・含み損-14%（97位）', '7.1倍・-14%（121位）', '5.8倍・-30%'], ['2023年の底', '5.3倍・-23%（333位）', '4.8倍・-7%（140位）', '4.7倍・-10%'], ['今回（11/20時点）', '-15%（1位）', '-15%（1位）', '-19%']].map(x => '<tr><th>' + x[0] + '</th><td>' + x[1] + '</td><td>' + x[2] + '</td><td>' + x[3] + '</td></tr>').join('') + '</tbody></table></div>' +
    '<p class="sub">倍率は、買った平均値から次の天井の出口ルールまで（BTC）。順位は、そのサイクルでの540通り中の位置です。</p>' +
    '<p>分かったことは3つです。数字を細かく最適化しても、次のサイクルで一番になるとは限りません（2023年は333位でした）。一方、どの設定でも結果は大きくは変わらず、効いているのは数字ではなく「底値圏まで待つ」「上向きを確認してから買う」という骨組みです。そして今回のサイクルは、2026年11月20日の時点で、どの設定でも含み損でした。</p>' +
    '<p class="sub">毎日のスコア（短期・中期・長期）は、もともとこの方式です。各指標の重みを「その日までに結果が出ていたデータ」だけで毎日決め直し、翌日以降で試すことを、全期間で繰り返しています。検証タブの成績は、すべてその結果です。</p></section>';
}
function protectCard() {
  return '<section class="card"><h2>守りのルール（2倍で持つ場合）</h2><p>買った後に中期の判定が' + LEV_OFF + '未満まで崩れたら、MSTU・CONLを元の株（MSTR・COIN）に乗り換えます。判定が' + LEV_ON + '以上に戻ったら、2倍に戻します。サイクルの天井で売る作戦は、そのまま続けます。</p>' +
    '<table class="tbl"><thead><tr><th>サイクル</th><th>守りなし</th><th>守りあり</th><th></th></tr></thead><tbody>' +
    [['BTC2倍 2015年', '620倍', '527倍'], ['BTC2倍 2019年', '7.6倍', '13.7倍'], ['BTC2倍 2023年', '10.3倍', '8.2倍'], ['MSTR2倍 2023年', '15.0倍', '12.0倍']].map(x => '<tr><th>' + x[0] + '</th><td class="num">' + x[1] + '</td><td class="num">' + x[2] + '</td><td class="num"></td></tr>').join('') + '</tbody></table>' +
    '<p class="sub">底の後の買いルールの日に同額ずつ買い、次の天井の出口ルールで売った場合。2026年12月26日に、「朝9時の判定を見て、その夜の米国の引けで乗り換える」正しい順で計算し直しました（以前の表は、まだ出ていない判定で乗り換えた計算で、守りありが良く見えていました）。この数え方では、守りありが良かったのは2019年だけで、2015年と2023年は守りなしの方が良い結果です。</p>' +
    '<p class="sub">一方、底値圏の始まり（半減期から750日目）から次の天井まで通して持った場合は、4回とも守りありが上でした（守りあり÷なし＝1.2倍・2.7倍・1.5倍・2.0倍）。守りは「底の前の下げ」で効き、「底の後の上げ」では少し削ります。どのサイクルでも、途中の大きな下げは避けられていません。乗り換えのたびに税金がかかる場合がある点にも注意してください。</p></section>';
}
function fixedCard() {
  const rr = rangeRecord();
  return '<section class="card"><h2>予測と、いまの値の違い</h2><ul class="exit"><li><b>予測（朝9時に決めて、翌朝9時まで変えない）</b>：買う／買わない、短期・中期・長期の判定、今日の予測値幅、その先7日〜90日の値幅</li><li><b>いまの値（5分ごとに変わる）</b>：BTCの現在値、それを換算した株価の目安、清算やオプションの状況</li><li><b>暫定</b>：今の値段のまま今日が終わった場合の判定。わざと動くように作っている、確定前の速報です</li></ul>' +
    '<p class="sub">予定外に判定が変わるのは、重要イベントが48時間以内に入ったときと、清算リスクが警戒水準を超えたときだけです。</p>' +
    (rr.n ? '<p>今日の予測値幅の答え合わせ：' + rr.n + '日中、終値が幅に収まったのは ' + rr.inC + '日、1日中その幅の中で動いたのは ' + rr.inHL + '日です。オプションの値幅は「7割前後の日は終値がこの中に収まる」くらいの幅です。</p>' : '<p class="sub">今日の予測値幅は、翌朝9時の確定後に、終値が幅に収まったかを自動で記録していきます。</p>') + '</section>';
}
const SIGNALS2 = [{"cyc":"2015","kind":"買い下がり1","date":"2014-12-18","px":313,"d90":"-18%","d365":"+48%","top":"+4662%","mae":"-45%"},{"cyc":"2015","kind":"買い下がり2","date":"2015-01-04","px":264,"d90":"-4%","d365":"+64%","top":"+5540%","mae":"-35%"},{"cyc":"2015","kind":"買い下がり3","date":"2015-01-13","px":227,"d90":"-2%","d365":"+91%","top":"+6459%","mae":"-24%"},{"cyc":"2015","kind":"買い下がり4","date":"2015-01-14","px":171,"d90":"+26%","d365":"+151%","top":"+8587%","mae":"0%"},{"cyc":"2015","kind":"確認買い1","date":"2015-01-26","px":275,"d90":"-20%","d365":"+43%","top":"+5318%","mae":"-24%"},{"cyc":"2015","kind":"確認買い2","date":"2015-02-13","px":237,"d90":"+0%","d365":"+65%","top":"+6183%","mae":"-12%"},{"cyc":"2019","kind":"買い下がり1","date":"2018-11-14","px":5596,"d90":"-36%","d365":"+54%","top":"+618%","mae":"-43%"},{"cyc":"2019","kind":"買い下がり2","date":"2018-11-19","px":4735,"d90":"-23%","d365":"+72%","top":"+748%","mae":"-33%"},{"cyc":"2019","kind":"買い下がり3","date":"2018-11-20","px":4352,"d90":"-11%","d365":"+86%","top":"+823%","mae":"-27%"},{"cyc":"2019","kind":"買い下がり4","date":"2018-11-24","px":3786,"d90":"+4%","d365":"+82%","top":"+961%","mae":"-16%"},{"cyc":"2019","kind":"確認買い1","date":"2019-04-02","px":4900,"d90":"+116%","d365":"+36%","top":"+720%","mae":"-1%"},{"cyc":"2019","kind":"確認買い2","date":"2019-04-16","px":5202,"d90":"+109%","d365":"+27%","top":"+672%","mae":"-7%"},{"cyc":"2023","kind":"買い下がり1","date":"2022-06-11","px":28391,"d90":"-25%","d365":"-9%","top":"+279%","mae":"-44%","MSTR":"+1746%","COIN":"+516%"},{"cyc":"2023","kind":"買い下がり2","date":"2022-06-13","px":22450,"d90":"-3%","d365":"+16%","top":"+379%","mae":"-30%","MSTR":"+1690%","COIN":"+521%"},{"cyc":"2023","kind":"買い下がり3","date":"2022-06-13","px":22450,"d90":"-3%","d365":"+16%","top":"+379%","mae":"-30%","MSTR":"+1690%","COIN":"+521%"},{"cyc":"2023","kind":"買い下がり4","date":"2022-06-18","px":18957,"d90":"+4%","d365":"+39%","top":"+468%","mae":"-17%","MSTR":"+1469%","COIN":"+457%"},{"cyc":"2023","kind":"確認買い1","date":"2023-01-12","px":18853,"d90":"+59%","d365":"+127%","top":"+471%","mae":"0%","MSTR":"+1194%","COIN":"+541%"},{"cyc":"2023","kind":"確認買い2","date":"2023-01-26","px":23010,"d90":"+24%","d365":"+82%","top":"+368%","mae":"-12%","MSTR":"+987%","COIN":"+422%"},{"cyc":"今回","kind":"買い下がり1","date":"2026-06-03","px":64046,"d90":"+21%","d365":"—","top":"進行中 -8%","mae":"-9%","MSTR":"進行中 -40%","COIN":"進行中 -38%"},{"cyc":"今回","kind":"確認買い1","date":"2026-08-19","px":69298,"d90":"-6%","d365":"—","top":"進行中 -15%","mae":"-15%","MSTR":"進行中 -31%","COIN":"進行中 -41%"}];
function chartCard() { // 2026-12-26：チャート分析の定番53種類を機械的な決まりに直して検証した結果（その日の数字のまま）
  const rows = [['1年の高値を終値で超える', '買い', '64%', '55回'], ['55日の高値を終値で超える', '買い', '62%', '104回'], ['二番底でネックラインを超える', '買い', '62%', '21回'], ['20日の高値を終値で超える', '買い', '58%', '163回'], ['ゴールデンクロス（50日線と200日線）', '買い', '58%', '12回'], ['一目均衡表の三役好転', '買い', '57%', '75回'],
    ['RSIが30を割る', '買い', '48%', '45回'], ['ボリンジャーの下の帯を割る', '買い', '42%', '85回'], ['下ヒゲ（たくり足）', '買い', '38%', '37回'], ['RSIが70を超える', '売り', '72%', '67回'], ['一目均衡表の三役逆転', '売り', '53%', '81回'], ['デッドクロス', '売り', '50%', '13回'],
    ['20日の安値を終値で割る', '売り', '48%', '132回'], ['200日線を終値で割る', '売り', '38%', '29回'], ['値幅が縮んだ後に下へ抜ける', '売り', '21%', '14回']];
  const rules = [['今の決まり（中期20で1倍・75で2倍）', '+92%'], ['200日線の上なら2倍・下なら1倍', '+84%'], ['一目の雲の上なら2倍・下なら1倍', '+79%'], ['ダウ理論の転換', '+65%'], ['50日線と200日線の交差', '+59%'], ['1倍のまま', '+54%'], ['2倍のまま', '+47%']];
  const hz = [['明日', '55%', '51%'], ['1週間後', '61%', '53%'], ['1年後', '88%', '66%'], ['2年後', '100%', '79%']];
  const tb = (hd, rs) => '<table class="tbl sm"><thead><tr>' + hd.map(x => '<th>' + x + '</th>').join('') + '</tr></thead><tbody>' + rs.map(r => '<tr>' + r.map((x, k) => k ? '<td class="num">' + x + '</td>' : '<th>' + x + '</th>').join('') + '</tr>').join('') + '</tbody></table>';
  return '<section class="card" id="c-chart"><h2>チャート分析を確かめた結果（2026年12月26日時点）</h2><p>移動平均・RSI・MACD・ボリンジャー・一目均衡表・二番底・三尊・トレンドライン・ローソク足など53種類を、先の値を使わない決まりに直して、2014年からのBTCの日足で確かめました。30日後に上がっていた割合で、ふつうの日は55%です。</p>' +
    tb(['合図', '言われている向き', '30日後に上がった割合', '回数'], rows) +
    '<ul class="exit"><li>「売られすぎは買い」「買われすぎは売り」は、逆でした。高値を抜けた方向についていく合図と、下げの警告が残りました</li>' +
    '<li>2020年5月までで効いた14種類のうち、それ以降も効いたのは8種類。20日の高値と一目均衡表は効き目が消えました</li>' +
    '<li>今回の周期（2024年4月〜）では、中期の判定が高い日の90日後に上がっていたのは44%（ふつうの日49%）で、上げを当てる役には立っていません。下げを避ける役には立っています（今の決まり0.78倍、2倍のまま0.33倍）</li></ul>' +
    '<h3>売買の決まりにして比べた結果（2016年〜の年率）</h3>' + tb(['決まり', '年率'], rules) + '<p class="sub">BTCの日足を2倍にした値動きで計算。入れ替えは1回0.3%の費用。朝の判定の次の日の終値で入れ替え。</p>' +
    '<h3>どの先まで当たるか（上がっていた日の割合）</h3>' + tb(['先の長さ', 'いちばん良い指標', 'ふつうの日'], hz) + '<p class="sub">1年後・2年後は、割安さの指標（MVRV）が過去の下位2割だった日の成績。終わった周期は3回だけで、見本は3つです。</p></section>'; }
function sellCard() { // 2026-12-27：2倍の株の売り方を決めた根拠（その日の数字のまま）
  const rows = [['MSTR 2021年', '274日目', '15%', '28%'], ['MSTR 2024〜25年', '214日目', '34%', '38%'], ['COIN 2025年', '454日目', '60%', '60%'], ['BTC 2013年', '367日目', '14%', '8%'], ['BTC 2017年', '526日目', '24%', '13%'], ['BTC 2021年', '546日目', '41%', '42%'], ['BTC 2025年', '534日目', '83%', '83%']];
  return '<section class="card" id="c-sell"><h2>2倍の株の売り方を決めた根拠（2026年12月27日時点）</h2><p>2倍で持った場合に、最高値の何％で売れたかを比べました。MSTRは過去2回とも、出口の期間（半減期から400〜550日目）より前に天井を付けています。</p>' +
    '<table class="tbl sm"><thead><tr><th></th><th>天井の日（半減期から）</th><th>出口の期間に分けて売るだけ</th><th>半分を「高値から30%下げ」で先に売る</th></tr></thead><tbody>' + rows.map(r => '<tr><th>' + r[0] + '</th><td class="num">' + r[1] + '</td><td class="num">' + r[2] + '</td><td class="num">' + r[3] + '</td></tr>').join('') + '</tbody></table>' +
    '<ul class="exit"><li>株の例は3つだけです。改善は小さく（15→28%、34→38%）、最高値そのものは、どの売り方でも拾えませんでした</li>' +
    '<li>BTCのように、押し目の後でさらに大きく上がる形になると、先に売る半分は早売りになります（BTCの2013年・2017年）。そのため、全部ではなく半分にしています</li>' +
    '<li>全部を「高値から25〜30%下げ」で売る形は、MSTRでは42〜52%でしたが、BTCの2013年・2017年では2%でした</li></ul></section>'; }
function ruleCard() {
  const by = {}; SIGNALS2.forEach(x => { (by[x.cyc] = by[x.cyc] || []).push(x); });
  const nm = { '2015': '2015年の底', '2019': '2018〜19年の底', '2023': '2022〜23年の底', '今回': '今回（11/20時点）' };
  return '<section class="card"><h2>今の決まり（2026年12月〜）</h2><ul class="exit">' +
    '<li><b>持ち方</b>：2倍（MSTU・CONL）で持つ。中期の判定が20未満になった朝に1倍（MSTR・COIN）へ替え、75以上になった朝に2倍へ戻す。固定の値段の線は使わない</li>' +
    '<li><b>買い増し（現金があるとき）</b>：中期75以上で、20日の高値を朝9時の終値で上抜けたら、現金の半分。残りは、14日以上あけた次の合図で。底値圏・回復期だけ。重要な発表の前48時間は待つ</li>' +
    '<li><b>出口</b>：①半減期から150日目以降、元の株（MSTR・COIN）が半減期の日の終値の2倍を超えた後、高値から30%下げたら、その2倍の株の半分を売る。②残りは、半減期から400〜550日目に6回に分けて売る。③天井圏でBTCが200日線を2週間下回ったら、残りも売る</li></ul>' +
    '<h3>この決まりの根拠（2026年12月26日に計算し直し）</h3><ul class="exit">' +
    '<li><b>中期の判定に先読みはない</b>：日足を1日ずつ切って計算した値と、全期間で一度に計算した値は、2013年以降の全日で一致。毎朝の記録とも一致</li>' +
    '<li><b>1倍↔2倍の乗り換え</b>（2016年〜、BTCの日々の動きの2倍で計算。朝の判定→次の米国の引けで乗り換え）：年率 +91%。2倍の持ちっぱなしは +46%、1倍は +54%。経費（2倍の日に年6%、乗り換え1回0.3%）を引くと +82% 対 +38%。それでも途中の最大の下げは -94%。負けたのは2016〜17年だけ</li>' +
    '<li><b>買い増しの合図</b>（2014年〜、底値圏・回復期）：30日後に上がっていたのは、14日あけて数えた31回で77%、あけずに数えた59回で64%。ふつうの日は57%。底値圏（半減期から1000日目まで）に限ると6回で、30日後に上は4回、90日後に上は1回。「残りは次の合図で」の分け方には、まだ検証がありません</li>' +
    '<li><b>20日の高値の上抜け</b>：最初の日から3〜14日後に上がっていたのは58〜60%（ふつうの日53〜54%）。2020年以降は53〜56%で、差は小さい</li></ul>' +
    '<h3>以前の買い方（2026年11月まで。今は使っていません）</h3><ul class="exit">' +
    '<li><b>買い下がり（予定額の半分）</b>：半減期から750日目以降の底値圏で、底らしさ50%以上のとき、BTCの終値が90日ぶりの安値を付けたら1回目。その後は1回目の買値の-10%・-20%・-30%で買い足す（4回まで）。損切りは置かず、BTCが1回目から-50%で想定外のアラーム</li>' +
    '<li><b>確認買い（残り半分）</b>：中期の判定が「買い好機」になった日に1回目、その後14日以上あけて「打診買い」以上なら2回目。その時点で約定していない買い下がりの指値は取り消し、そのお金も確認買いに回して買い切る（2026年11月から）。底らしさ50%以上が条件。重要イベントの48時間前と清算リスクが高い日は見送り</li>' +
    '<li><b>銘柄</b>：5人の会議（時期・形・需給・検証・気持ち）の多数決でMSTR系かCOIN系を選ぶ。中期の判定が20未満の間は1倍、75以上（上がり始め）で1倍の玉も2倍へ替える</li>' +
    '<li><b>出口</b>：次の半減期から400〜550日目に分けて売り、200日線を2週間割ったら残りも売る</li></ul>' +
    '<h3>以前の買い方で、過去に出ていた合図</h3><p class="sub" style="margin-top:0">下＝買い下がり、確＝確認買い。損益は、その日に買って90日後・1年後・天井の出口で売った場合です。</p>' + Object.keys(by).map(k => { const st = by[k].some(x => x.MSTR); return '<h3 class="h3s">' + nm[k] + '</h3><div class="xscroll"><table class="tbl sm"><thead><tr><th>合図</th><th>BTC</th><th>90日後</th><th>1年後</th><th>出口</th>' + (st ? '<th>MSTR</th><th>COIN</th>' : '') + '</tr></thead><tbody>' + by[k].map(x => '<tr><th>' + x.kind.replace('買い下がり', '下').replace('確認買い', '確') + '<br><small>' + x.date.slice(2).replace(/-/g, '/') + '</small></th><td class="num">$' + x.px.toLocaleString('en-US') + '</td><td class="num">' + x.d90 + '</td><td class="num">' + x.d365 + '</td><td class="num">' + x.top.replace('進行中 ', '') + '</td>' + (st ? '<td class="num">' + (x.MSTR || '—').replace('進行中 ', '') + '</td><td class="num">' + (x.COIN || '—').replace('進行中 ', '') + '</td>' : '') + '</tr>').join('') + '</tbody></table></div>'; }).join('') +
    '<p class="sub">「出口」は次の天井の出口ルールで売った場合で、今回の行は11/20時点の損益です。MSTR・COINの列は、同じ合図の翌営業日に買って出口（今回は11/20）まで持った場合。アプリでは買い下がりの指値は株価で置くので、2回目以降の日付は実際とずれることがあります。</p></section>';
}
function provRecord() {
  const log = LS.get('log', []), by = new Map(log.map(x => [x.k, x])); let n = 0, hit = 0, n6 = 0, hit6 = 0, chN = 0, chHit = 0;
  log.forEach(x => { if (!x.pv) return; const nx = by.get(dkey(Date.parse(x.k + 'T00:00:00Z') + DAY)); if (!nx || !nx.pa) return;
    const okk = x.pv.a === nx.pa; n++; if (okk) hit++; if (x.pv.f >= 0.6) { n6++; if (okk) hit6++; } if (x.pv.a !== x.pa) { chN++; if (okk) chHit++; } });
  return '<section class="card"><h2>暫定の判定は当たっていたか</h2>' + (n ? '<p>暫定の結論が翌朝の確定と同じだったのは ' + n + '回中 ' + hit + '回。日足が60%以上進んでからの暫定に限ると ' + n6 + '回中 ' + hit6 + '回。暫定が「結論が変わる」と出した ' + chN + '回のうち、実際にそうなったのは ' + chHit + '回です。</p>' : '<p class="muted">まだ記録がありません。翌朝の確定と突き合わせて、自動で集計します。</p>') + '<p class="sub">暫定は、その日に最後に開いたときの内容で記録します。</p></section>';
}
function viewVerify() {
  if (!S.R) return '';
  const h = E.HORIZONS.find(x => x.k === S.sel), z = S.R.hz[S.sel], ev = z.ev, sim = z.sim;
  const stTxt = { ok: ['有効', 'シグナルが出た日の成績が、いつ買っても同じ場合を上回っています。'], warn: ['要注意', '全期間では上回っていますが、直近2年は下回っています。この時間軸の判定は割り引いて見てください。'], bad: ['機能していない', 'シグナルの優位性を確認できません。この時間軸では買い判定を出さず「様子見」に抑えています。'], thin: ['データ不足', '検証に必要な件数が足りません。'] }[ev.status];
  const tr = (label, a, b) => '<tr><th>' + label + '</th><td class="num">' + pc(a.win, 0, false) + '</td><td class="num">' + pc(a.mean) + '</td><td class="num">' + pc(b.win, 0, false) + '</td><td class="num">' + pc(b.mean) + '</td></tr>';
  const calls = ev.calls.map(c => '<li><span class="num">' + ymd(c.t) + '</span><span class="v-' + c.v + '">' + E.VERDICT[c.v] + '</span><span class="num">' + usd(c.px) + ' → ' + usd(c.px2) + '（' + pc(c.r) + '）</span><b class="' + (c.hit === null ? 'na' : c.hit ? 'hit' : 'miss') + '">' + (c.hit === null ? '対象外' : c.hit ? '的中' : '外れ') + '</b></li>').join('');
  const judged = ev.calls.filter(c => c.hit !== null), hits = judged.filter(c => c.hit).length;
  const pend = ev.pending.map(c => '<li><span class="num">' + ymd(c.t) + '</span><span class="v-' + c.v + '">' + E.VERDICT[c.v] + '</span><span class="num">' + usd(c.px) + '</span><b class="na">' + md(c.due) + ' に判定</b></li>').join('');
  const lg = evalLog(), lz = lg.hz[S.sel];
  const live = lg.n ? '<p>' + ymd(lg.first) + ' から ' + lg.n + ' 日分を記録。' + h.name + 'では、買い系の判定 ' + lz.buyN + ' 件中 ' + lz.buyHit + ' 件が的中、見送り判定 ' + lz.avN + ' 件中 ' + lz.avHit + ' 件が的中、' + lz.pend + ' 件が判定待ちです。</p>' + (lg.risk ? '<p>ロング清算リスクが「警戒」だった日の7日後は平均 ' + pc(lg.risk.hi) + '（' + lg.risk.hiN + '件）、それ以外の日は平均 ' + pc(lg.risk.lo) + '（' + lg.risk.loN + '件）。</p>' : '<p class="sub">清算・オプションの警戒フラグは過去データがないため、ここに記録が5件以上たまった時点で当たり外れを表示します。</p>') : '<p class="muted">まだ記録がありません。</p>';
  return '<section class="lead"><h1>当たっていたか</h1><p>今の買い方を過去のサイクルに当てはめた結果と、毎日の判定の答え合わせです。スコアの成績と毎日の記録は、開くたびに計算し直します。日付の入った表（◯月◯日時点）は、その日の数字のままです。</p></section>' +
    reviewCard() + theoriesCard() + ruleCard() + sellCard() + chartCard() + e2eCard() + ladderCard() + protectCard() +
    '<details class="more"><summary>細かい答え合わせ（確認買いの数字・毎日の判定の記録・スコアの成績など）</summary>' + wfCard() + fixedCard() + slogCard() + provRecord() +
    '<h2 class="sec" style="margin-top:22px">スコア（短期・中期・長期）の答え合わせ</h2>' +
    '<div class="seg wide" role="group" aria-label="時間軸">' + E.HORIZONS.map(x => '<button data-h="' + x.k + '" aria-pressed="' + (S.sel === x.k) + '">' + x.name + '<small>' + (x.d === 1 ? '1日' : x.d + '日') + '</small></button>').join('') + '</div>' +
    '<section class="card"><div class="row"><h2>' + h.name + 'シグナルの成績</h2><span class="badge b-' + ev.status + '">' + stTxt[0] + '</span></div><p>' + stTxt[1] + '</p>' +
    '<table class="tbl"><thead><tr><th></th><th colspan="2">全期間</th><th colspan="2">直近2年</th></tr><tr><th></th><th>勝率</th><th>平均</th><th>勝率</th><th>平均</th></tr></thead><tbody>' + tr('買い系の判定の日', ev.st.sig, ev.rc.sig) + tr('いつ買っても', ev.st.all, ev.rc.all) + tr('見送り判定の日', ev.st.avoid, ev.rc.avoid) + '</tbody></table>' +
    '<p class="sub">' + h.d + '日後に上がっていれば勝ち。検証期間は ' + (ev.first >= 0 ? ymd(S.d.t[ev.first]) : '—') + ' 以降の ' + ev.st.all.n + ' 日（重なりのない独立した期間に直すと約 ' + ev.indep + ' 回分）。各日の判定には、その日までに分かっていたデータだけを使っています。</p></section>' +
    '<section class="card"><h2>シグナルどおりに売買した場合</h2>' + equityChart() + '<p class="keys"><span><i class="k-px"></i>シグナルに従う</span><span><i class="k-200"></i>持ち続ける</span></p>' +
    '<table class="tbl"><thead><tr><th></th><th>年率</th><th>最大下落</th><th>保有日の割合</th></tr></thead><tbody><tr><th>シグナルに従う</th><td class="num">' + pc(sim.cagr, 0) + '</td><td class="num">' + pc(sim.mdd, 0) + '</td><td class="num">' + pc(sim.exposure, 0, false) + '</td></tr><tr><th>持ち続ける</th><td class="num">' + pc(sim.bcagr, 0) + '</td><td class="num">' + pc(sim.bmdd, 0) + '</td><td class="num">100%</td></tr></tbody></table>' +
    '<p class="sub">スコア60以上で買い、40未満で売り、その間は維持。売買のたびに手数料0.1%を引いています。売買 ' + sim.trades + ' 回、' + sim.years.toFixed(1) + ' 年間。BTC現物での結果です。</p></section>' +
    '<section class="card"><div class="row"><h2>直近の答え合わせ</h2><span class="num muted">' + hits + '/' + judged.length + ' 的中</span></div><ul class="calls">' + pend + calls + '</ul><p class="sub">' + h.d + '日おきに1件ずつ。買い系は上昇で的中、見送りは下落で的中、様子見は対象外です。</p></section>' +
    '<section class="card"><h2>このアプリが記録した判定</h2>' + live + '<p class="sub">開いた日の判定をこの端末に保存し、期日が来たら自動で照合します。後から計算し直した判定ではなく、その日に実際に表示した内容の記録です。</p></section>' +
    '<details class="card"><summary>計算のしかた</summary><p>テクニカル9種、出来高4種、オプション2種（Deribit DVOL、2021年以降）、資金調達率2種（Binance先物、2019年以降）、長期サイクル2種（長期成長線と200週線からの乖離。長期の判定だけに使用）の指標を毎日計算します。各指標が過去4年間で「' + h.d + '日後のリターン」とどれだけ連動していたかを相関で測り、それを重みにして合成したものがスコアです。スコアは過去4年の中での順位（0〜100）に直しています。</p><p>重みの計算にはその日より前に結果が確定していたデータしか使わないため、上の成績はすべて「当時知り得た情報だけで出した判定」の結果です。プット・コール比率、スキュー、建玉、清算の集中帯は長期の履歴が公開されていないのでスコアには入れず、警戒フラグとして判定を一段階下げる用途に限っています。</p></details>' + '</details>' + statusCard();
}

function meter(val, label, level) { if (!ok(val)) return '<div class="meter"><div class="row"><span>' + label + '</span><b class="muted">データなし</b></div></div>'; return '<div class="meter"><div class="row"><span>' + label + '</span><b class="lvl-' + (val >= 65 ? 'hi' : val >= 45 ? 'mid' : 'lo') + '">' + level + '<span class="num"> ' + val + '</span></b></div><div class="mtrack"><b style="width:' + val + '%" class="m-' + (val >= 65 ? 'hi' : val >= 45 ? 'mid' : 'lo') + '"></b></div></div>'; }
function viewFlow() {
  if (!S.R) return '';
  const q = S.liq, o = S.opt, price = S.price; let h = '<section class="lead"><h1>需給</h1><p>ETFの資金の出入り、レバレッジの積み上がり、オプション市場の構えを見ます。</p></section>';
  h += etfCard() + upsideCard(true);
  if (q && q.ok) {
    const kv = [];
    const ag = q.agg;
    if (ag && ag.ex.length > 1) { kv.push(['建玉の合計（' + ag.ex.map(x => x.name).join('・') + '）', Math.round(ag.total).toLocaleString('en-US') + ' BTC']); kv.push(['取引所ごとの割合', ag.ex.map(x => x.name + ' ' + pc(x.share, 0, false)).join('、')]); if (ok(ag.fund)) kv.push(['資金調達率（建玉で加重した平均）', pc(ag.fund, 4) + ' / 8時間']); }
    if (ok(q.fundNow)) kv.push(['資金調達率（Binance・直近）', pc(q.fundNow, 4) + ' / 8時間']);
    if (ok(q.fund7)) kv.push(['同 7日平均', pc(q.fund7, 4) + (ok(q.fundPct) ? '（1年の下位' + pc(q.fundPct, 0, false) + '）' : '')]);
    if (ok(q.oiNow)) { kv.push(['建玉（Binance USDT無期限）', Math.round(q.oiNow).toLocaleString('en-US') + ' BTC（約 $' + (q.oiVal / 1e9).toFixed(1) + 'B）']); kv.push(['建玉の増減', '24時間 ' + pc(q.oi1) + '、7日 ' + pc(q.oi7)]); kv.push(['同じ7日の価格', pc(q.px7)]); }
    if (ok(q.ls)) kv.push(['ロング/ショート口座比', q.ls.toFixed(2) + (ok(q.lsPct) ? '（30日の下位' + pc(q.lsPct, 0, false) + '）' : '')]);
    if (ok(q.top)) kv.push(['大口のロング/ショート比', q.top.toFixed(2)]);
    h += '<section class="card"><h2>清算の予兆</h2>' + meter(q.longRisk, 'ロング清算リスク（下への連鎖）', q.longLevel) + meter(q.shortRisk, 'ショート踏み上げリスク（上への連鎖）', q.shortLevel) +
      (q.flush ? '<p class="note good">建玉が急減しています。清算が一巡した可能性があります。</p>' : '') +
      '<dl class="kv">' + kv.map(x => '<dt>' + x[0] + '</dt><dd class="num">' + x[1] + '</dd>').join('') + '</dl>' +
      (q.oiSeries ? '<div class="row"><span class="sub">建玉の30日推移</span>' + spark(q.oiSeries.map(x => x.oi)) + '</div>' : '') +
      '<p class="sub">資金調達率が高い・建玉が急増・ロング口座が多い、が重なるほどロング清算リスクを高く出します。65以上で「警戒」とし、短期・中期の判定を一段階下げます。</p></section>';
    if (q.clusters) {
      const li = (x, lab) => '<li><b class="num">' + usd(x.p) + '</b><span class="num dist">' + pc(x.dist) + '</span><span>' + lab + '</span></li>';
      h += '<section class="card"><h2>清算が集中しそうな価格帯（推定）</h2>' + clusterChart() + '<p class="keys"><span><i class="k-p"></i>ロングの清算（下）</span><span><i class="k-c"></i>ショートの清算（上）</span></p>' +
        '<ul class="clist">' + q.clusters.above.slice(0, 2).sort((x, y) => y.p - x.p).map(x => li(x, 'ショート清算')).join('') + q.clusters.below.slice(0, 3).sort((x, y) => y.p - x.p).map(x => li(x, 'ロング清算')).join('') + '</ul>' +
        (ag && ag.seriesEx ? '<p class="sub">清算の集中帯は ' + ag.seriesEx.join('・') + ' の建玉を合算して推定しています。</p>' : '<p class="sub">清算の集中帯は Binance の建玉だけで推定しています（他の取引所の履歴を取得できていません）。</p>') + '<p class="sub">直近30日で建玉が増えた価格を建値とみなし、10・25・50・100倍のレバレッジで清算される水準を積み上げた推定です。すでに価格が通過した水準は除いています。取引所の実際の清算注文ではありません。</p></section>';
    }
  } else h += '<section class="card"><h2>清算の予兆</h2><p class="muted">先物データを取得できないため表示できません。' + esc((S.status.fut && S.status.fut.note) || '') + '</p></section>';
  if (o) {
    const kv = [['P/C比（建玉）', ok(o.pcrOI) ? o.pcrOI.toFixed(2) : '—'], ['P/C比（24時間の出来高）', ok(o.pcrVol) ? o.pcrVol.toFixed(2) : '—'], ['IV（約' + Math.round(o.ivDays) + '日満期・現値付近）', ok(o.atmIV) ? o.atmIV.toFixed(1) + '%' : '—'],
      ['スキュー（下10%プット−上10%コール）', ok(o.skew) ? (o.skew > 0 ? '+' : '') + o.skew.toFixed(1) + 'pt' : '—'], ['DVOL', ok(o.dvol) ? o.dvol.toFixed(1) + (ok(o.dvolPct) ? '（1年の下位' + pc(o.dvolPct, 0, false) + '）' : '') : '—'],
      ['織り込む変動幅', ok(o.move7) ? '7日 ±' + pc(o.move7, 1, false) + '（' + usd(price * (1 - o.move7)) + '〜' + usd(price * (1 + o.move7)) + '）' : '—'],
      ['コール建玉の壁', o.callWall ? usd(o.callWall.K) + '（' + pc(o.callWall.K / price - 1) + '）' : '—'], ['プット建玉の壁', o.putWall ? usd(o.putWall.K) + '（' + pc(o.putWall.K / price - 1) + '）' : '—']];
    h += (S.cbp ? '<section class="card"><h2>コインベース・プレミアム</h2><dl class="kv"><dt>直近7日の平均</dt><dd class="num">' + pc(S.cbp.p7, 3) + '</dd><dt>90日の平均</dt><dd class="num">' + pc(S.cbp.p90, 3) + '</dd><dt>その差</dt><dd class="num">' + pc(S.cbp.gap, 3) + '</dd>' + (ok(S.cbp.live) ? '<dt>いま</dt><dd class="num">' + pc(S.cbp.live, 3) + '</dd>' : '') + '</dl><p class="sub">米国の取引所Coinbaseの価格が、Binanceよりどれだけ高いかです。プラスなら米国の買いが強い状態です。2017年以降の検証では、7日平均が90日平均を上回るほど、その後1週間〜1か月のBTCが上がりやすい傾向でした。ただし今の判定にすでに含まれる情報と重なりが大きく、スコアに加えても成績は改善しなかったため、参考表示と注意喚起だけに使っています。</p></section>' : '') +
      '<section class="card"><h2>オプション市場</h2><dl class="kv">' + kv.map(x => '<dt>' + x[0] + '</dt><dd class="num">' + x[1] + '</dd>').join('') + '</dl></section>' +
      '<section class="card"><h2>' + ymd(o.main.exp) + ' 満期の建玉（最大の満期）</h2>' + strikeChart() + '<p class="keys"><span><i class="k-c"></i>コール（上）</span><span><i class="k-p"></i>プット（下）</span></p>' +
      '<dl class="kv"><dt>マックスペイン</dt><dd class="num">' + usd(o.main.maxPain) + '（' + pc(o.main.maxPain / price - 1) + '）</dd><dt>満期まで</dt><dd class="num">' + o.main.days.toFixed(1) + ' 日</dd><dt>この満期のP/C比</dt><dd class="num">' + (ok(o.main.pcr) ? o.main.pcr.toFixed(2) : '—') + '</dd>' +
      (o.near.exp !== o.main.exp ? '<dt>直近満期（' + md(o.near.exp) + '）のマックスペイン</dt><dd class="num">' + usd(o.near.maxPain) + '</dd>' : '') + '</dl>' +
      '<p class="sub">マックスペインは、オプションの買い手の受け取りが最も小さくなる価格です。満期が近いほど、価格がそこへ寄る傾向があるとされます。</p></section>';
  } else h += '<section class="card"><h2>オプション市場</h2><p class="muted">Deribit から取得できないため表示できません。</p></section>';
  return h;
}

function toolsCard() { // 調べ役：このアプリで見られないものを補う、外の無料ツール
  const T = [
    ['CoinGlass', 'https://www.coinglass.com/', '清算の集中帯の地図、資金調達率、建玉、ETFの資金の出入り', 'このアプリの清算の帯は推定です。実際に近い地図はここで確認できます。値段のアラートも無料で設定できます'],
    ['Farside Investors', 'https://farside.co.uk/btc/', '米国の現物ビットコインETFの、毎日の資金の出入り', '大きな流出が何日も続いている間は、戻りが続きにくい傾向があります'],
    ['Strategy（公式）', 'https://www.strategy.com/', 'MSTRの保有BTC、mNAV（株の価値÷保有BTCの価値）、借入や優先株', 'mNAVが1倍を割ると、増資でBTCを買いにくくなります。このアプリでは自動で取れないので、ここで見てください'],
    ['CME FedWatch', 'https://www.cmegroup.com/markets/interest-rates/cme-fedwatch-tool.html', '次のFOMCで金利がどうなるかの、市場の織り込み', '利上げ・利下げの見込みが変わると、発表の前から値段が動きます'],
    ['Glassnode Studio', 'https://studio.glassnode.com/', 'MVRVなどオンチェーン指標のチャート（一部無料）', 'このアプリの「底らしさ」の元になっている指標を、長い期間のチャートで見られます'],
    ['TradingView', 'https://www.tradingview.com/chart/', 'MSTR・COIN・MSTU・CONLとBTCの、リアルタイムのチャート', 'このアプリの株価は24時間取引のトークン化株式の値段か、BTCからの換算です。正確な値段と細かい足は、ここかmoomooで'],
    ['moomooの価格アラート', '', '気にしている株価（MSTU・CONLなど）', '値段だけ知りたいときは、moomooのアラートが早い。ただし、売り買いの判断は株価ではなく、朝の中期の判定で決めます']
  ];
  return '<section class="card"><h2>外の使えるツール</h2><p>このアプリで自動では取れないものを、無料で見られる場所です。</p><ul class="tools">' + T.map(x => '<li><b>' + (x[1] ? '<a href="' + x[1] + '" target="_blank" rel="noopener">' + x[0] + '</a>' : x[0]) + '</b><span>' + x[2] + '</span><small>' + x[3] + '</small></li>').join('') + '</ul></section>';
}
function statusCard() {
  const stat = Object.keys(S.status).map(k => { const s2 = S.status[k]; return '<li class="' + (s2.ok ? 'ok' : 'ng') + '"><b>' + s2.name + '</b><span>' + esc(s2.note || '') + '</span></li>'; }).join('');
  return '<section class="card"><h2>データの取得状況</h2><ul class="stat">' + stat + '</ul><p class="sub">判定に使う日足は ' + ymd(S.d.t[S.d.c.length - 1]) + '（UTC）の確定分まで。開いている間は5分ごとに更新します。</p></section>';
}
function viewChart() { // 見て考えるための画面：チャートと振り返り、長い見込み
  if (!S.R) return '<section class="card"><p class="muted">データを読み込んでいます…</p></section>';
  const hz = S.R.hz[S.sel], H = E.HORIZONS.find(h => h.k === S.sel);
  const cats = Object.keys(E.CATS).map(k => { const p = hz.sc.catPct[k]; return '<div class="cat"><span>' + E.CATS[k] + '</span><span class="cat-bar">' + (ok(p) ? '<b style="width:' + p.toFixed(0) + '%" class="cb-' + E.verdictOf(p) + '"></b>' : '') + '</span><span class="num">' + (ok(p) ? Math.round(p) : '—') + '</span></div>'; }).join('');
  const fs = hz.sc.factors.filter(f => f.contrib).sort((x, y) => Math.abs(y.contrib) - Math.abs(x.contrib)).slice(0, 6);
  const facts = fs.length ? '<ul class="facts">' + fs.map(f => '<li><span class="' + (f.contrib > 0 ? 'up' : 'dn') + '">' + (f.contrib > 0 ? '押し上げ' : '押し下げ') + '</span><span>' + f.label + '</span><span class="num">' + f.text + '</span></li>').join('') + '</ul>' : '';
  return '<section class="lead"><h1>チャートと見込み</h1><p>判定の根拠を、図と過去の答え合わせで確かめる画面です。</p></section>' + intradayChart() + weekCard() +
    '<section class="card"><div class="row"><h2>価格と予測レンジ</h2><div class="seg" role="group" aria-label="表示期間">' + [[90, '3か月'], [365, '1年'], [1460, '4年']].map(r => '<button data-range="' + r[0] + '" aria-pressed="' + (S.range === r[0]) + '">' + r[1] + '</button>').join('') + '</div></div>' + priceChart() +
    '<p class="keys"><span><i class="k-tr"></i>トレンドの通り道（直近60日）</span><span><i class="k-iv"></i>オプション市場が見込む揺れ幅（細い線は3回に2回、薄い線は20回に19回この中）</span><span><i class="k-px"></i>終値（3か月表示はローソク足）</span><span><i class="k-50"></i>50日線</span><span><i class="k-200"></i>200日線</span><span><i class="k-cone"></i>予測の幅（濃い帯は50%、薄い帯は80%）</span></p><p class="sub">チャート下の帯は、その日に出ていた' + H.name + '判定です。</p></section>' +
    bottomCard() + longChart() + topCard() + cycleCard() +
    '<details class="more"><summary>判定のもとになるスコア（時間軸ごと・内訳）</summary><section class="rails" aria-label="時間軸ごとの判定">' + E.HORIZONS.filter(h => h.k !== 'd').map(railHTML).join('') + '<p class="legend"><span><i class="z za"></i>見送り</span><span><i class="z zw"></i>様子見</span><span><i class="z zt"></i>打診買い</span><span><i class="z zb"></i>買い好機</span></p></section>' +
    '<section class="card"><h2>' + H.name + 'の判定の内訳</h2><div class="cats">' + cats + '</div>' + facts + '<p class="sub">各要因の重みは、過去4年のデータで ' + H.d + ' 日後の値動きと実際に連動していた度合いから毎回計算し直しています。</p></section></details>';
}
function viewEvents() {
  const now = Date.now(), ev = (S.events || allEvents()).filter(e => e.t < now + 120 * DAY);
  const li = ev.map(e => { const dd = (e.t - now) / DAY, left = dd < 0 ? '発表済み' : dd < 1 ? 'あと' + Math.max(1, Math.round(dd * 24)) + '時間' : 'あと' + Math.floor(dd) + '日'; return '<li class="' + (dd >= 0 && dd <= 2 && e.impact >= 3 ? 'soon' : '') + '"><div><b>' + esc(e.title) + '</b><span class="imp" aria-label="重要度' + e.impact + '">' + '●'.repeat(e.impact) + '</span></div><div class="sub"><span class="num">' + mdw(e.t) + ' ' + hm(e.t) + '</span>　' + left + (e.custom ? '　<button class="link" data-del="' + e.idx + '">削除する</button>' : '') + '</div></li>'; }).join('');
  return '<section class="lead"><h1>控えているイベント</h1><p>重要度●●●の発表の48時間前から、買い増しは待ちます。時刻はこの端末の現地時間です。</p></section>' +
    (BUILTIN.filter(e => e.t > now).length < 4 ? '<section class="card"><p>内蔵しているFOMC・雇用統計・CPIの予定が残りわずかです。新しい年の日程を入れ直す必要があります。</p></section>' : '') +
    '<section class="card"><ul class="events">' + li + '</ul><p class="sub">FOMCと米雇用統計・CPIは、FRBと米労働統計局が2026年11月時点で公表している予定です。日程は変更されることがあります。オプション満期は毎月最終金曜（17時 日本時間）を自動で計算しています。</p></section>' +
    '<section class="card"><h2>イベントを追加する</h2><p class="sub">MSTR・COINの決算日など、発表されたら追加してください。</p><div class="form"><label>内容<input id="ev-title" type="text" placeholder="例：MSTR 決算発表" maxlength="40"></label><label>日時<input id="ev-time" type="datetime-local"></label><label>重要度<select id="ev-imp"><option value="3">●●● 大きく動く（買い増しを48時間前から待つ）</option><option value="2">●● 表示のみ</option><option value="1">● 表示のみ</option></select></label><button class="btn" id="ev-add">イベントを追加する</button></div></section>' + toolsCard();
}

function planRecord() {
  const log = LS.get('log', []).filter(x => x.sp && Object.keys(x.sp).length); if (!log.length) return '';
  const items = [];
  log.slice().reverse().slice(0, 14).forEach(x => {
    Object.keys(x.sp).forEach(sym => {
      const st = S.stocks[sym]; if (!st || !st.vals) return;
      const v = st.vals, i = v.findIndex(r => r[0] > x.k); const e = x.sp[sym];
      let res = '判定待ち', cls = 'na';
      if (i >= 0 && i + 4 < v.length) {
        const after = v.slice(i, i + 5).map(r => r[1]), last = after[4], r5 = last / e.px - 1, minc = Math.min(...after);
        if (e.a === 'buy') { res = '5日後 ' + pc(r5); cls = r5 > 0 ? 'hit' : 'miss'; }
        else if (e.a === 'limit') { if (e.lim && minc <= e.lim) { res = '指値に到達'; cls = 'hit'; } else if (r5 > 0) { res = '届かず上昇 ' + pc(r5); cls = 'miss'; } else { res = '届かず下落 ' + pc(r5); cls = 'hit'; } }
        else { res = '5日後 ' + pc(r5); cls = r5 < 0 ? 'hit' : 'miss'; }
      }
      items.push('<li><span class="num">' + x.k.slice(5).replace('-', '/') + '</span><span>' + sym + ' ' + (e.a === 'buy' ? '買う' : PLAN[e.a][0]) + '</span><span class="num">' + usd2(e.px) + (e.lim && e.a !== 'buy' ? '（指値 ' + usd2(e.lim) + '）' : '') + '</span><b class="' + cls + '">' + res + '</b></li>');
    });
  });
  return '<section class="card"><h2>結論の答え合わせ</h2><ul class="calls">' + items.join('') + '</ul><p class="sub">開いた日に表示した行動を記録し、5営業日後の株価で自動判定します。「買う」「買い下がりを始める」は上がれば的中、「買わない」は下がれば的中です（終値ベースの概算）。</p></section>';
}
function viewStocks() {
  let h = '<section class="lead"><h1>資金と買った玉</h1><p>現金と、買った玉の記録です。記録すると、判定タブに玉ごとの判定とアラームが出ます。</p></section>';
  const have = ['MSTR', 'COIN'].filter(s => S.stocks[s] && S.stocks[s].an);
  const pos = LS.get('pos', []);
  if (S.pendingRestore) { const o = S.pendingRestore;
    h += '<section class="card" style="border:2px solid var(--buy)"><h2>控えから戻す</h2>' + (o.bad ? '<p class="muted">リンクの中身を読めませんでした。</p><button class="btn ghost" id="rs-no">閉じる</button>' : '<p>' + (o.at ? ymd(o.at) + ' に作った控えです。' : '') + '今の記録を、控えの内容で置き換えます。玉 ' + ((o.pos || []).length) + '件、現金 ' + usd(+o.cash || 0) + '。</p><button class="btn" id="rs-ok">戻す</button><button class="btn ghost" id="rs-no">やめる</button>') + '</section>'; }
  if (S.pendingImport) {
    const pi = S.pendingImport, nm = { buy: '確認買い', ladder: '買い下がり', trial: '試し', old: '以前からの保有', cash: '売ったお金' };
    h += '<section class="card" style="border:2px solid var(--buy)"><h2>記録の取り込み</h2>' + (pi.length ? (pi.some(x => x.r) ? '<p>' + [...new Set(pi.filter(x => x.r).map(x => x.sym))].join('・') + ' の今までの記録を消して、次の内容に置き換えます。</p>' : '<p>次の記録を、この端末に取り込みます。</p>') + '<ul class="pair">' + pi.map(x => '<li><span><b>' + x.sym + '</b>　' + nm[x.kind] + '</span><span class="num">' + (x.kind === 'cash' ? usd(x.cost) : usd2(x.cost) + ' × ' + x.qty + '株') + (x.date ? '　' + esc(x.date) : '') + '</span></li>').join('') + '</ul><button class="btn" id="imp-ok">取り込む</button><button class="btn ghost" id="imp-no">やめる</button>' : '<p class="muted">リンクの中身を読めませんでした。</p><button class="btn ghost" id="imp-no">閉じる</button>') + '</section>';
  }
  h += '<section class="card" id="fund"><h2>資金</h2><dl class="kv"><dt>現金（買うために用意している額）</dt><dd class="num">' + usd(cashBal()) + '</dd></dl><div class="form"><label>現金を直す（ドル）<input id="cash-set" type="number" inputmode="decimal" step="0.01" placeholder="' + cashBal() + '"></label><button class="btn ghost" id="cash-save">現金を直す</button><label>ASSTの株数（売ったら0）<input id="asst-set" type="number" inputmode="decimal" placeholder="' + asstQ() + '"></label><button class="btn ghost" id="asst-save">ASSTの株数を直す</button><label>買う銘柄<select id="buy-tk">' + [['MSTU', 'MSTU（MSTRの2倍）'], ['CONL', 'CONL（COINの2倍）'], ['MSTR', 'MSTR'], ['COIN', 'COIN'], ['auto', '状況で選ぶ（5人の会議で決める）']].map(x => '<option value="' + x[0] + '"' + (((S.cfg && S.cfg.buy) || 'auto') === x[0] ? ' selected' : '') + '>' + x[1] + '</option>').join('') + '</select></label><button class="btn ghost" id="tk-save">買う銘柄を決める</button></div><p class="sub">買った玉を記録すると、その金額が現金から自動で引かれます。売ったときは、玉の「売った」に受取額を入れると現金に足されます。</p></section>';
  const recK = p4On() ? 'buy' : S.recKind || (S.plan && S.plan.a !== 'buy' && (S.plan.a === 'ladder' || (S.plan.lad || []).length) ? 'ladder' : 'buy'), recT = S.plan ? planTicker(S.plan) : buyTicker();
  h += '<section class="card" id="pos-form"><h2>買った玉を記録する</h2>' + (pos.length ? '<ul class="pair">' + pos.map((p, i) => '<li class="lot"><span><b>' + p.sym + '</b>　' + kindName(p) + '　<span class="num">' + (p.kind === 'cash' ? usd(p.cost) : usd2(p.cost) + (p.qty ? ' × ' + p.qty + '株' : '')) + (p.date ? '　' + esc(p.date) : '') + '</span></span><span class="lot-act">' + (p.kind !== 'cash' ? '<input type="number" inputmode="decimal" id="q-' + i + '" placeholder="残りの株数" value="' + (p.qty || '') + '"><button class="link" data-qty="' + i + '">株数を直す</button>' : '') + '<input type="number" inputmode="decimal" id="s-' + i + '" placeholder="受取額$"><button class="link" data-sell="' + i + '">売った</button><button class="link" data-delpos="' + i + '">記録だけ消す</button></span></li>').join('') + '</ul>' : '<p class="muted">まだ記録がありません。買うたびに1つずつ記録すると、玉ごとに撤退ラインと「持ち続ける／乗り換える／売る」が判定タブに常に出て、割ったときは一番上にアラームが出ます。</p>') +
    '<div class="form"><label>種類<select id="pos-kind">' + (p4Era() ? '' : '<option value="ladder"' + (recK === 'ladder' ? ' selected' : '') + '>買い下がり（-10%ごとに4回まで）</option>') + '<option value="buy"' + (recK === 'buy' ? ' selected' : '') + '>買った（買い増し・乗り換え。現金から引く）</option><option value="old">以前から持っている（現金は動かさない）</option></select></label><label>銘柄<select id="pos-sym">' + ['MSTU', 'CONL', 'MSTR', 'COIN', 'MSTZ'].map(x => '<option' + (recT === x ? ' selected' : '') + '>' + x + '</option>').join('') + '</select></label><label>平均の買値（ドル）<input id="pos-cost" type="number" inputmode="decimal" step="0.01" placeholder="例：25.40"></label><label>株数<input id="pos-qty" type="number" inputmode="decimal" placeholder="例：100"></label><label>買った日（空欄なら今日）<input id="pos-date" type="date"></label><label style="flex-direction:row;display:flex;gap:8px;align-items:center"><input id="pos-pay" type="checkbox" checked style="width:auto;min-height:0"> 現金から差し引く</label><button class="btn" id="pos-add">この玉を記録する</button></div><p class="sub">この端末の中だけに保存されます。株式併合があった銘柄は、moomooに表示されている今の平均取得単価を入れてください。</p></section>';
  h += '<h2 class="sec" style="margin-top:22px">銘柄の分析</h2>';
  ['MSTR', 'COIN'].forEach(sym => {
    const st = S.stocks[sym]; if (!st) return;
    if (st.err) { h += '<section class="card"><h2>' + sym + '</h2><p class="muted">取得できません：' + esc(st.err) + '</p></section>'; return; }
    const an = st.an; if (!an) { h += '<section class="card"><h2>' + sym + '</h2><p class="muted">データが足りません。</p></section>'; return; }
    const rel = !ok(an.rz) ? '—' : an.rz <= -1 ? 'BTCに対して割安（' + an.rz.toFixed(1) + 'σ）' : an.rz >= 1 ? 'BTCに対して割高（+' + an.rz.toFixed(1) + 'σ）' : 'BTCに対して平均的（' + (an.rz > 0 ? '+' : '') + an.rz.toFixed(1) + 'σ）';
    const rows = E.HORIZONS.map(x => { const b = an.bt[x.k]; return '<tr><th>' + x.name + '（' + b.td + '営業日）</th><td class="num">' + pc(b.sig.win, 0, false) + '</td><td class="num">' + pc(b.sig.mean) + '</td><td class="num">' + pc(b.all.win, 0, false) + '</td><td class="num">' + pc(b.all.mean) + '</td></tr>'; }).join('');
    const mv = sym === 'MSTR' && S.mnav && S.mnav.length ? S.mnav[S.mnav.length - 1] : null;
    h += '<section class="card"><div class="row"><h2>' + sym + '</h2><span class="num big">' + usd2(an.px0 || an.px) + ' <small>' + an.date.slice(5).replace('-', '/') + 'の終値・' + pc(an.chg) + '</small></span></div>' +
      '<dl class="kv">' + (mv ? '<dt>mNAV（株の価値÷保有BTCの価値）</dt><dd class="num">' + mv.mnav.toFixed(2) + '倍（' + esc(mv.d.slice(5).replace('-', '/')) + '、記録' + S.mnav.length + '日分）</dd>' : '') + '<dt>BTCへの感応度（ベータ、90営業日）</dt><dd class="num">' + an.beta.toFixed(2) + ' 倍</dd><dt>BTCとの相関</dt><dd class="num">' + an.corr.toFixed(2) + '</dd><dt>BTC比の割安・割高</dt><dd>' + rel + '</dd><dt>RSI(14)</dt><dd class="num">' + an.rsi.toFixed(0) + '</dd><dt>50日線 / 200日線</dt><dd class="num">' + usd2(an.s50) + ' / ' + usd2(an.s200) + '</dd></dl>' +
      '<p class="sub">ベータ（BTCが1%動いたとき何%動くか）と割安・割高は、指値の換算と銘柄の会議に使っています。</p>' +
      '</section>';
  });
  if (S.news && S.news.items) {
    const nm = { MSTR: 'MSTR（Strategy）', COIN: 'COIN（Coinbase）', REG: '規制・法律（暗号資産全体）' };
    h += '<h2 class="sec" style="margin-top:22px">ニュース</h2>' + ['MSTR', 'COIN', 'REG'].map(k => { const it = newsFor(k).filter(x => k !== 'REG' || (x.tags || []).indexOf('規制・法律') >= 0).slice(0, 12); if (!it.length) return '';
      return '<section class="card"><h2>' + nm[k] + '</h2>' + (k !== 'REG' ? concernList(k, 6) : '') + '<ul class="news">' + it.map(x => '<li' + (x.concern ? ' class="nc"' : '') + '><a href="' + esc(x.link) + '" target="_blank" rel="noopener" title="' + esc(x.title) + '">' + esc(x.ja || x.title) + '</a><div>' + (x.concern ? '<span class="tg tw">懸念</span>' : '') + (x.tags || []).map(g => '<span class="tg">' + esc(g) + '</span>').join('') + '<small>' + esc(x.src || '') + '・' + md(x.t) + '</small></div></li>').join('') + '</ul></section>'; }).join('') +
      '<p class="sub">見出しはGoogleニュースから毎日取り込んでいます。日本語の記事はそのまま、英語の記事は機械翻訳で日本語にしたものだけを出しています（訳がおかしいときは、タップして元の記事を見てください）。種類と「懸念」は、見出しの言葉から自動で付けた目安です。</p>';
  }

  if (!have.length && !['MSTR', 'COIN'].some(s => S.stocks[s])) h += '<section class="card"><p class="muted">株価を読み込んでいます…</p></section>';
  if (S.stkSrc) h += '<p class="sub">株価：' + esc(S.stkSrc) + '。米国市場の終値を、取引終了後に毎日取り込んでいます。</p>';
  h += '<section class="card"><h2>設定</h2><div class="form"> <details><summary class="sub">米国株の今の値段（Twelve Dataの無料キーを入れると、10分ごとに実際の値段）</summary><label>Twelve Data のAPIキー<input id="td-key" type="text" autocomplete="off" value="' + esc(S.cfg.tdKey || '') + '" placeholder="キーを貼り付け"></label></details><p class="sub">判定に使う日足は、Bitstampの確定した日足（通知・検証と同じ）に固定しています。</p><button class="btn" id="cfg-save">設定を保存して更新する</button><button class="btn ghost" id="cfg-reset">保存データをすべて消す</button></div><p class="sub">設定・判定の記録・追加したイベントは、このブラウザの中だけに保存されます。</p></section>' +
    '<section class="card"><h2>記録の控え</h2><p>買った玉・現金・設定・追加した予定・判定の記録を、リンク1つに控えます。ブラウザのデータが消えても、このリンクを開けば戻せます。</p><button class="btn ghost" id="bk-make">控えのリンクを作る</button>' + (S.bkLink ? '<textarea id="bk-out" readonly style="width:100%;height:90px;margin-top:8px;font:12px monospace">' + esc(S.bkLink) + '</textarea><p class="sub">' + (S.bkCopied ? 'コピーしました。メモアプリなどに貼って保存してください。' : '長押しでコピーして、メモアプリなどに保存してください。') + '記録を足したら、作り直してください。</p>' : '') + '</section>' +
    '<section class="card"><h2>通知</h2><p>アプリを閉じていても、大事な合図（2倍↔1倍の乗り換え、買い増しの合図、出口の合図、安値割れ、サイクルの切り替わり、重要な発表の2日前）を、毎朝、確定した日足（朝9時の終値）で判定してスマホに通知します。届くのは、ふだん10〜11時ごろです（GitHubの自動実行が1〜2時間遅れるため）。これとは別に、見張っている線（20日の高値など）をBTCの1時間足の終値が抜けたときにも通知します（1時間ごとの予定ですが、数時間あくことがあります）。</p><ol class="steps"><li>Google Playで「ntfy」アプリを入れる</li><li>アプリの「＋」から、チャットで伝えたトピック名を入れて登録する（このページには載せていません）</li></ol><p class="sub">トピック名を知っている端末にしか届きません。名前は推測できない長さにしてあり、GitHubの非公開の設定に保存しています。他の人に教えないでください。通知には、持っている銘柄の名前（MSTU・CONLなど）とMSTUの買値は入りますが、株数と現金は入りません。玉ごとの撤退ラインは、アプリを開いたときにアラームで出ます。</p></section>';
  return h;
}

function renderTop() {
  const p = S.price, d = S.d, prev = d && d.c.length ? d.c[d.c.length - 1] : NaN;
  $('#px').textContent = ok(p) ? usd(p) : '—';
  $('#chg').textContent = ok(p) && ok(prev) && p !== prev ? '前日終値比 ' + pc(p / prev - 1) : '';
  $('#at').textContent = S.loading ? '更新中…' : S.at ? hm(S.at) + ' 更新' : '';
  $('#refresh').disabled = !!S.loading;
}
function render() {
  renderTop();
  const v = $('#view');
  if (S.fatal && !S.R) { v.innerHTML = '<section class="card"><h2>読み込めませんでした</h2><p>' + esc(S.fatal) + '</p><button class="btn" id="retry">もう一度読み込む</button></section>'; return; }
  const views = { judge: viewJudge, chart: viewChart, verify: viewVerify, flow: viewFlow, events: viewEvents, stocks: viewStocks };
  // 入力中の内容と、開いている折りたたみは、自動更新で消えないように引き継ぐ
  const keep = {}, same = v.dataset.tab === S.tab, ae = document.activeElement, focusId = ae && v.contains(ae) ? ae.id : null;
  if (same) v.querySelectorAll('input[id],select[id]').forEach(el => { keep[el.id] = el.value; });
  const opened = same ? [...v.querySelectorAll('details')].map(el => el.open) : [];
  const err = S.fatal ? '<section class="card"><h2>最新の計算に失敗しました</h2><p>' + esc(S.fatal) + '</p><p class="sub">下に出ているのは、前回うまく計算できたときの内容です。</p><button class="btn" id="retry">もう一度読み込む</button></section>' : '';
  v.innerHTML = err + (views[S.tab] || viewJudge)(); v.dataset.tab = S.tab;
  if (same) { Object.keys(keep).forEach(id => { const el = document.getElementById(id); if (el && keep[id] !== '' && id !== 'src') el.value = keep[id]; }); v.querySelectorAll('details').forEach((el, i) => { if (opened[i]) el.open = true; }); if (focusId) { const el = document.getElementById(focusId); if (el) el.focus({ preventScroll: true }); } }
  document.querySelectorAll('.tabs a').forEach(a => a.setAttribute('aria-current', a.dataset.tab === S.tab ? 'page' : 'false'));
}

/* ================= events / boot ================= */
function takeImport() { // リンクで渡された記録（#import=... / 控えの #restore=...）を受け取る。データはこの端末の外には送られない
  const h = location.hash || '';
  if (h.startsWith('#tdkey=')) { const k = decodeURIComponent(h.slice(7)).replace(/[^A-Za-z0-9]/g, ''); if (k.length >= 16) { S.cfg = Object.assign({}, S.cfg, { tdKey: k }); LS.set('cfg', S.cfg); LS.del && LS.del('tdp'); S.tdKeySet = true; } history.replaceState(null, '', location.pathname + '#judge'); return false; }
  if (h.startsWith('#restore=')) { try { let b = h.slice(9).replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; S.pendingRestore = JSON.parse(decodeURIComponent(escape(atob(b)))); } catch (e) { S.pendingRestore = { bad: true }; } history.replaceState(null, '', location.pathname + '#stocks'); return true; }
  if (!h.startsWith('#import=')) return false;
  try { let b = h.slice(8).replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; const a = JSON.parse(atob(b)); if (Array.isArray(a)) S.pendingImport = a.filter(x => x && ETF[x.sym] && x.cost > 0 && ['buy', 'ladder', 'trial', 'old', 'cash'].includes(x.kind)); } catch (e) { S.pendingImport = []; }
  history.replaceState(null, '', location.pathname + '#stocks'); return true;
}
function route() { takeImport(); const t = (location.hash || '#judge').slice(1); S.tab = ['judge', 'chart', 'verify', 'flow', 'events', 'stocks'].includes(t) ? t : 'judge'; render(); window.scrollTo(0, 0); }
document.addEventListener('click', e => {
  const sv = e.target.closest && e.target.closest('.turn-svg');
  if (sv) { const pts = JSON.parse(sv.dataset.pts), r = sv.getBoundingClientRect(), W = +sv.dataset.w, pl = +sv.dataset.pl, pr = +sv.dataset.pr, x = (e.clientX - r.left) / r.width * W, k = Math.max(0, Math.min(pts.length - 1, Math.round((x - pl) / (W - pl - pr) * (pts.length - 1)))), p = pts[k], cx = pl + k / (pts.length - 1) * (W - pl - pr);
    const ln = sv.querySelector('.tcur'); ln.setAttribute('x1', cx); ln.setAttribute('x2', cx); const o = sv.parentNode.querySelector('.tread'); if (o) o.textContent = p[0] + '　BTC $' + p[1].toLocaleString('en-US') + '　底らしさ ' + p[2] + '%　中期 ' + p[3]; return; }
  { const li = e.target.closest && e.target.closest('.todo li[data-done]'); if (li && !e.target.closest('button') && !e.target.closest('a')) { const key = 'done.' + dkey(Date.now()), a = new Set(LS.get(key, [])), k = li.dataset.done; a.has(k) ? a.delete(k) : a.add(k); LS.set(key, [...a]); render(); return; } }
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.ui) { LS.set('ui', t.dataset.ui); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.q) { const c = t.closest('.qcard'); if (c) { c.classList.toggle('qopen'); t.textContent = c.classList.contains('qopen') ? '×' : '?'; } return; }
  if (t.dataset.h) { S.sel = t.dataset.h; render(); }
  else if (t.dataset.range) { S.range = +t.dataset.range; render(); }
  else if (t.id === 'refresh' || t.id === 'retry') refreshAll();
  else if (t.dataset.del != null) { const a = LS.get('events', []); a.splice(+t.dataset.del, 1); LS.set('events', a); S.events = allEvents(); if (S.R) decide(); render(); }
  else if (t.id === 'ev-add') {
    const title = $('#ev-title').value.trim(), tm = Date.parse($('#ev-time').value);
    if (!title || !ok(tm)) { t.textContent = '内容と日時を入力してください'; return; }
    const a = LS.get('events', []); a.push({ t: tm, title, impact: +$('#ev-imp').value, kind: 'custom' }); LS.set('events', a); $('#ev-title').value = ''; $('#ev-time').value = ''; S.events = allEvents(); if (S.R) decide(); render();
  }
  else if (t.dataset.delpos != null) { const a = LS.get('pos', []); a.splice(+t.dataset.delpos, 1); LS.set('pos', a); if (S.R) { S.plan = buildPlan(); S.pick = pickStock(); S.hold = holdAll(); } render(); }
  else if (t.id === 'bk-make') { const keys = ['pos', 'cash', 'cfg', 'events', 'buys', 'trial', 'log', 'ranges', 'orders']; const o = { v: 1, at: Date.now() }; keys.forEach(k => { const v = LS.get(k, null); if (v != null) o[k] = v; });
    const b = btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); S.bkLink = location.origin + location.pathname + '#restore=' + b; S.bkCopied = false;
    try { navigator.clipboard.writeText(S.bkLink).then(() => { S.bkCopied = true; render(); }, () => render()); } catch (e) { render(); } }
  else if (t.id === 'rs-ok') { const o = S.pendingRestore; if (o) { Object.keys(o).forEach(k => { if (k !== 'v' && k !== 'at') LS.set(k, o[k]); }); if (o.cfg) S.cfg = o.cfg; } S.pendingRestore = null; if (S.R) { S.plan = buildPlan(); S.pick = pickStock(); S.hold = holdAll(); } location.hash = 'judge'; }
  else if (t.id === 'rs-no') { S.pendingRestore = null; render(); }
  else if (t.id === 'imp-ok') { const rs = new Set((S.pendingImport || []).filter(x => x.r).map(x => x.sym)); const a = LS.get('pos', []).filter(x => !rs.has(x.sym)), key = x => [x.sym, x.kind, x.date, +x.cost, x.qty || 0].join('|'), have = new Set(a.map(key)); const imp = S.pendingImport || []; if (imp.some(x => x.kind === 'cash')) setCash((imp.some(x => x.r) ? 0 : cashBal()) + imp.filter(x => x.kind === 'cash').reduce((s, x) => s + (+x.cost || 0), 0)); imp.filter(x => x.kind !== 'cash').forEach(x => { if (!have.has(key(x))) a.push(Object.assign({ at: Date.now() }, x)); }); LS.set('pos', a); S.pendingImport = null; if (S.R) { S.plan = buildPlan(); S.pick = pickStock(); S.hold = holdAll(); writeLog(); } location.hash = 'judge'; }
  else if (t.id === 'imp-no') { S.pendingImport = null; render(); }
  else if (t.dataset.sell != null) { const k = +t.dataset.sell, a = LS.get('pos', []), v = +$('#s-' + k).value; if (!(v > 0)) { $('#s-' + k).placeholder = '受取額を入れて'; return; }
    const lot = a[k], h = (S.hold || []).find(x => x.i === k), q = $('#q-' + k) ? +$('#q-' + k).value : NaN;
    let got = v; const owed = +LS.get('owed', 0) || 0, use = Math.min(owed, got); if (use > 0) { LS.set('owed', owed - use); got -= use; }
    setCash(cashBal() + got);
    if (lot && h && (h.a === 'switch' || h.a === 'relev') && got >= 20) { const to = h.a === 'switch' ? ETF[lot.sym].und : LEVOF[lot.sym], sw = swaps(); sw.push({ sym: to, amt: Math.round(got * 100) / 100, t: Date.now() }); LS.set('swap', sw); }
    if (lot && q > 0 && lot.qty > 0 && q < lot.qty) lot.qty = q; else a.splice(k, 1);
    LS.set('pos', a); if (S.R) { S.plan = buildPlan(); S.pick = pickStock(); S.hold = holdAll(); } render(); }
  else if (t.dataset.asst != null) { LS.set('asst', Math.max(0, +t.dataset.asst || 0)); render(); }
  else if (t.id === 'asst-save') { const v = +$('#asst-set').value; if (v >= 0 && $('#asst-set').value !== '') { LS.set('asst', v); render(); } }
  else if (t.id === 'cash-save') { const v = +$('#cash-set').value; if (v >= 0 && $('#cash-set').value !== '') { setCash(v); LS.del('swap'); LS.del('owed'); if (v < P4ADD_MIN) LS.del('p4add'); if (S.R) S.hold = holdAll(); render(); } }
  else if (t.id === 'tk-save') { S.cfg = Object.assign({}, S.cfg, { buy: $('#buy-tk').value }); LS.set('cfg', S.cfg); if (S.R) { S.plan = buildPlan(); S.hold = holdAll(); } render(); }
  else if (t.dataset.qty != null) { const k = +t.dataset.qty, a = LS.get('pos', []), v = +$('#q-' + k).value; if (a[k] && v > 0) { a[k].qty = v; LS.set('pos', a); if (S.R) { S.pick = pickStock(); S.hold = holdAll(); } render(); } }
  else if (t.id === 'pos-add') {
    const cost = +$('#pos-cost').value, qty = +$('#pos-qty').value || null, date = $('#pos-date').value || null;
    if (!(cost > 0)) { t.textContent = '買値を入力してください'; return; }
    if (!(qty > 0)) { t.textContent = '株数を入力してください'; return; }   // 株数のない記録は、金額の計算ができず画面が止まるので受け付けない
    const today = dkey(Date.now()), dt = date || today, kind = $('#pos-kind') ? $('#pos-kind').value : 'buy';
    const lot = { sym: $('#pos-sym').value, cost, qty, date: dt, kind, at: Date.now() }; if (dt === today && ok(S.price)) lot.btc = Math.round(S.price);
    const sw = LS.get('swap', []) || [], si = sw.findIndex(x => x.sym === lot.sym), pa = si < 0 ? p4Add() : null;
    if (si >= 0) { sw.splice(si, 1); LS.set('swap', sw); }   // 乗り換えの替え先を買った
    else if (kind === 'buy' && pa && pa.k === 'buy' && ETF[lot.sym] && ETF[lot.sym].L === 2) { lot.add = pa.part; if (pa.part === 1) LS.set('p4add', { t: Date.now() }); else LS.del('p4add'); }   // 買い増しの合図が出ている日に買った分だけ、1回目・2回目と数える
    const a = LS.get('pos', []); a.push(lot);
    if (si >= 0 || ((kind === 'buy' || kind === 'trial' || kind === 'ladder') && $('#pos-pay') && $('#pos-pay').checked)) { const need = cost * qty, have = cashBal(); if (need > have + 0.005) LS.set('owed', (+LS.get('owed', 0) || 0) + need - have); setCash(have - need); }   // 先に買いを記録して現金が足りない分は覚えておき、後の「売った」の受取額から引く（無いお金が現金に残らないように）
    if (cashBal() < P4ADD_MIN && !(lot.add === 1)) LS.del('p4add');
    LS.set('pos', a); S.recKind = null; if (S.R) { S.plan = buildPlan(); S.pick = pickStock(); S.hold = holdAll(); writeLog(); } location.hash = 'judge';
  }
  else if (t.dataset.keep != null) { const a = LS.get('pos', []), k = +t.dataset.keep; if (a[k]) { if (a[k].keep2x) delete a[k].keep2x; else a[k].keep2x = ymd(Date.now()) + 'に決定'; LS.set('pos', a); S.hold = holdAll(); render(); } }
  else if (t.dataset.ord) {
    if (t.dataset.ord === 'set') { const lo = ladderOrders(S.plan); if (lo) LS.set('orders', { t: lo.t, rows: lo.rows, exp: lo.exp, at: Date.now() }); }
    if (t.dataset.ord === 'cancel') LS.del('orders');
    if (t.dataset.ord === 'fix') { const po = placedOrders(), f1 = ladderLots()[0]; if (po && f1) { po.rows = po.rows.map((r, k) => k === 0 ? Object.assign({}, r, { px: f1.cost }) : Object.assign({}, r, { px: Math.floor(f1.cost * (1 - LAD_STEP * k) * 100) / 100 })); LS.set('orders', po); } }
    render(); }
  else if (t.closest && t.closest('.todo li[data-done]') && !t.closest('.ord') && !t.closest('button')) { const k = +t.closest('.todo li[data-done]').dataset.done, key = 'done.' + dkey(Date.now()), a = new Set(LS.get(key, [])); a.has(k) ? a.delete(k) : a.add(k); LS.set(key, [...a]); render(); }
  else if (t.dataset && t.dataset.selldone) { const a = LS.get('selldone', []) || []; a.push(t.dataset.selldone); LS.set('selldone', a.slice(-40)); render(); }
  else if (t.dataset && t.dataset.p3) { const k = t.dataset.p3, p = LS.get('p3', null) || p3Plan() || Object.assign({ start: dkey(Date.now()) }, P3_DEFAULT); if (k !== 'on') p[k] = true; LS.set('p3', p); render(); }
  else if (t.dataset && t.dataset.bet) { const k = t.dataset.bet, b = LS.get('bet', null) || Object.assign({}, BET_DEFAULT); if (k === 'placed') b.o = betOrders(b); if (k !== 'on') b[k] = true; LS.set('bet', b); render(); }
  else if (t.closest && t.closest('.mini')) { const go = t.closest('.mini').dataset.go; if (go === 'events') { location.hash = 'events'; return; } if (['bottom', 'long', 'week'].includes(go) && S.tab !== 'chart') { location.hash = 'chart'; setTimeout(() => { const el2 = document.getElementById('c-' + go); if (el2) el2.scrollIntoView({ block: 'start' }); }, 80); return; } const el = go === 'today' ? document.querySelector('.today') : document.getElementById('c-' + (go === 'soon' ? 'next7' : go)); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (t.closest && t.closest('.tile')) { const go = t.closest('.tile').dataset.go, el = go === 'today' ? document.querySelector('.today') : go === 'events' ? null : document.getElementById('c-' + go); if (go === 'events') { location.hash = 'events'; return; } if (['bottom', 'long'].includes(go) && S.tab !== 'chart') { location.hash = 'chart'; setTimeout(() => { const el2 = document.getElementById('c-' + go); if (el2) el2.scrollIntoView({ block: 'start' }); }, 80); return; } if (go === 'concern') { const d = document.querySelector('.today .more-in.mb'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } } else if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (t.dataset.rec) { S.recKind = t.dataset.rec === 'trial' ? 'trial' : (S.plan && (S.plan.a === 'ladder' || ((S.plan.lad || []).length && S.plan.a !== 'buy'))) ? 'ladder' : 'buy'; location.hash = 'stocks'; setTimeout(() => { const el = document.getElementById('pos-form'); if (el) el.scrollIntoView(); }, 80); }
  else if (t.id === 'trial-add') { LS.set('trial', { t: Date.now(), btc: Math.round(S.price) }); if (S.R) { S.plan = buildPlan(); S.hold = holdAll(); } render(); }
  else if (t.id === 'trial-clear') { LS.del('trial'); if (S.R) { S.plan = buildPlan(); S.hold = holdAll(); } render(); }
  else if (t.id === 'buy-add') { const a = LS.get('buys', []); a.push({ t: Date.now(), btc: Math.round(S.price) }); LS.set('buys', a); if (S.R) { S.plan = buildPlan(); S.hold = holdAll(); } render(); }
  else if (t.id === 'buy-undo') { const a = LS.get('buys', []); a.pop(); LS.set('buys', a); if (S.R) { S.plan = buildPlan(); S.hold = holdAll(); } render(); }
  else if (t.id === 'cfg-save') { S.cfg = Object.assign({}, S.cfg, { tdKey: $('#td-key').value.trim(), src: 'bitstamp' }); LS.set('cfg', S.cfg); S.stocks = {}; refreshAll(); }
  else if (t.id === 'cfg-reset') {
    if (t.dataset.sure) { ['daily', 'dvol', 'fund', 'log', 'events', 'cfg', 'stk.MSTR', 'stk.COIN', 'long', 'pos', 'buys', 'ranges', 'trial', 'cash', 'orders'].forEach(LS.del); location.reload(); }
    else { t.dataset.sure = '1'; t.textContent = 'もう一度押すと、記録もすべて消えます'; }
  }
});
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.at && Date.now() - S.at > 5 * 60e3) refreshAll(); });

const cache = LS.get('daily', null);
if (cache && cache.rows && cache.rows.length > 300) { try { setData(cache.rows, cache.src, cache.at); S.dvol = LS.get('dvol', null); const lg = LS.get('long', null); S.longRows = lg ? lg.rows : null; const f = LS.get('fund', null); S.fund = f && f.last ? f : null; compute(); } catch (e) { /* 保存データが壊れていたら無視 */ } }
route();
refreshAll();
setInterval(() => { if (!document.hidden) refreshAll(); }, 5 * 60e3);
window.__S = S; window.__T = { computeProv, usSegments, nyDST, planLabel, etfAt, stockAt, refreshAll, LS };
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
