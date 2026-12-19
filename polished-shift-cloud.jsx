// シフト：クラウド（共有API「シフトデータ」シート）からの読み込み — ログインした人だけが見られる
//   ・拠点ごと1行（id = 月__拠点, month, store, json）。管理者がシフト画面の「Excel取込」で月ごとに保存する
//   ・読み込んだ月のデータは従来どおり window.SHIFT_2026_06 に置く（ホーム・スマホのシフト表示がそのまま使う）
//   ・表示する月：今日の月があればそれ、無ければ保存されている最新の月
//   ・読み込み完了・月の切替で "miwa:shift" イベントを出す。部品は useShiftLive() で再描画される
(function () {
  const SHEET = "シフトデータ";
  const st = { rows: null, months: [], month: "", loading: false };

  const ym = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const hoursOf = (c) => {
    if (!c || !c.time) return 0;
    if (c.time.h != null) return c.time.h;
    return c.time.e != null ? c.time.e - c.time.s : 0;
  };
  // staff.days / hours、store.dates を再計算（polished-shift-io の recomputeData と同じ考え方）
  const recompute = (data) => {
    const all = new Set();
    data.stores.forEach((s) => {
      const ds = new Set();
      (s.staff || []).forEach((p) => Object.keys(p.cells || {}).forEach((d) => ds.add(d)));
      Object.keys(s.help || {}).forEach((d) => ds.add(d));
      Object.keys(s.events || {}).forEach((d) => ds.add(d));
      s.dates = [...ds].sort();
      s.dates.forEach((d) => all.add(d));
      (s.staff || []).forEach((p) => {
        let days = 0, hours = 0;
        s.dates.forEach((d) => { const c = (p.cells || {})[d]; if (c && c.time) { days++; hours += hoursOf(c); } });
        p.days = days; p.hours = Math.round(hours * 4) / 4;
      });
    });
    data._allDates = [...all].sort();
    return data;
  };

  const STORE_ORDER = ["本店", "新田店", "草加西口店", "モールプラザ草加店", "蒲生店", "西友蒲生伊原店", "東川口店", "東川口2号店", "マミーマート川口安行店", "八潮工場", "東川口工場", "ルート"];
  const orderOf = (n) => { const i = STORE_ORDER.indexOf(n); return i < 0 ? 99 : i; };

  const build = (month) => {
    const rows = (st.rows || []).filter((r) => String(r.month) === month);
    const stores = rows.map((r) => { try { return JSON.parse(r.json); } catch (e) { return null; } })
      .filter(Boolean).sort((a, b) => orderOf(a.store) - orderOf(b.store));
    if (!stores.length) return null;
    const ts = Math.max(...rows.map((r) => Number(r.ts) || 0));
    return recompute({ month, stores, _cloudTs: ts });
  };

  const emit = () => { try { window.dispatchEvent(new CustomEvent("miwa:shift", { detail: { month: st.month } })); } catch (e) {} };

  const select = (month) => {
    const data = build(month);
    st.month = data ? month : "";
    window.SHIFT_2026_06 = data || null;
    emit();
    return data;
  };

  const load = async () => {
    if (typeof cloudGet !== "function" || (typeof cloudEnabled === "function" && !cloudEnabled())) return null;
    st.loading = true;
    const rows = await cloudGet(SHEET);
    st.loading = false;
    if (rows == null) { emit(); return null; }
    st.rows = rows;
    st.months = [...new Set(rows.map((r) => String(r.month || "")).filter((m) => /^\d{4}-\d{2}$/.test(m)))].sort();
    const now = ym(new Date());
    const keep = st.month && st.months.includes(st.month) ? st.month : "";
    const pick = keep || (st.months.includes(now) ? now : st.months[st.months.length - 1] || "");
    return pick ? select(pick) : (window.SHIFT_2026_06 = null, emit(), null);
  };

  // シフト専用 action の送信（polished-cloud.jsx の cloudPost と同じ方式。ログイン切れは再サインインを促す）
  const post = async (payload) => {
    if (!window.CLOUD_API_URL) return { ok: false, offline: true };
    try {
      const session = (window.MiwaAuth && window.MiwaAuth.session && window.MiwaAuth.session()) || "";
      const res = await fetch(window.CLOUD_API_URL, {
        method: "POST", redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({}, payload, { session })),
      });
      const data = await res.json();
      if (data && data.error) {
        if (data.code === "auth_required" && window.MiwaAuth && window.MiwaAuth.requireRelogin) window.MiwaAuth.requireRelogin(data.message);
        return { ok: false, code: data.code, message: data.message };
      }
      return data || { ok: true };
    } catch (e) { return { ok: false, message: String(e) }; }
  };

  // 本人（ログイン中のユーザー）のシフト上の名前。サインイン応答に無い古いセッションは whoami で補う
  let meCache = null;
  const me = async () => {
    const u = (window.MiwaAuth && window.MiwaAuth.user && window.MiwaAuth.user()) || null;
    if (meCache) return meCache;
    if (u && u.shiftName) return (meCache = { name: u.name || "", shiftName: u.shiftName, role: u.role });
    const res = await post({ action: "whoami" });
    if (res && res.ok) meCache = { name: res.name || "", shiftName: res.shiftName || "", role: res.role };
    return meCache || { name: (u && u.name) || "", shiftName: "", role: (u && u.role) || "staff" };
  };

  // 名前の照合（空白の有無・全角半角の違いを無視）
  const norm = (s) => String(s || "").replace(/[ⓒ©Ⓒ㊥★☆◎○●]+\s*$/, "").normalize("NFKC").replace(/\s+/g, "");
  const findStaff = (data, name) => {
    const key = norm(name), out = [];
    if (!data || !key) return out;
    data.stores.forEach((s) => (s.staff || []).forEach((p) => { if (norm(p.name) === key) out.push({ store: s.store, staff: p }); }));
    return out;
  };

  // 勤務時間の集計（人ごと。複数拠点に出ている人は合算）
  const summarize = (data) => {
    const by = {};
    if (!data) return [];
    data.stores.forEach((s) => (s.staff || []).forEach((p) => {
      const k = norm(p.name);
      const e = by[k] || (by[k] = { name: p.name, stores: [], days: 0, hours: 0 });
      if (!e.stores.includes(s.store)) e.stores.push(s.store);
      e.days += p.days || 0; e.hours += p.hours || 0;
    }));
    return Object.values(by).map((e) => ({ ...e, hours: Math.round(e.hours * 4) / 4 }))
      .sort((a, b) => orderOf(a.stores[0]) - orderOf(b.stores[0]) || b.hours - a.hours);
  };

  window.MiwaShift = {
    load, select, recompute, me, findStaff, summarize, norm, post,
    months: () => st.months.slice(),
    month: () => st.month,
    loaded: () => st.rows != null,
    data: () => window.SHIFT_2026_06 || null,
  };

  // 部品用フック：シフトの読み込み・月切替で再描画
  window.useShiftLive = () => {
    const [, tick] = React.useState(0);
    React.useEffect(() => {
      const h = () => tick((x) => x + 1);
      window.addEventListener("miwa:shift", h);
      return () => window.removeEventListener("miwa:shift", h);
    }, []);
    return window.SHIFT_2026_06 || null;
  };

  // ページ読み込み時に自動で読み込む（シフト画面は自前で読み込むので除く）
  if (!window.MIWA_SHIFT_MANUAL) setTimeout(load, 0);
})();
