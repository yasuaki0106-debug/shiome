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
// 前の安値の試し直し（アプリの retestState と同じ式）。lo は今回の天井の後の終値の最安（直近59日を除く）。割った後の最安の終値が10日守られたら、基準をそこへ移す
let rt = null, pkI = -1; { for (let i = 0; i < n; i++) if (d.t[i] <= cyc.cur.peakT) pkI = i; if (pkI >= 0 && last - pkI >= 120) { let lo = Infinity, li = -1; for (let j = pkI; j < last - 59; j++) if (d.c[j] < lo) { lo = d.c[j]; li = j; } let ni = -1; for (let j = li + 1; j <= last; j++) if (d.c[j] < lo * 0.97 && (ni < 0 || d.c[j] < d.c[ni])) ni = j; const moved = ni >= 0 && last - ni >= 10; if (moved) { lo = d.c[ni]; li = ni; } rt = { lo, lv: lo * 0.97, moved, retest: price <= lo * 1.05, broke: price < lo * 0.97 }; } }
/* アプリ（src/app.js）と同じ一覧を使う：重要な発表の予定（BUILTIN）と、米国の休場日（US_CLOSED・US_HALF）。別々に持つと食い違うので、app.js から読み取る */
const APPSRC = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8'), fromApp = (re, f) => { try { const m = APPSRC.match(re); return m ? f(m[1]) : null; } catch (e) { return null; } };
const EV = (fromApp(/const BUILTIN = \[([\s\S]*?)\n\]\.map\(/, t => Function('U', 'return [' + t + ']')((y, m, dd, h, mi) => Date.UTC(y, m - 1, dd, h, mi || 0))) || []).filter(x => x[2] >= 3).map(x => [x[0], x[1].replace(/（.*?）/g, '')]).sort((x, y) => x[0] - y[0]);
const US_CLOSED = fromApp(/const US_CLOSED = (\[[^\]]*\]);/, t => JSON.parse(t.replace(/'/g, '"'))) || [], US_HALF = fromApp(/const US_HALF = (\[[^\]]*\]);/, t => JSON.parse(t.replace(/'/g, '"'))) || [];
function nextReg(t) { // t の後で、最初に注文が通る米国の通常取引（休場日・土日・夏時間を見る）。日本時間の「M/D（曜）HH:MM〜」で返す
  const H = 36e5, y = new Date(t).getUTCFullYear(), nth = (m, k) => { const x = new Date(Date.UTC(y, m, 1)); return Date.UTC(y, m, 1 + (7 - x.getUTCDay()) % 7 + 7 * (k - 1)); }, off = x => x >= nth(2, 2) + 7 * H && x < nth(10, 1) + 6 * H ? 4 : 5;
  const e0 = new Date(t - off(t) * H), base = Date.UTC(e0.getUTCFullYear(), e0.getUTCMonth(), e0.getUTCDate());
  for (let k = 0; k < 12; k++) { const b = base + k * DAY, w = new Date(b).getUTCDay(), key2 = new Date(b).toISOString().slice(0, 10); if (w === 0 || w === 6 || US_CLOSED.includes(key2)) continue;
    const o = off(b + 15 * H), open = b + (9.5 + o) * H, close = b + ((US_HALF.includes(key2) ? 13 : 16) + o) * H; if (t >= close) continue;
    const j = new Date(open + 9 * H); return (t >= open ? '今の通常取引' : '次の通常取引（' + (j.getUTCMonth() + 1) + '/' + j.getUTCDate() + '（' + '日月火水木金土'[j.getUTCDay()] + '） ' + String(j.getUTCHours()).padStart(2, '0') + ':' + String(j.getUTCMinutes()).padStart(2, '0') + '〜）'); }
  return '次の米国の通常取引'; }
/* 買い増しの合図（アプリの addSig と同じ）：中期75以上で、直近7日以内に「20日の高値を朝9時の終値で初めて上抜けた日」があり、今もその線の上 */
const Mp = R.hz.m.sc.pct, hh20 = k => { let h = 0; for (let j = k - 20; j < k; j++) h = Math.max(h, d.h[j]); return h; };
function addSig(i) { if (!(Mp[i] >= 75)) return null; for (let a = i; a > i - 7; a--) if (d.c[a] > hh20(a) && !(d.c[a - 1] > hh20(a - 1))) return d.c[i] > hh20(a) ? { at: a, lv: hh20(a) } : null; return null; }
const sg = addSig(last), evSoon = EV.filter(([t]) => t > now && t < now + 2 * DAY)[0], s200 = R.ind.s200, b14 = i => { for (let j = i - 13; j <= i; j++) if (!(d.c[j] < s200[j])) return false; return true; };
// 記録（毎朝の状態。通知は「前の記録との違い」で出すので、日足が1朝届かなくても次の朝に出る）
const LOG = process.env.SIGNAL_LOG || path.join(ROOT, 'data', 'signal_log.json'); let log = []; try { log = JSON.parse(fs.readFileSync(LOG, 'utf8')); } catch (e) { log = []; }
/* 2倍の株の売り方（2026-12-27。アプリ src/app.js の SELL・stopCalc と同じ書き方。自動の点検が同じことを確かめる） */
const SELL = { arm: 150, gain: 2, dd: 0.30, from: 400, to: 550, n: 6 };
function stopCalc(rows, h) { let base = NaN, hi = 0, hit = null; for (const r of rows) { const t = Date.parse(r[0] + 'T00:00:00Z'), c = +r[1]; if (t < h || !(c > 0)) continue; if (!(base > 0)) base = c; if (c > hi) hi = c; const day = Math.floor((t - h) / 864e5); if (!hit && day >= SELL.arm && day <= SELL.to && hi >= base * SELL.gain && c <= hi * (1 - SELL.dd)) hit = { d: r[0], px: c, hi, day }; } return { base, hi, armed: base > 0 && hi >= base * SELL.gain, line: hi * (1 - SELL.dd), hit }; }
const xh = cyc.day < 600 ? cyc.cur.h : cyc.nextHalving, xday = Math.floor((now - xh) / DAY);   // 出口の基準の半減期（アプリの exitBase と同じ）
let STK = {}; try { STK = JSON.parse(fs.readFileSync(process.env.SIGNAL_STOCKS || path.join(ROOT, 'data', 'stocks.json'), 'utf8')).symbols || {}; } catch (e) { console.error('株価の履歴を読めません（売りの合図は出せません）', e.message); }
const stopHit = {}; ['MSTR', 'COIN'].forEach(u => { const r = (STK[u] || []).filter(x => x[0] <= key), s = xday >= SELL.arm && r.length ? stopCalc(r, xh) : null; stopHit[u] = s && s.hit ? s.hit : null; });
const xdates = [...Array(SELL.n)].map((_, k) => xh + Math.round(SELL.from + k * (SELL.to - SELL.from) / (SELL.n - 1)) * DAY), xn = xdates.filter(t => t <= now).length;
const prev = log.length ? log[log.length - 1] : null, fresh = !prev || prev.d !== key;
const rec = { d: key, px: Math.round(price), s: Math.round(MS), m: Math.round(MM), mm: Math.round(MM * 10) / 10, l: Math.round(ML), g: Math.round(g * 100), ph: cyc.phase, day: cyc.day, lad: ladder, conf: confirm, lev: levOff ? 'off' : levOn ? 'on' : 'keep', rt: rt ? (rt.broke ? 'broke' : rt.retest ? 'retest' : null) : null,
  add: sg && inPhase ? (evSoon ? 1 : 2) : 0,                       // 買い増しの合図：0なし、1出ているが発表の前で待ち、2買ってよい
  exit: cyc.phase === 'top' && b14(last),                           // 出口：天井圏で、BTCが200日線を14日下回っている
  stp: { MSTR: stopHit.MSTR ? stopHit.MSTR.d : 0, COIN: stopHit.COIN ? stopHit.COIN.d : 0 },   // 元の株が高値から30%下げた日（2倍の株の半分を売る合図）
  xn,                                                              // 出口の6回のうち、何回目の日まで来たか
  ev: (prev && prev.ev ? prev.ev.filter(t => t > now) : []) };      // 「あと2日」を知らせ済みの発表
// 見張る節目（1時間ごとの line_watch.js が、抜けたら通知する）
let LINES = null;
try {
  const Z = E.entryZones(d, R.ind, price, null, null), L0 = [];
  const add = (p, name, kind, why) => { if (p > 0 && isFinite(p) && Math.abs(p / price - 1) < 0.3 && !L0.some(x => Math.abs(x.p / p - 1) < 0.01)) L0.push({ p: Math.round(p), name, kind, why }); };
  { let h20 = 0; for (let j = last - 19; j <= last; j++) h20 = Math.max(h20, d.h[j]); L0.push({ p: Math.round(h20), name: '20日の高値', kind: 'm20', why: '終値で上抜けた最初の日から3〜14日後に上がっていた割合58〜60%（ふつうの日は53〜54%）' }); }   // 必ず入れる（近くに別の線があっても消さない）
  if (rt) { add(rt.lv, rt.moved ? '分かれ目（今回の底の3%下）' : '分かれ目（前の安値の3%下）', 'split', '日足の終値で割ると、過去は一段下げの形'); add(rt.lo, rt.moved ? '今回の底（終値）' : '前の安値', 'prevlow', '二番底になるかの境目'); }
  { let l10 = Infinity, lc = Infinity; for (let j = last - 9; j <= last; j++) l10 = Math.min(l10, d.l[j]); for (let j = Math.max(0, pkI); j <= last; j++) lc = Math.min(lc, d.l[j]); if (rt && l10 < rt.lo && l10 <= lc) add(l10, '直近の安値（日中）', 'recentlow', 'ヒゲで付けた新しい安値。終値でここを割ると、本当の新安値'); }
  (Z.above || []).slice(0, 2).forEach(z => add(z.mid, '上値の壁', 'wall', [...new Set(z.items.map(x => x.label))].join('・')));
  (Z.below || []).slice(0, 2).forEach(z => add(z.mid, '下値の支え', 'support', [...new Set(z.items.map(x => x.label))].join('・')));
  add(d.h[last], '前日の高値', 'day', '参考：上抜けの翌日はむしろ下げ寄り（48%）'); add(d.l[last], '前日の安値', 'day', '割った後はむしろ戻しやすい（55〜57%）');
  let h7 = 0, l7 = Infinity; for (let j = last - 6; j <= last; j++) { h7 = Math.max(h7, d.h[j]); l7 = Math.min(l7, d.l[j]); }
  add(h7, '直近7日の高値', 'week', '参考：上抜けの後3〜14日で上がった割合57〜58%'); add(l7, '直近7日の安値', 'week', '割った後はむしろ戻しやすい（56〜59%）');
  // キリのいい値段は入れない（止まりやすくなかった）。MSTUの買値の目安も入れない（買値は端末の記録にしか無く、ここでは分からないため。アプリの「今日やること」に出る）
  add(R.ind.s20[last], '20日線', 'ma', '短い流れの境目。上に戻ると戻りが本物になりやすい'); add(R.ind.s50[last], '50日線', 'ma', '中くらいの流れの境目'); add(R.ind.s200[last], '200日線', 'ma', '長い流れの境目');
  LINES = { d: key, px: Math.round(price), lines: L0.sort((a, b) => b.p - a.p) };
} catch (e) { console.error('lines', e.message); }
// 通知（前の記録と状態が変わったときだけ）
const msgs = [], usd = x => '$' + Math.round(x).toLocaleString('en-US'), fm = v => Math.abs(v - 20) < 1 || Math.abs(v - 75) < 1 ? v.toFixed(1) : String(Math.round(v)), nr = nextReg(process.env.SIGNAL_CSV ? now : Math.max(now, Date.now()));   // 通知を送る時点から見て、次に注文が通る通常取引
const STP = process.env.SIGNAL_STATE || path.join(ROOT, 'data', 'signal_state.json'); let state = {}; try { state = JSON.parse(fs.readFileSync(STP, 'utf8')); } catch (e) { state = {}; }
if (prev && fresh) {
  const hold = rec.ph !== 'top' && rec.ph !== 'down';   // 天井圏・下落期は「売る」時期。2倍↔1倍の案内は出さない
  if (hold && rec.lev === 'off' && prev.lev !== 'off') msgs.push(['2倍の株を1倍に替える合図', '中期の判定が' + fm(MM) + 'まで下がりました（20未満）。2倍の株を持っていれば、' + nr + 'で、MSTU→MSTR、CONL→COINに替えます。ASSTは替えません。もう1倍なら、そのままです。', 'warning']);
  if (hold && rec.lev === 'on' && prev.lev !== 'on') msgs.push(['上向きを確認（中期75以上）', '中期の判定が' + fm(MM) + 'になりました（75以上）。1倍に替えていた分があれば、' + nr + 'で、MSTR→MSTU、COIN→CONLに戻します。もう2倍なら、やることはありません。', 'arrow_up']);
  if (rec.add === 2 && prev.add !== 2) msgs.push(['買い増しの合図', 'BTCの朝9時の終値 ' + usd(price) + ' が20日の高値 ' + usd(sg.lv) + ' の上にあり、中期の判定も' + fm(MM) + '（75以上）です。現金があれば、' + nr + 'で使います。金額と株数、1回目か2回目かは、アプリの「今日やること」に出ます（前回の買い増しから14日たっていなければ、買いません）。過去、この合図の30日後に上がっていたのは約3分の2〜4分の3（数え方で64〜77%。ふつうの日は57%）' + (rec.ph === 'bottom' ? '。底値圏のうちは6回だけで、90日後に上がっていたのは1回です' : '') + '。現金がなければ、やることはありません。', 'moneybag']);
  if (rec.add === 1 && !prev.add) msgs.push(['買い増しの合図（発表の後に）', '買い増しの条件（中期75以上＋20日の高値の上抜け）はそろいましたが、' + evSoon[1] + 'が48時間以内にあります。発表が過ぎた朝に、条件が残っていれば、もう一度知らせます。それまでは買いません。', 'hourglass']);
  ['MSTR', 'COIN'].forEach(u => { const hit = stopHit[u], lv = { MSTR: 'MSTU', COIN: 'CONL' }[u]; if (hit && prev.stp && !prev.stp[u]) msgs.push(['売りの合図：' + lv + 'の半分を売る', u + 'の終値 $' + hit.px.toFixed(2) + ' が、半減期の後の高値 $' + hit.hi.toFixed(2) + ' から30%下げました（' + (+hit.d.slice(5, 7)) + '/' + (+hit.d.slice(8, 10)) + '）。' + lv + '（1倍に替えていれば' + u + '）を持っていれば、' + nr + 'で、半分を売ります。残りは、出口の期間に分けて売ります。', 'rotating_light']); });
  if (prev.xn != null && rec.xn > prev.xn && rec.xn >= 1 && xday <= SELL.to + 30 && !rec.exit) msgs.push(['出口の' + rec.xn + '回目（' + SELL.n + '回のうち）', '半減期から' + xday + '日目です。持っている株（MSTU・CONL・ASSTなど）の「残り÷' + (SELL.n - rec.xn + 1) + '」を、' + nr + 'で売る日です。アプリで確認してください。', 'moneybag']);
  if (rec.exit && !prev.exit) msgs.push(['出口の合図：残りも売る', 'サイクルの天井圏で、BTCが200日線を2週間下回っています。MSTU・CONL・ASSTなど、残りも売る合図です。' + nr + 'で。アプリで確認してください。', 'rotating_light']);
  if (rec.rt === 'broke' && prev.rt !== 'broke') msgs.push(['前の安値を割りました', 'BTCの終値 ' + usd(price) + ' が、前の安値の3%下 ' + usd(rt.lv) + ' を割りました。過去はこの後さらに下げてから底を付けています。2倍を1倍に替えるかは、中期の判定（20未満）で決めます。', 'rotating_light']);
  if (rec.ph !== prev.ph) msgs.push(['サイクルが「' + ({ up: '上昇期', top: '天井圏', down: '下落期', bottom: '底値圏', recover: '回復期' })[rec.ph] + '」に入りました', '半減期から' + rec.day + '日目です。' + (rec.ph === 'top' ? '分けて売っていく時期です。BTCが200日線を2週間下回ったら、残りも売ります（通知します）。' : rec.ph === 'down' ? '2倍の株は持ち越さない時期です。残っていれば売ります。' : 'アプリで方針を確認してください。'), 'calendar']);
  if (!rec.add && price > hh20(last) && !(d.c[last - 1] > hh20(last - 1))) msgs.push(['20日の高値を終値で上抜けました', 'BTCの朝9時の終値 ' + usd(price) + ' が、直前20日の高値 ' + usd(hh20(last)) + ' を超えました。' + (MM >= 75 ? '' : '中期の判定は' + fm(MM) + 'で75に届いていないので、買い増しの合図ではありません（この形の過去20回は、14日後に上がっていたのは40%）。7日以内に中期が75に届けば、買い増しの合図を出します。'), 'chart_with_upwards_trend']);
  // 大事な予定の2日前（1つの発表につき1回。知らせ済みは記録に持つ）
  EV.forEach(([t, nm]) => { const h = (t - now) / 36e5; if (h > 0 && h <= 48 && !rec.ev.includes(t)) { rec.ev.push(t); if (h > 12) msgs.push([nm + 'まであと' + (h > 36 ? '2日' : '1日'), '発表の前後は値が飛びやすい日です。慌てて動かず、判断は翌朝の中期の判定で。買い増しは、発表が過ぎるまで待ちます。', 'hourglass']); } });
  if (EV.length && EV[EV.length - 1][0] < now + 60 * DAY && !state.evw) { state.evw = key; msgs.push(['発表の予定の一覧が、もうすぐ切れます', '内蔵の予定は ' + new Date(EV[EV.length - 1][0]).toISOString().slice(0, 10) + ' が最後です。それ以降は「あと2日」の通知と、買い増しの「発表の前は待つ」が働きません。予定の追加が必要です。', 'calendar']); }
}
// 日足が届いていない朝：何も言わないと「変化なし」に見えるので、1日1回だけ知らせる
if (prev && !fresh && Date.now() - (d.t[last] + 2 * DAY) > 3 * 36e5 && !process.env.SIGNAL_CSV) { const today = new Date().toISOString().slice(0, 10); if (state.stale !== today) { state.stale = today; msgs.push(['日足が届いていません', 'BTCの確定した日足が ' + key + ' で止まっています。今朝の判定は出せていません（データの取得に失敗しています）。アプリの表示も、その日のままです。', 'warning']); } }
if (process.env.NTFY_TEST) msgs.push(['潮目の通知テスト', 'この通知が届いていれば設定は完了です。今の判定：' + ({ up: '上昇期', top: '天井圏', down: '下落期', bottom: '底値圏', recover: '回復期' })[rec.ph] + '、中期 ' + rec.m + '、底らしさ ' + rec.g + '%', 'bell']);
console.log(JSON.stringify(rec));   // 1行目は必ずこの記録（自動の点検が読む）
console.log('予定 ' + EV.length + ' 件・休場日 ' + US_CLOSED.length + ' 件');
function save() { if (process.env.SIGNAL_NOLOG) return;   // 試しに動かすとき（自動の点検など）は何も書かない
  if (fresh) { log.push(rec); fs.writeFileSync(LOG, JSON.stringify(log)); }
  if (LINES) fs.writeFileSync(path.join(ROOT, 'data', 'lines.json'), JSON.stringify(LINES));
  fs.writeFileSync(STP, JSON.stringify(state)); }
async function send() { // 送れてから記録する：送信に失敗したら記録を進めず、次の回（予備の時刻）で送り直す
  let okAll = true;
  if (!TOPIC || process.env.DRY) { console.log('通知', msgs.length, '件', TOPIC ? '' : '（トピック未設定）'); msgs.forEach(m => console.log(' ', m[0], '|', m[1])); }
  else for (const [title, message, tag] of msgs) {
    try { const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: TOPIC, title, message, tags: [tag], click: APP, priority: 4 }) }); console.log('ntfy', r.status, title); if (!r.ok) okAll = false; }
    catch (e) { console.log('ntfy 失敗', title, e.message); okAll = false; } }
  if (okAll) save(); else { console.log('送信に失敗したので、記録は進めません（次の回で送り直します）'); process.exitCode = 1; }
}
send();
