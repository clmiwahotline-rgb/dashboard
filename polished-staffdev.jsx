// スタッフ育成状況（Staff Development Status）─ シェル・一覧・個人能力・スタッフ管理
// 管理者専用の非公開ページ。アクセス可否は既存みわダッシュボードの「ユーザー」シート
// （role==='admin' && active===true）をGAS側で必ず検証する。クライアント側の判定は
// UXのためのものであり、実効的な境界ではない。

const SD_STATUS_LABEL = { ACTIVE: "在籍", INACTIVE: "休職・停止", RETIRED: "退職" };

const SDStaffModal = ({ staff, stores, onClose, onSaved }) => {
  const isNew = !staff;
  const [form, setForm] = React.useState(() => staff
    ? { ...staff }
    : { id: "", name: "", storeId: (stores[0] && stores[0].id) || "", role: "スタッフ", employmentType: "パート", status: "ACTIVE", joinedDate: "" });
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  const save = async () => {
    if (isNew && !form.id.trim()) { setError("スタッフIDが必要です。"); return; }
    setSaving(true); setError("");
    const res = isNew ? await sdApi.createStaff(form) : await sdApi.updateStaff(form);
    setSaving(false);
    if (res && res.ok) onSaved();
    else setError((res && res.message) || "保存に失敗しました。");
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{isNew ? "スタッフを追加" : "スタッフ情報を編集"}</h3>
          <button className="modal-x" onClick={onClose}>✕</button>
        </div>
        <div className="modal-body">
          {isNew ? (
            <>
              <label className="field-label">スタッフID（社内名簿番号） <span className="req">必須</span></label>
              <input className="input" type="text" placeholder="例: 004" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} autoFocus />
              <div style={{ fontSize: 11, color: "var(--ink-mute)", marginTop: 4 }}>先頭ゼロもそのまま入力してください（例: 004）。登録後は変更できません。</div>
            </>
          ) : (
            <>
              <label className="field-label">スタッフID（変更不可）</label>
              <div className="input" style={{ background: "var(--card-2)", display: "flex", alignItems: "center" }}>{form.id}</div>
            </>
          )}
          <label className="field-label" style={{ marginTop: 14 }}>氏名</label>
          <input className="input" type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <label className="field-label" style={{ marginTop: 14 }}>所属店舗</label>
          <select className="input" value={form.storeId} onChange={(e) => setForm({ ...form, storeId: e.target.value })}>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <label className="field-label" style={{ marginTop: 14 }}>役割・役職</label>
          <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            <option value="スタッフ">スタッフ</option><option value="リーダー">リーダー</option><option value="副店長">副店長</option><option value="店長">店長</option>
          </select>
          <label className="field-label" style={{ marginTop: 14 }}>雇用形態</label>
          <select className="input" value={form.employmentType} onChange={(e) => setForm({ ...form, employmentType: e.target.value })}>
            <option value="正社員">正社員</option><option value="パート">パート</option><option value="アルバイト">アルバイト</option><option value="契約社員">契約社員</option>
          </select>
          <label className="field-label" style={{ marginTop: 14 }}>入社日</label>
          <input className="input" type="date" value={form.joinedDate || ""} onChange={(e) => setForm({ ...form, joinedDate: e.target.value })} />
          <label className="field-label" style={{ marginTop: 14 }}>在籍状態</label>
          <select className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            <option value="ACTIVE">在籍（ACTIVE）</option><option value="INACTIVE">休職・停止（INACTIVE）</option><option value="RETIRED">退職（RETIRED）</option>
          </select>
          {error && <div style={{ color: "#b5563d", fontSize: 12.5, marginTop: 14 }}>{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "保存中…" : "保存"}</button>
        </div>
      </div>
    </div>
  );
};

