/* 1時間ごと（live.yml）：BTCの1時間足の終値が、見張っている節目（data/lines.json）を上下に抜けたら通知する。
   ヒゲではなく1時間足の終値で判定。抜けた方向と、その節目が何かで、判断の材料になる一言を添える */
const fs = require('fs'), path = require('path'), ROOT = path.join(__dirname, '..'), TOPIC = process.env.NTFY_TOPIC || '';
const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch (e) { return null; } };
const live = rd('research/live.json'), L = rd('data/lines.json'), ST = path.join(ROOT, 'data', 'line_state.json'), st = rd('data/line_state.json') || {};
if (!live || !L) { console.log('データなし'); process.exit(0); }
const now = Date.now() / 1000, bars = live.h1.filter(b => b[0] + 3600 <= now);   // 確定した1時間足だけ
if (!bars.length) process.exit(0);
const last = bars[bars.length - 1], close = last[4], tkey = String(last[0]);
if (st.t === tkey) { console.log('同じ足'); process.exit(0); }
const usd = x => '$' + Math.round(x).toLocaleString('en-US'), msgs = [], side = {};
L.lines.forEach(l => {
  // 線の上下を行ったり来たりしても何度も鳴らないように、線から0.3%以上離れて抜けたときだけ「抜けた」とする
  /* 線は毎朝引き直すので値段が変わる。同じ種類の、値段がいちばん近い前の線（3%以内）の側を引き継ぐ（引き継がないと、引き直した時間に抜けても鳴らない） */
  const id = l.kind + ':' + l.p; let was = st.side && st.side[id];
  if (!was && st.side) { let best = null; Object.keys(st.side).forEach(k => { const [kd, pp] = k.split(':'); if (kd === l.kind && Math.abs(+pp / l.p - 1) < 0.03 && (!best || Math.abs(+pp - l.p) < Math.abs(best[0] - l.p))) best = [+pp, st.side[k]]; }); if (best) was = best[1]; }
  const now = close >= l.p * 1.003 ? 'up' : close <= l.p * 0.997 ? 'dn' : (was || (close >= l.p ? 'up' : 'dn')); side[id] = now;
  if (!was || was === now) return;
  const up = now === 'up', head = 'BTCが ' + usd(l.p) + '（' + l.name + '）を' + (up ? '上に抜けました' : '割りました');
  const why = { split: up ? '前の安値の試し直しから戻した形です。朝9時の日足で上なら、二番底の見方が残ります' : '朝9時の日足の終値でも下なら、過去は一段下げの形です',
    prevlow: up ? '前の安値の上に戻しました。下げ止まりの初めのサイン' : '前の安値を割りました。分かれ目まで下げやすい位置です',
    wall: up ? '止められやすい節目を抜けて、戻りが強まっています。2倍・1倍の判断は、朝の中期の判定で' : '壁の下に押し戻されました。戻りはいったん止められた形です',
    support: up ? '支えの上に戻しました' : '支えを割りました。下げが続きやすい形です',
    ma: up ? '流れの線の上に戻しました。戻りが本物になりやすいサイン' : '流れの線の下に落ちました',
    day: up ? '前日の高値を超えました（参考）。過去は、翌日はむしろ下げ寄り（上がった割合48%）で、7日でも55%と、ほぼ効き目はありません' : '前日の安値を割りました。過去は、割った後3〜7日でむしろ戻した方が多い（55〜57%）。慌てて売る場面ではありません',
    week: up ? '1週間の高値を超えました（参考）。過去は、その後3〜14日で上がった割合57〜58%で、効き目は弱めです。大事なのは20日の高値' : '1週間の安値を割りました。過去は、割った後3〜7日で戻した方が多い（56〜59%）',
    m20: up ? '20日の高値を超えました。過去、終値で上抜けた最初の日から3〜14日後に上がっていた割合は58〜60%（ふつうの日は53〜54%）です。朝9時の終値で確定するか見てください' : '20日の高値の下に戻りました',
    recentlow: up ? '直近の安値の上に戻しました' : '直近の安値を割りました。新しい安値を更新中です',
    round: up ? 'キリのいい値段を上に抜けました' : 'キリのいい値段を割りました' }[l.kind] || '';
  msgs.push([head, '1時間足の終値 ' + usd(close) + '。' + why + (l.why ? '（' + l.why + '）' : ''), up ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend']);
});
/* 判断は朝9時の終値で決める。日中の線の通知は「知らせるだけ」なので、売買をうながす文（今は注文が通る時間です、など）は付けない */
const TAIL = ' 判断は、朝9時の終値（中期の判定）で決めます。日中の値動きでは動きません。';
(async () => {
  const save = () => fs.writeFileSync(ST, JSON.stringify({ t: tkey, close, side }));
  if (!st.side) { console.log('初回なので記録だけ'); save(); return; }
  if (!TOPIC || process.env.DRY) { msgs.forEach(m => console.log(m[0], '|', m[1] + TAIL)); if (!process.env.DRY) save(); return; }
  let okAll = true;
  for (const [title, message, tag] of msgs) { try { const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: TOPIC, title, message: message + TAIL, tags: [tag], click: 'https://yasuaki0106-debug.github.io/shiome/', priority: 3 }) }); console.log('ntfy', r.status, title); if (!r.ok) okAll = false; } catch (e) { console.log('ntfy 失敗', title, e.message); okAll = false; } }
  if (okAll) save(); else { console.log('送信に失敗したので、記録は進めません（次の回で送り直します）'); process.exitCode = 1; }   // 送れてから記録する
})();
