"""自動の点検：変更のたびに、過去の検証の数字と今日の判定が変わっていないかを確かめる。
決めた値（research/expected.json）から外れたら失敗にする。"""
import json, os, subprocess, sys, re, shutil
ROOT = os.path.join(os.path.dirname(__file__), ".."); R = os.path.join(ROOT, "research"); fail = []
exp = json.load(open(os.path.join(R, "expected.json")))
# 1) アプリのコードの文法
for f in ["src/app.js", "src/engine.js"]:
    r = subprocess.run(["node", "--check", os.path.join(ROOT, f)], capture_output=True, text=True)
    if r.returncode: fail.append(f + " の文法エラー: " + r.stderr[:200])
# 2) 公開ページが最新のソースから作られているか
t = open(os.path.join(ROOT, "src", "tpl.html"), encoding="utf8").read().replace("/*__ENGINE__*/", open(os.path.join(ROOT, "src", "engine.js"), encoding="utf8").read()).replace("/*__APP__*/", open(os.path.join(ROOT, "src", "app.js"), encoding="utf8").read())
if t != open(os.path.join(ROOT, "index.html"), encoding="utf8").read(): fail.append("index.html が src から作り直されていません")
# 3) 過去の検証の数字（完了したサイクル）
work = os.path.join(ROOT, "_work"); os.makedirs(work, exist_ok=True)
for f in ["final.js", "fullrules.js"]: shutil.copy(os.path.join(R, f), work)
shutil.copy(os.path.join(ROOT, "src", "engine.js"), work)
lines = open(os.path.join(ROOT, "data", "btc-usd-daily.csv")).read().strip().split("\n")
open(os.path.join(work, "btc.csv"), "w").write("\n".join([l for l in lines if l[:10] <= exp["asof"] or l.startswith("date")]) + "\n")
for f in ["stocks.json", "onchain.json"]: shutil.copy(os.path.join(ROOT, "data", f), work)
out = subprocess.run(["node", "final.js"], cwd=work, capture_output=True, text=True).stdout
m = re.search(r"買い下がり50%＋確認買い50%\s+(.*)", out)
if not m: fail.append("通しの検証が動きません: " + out[-300:])
else:
    got = dict(re.findall(r"(\w\d{4}):(\d+)", m.group(1)))
    for k, v in exp["e2e"].items():
        g = int(got.get(k, -1))
        if abs(g - v) > max(2, v * 0.01): fail.append(f"通しの検証 {k}: 期待 {v} → 今 {g}")
# 3b) 今のルールすべての通しの検証
out2 = subprocess.run(["node", "fullrules.js"], cwd=work, capture_output=True, text=True).stdout
m2 = re.search(r"今のアプリのルールすべて:\s+(.*)", out2)
if not m2: fail.append("今のルールすべての通しの検証が動きません: " + out2[-300:])
else:
    got2 = dict(re.findall(r"(\w\d{4}):(\d+)", m2.group(1)))
    for k, v in exp.get("full", {}).items():
        g = int(got2.get(k, -1))
        if abs(g - v) > max(2, v * 0.01): fail.append(f"今のルールすべて {k}: 期待 {v} → 今 {g}")
# 4) 決めた日の判定
r = subprocess.run(["node", os.path.join(ROOT, "scripts", "daily_signal.js")], cwd=work, capture_output=True, text=True, env=dict(os.environ, DRY="1", SIGNAL_CSV=os.path.join(work, "btc.csv"), SIGNAL_NOLOG="1"))
try:
    rec = json.loads(r.stdout.strip().split("\n")[0])
    for k, v in exp["signal"].items():
        g = rec.get(k)
        if (isinstance(v, (int, float)) and abs((g or 0) - v) > 3) or (not isinstance(v, (int, float)) and g != v): fail.append(f"{exp['asof']} の判定 {k}: 期待 {v} → 今 {g}")
