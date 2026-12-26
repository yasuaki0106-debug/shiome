"""底の判定に使う指標の履歴を取得して data/ に保存する（毎日更新）。
- 恐怖と強欲指数（alternative.me）
- MVRV（時価総額÷実現時価総額）、取引所外を含む（Coin Metrics の無料API）
- ハッシュレートとマイナー収入（blockchain.com）
ブラウザから直接読めるとは限らないため、ここで控えを作る。"""
import json, os, sys, time, urllib.request
D = os.path.join(os.path.dirname(__file__), "..", "data")
UA = {"User-Agent": "Mozilla/5.0 (shiome onchain)"}
def get(u, t=60):
    with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=t) as r: return json.loads(r.read().decode())
out = {"updated": int(time.time())}
try:
    j = get("https://api.alternative.me/fng/?limit=0&format=json")
    out["fng"] = sorted([[time.strftime("%Y-%m-%d", time.gmtime(int(x["timestamp"]))), int(x["value"])] for x in j["data"]])
except Exception as e: print("warn fng", e, file=sys.stderr)
try:
    rows, nxt = [], "https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=CapMVRVCur,CapMrktCurUSD&frequency=1d&page_size=10000&start_time=2011-01-01"
    while nxt:
        j = get(nxt); rows += [[x["time"][:10], float(x.get("CapMVRVCur") or "nan")] for x in j.get("data", [])]; nxt = j.get("next_page_url")
    out["mvrv"] = [r for r in rows if r[1] == r[1]]
except Exception as e: print("warn mvrv", e, file=sys.stderr)
# ハッシュレートとマイナー収入：blockchain.info。2026-12-08 から「全期間」の返事が古い日で止まったままになったので、
# ①期間を短くして取り直す ②それでも古ければ Coin Metrics（MVRVと同じ取得元）の HashRate・RevUSD で、止まった日の後を継ぎ足す（単位は重なる日の比で合わせる）
def fresh(v, days=3): return bool(v) and v[-1][0] >= time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400))
def bc(chart):
    best = None
    for span in ("all", "1year", "60days"):
        try:
            j = get(f"https://api.blockchain.info/charts/{chart}?timespan={span}&format=json&sampled=false")
            v = [[time.strftime("%Y-%m-%d", time.gmtime(int(p["x"]))), float(p["y"])] for p in j["values"]]
        except Exception as e: print("warn", chart, span, e, file=sys.stderr); continue
        if v and best is None: best = v
        elif v and best and v[-1][0] > best[-1][0]: best = [r for r in best if r[0] < v[0][0]] + v
        if fresh(best): break
    return best
def cm_rows(metrics):
    rows, nxt = [], f"https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics={metrics}&frequency=1d&page_size=10000&start_time=2026-01-01"
    while nxt:
        j = get(nxt); rows += j.get("data", []); nxt = j.get("next_page_url")
    return rows
def cm(metric):
    if metric != "RevUSD": return {x["time"][:10]: float(x[metric]) for x in cm_rows(metric) if x.get(metric) not in (None, "") and float(x[metric]) > 0}
    # マイナー収入（ドル）は無料の範囲に無い（403）ので、（新しく出た枚数＋手数料の枚数）×その日のBTCの終値 で作る。新しく出た枚数が取れなければ、ブロック数×1ブロックの報酬
    px = {l.split(",")[0]: float(l.split(",")[4]) for l in open(os.path.join(D, "btc-usd-daily.csv")).read().strip().split("\n")[1:]}
    sub = lambda d: 6.25 if d < "2024-04-20" else 3.125 if d < "2028-04-15" else 1.5625   # 2028年の半減期は見込みの日
    for ms in ("IssTotNtv,FeeTotNtv", "BlkCnt,FeeTotNtv"):
        try:
            out = {}
            for x in cm_rows(ms):
                d = x["time"][:10]; fee = x.get("FeeTotNtv"); a = x.get(ms.split(",")[0])
                if fee in (None, "") or a in (None, "") or d not in px: continue
                out[d] = ((float(a) if ms.startswith("Iss") else float(a) * sub(d)) + float(fee)) * px[d]
            if out: print("info minerrev を", ms, "と終値から作りました", file=sys.stderr); return out
        except Exception as e: print("warn minerrev", ms, e, file=sys.stderr)
    raise Exception("マイナー収入を作れる指標が取れません")
for key, chart, metric in [("hash", "hash-rate", "HashRate"), ("minerrev", "miners-revenue", "RevUSD")]:
    v = bc(chart)
    if v and not fresh(v):
        try:
            m = cm(metric); cur = dict(v); common = [d for d in sorted(cur) if d in m and cur[d] > 0][-30:]
            if common:
                r = sorted(cur[d] / m[d] for d in common); f = r[len(r) // 2]
                add = [[d, m[d] * f] for d in sorted(m) if d > v[-1][0]]
                print("info", key, "blockchain.info は", v[-1][0], "まで。Coin Metrics で", len(add), "日分を継ぎ足し（比", round(f, 6), "）", file=sys.stderr); v = v + add
            else: print("warn", key, "Coin Metrics と重なる日がありません", file=sys.stderr)
        except Exception as e: print("warn", key, "Coin Metrics", e, file=sys.stderr)
    if v: out[key] = v
try:
    old = json.load(open(os.path.join(D, "onchain.json")))
    for k in ("fng", "mvrv", "hash", "minerrev"):
        if not out.get(k) and old.get(k): out[k] = old[k]; print("warn", k, "は取得できず、前回の値を残しました", file=sys.stderr)
        elif out.get(k) and old.get(k) and out[k][-1][0] < old[k][-1][0]: out[k] = old[k]   # 取得元が古い所までしか返さないときも、前回の方が新しければ残す
except Exception: pass
json.dump(out, open(os.path.join(D, "onchain.json"), "w"), separators=(",", ":"))
print({k: (len(v) if isinstance(v, list) else v) for k, v in out.items()})