const StaffDevPage = () => {
  const isAdminClient = !!(window.MiwaAuth && window.MiwaAuth.isAdmin && window.MiwaAuth.isAdmin());

  const [ready, setReady] = React.useState(false);
  const [loadError, setLoadError] = React.useState("");
  const [stores, setStores] = React.useState([]);
  const [staffList, setStaffList] = React.useState([]);
  const [questions, setQuestions] = React.useState([]);
  const [evaluatorOptions, setEvaluatorOptions] = React.useState([]);

  const [view, setView] = React.useState("list"); // list | card | input | result
  const [selectedStaffId, setSelectedStaffId] = React.useState(null);
  const [card, setCard] = React.useState(null);
  const [cardLoading, setCardLoading] = React.useState(false);
  const [modalStaff, setModalStaff] = React.useState(undefined); // undefined=閉じる, null=新規, object=編集
  const [lastResult, setLastResult] = React.useState(null);

  const load = React.useCallback(async () => {
    setLoadError("");
    // 一覧画面の初期表示に必要なデータは、集約API（getBootstrapData）で1回のリクエストにまとめて取得する。
    // サーバー側でも認証・管理者判定・既存ユーザーシート読み取りはそれぞれ1回だけになるよう最適化済み。
    const res = await sdApi.getBootstrapData();
    if (!res || !res.ok) { setLoadError((res && res.message) || "読み込みに失敗しました。"); setReady(true); return; }
    setStores(res.stores); setStaffList(res.staff); setQuestions(res.questions); setEvaluatorOptions(res.evaluators);
    setReady(true);
  }, []);

  React.useEffect(() => { if (isAdminClient) load(); else setReady(true); }, [isAdminClient, load]);

  const openCard = async (staffId) => {
    setSelectedStaffId(staffId); setView("card"); setCard(null); setCardLoading(true);
    const res = await sdApi.getStaffCard(staffId);
    setCardLoading(false);
    if (res && res.ok) setCard(res); else setLoadError((res && res.message) || "読み込みに失敗しました。");
  };

  const startEvaluation = (staffId) => { setSelectedStaffId(staffId); setView("input"); };

  const onEvaluationSaved = (res, staff) => {
    setLastResult({ ...res, staffName: staff ? staff.name : "", storeName: staff ? staff.store : "" });
    setView("result");
    load();
  };

  if (!isAdminClient) {
    return (
      <div className="app"><div className="shell"><AppSidebar active="staffdev" /><main className="main">
        <div className="card" style={{ display: "flex", gap: 14, alignItems: "center" }}>
          <div style={{ fontSize: 28 }}>🔒</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>このページは管理者のみ利用できます</div>
            <div style={{ fontSize: 12.5, color: "var(--ink-mute)", marginTop: 4 }}>スタッフ育成状況は、みわダッシュボードの管理者アカウントのみ利用できる非公開の内部ツールです。</div>
          </div>
        </div>
      </main></div></div>
    );
  }

  return (
    <div className="app">
      <div className="shell">
        <AppSidebar active="staffdev" />
        <main className="main">
          <div className="greet">
            <div>
              <h1>🌱 スタッフ育成状況</h1>
              <div className="sub">管理者専用 ・ Staff Development Status</div>
            </div>
            <div className="right">
              {view === "list" ? (
                <>
                  <button className="btn btn-ghost" onClick={load}>更新</button>
                  <button className="btn btn-primary" onClick={() => setModalStaff(null)}>＋ スタッフを追加</button>
                </>
              ) : (
                <button className="btn btn-ghost" onClick={() => setView("list")}>← 一覧に戻る</button>
              )}
            </div>
          </div>

          {loadError && <div style={{ color: "#b5563d", fontSize: 13, marginBottom: 12 }}>{loadError}</div>}

          {!ready ? (
            <div className="card">読み込み中…</div>
          ) : view === "list" ? (
            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
              <div style={{ display: "grid", gridTemplateColumns: "72px 1fr 110px 90px 90px 100px 70px", gap: 8, padding: "10px 14px", fontSize: 11, fontWeight: 700, color: "var(--ink-mute)", borderBottom: "1px solid var(--line)" }}>
                <span>ID</span><span>氏名</span><span>店舗</span><span>役割</span><span>状態</span><span>直近評価</span><span></span>
              </div>
              {staffList.length === 0 ? (
                <div style={{ padding: 20, color: "var(--ink-mute)", fontSize: 13 }}>スタッフが登録されていません。「＋ スタッフを追加」から登録してください。</div>
              ) : staffList.map((s) => (
                <div key={s.id} style={{ display: "grid", gridTemplateColumns: "72px 1fr 110px 90px 90px 100px 70px", gap: 8, padding: "10px 14px", borderBottom: "1px solid var(--line)", alignItems: "center", fontSize: 13 }}>
                  <span style={{ fontWeight: 700, color: "var(--ink-mute)" }}>{s.id}</span>
                  <span style={{ fontWeight: 700, cursor: "pointer" }} onClick={() => openCard(s.id)}>{s.name}</span>
                  <span><StoreTag name={s.store} /></span>
                  <span>{s.role}</span>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: s.status === "ACTIVE" ? "#2e7d50" : "var(--ink-mute)" }}>{SD_STATUS_LABEL[s.status] || s.status}</span>
                  <span>
                    {s.latestOverallScore != null ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 20, height: 20, borderRadius: "50%", fontSize: 10.5, fontWeight: 700, color: "#fff", background: sdRankColor(s.latestOverallRank) }}>{s.latestOverallRank}</span>
                        {s.latestOverallScore}
                      </span>
                    ) : <span style={{ color: "var(--ink-mute)" }}>未評価</span>}
                  </span>
                  <span>
                    <button className="btn btn-ghost" style={{ padding: "4px 8px", fontSize: 11 }} onClick={() => setModalStaff(s)}>編集</button>
                  </span>
                </div>
              ))}
            </div>
          ) : view === "card" ? (
            cardLoading || !card ? <div className="card">読み込み中…</div> : (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 14 }}>
                  <div>
                    <div style={{ fontSize: 11, color: "var(--ink-mute)", fontWeight: 700 }}>🏬 {card.staff.store}</div>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>{card.staff.name}</div>
                    <div style={{ fontSize: 12, color: "var(--ink-mute)" }}>{card.staff.role} ・ {card.staff.employmentType}</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 48, height: 48, borderRadius: "50%", fontWeight: 700, fontSize: 18, color: "#fff", background: sdRankColor(card.latestEvaluation && card.latestEvaluation.overallRank) }}>
                      {(card.latestEvaluation && card.latestEvaluation.overallRank) || "—"}
                    </span>
                    <span style={{ fontSize: 32, fontWeight: 700 }}>{sdScoreLabel(card.latestEvaluation && card.latestEvaluation.overallScore)}<span style={{ fontSize: 13, color: "var(--ink-mute)" }}>/100</span></span>
                    <button className="btn btn-primary" onClick={() => startEvaluation(card.staff.id)}>評価を入力</button>
                  </div>
                </div>

                {card.latestEvaluation ? (
                  <div className="card">
                    <div className="card-head">
                      <h3 className="card-title">能力評価（8カテゴリ）</h3>
                      <span className="card-sub">評価日 {card.latestEvaluation.evaluationDate} ・ 評価者 {card.latestEvaluation.evaluatorEmail}</span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>
                      {card.latestEvaluation.categories.map((c) => (
                        <div key={c.category} style={{ background: "var(--card-2)", borderRadius: 12, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
                          <span style={{ fontSize: 12, fontWeight: 700 }}>{c.category}</span>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                            <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, borderRadius: "50%", fontSize: 11, fontWeight: 700, color: "#fff", background: sdRankColor(c.rank) }}>{c.rank || "—"}</span>
                            <span style={{ fontSize: 16, fontWeight: 700 }}>{sdScoreLabel(c.score)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="card" style={{ color: "var(--ink-mute)", fontSize: 13 }}>まだ評価がありません。「評価を入力」から最初の評価を登録してください。</div>
                )}

                {card.history.length > 0 && (
                  <div className="card">
                    <div className="card-head"><h3 className="card-title">評価履歴</h3></div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {card.history.slice().reverse().map((h) => (
                        <div key={h.evaluationId} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12.5 }}>
                          <span style={{ width: 90, color: "var(--ink-mute)" }}>{h.evaluationDate}</span>
                          <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, borderRadius: "50%", fontSize: 10.5, fontWeight: 700, color: "#fff", background: sdRankColor(h.overallRank) }}>{h.overallRank || "—"}</span>
                          <span style={{ fontWeight: 700 }}>{sdScoreLabel(h.overallScore)}</span>
                          <span style={{ color: "var(--ink-mute)" }}>評価者：{h.evaluatorEmail}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          ) : view === "input" ? (
            <SDEvalInput
              staffList={staffList} questions={questions} evaluatorOptions={evaluatorOptions}
              initialStaffId={selectedStaffId}
              onCancel={() => setView(selectedStaffId ? "card" : "list")}
              onSaved={onEvaluationSaved}
            />
          ) : view === "result" && lastResult ? (
            <SDEvalResult
              result={lastResult} staffName={lastResult.staffName} storeName={lastResult.storeName}
              onBackToCard={() => openCard(selectedStaffId)}
              onBackToList={() => setView("list")}
            />
          ) : null}
        </main>
      </div>

      {modalStaff !== undefined && (
        <SDStaffModal
          staff={modalStaff} stores={stores}
          onClose={() => setModalStaff(undefined)}
          onSaved={() => { setModalStaff(undefined); load(); }}
        />
      )}
    </div>
  );
};

window.StaffDevPage = StaffDevPage;