except Exception as e: fail.append("毎日の判定が動きません: " + (r.stderr or r.stdout)[-300:])
# 5) 今の決まり（2026年12月〜）が壊れていないか
app = open(os.path.join(ROOT, "src", "app.js"), encoding="utf8").read(); sig = open(os.path.join(ROOT, "scripts", "daily_signal.js"), encoding="utf8").read()
if "const LEV_OFF = 20, LEV_ON = 75;" not in app: fail.append("app.js の 20／75（LEV_OFF・LEV_ON）が変わっています")
if "const levOff = MM < 20, levOn = MM >= 75;" not in sig: fail.append("daily_signal.js の 20／75 が変わっています")
if "if (!(M[i] >= LEV_ON)) return null; for (let a = i; a > i - 7; a--)" not in app or "if (!(Mp[i] >= 75)) return null; for (let a = i; a > i - 7; a--)" not in sig: fail.append("買い増しの合図（addSig）の式が、アプリと通知で違っています")
for ln in (app + "\n" + sig).split("\n"):   # 固定の値段の線は使わない（終わった11月の作戦の定数と、説明の注釈だけは除く）
    code = ln.split("//")[0]; code = re.sub(r"/\*.*?\*/", "", code)
    if re.search(r"58526|64500|56770", code) or (re.search(r"58500", code) and "BET_DEFAULT" not in ln and "P3_DEFAULT" not in ln): fail.append("固定の値段の線が残っています: " + ln.strip()[:80]); break
def sig_run(rows, prevrows, extra=None):   # 前の日の状態を記録にして、その朝に出る通知の題名を取り出す（送信も記録もしない）
    w = os.path.join(work, "sig"); os.makedirs(w, exist_ok=True); csvp = os.path.join(w, "c.csv"); logp = os.path.join(w, "log.json"); stp = os.path.join(w, "st.json")
    env = dict(os.environ, DRY="1", SIGNAL_NOLOG="1", SIGNAL_CSV=csvp, SIGNAL_LOG=logp, SIGNAL_STATE=stp)
    json.dump({"evw": "x"}, open(stp, "w")); json.dump([], open(logp, "w"))
    open(csvp, "w").write("\n".join(prevrows) + "\n")
    prev = json.loads(subprocess.run(["node", os.path.join(ROOT, "scripts", "daily_signal.js")], capture_output=True, text=True, env=env).stdout.split("\n")[0])
    if extra: prev.update(extra)
    json.dump([prev], open(logp, "w")); open(csvp, "w").write("\n".join(rows) + "\n")
    out = subprocess.run(["node", os.path.join(ROOT, "scripts", "daily_signal.js")], capture_output=True, text=True, env=env).stdout
    return [l.strip().split(" | ")[0] for l in out.split("\n") if l.startswith("  ")], out
try:
    cut = lambda d: [l for l in lines if l[:10] <= d or l.startswith("date")]
    os.makedirs(work, exist_ok=True)
    t1, o1 = sig_run(cut("2026-12-03"), cut("2026-12-02"))
    if not any("1倍に替える合図" in t for t in t1): fail.append("12/3 の朝に「2倍の株を1倍に替える合図」が出ません: " + str(t1))
    t2, _ = sig_run(cut("2026-12-22"), cut("2026-12-21"))
    if not any("上向きを確認" in t for t in t2): fail.append("12/22 の朝に「上向きを確認（中期75以上）」が出ません: " + str(t2))
    t3, _ = sig_run(cut("2026-12-24"), cut("2026-12-23"))
    if any(("替える" in t or "買い増し" in t or "出口" in t) for t in t3): fail.append("12/24 の朝に、出ないはずの合図が出ています: " + str(t3))
    base = cut("2026-12-24"); c0 = float(base[-1].split(",")[4])
    up = base + ["2026-12-25,%s,%s,%s,%s,1000,test" % (c0, 52500, c0, 52000)]
    t4, o4 = sig_run(up, base)
    if not any(t == "買い増しの合図" for t in t4): fail.append("中期75以上で20日の高値を上抜けた朝に「買い増しの合図」が出ません: " + str(t4))
    t5, _ = sig_run(up + ["2026-12-26,52000,52400,51800,52100,1000,test"], up + ["2026-12-26,52000,52400,51800,52100,1000,test"][:0], None)
    m = re.search(r"予定 (\d+) 件・休場日 (\d+) 件", o1)
    if not m or int(m.group(1)) < 20 or int(m.group(2)) < 10: fail.append("通知側が、アプリの予定・休場日の一覧を読めていません: " + (m.group(0) if m else "なし"))
    t6, _ = sig_run(cut("2026-12-03"), cut("2026-12-01"))   # 12/2 の朝の日足が届かなかった場合でも、次の朝に出る
    if not any("1倍に替える合図" in t for t in t6): fail.append("日足が1朝抜けると「1倍に替える合図」が出ません: " + str(t6))
