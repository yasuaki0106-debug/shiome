"""MSTR・COIN の日足終値を取得して data/stocks.json に保存する（標準ライブラリのみ）。"""
import json, time, urllib.request, datetime as dt, sys, os

SYMS = ["MSTR", "COIN", "MSTU", "MSTZ", "CONL"]
UA = {"User-Agent": "Mozilla/5.0 (shiome stock updater)"}
DEBUG = {}
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "stocks.json")

def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8")

def yahoo(sym):
    last = None
    for host in ("query1", "query2"):
        try:
            j = json.loads(get(f"https://{host}.finance.yahoo.com/v8/finance/chart/{sym}?range=10y&interval=1d&includeAdjustedClose=true"))
            r = j["chart"]["result"][0]
            ts, q = r["timestamp"], r["indicators"]["quote"][0]["close"]
            off = r.get("meta", {}).get("gmtoffset", -18000)
            rows = [[dt.datetime.utcfromtimestamp(t + off).strftime("%Y-%m-%d"), round(c, 4)] for t, c in zip(ts, q) if c]
            m = r.get("meta", {})
            # 当日の日足がまだ確定値として入っていない場合は、通常取引の最終値で補う
            rmt, rmp = m.get("regularMarketTime"), m.get("regularMarketPrice")
            if rmt and rmp and rows:
                dday = dt.datetime.utcfromtimestamp(rmt + off).strftime("%Y-%m-%d")
                reg = m.get("currentTradingPeriod", {}).get("regular", {})
                # 通常取引の最中は、当日の足は途中の値なので捨てる（引けの10分後から確定値として入れる）
                if reg.get("start") and reg.get("end") and reg["start"] <= time.time() < reg["end"] + 600 and rmt >= reg["start"] and rows[-1][0] == dday:
                    rows.pop()
                closed = (time.time() - rmt) > 20 * 60  # 最終約定から20分以上たっていれば引け後とみなす
                if dday > rows[-1][0] and closed:
                    rows.append([dday, round(rmp, 4)])
            DEBUG[sym] = {"now": int(time.time()), "regularMarketTime": m.get("regularMarketTime"), "regularMarketPrice": m.get("regularMarketPrice"), "gmtoffset": off, "tail": [[t, c] for t, c in list(zip(ts, q))[-4:]], "n": len(ts)}
            if len(rows) > 100:
                return rows
        except Exception as e:
            last = e
            time.sleep(2)
    raise RuntimeError(f"yahoo {sym}: {last}")

def stooq(sym):
    txt = get(f"https://stooq.com/q/d/l/?s={sym.lower()}.us&i=d")
    rows = []
    for line in txt.strip().splitlines()[1:]:
        p = line.split(",")
        if len(p) >= 5 and p[4] not in ("", "null"):
            rows.append([p[0], round(float(p[4]), 4)])
    if len(rows) < 100:
        raise RuntimeError(f"stooq {sym}: {txt[:80]}")
    return rows

def main():
    old = {}
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding="utf-8"))
        except Exception:
            old = {}
    out = {"symbols": {}, "source": "", "updated": dt.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")}
    used = set()
    for s in SYMS:
        rows = None
        for name, fn in (("Yahoo Finance", yahoo), ("Stooq", stooq)):
            try:
                rows = fn(s); used.add(name); break
            except Exception as e:
                print("warn:", e, file=sys.stderr)
        if rows is None:
            rows = old.get("symbols", {}).get(s)
            if not rows:
                print(f"error: {s} を取得できません", file=sys.stderr); sys.exit(1)
            print(f"warn: {s} は前回のデータを維持", file=sys.stderr)
        have = {r[0] for r in rows}; keep = [r for r in old.get("symbols", {}).get(s, []) if rows and rows[0][0] < r[0] < rows[-1][0] and r[0] not in have]   # 取得元が一時的に落とした日（終値が空で返る日）は、前回の行を残す
        rows = sorted(rows + keep)
        out["symbols"][s] = rows[-1600:]
        print(s, len(rows), rows[-1])
    out["source"] = "・".join(sorted(used)) or old.get("source", "")
    out["debug"] = DEBUG
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(out, open(OUT, "w", encoding="utf-8"), separators=(",", ":"))

if __name__ == "__main__":
    main()
