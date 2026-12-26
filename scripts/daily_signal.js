/* 毎日の判定（GitHub Actions で実行）。アプリと同じエンジンで、確定した日足から「市場全体の判定」を出す。
   - data/signal_log.json に毎日の判定を記録（アプリの検証タブと、月次の見直しで使う）
   - 状態が変わったら ntfy にスマホ通知を送る（個人の記録は使わない・送らない）
   使うデータ：data/btc-usd-daily.csv（Bitstamp日足）、data/onchain.json（MVRV・マイナー収入）
   注意：アプリはBinanceの日足と資金調達率・オプションも使うので、スコアは少し違うことがある */
const fs = require('fs'), path = require('path');
global.window = global; require(path.join(__dirname, '..', 'src', 'engine.js')); const E = global.Engine;
const ROOT = path.join(__dirname, '..'), DAY = 864e5, TOPIC = process.env.NTFY_TOPIC || '', APP = 'https://yasuaki0106-debug.github.io/shiome/';
const rows = fs.readFileSync(process.env.SIGNAL_CSV || path.join(ROOT, 'data', 'btc-usd-daily.csv'), 'utf8').trim().split('\n').slice(1).map(l => l.split(',')).filter(p => p[0] >= '2012-01-01' && +p[4] > 0);
const n = rows.length, d = { t: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
rows.forEach((x, i) => { d.t[i] = Date.parse(x[0] + 'T00:00:00Z'); d.o[i] = +x[1]; d.h[i] = +x[2]; d.l[i] = +x[3]; d.c[i] = +x[4]; d.v[i] = +x[5]; });
const L = { t: Array.from(d.t), c: Array.from(d.c) }, ls = E.longSeries(L), R = E.run(d, { pl: ls.resid, w200: ls.w200 });
const last = n - 1, key = rows[last][0], now = d.t[last] + DAY, price = d.c[last];
const cyc = E.cycleInfo(L, ls, now, price), MS = R.hz.s.pct, MM = R.hz.m.pct, ML = R.hz.l.pct;
// 底らしさ（アプリの bottomGauge と同じ5指標）
function gauge() {
  let oc = {}; try { oc = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'onchain.json'), 'utf8')); } catch (e) { /* なし */ }
  const idx = new Map(rows.map((x, i) => [x[0], i])), mk = () => new Array(n).fill(NaN);
  const from = k => { const a = mk(); (oc[k] || []).forEach(([dd, v]) => { const i = idx.get(dd); if (i != null) a[i] = +v; }); let lv = NaN, g = 0; for (let i = 0; i < n; i++) { if (a[i] === a[i]) { lv = a[i]; g = 0; } else if (lv === lv && ++g <= 3) a[i] = lv; } return a; };
  const sm = (a, w) => { const o = mk(); let s = 0, q = 0; for (let i = 0; i < n; i++) { const x = a[i]; if (x === x) { s += x; q++; } if (i >= w) { const y = a[i - w]; if (y === y) { s -= y; q--; } } if (i >= w - 1 && q >= w * 0.9) o[i] = s / q; } return o; };
  const mvrv = from('mvrv'), mr = from('minerrev'), mr365 = sm(mr, 365), m200 = sm(Array.from(d.c), 200);
  const wk = []; for (let i = n - 1; i >= 0; i -= 7) wk.unshift(i); const wr = E.rsi(Float64Array.from(wk.map(i => d.c[i])), 14), wrsi = mk(); wk.forEach((i, k) => { for (let j = i; j < Math.min(n, i + 7); j++) wrsi[j] = wr[k]; });
  let mx = 0; const dd = Array.from(d.c).map(x => { mx = Math.max(mx, x); return x / mx - 1; });
  const at = T => { let k = -1; for (let i = 0; i < n; i++) if (d.t[i] <= T) k = i; return k; };
  const pk = at(cyc.cur.peakT), lows = cyc.past.map(p => at(p.lowT)).filter(i => i >= 0);
  const S = [[mvrv, .60], [mr.map((x, i) => x / mr365[i]), .63], [wrsi, .59], [dd, .56], [Array.from(d.c).map((x, i) => x / m200[i]), .45]];
  let tot = 0, ws = 0; S.forEach(([a, w]) => { const b = lows.map(i => a[i]).filter(x => x === x), nw = a[last], tp = a[pk]; if (!b.length || !(nw === nw) || !(tp === tp)) return; let tg = Math.max(...b); if (b.length >= 3) { const k = b.length, mx = (k - 1) / 2, my = b.reduce((x, y) => x + y, 0) / k; let sxy = 0, sxx = 0; b.forEach((v, j) => { sxy += (j - mx) * (v - my); sxx += (j - mx) ** 2; }); const pr = my + sxy / sxx * (k - mx); if (pr > tg && pr < tp) tg = pr; } if (!(tp > tg)) return; tot += Math.min(1, Math.max(0, (tp - nw) / (tp - tg))) * w; ws += w; });
  return ws ? tot / ws : NaN;
}
const g = gauge(), inPhase = cyc.phase === 'bottom' || cyc.phase === 'recover';
let m90 = Infinity; for (let j = last - 90; j <= last; j++) m90 = Math.min(m90, d.c[j]);
const ladder = inPhase && g >= 0.5 && price <= m90 * 1.001;
const confirm = inPhase && g >= 0.5 && MM >= 75;
const levOff = MM < 20, levOn = MM >= 75;
// 前の安値の試し直し（アプリの retestState と同じ）
let rt = null; { let pk = -1; for (let i = 0; i < n; i++) if (d.t[i] <= cyc.cur.peakT) pk = i; if (pk >= 0 && last - pk >= 120) { let lo = Infinity, li = -1; for (let j = pk; j < last - 59; j++) if (d.c[j] < lo) { lo = d.c[j]; li = j; } let ni = -1; for (let j = li + 1; j <= last - 10; j++) if (d.c[j] < lo * 0.97 && (ni < 0 || d.c[j] < d.c[ni])) ni = j; const moved = ni >= 0; if (moved) { lo = d.c[ni]; li = ni; } /* アプリの retestState と同じ：割った後の新しい底が10日守られたら基準を移す */ let hi = 0; for (let j = li; j < last; j++) hi = Math.max(hi, d.c[j]); const big = moved || hi / lo - 1 >= .3; rt = { lo, lv: lo * 0.97, moved, retest: big && price <= lo * 1.05, broke: big && price < lo * 0.97 }; } }
const rec = { d: key, px: Math.round(price), s: Math.round(MS), m: Math.round(MM), l: Math.round(ML), g: Math.round(g * 100), ph: cyc.phase, day: cyc.day, lad: ladder, conf: confirm, lev: levOff ? 'off' : levOn ? 'on' : 'keep', rt: rt ? (rt.broke ? 'broke' : rt.retest ? 'retest' : null) : null };
function mstuBE() { // MSTU（平均$12.52）が買値に戻るBTC。アプリの p4BE と同じ考え方（直近90営業日のベータ）
  try { const S = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'stocks.json'), 'utf8')).symbols, ix = new Map(rows.map((x, i) => [x[0], i])), v = S.MSTR.filter(x => ix.has(x[0])).slice(-91), mu = S.MSTU.filter(x => ix.has(x[0])).slice(-1)[0];
    const a = [], b = []; for (let i = 1; i < v.length; i++) { a.push(Math.log(v[i][1] / v[i - 1][1])); b.push(Math.log(d.c[ix.get(v[i][0])] / d.c[ix.get(v[i - 1][0])])); }
    const m = x => x.reduce((s, y) => s + y, 0) / x.length, ma = m(a), mb = m(b); let c = 0, w = 0; a.forEach((x, i) => { c += (x - ma) * (b[i] - mb); w += (b[i] - mb) ** 2; });
    return Math.round(d.c[ix.get(mu[0])] * (1 + (Math.sqrt(12.52 / mu[1]) - 1) / (c / w)) / 500) * 500; } catch (e) { return NaN; } }