except Exception as e: fail.append("通知の点検が動きません: " + repr(e)[:200])
# 売り方（2倍の株の半分を、元の株が高値から30%下げたら売る／出口の6回）：アプリと通知で同じ書き方か、過去の実例で同じ日に出るか
try:
    fx = os.path.join(R, "stop_fixture.json")
    def one(src, head):
        m = [l for l in src.split("\n") if l.startswith(head)]
        return m[0].strip() if len(m) == 1 else None
    for head, nm in (("const SELL = ", "売り方の数字（SELL）"), ("function stopCalc(rows, h) {", "売りの合図の計算（stopCalc）")):
        if not one(app, head) or one(app, head) != one(sig, head): fail.append(nm + " が、アプリと通知で違います")
    if "arm: 150, gain: 2, dd: 0.30, from: 400, to: 550, n: 6" not in (one(app, "const SELL = ") or ""): fail.append("売り方の数字（150日目・2倍・30%・400〜550日目・6回）が変わっています")
    js = one(app, "const SELL = ") + "\n" + one(app, "function stopCalc(rows, h) {") + "\nconst f=require(" + json.dumps(fx) + ").symbols;const r=(u,h)=>{const s=stopCalc(f[u].filter(x=>Date.parse(x[0])<h+700*864e5),h);return s.hit?s.hit.d+':'+s.hit.day:'none'};console.log([r('MSTR',Date.UTC(2020,4,11)),r('MSTR',Date.UTC(2024,3,20)),r('COIN',Date.UTC(2024,3,20))].join(' '))"
    got = subprocess.run(["node", "-e", js], capture_output=True, text=True).stdout.strip()
    if got != "2021-02-22:287 2024-12-19:243 none": fail.append("売りの合図の計算が、過去の実例（MSTR 2021年・2024年、COIN 2024年）と合いません: " + got)
    os.makedirs(work, exist_ok=True); os.environ["SIGNAL_STOCKS"] = fx
    cut = lambda d: [l for l in lines if l[:10] <= d or l.startswith("date")]
    s1, _ = sig_run(cut("2024-12-19"), cut("2024-12-18"))
    if not any(t == "売りの合図：MSTUの半分を売る" for t in s1): fail.append("MSTRが高値から30%下げた朝（2024-12-19 の足）に「売りの合図：MSTUの半分を売る」が出ません: " + str(s1))
    s2, _ = sig_run(cut("2024-12-20"), cut("2024-12-19"))
    if any("半分を売る" in t for t in s2): fail.append("売りの合図が、次の朝にも重ねて出ています: " + str(s2))
    s3, _ = sig_run(cut("2025-05-24"), cut("2025-05-23"))
    if not any(t.startswith("出口の1回目") for t in s3): fail.append("半減期から400日目の朝に「出口の1回目」が出ません: " + str(s3))
    s4, _ = sig_run(cut("2025-05-25"), cut("2025-05-24"))
    if any(t.startswith("出口の") and "回目" in t for t in s4): fail.append("出口の回の知らせが、次の朝にも重ねて出ています: " + str(s4))
    s5, _ = sig_run(cut("2025-06-23"), cut("2025-06-22"))
    if not any(t.startswith("出口の2回目") for t in s5): fail.append("半減期から430日目の朝に「出口の2回目」が出ません: " + str(s5))
    del os.environ["SIGNAL_STOCKS"]
    s6, _ = sig_run(cut("2026-12-24"), cut("2026-12-23"))
    if any(("半分を売る" in t or t.startswith("出口の")) for t in s6): fail.append("今の時期に、出ないはずの売りの知らせが出ています: " + str(s6))
except Exception as e: fail.append("売り方の点検が動きません: " + repr(e)[:200])
finally: os.environ.pop("SIGNAL_STOCKS", None)
shutil.rmtree(work, ignore_errors=True)
print("\n".join(fail) if fail else "点検OK")
json.dump({"ok": not fail, "fail": fail}, open(os.path.join(ROOT, "data", "selftest.json"), "w"), ensure_ascii=False)
sys.exit(1 if fail else 0)