// 見張る節目（1時間ごとの line_watch.js が、抜けたら通知する）
try {
  const Z = E.entryZones(d, R.ind, price, null, null), L0 = [];
  const add = (p, name, kind, why) => { if (p > 0 && isFinite(p) && Math.abs(p / price - 1) < 0.3 && !L0.some(x => Math.abs(x.p / p - 1) < 0.01)) L0.push({ p: Math.round(p), name, kind, why }); };
  if (rt && (rt.retest || rt.broke || rt.moved)) { add(rt.lv, rt.moved ? '分かれ目（今回の底の3%下）' : '分かれ目（前の安値の3%下）', 'split', '日足の終値で割ると、過去は一段下げの形'); add(rt.lo, rt.moved ? '今回の底（終値）' : '前の安値', 'prevlow', '二番底になるかの境目'); }
  { let l10 = Infinity; for (let j = last - 9; j <= last; j++) l10 = Math.min(l10, d.l[j]); let l180 = Infinity; for (let j = Math.max(0, last - 179); j <= last; j++) l180 = Math.min(l180, d.l[j]); if (rt && l10 < rt.lo && l10 <= l180) add(l10, '直近の安値（日中）', 'recentlow', 'ヒゲで付けた新しい安値。終値でここを割ると、本当の新安値'); }
  (Z.above || []).slice(0, 2).forEach(z => add(z.mid, '上値の壁', 'wall', [...new Set(z.items.map(x => x.label))].join('・')));
  (Z.below || []).slice(0, 2).forEach(z => add(z.mid, '下値の支え', 'support', [...new Set(z.items.map(x => x.label))].join('・')));
  // 短い時間の節目：前日の高値・安値、直近7日の高値・安値
  add(d.h[last], '前日の高値', 'day', '参考：上抜けの翌日はむしろ下げ寄り（48%）'); add(d.l[last], '前日の安値', 'day', '割った後はむしろ戻しやすい（55〜57%）');
  let h7 = 0, l7 = Infinity; for (let j = last - 6; j <= last; j++) { h7 = Math.max(h7, d.h[j]); l7 = Math.min(l7, d.l[j]); }
  { let h20 = 0; for (let j = last - 19; j <= last; j++) h20 = Math.max(h20, d.h[j]); if (!L0.some(x => Math.abs(x.p / h20 - 1) < 0.003)) L0.push({ p: Math.round(h20), name: '20日の高値', kind: 'm20', why: '終値で上抜けた最初の日から3〜14日後に上がっていた割合58〜60%' }); }
  add(h7, '直近7日の高値', 'week', '参考：上抜けの後3〜14日で上がった割合57〜58%'); add(l7, '直近7日の安値', 'week', '割った後はむしろ戻しやすい（56〜59%）');
  // 利用者の線（2026-11-23）：MSTUの買値に戻る目安
  const be = mstuBE(); if (be > 0 && !L0.some(x => x.kind === 'user')) L0.push({ p: be, name: 'MSTUが買値に戻る目安', kind: 'user', why: 'MSTUの今の株価とMSTRの連動の強さから毎日計算。目減りは入れていない' });   // 近くの線があっても必ず入れる
  // キリのいい値段は入れない（2020年以降の日足で、5千・1万ドル刻みの値段は半端な値段と比べて止まりやすくなかった）
  add(R.ind.s20[last], '20日線', 'ma', '短い流れの境目。上に戻ると戻りが本物になりやすい'); add(R.ind.s50[last], '50日線', 'ma', '中くらいの流れの境目'); add(R.ind.s200[last], '200日線', 'ma', '長い流れの境目');
  /* 試しに動かすとき（SIGNAL_NOLOG）は書き出さない：自動の点検や手元の試しで、本物の見張る線を上書きしないため */
  if (!process.env.SIGNAL_NOLOG) fs.writeFileSync(path.join(ROOT, 'data', 'lines.json'), JSON.stringify({ d: key, px: Math.round(price), lines: L0.sort((a, b) => b.p - a.p) }));
} catch (e) { console.log('lines', e.message); }
// 記録
const LOG = path.join(ROOT, 'data', 'signal_log.json'); let log = []; try { log = JSON.parse(fs.readFileSync(LOG, 'utf8')); } catch (e) { log = []; }
const prev = log.length ? log[log.length - 1] : null;
if ((!prev || prev.d !== key) && !process.env.SIGNAL_NOLOG) { log.push(rec); fs.writeFileSync(LOG, JSON.stringify(log)); }
console.log(JSON.stringify(rec));
// 通知（状態が変わったときだけ）
const msgs = [], usd = x => '$' + Math.round(x).toLocaleString('en-US');
if (prev && prev.d !== key) {
  if (rec.lad && !prev.lad) msgs.push(['買い下がり開始の合図', 'BTCの終値 ' + usd(price) + ' が90日ぶりの安値です（底値圏・底らしさ' + rec.g + '%）。現金を使い切っているなら、やることはありません。', 'chart_with_downwards_trend']);
  if (rec.conf && !prev.conf) msgs.push(['上がり始めを確認しました（中期75以上）', '中期の判定が' + rec.m + 'で、上向きを確認しました。もう2倍で持っているなら、やることはありません。', 'white_check_mark']);
  { // 20日の高値を、朝9時の終値で上抜けた最初の朝
    const hh = i => { let h = 0; for (let j = i - 20; j < i; j++) h = Math.max(h, d.h[j]); return h; }, h0 = hh(last), h1 = hh(last - 1);
    if (price > h0 && !(d.c[last - 1] > h1)) msgs.push(rec.m >= 75 && (rec.ph === 'bottom' || rec.ph === 'recover' || rec.ph === 'up')
      ? ['買い増しの合図', 'BTCの朝9時の終値 ' + usd(price) + ' が直前20日の高値 ' + usd(h0) + ' を超え、中期の判定も' + rec.m + '（75以上）です。現金があれば、次の米国の通常取引（23:30〜、土日なら月曜の夜）で半分を使います。金額と株数はアプリの「今日やること」に出ます。過去31回は、14日後に71%、30日後に77%が上（ふつうの日は54%・57%）。今年9/21のように外れて大きく下げた回もあります。現金がなければ、やることはありません。', 'moneybag']
      : ['20日の高値を終値で上抜けました', 'BTCの朝9時の終値 ' + usd(price) + ' が、直前20日の高値 ' + usd(h0) + ' を超えました。ただ、中期の判定は' + rec.m + 'で75に届いていないので、買い増しの合図ではありません（この形の過去20回は、14日後に上がっていたのは40%）。', 'chart_with_upwards_trend']); }
  if (rec.lev === 'off' && prev.lev !== 'off') msgs.push(['2倍の玉は元の株へ', '中期の判定が' + rec.m + 'まで崩れました（20未満）。今夜の通常取引（23:30〜、土日なら月曜の夜）で、MSTU→MSTR、CONL→COINに替えます。ASSTはそのままです。', 'warning']);
  if (rec.lev === 'on' && prev.lev !== 'on') msgs.push(['2倍に戻せます', '中期の判定が' + rec.m + 'まで戻りました（75以上）。1倍に替えていた分があれば、今夜の通常取引（23:30〜）で MSTR→MSTU、COIN→CONL に戻します。もう2倍ならそのままです。', 'arrow_up']);
  if (rec.rt === 'broke' && prev.rt !== 'broke') msgs.push(['前の安値を割りました', 'BTCの終値 ' + usd(price) + ' が、前の安値の3%下 ' + usd(rt.lv) + ' を割りました。過去はこの後さらに下げてから底を付けています。', 'rotating_light']);
  { // 天井圏で、BTCが200日線を14日続けて下回った最初の朝：残りも売る合図（アプリの出口のルールと同じ）
    const s2 = R.ind.s200, b14 = i => { for (let j = i - 13; j <= i; j++) if (!(d.c[j] < s2[j])) return false; return true; };
    if (rec.ph === 'top' && b14(last) && !b14(last - 1)) msgs.push(['出口の合図：残りも売る', 'サイクルの天井圏で、BTCが200日線を2週間下回りました。MSTU・CONL・ASSTなど、残りも売る合図です。アプリで確認してください。', 'rotating_light']); }
  if (rec.ph !== prev.ph) msgs.push(['サイクルが「' + ({ up: '上昇期', top: '天井圏', down: '下落期', bottom: '底値圏', recover: '回復期' })[rec.ph] + '」に入りました', '半減期から' + rec.day + '日目です。アプリで、売り・買いの方針を確認してください。', 'calendar']);
}
// 大事な予定の2日前
const EV = [[Date.UTC(2026, 11, 4, 13, 30), '米雇用統計'], [Date.UTC(2026, 11, 9, 19), 'FOMC'], [Date.UTC(2026, 11, 10, 13, 30), '米CPI'], [Date.UTC(2027, 0, 8, 13, 30), '米雇用統計'], [Date.UTC(2027, 0, 13, 13, 30), '米CPI'], [Date.UTC(2027, 0, 27, 19), 'FOMC'], [Date.UTC(2027, 1, 5, 13, 30), '米雇用統計'], [Date.UTC(2027, 1, 11, 13, 30), '米CPI'], [Date.UTC(2027, 2, 5, 13, 30), '米雇用統計'], [Date.UTC(2027, 2, 10, 13, 30), '米CPI'], [Date.UTC(2027, 2, 17, 18), 'FOMC'], [Date.UTC(2027, 3, 2, 12, 30), '米雇用統計'], [Date.UTC(2027, 3, 13, 12, 30), '米CPI'], [Date.UTC(2027, 3, 28, 18), 'FOMC'], [Date.UTC(2027, 5, 9, 18), 'FOMC'], [Date.UTC(2027, 6, 28, 18), 'FOMC'], [Date.UTC(2027, 8, 15, 18), 'FOMC'], [Date.UTC(2027, 10, 17, 19), 'FOMC']];
if (prev && prev.d !== key) EV.forEach(([t, nm]) => { const h = (t - now) / 36e5; if (h > 24 && h <= 48) msgs.push([nm + 'まであと2日', '発表の前後は値が飛びやすい日です。慌てて動かず、判断は翌朝の中期の判定で。', 'hourglass']); });
// 2026-12-13：固定の逃げる線（$58,500）はやめた。2倍↔1倍は上の中期の判定（20未満・75以上）の通知で知らせる
if (process.env.NTFY_TEST) msgs.push(['潮目の通知テスト', 'この通知が届いていれば設定は完了です。大事な合図が出たときに、ここに届きます。今の判定：' + ({ up: '上昇期', top: '天井圏', down: '下落期', bottom: '底値圏', recover: '回復期' })[rec.ph] + '、中期 ' + rec.m + '、底らしさ ' + rec.g + '%' + (rec.lad ? '、買い下がりの合図あり' : ''), 'bell']);
// 買い下がり1本目の期限の朝に知らせる（アプリの ladderOrders と同じ決め方：開始から3営業日、近くに重要な発表や指数の実施日があればその翌営業日まで延ばす）
const US_CLOSED = ['2026-11-26', '2026-12-25', '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24'];
const tdays = (from, k) => { let t = from, c = 0; while (c < k) { t += DAY; const dd = new Date(t), w = dd.getUTCDay(), kk = dd.toISOString().slice(0, 10); if (w && w !== 6 && !US_CLOSED.includes(kk)) c++; } return t; };
const LADDER_ON = false;   // 2026-12-26：現金を使い切っているので、買い下がりの期限の通知は止めた（また現金で買い下がるときは true に）
if (LADDER_ON && prev && prev.d !== key) {
  let st = -1; for (let i = log.length - 1; i >= 0; i--) { if (log[i].lad && (i === 0 || !log[i - 1].lad)) { st = i; break; } }
  if (st >= 0) {
    const d0 = Date.parse(log[st].d + 'T00:00:00Z') + DAY; let exp = tdays(d0, 3);
    const IDX = [[Date.UTC(2026, 10, 30), 'MSTRのMSCI除外']], cand = EV.map(([t, nm]) => [t - (t % DAY), nm]).concat(IDX).filter(([t, nm]) => t > d0 && t < exp + (/MSCI/.test(nm) ? 10 : 3) * DAY).sort((a, b) => b[0] - a[0]);
    if (cand.length && cand[0][0] + DAY > exp) exp = tdays(cand[0][0], 1);
    const today = now - (now % DAY); if (exp === today) msgs.push(['今日が買い下がり1本目の期限です', '1本目の指値が今日の引けまでに届かなければ、引けに成行で買ってください（' + log[st].d.slice(5) + 'に始まった買い下がり）。届いていたら、アプリで記録すると残りの指値を出し直します。', 'alarm_clock']);
  }
}
async function send() {
  if (!TOPIC || !msgs.length || process.env.DRY) { console.log('通知', msgs.length, '件', TOPIC ? '' : '（トピック未設定）'); msgs.forEach(m => console.log(' ', m[0], '|', m[1])); return; }
  for (const [title, message, tag] of msgs) {
    const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: TOPIC, title, message, tags: [tag], click: APP, priority: 4 }) });
    console.log('ntfy', r.status, title);
  }
}
send();
