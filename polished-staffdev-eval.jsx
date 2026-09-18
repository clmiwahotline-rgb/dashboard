// スタッフ育成状況 ─ 評価入力・評価完了画面
// 66問をカテゴリ別にYES/NO/未確認で回答し、保存するとGAS側でスコア・ランクを計算する。
// クライアント側では計算しない（改ざん防止・past-evaluation-protectionの一貫性のため）。

const sdAnswerBtnStyle = (active, kind) => {
  const on = { YES: "#eafaf1", NO: "#fbeae4", UNCHECKED: "#eef1f3" }[kind];
  const onFg = { YES: "#2e7d50", NO: "#b5563d", UNCHECKED: "#7a8a93" }[kind];
  return {
    flex: 1, border: "none", padding: "9px 6px", fontSize: 12.5, fontWeight: 700, cursor: "pointer",
    background: active ? on : "#fff", color: active ? onFg : "#9aa5ab",
  };
};

const SDEvalInput = ({ staffList, questions, evaluatorOptions, initialStaffId, onSaved, onCancel }) => {
  const [staffId, setStaffId] = React.useState(initialStaffId || (staffList[0] && staffList[0].id) || "");
  const [evaluationDate, setEvaluationDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [evaluatorEmail, setEvaluatorEmail] = React.useState("");
  const [answers, setAnswers] = React.useState({});
  const [openCriteriaId, setOpenCriteriaId] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const savingRef = React.useRef(false); // ボタンのdisabled反映（再描画）を待たず、同一クリックの多重発火を即座に防ぐ

  const byCategory = React.useMemo(() => {
    const groups = {};
    SD_CATEGORY_ORDER.forEach((c) => { groups[c] = []; });
    questions.forEach((q) => { if (groups[q.category]) groups[q.category].push(q); });
    Object.values(groups).forEach((arr) => arr.sort((a, b) => a.displayOrder - b.displayOrder));
    return groups;
  }, [questions]);

  const total = questions.length;
  const answeredCount = Object.keys(answers).length;
  const yesCount = Object.values(answers).filter((a) => a === "YES").length;
  const noCount = Object.values(answers).filter((a) => a === "NO").length;
  const unknownCount = Object.values(answers).filter((a) => a === "UNCHECKED").length;

  const staff = staffList.find((s) => s.id === staffId);
  const canSave = !!staffId && !!evaluationDate && !!evaluatorEmail && answeredCount > 0 && !saving;

  const setAnswer = (qid, v) => setAnswers((prev) => ({ ...prev, [qid]: v }));

  const save = () => {
    if (!canSave || savingRef.current) return; // 再描画前の多重クリックもrefで即時ブロック
    savingRef.current = true;
    setSaving(true); setError("");
    // 「保存中…」表示とボタンdisabledがブラウザに描画される前にfetchへ進んでしまうことがあるため、
    // setTimeoutで1タスク遅らせ、必ず一度描画の機会を渡してから実際の保存処理を始める。
    setTimeout(async () => {
      try {
        const res = await sdApi.saveEvaluation({ staffId, evaluationDate, evaluatorEmail, answers });
        if (res && res.ok) onSaved(res, staff);
        else setError((res && res.message) || "保存に失敗しました。");
      } catch (e) {
        // sdApi.saveEvaluation は通常ここで例外を投げない（内部でfetch失敗をok:falseに変換する）が、
        // 想定外の通信エラー等でも必ず保存できる状態に復帰させる。
        setError("通信エラーが発生しました。もう一度お試しください。（" + String((e && e.message) || e) + "）");
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    }, 0);
  };

  return (
    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11, fontWeight: 700, color: "var(--ink-mute)" }}>
          対象スタッフ
          <select className="input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            {staffList.map((s) => <option key={s.id} value={s.id}>{s.name}（{s.store}）</option>)}
          </select>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11, fontWeight: 700, color: "var(--ink-mute)" }}>
          評価日
          <input className="input" type="date" value={evaluationDate} onChange={(e) => setEvaluationDate(e.target.value)} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11, fontWeight: 700, color: "var(--ink-mute)" }}>
          評価者（評価を実施した人）
          <select className="input" value={evaluatorEmail} onChange={(e) => setEvaluatorEmail(e.target.value)}>
            <option value="">選択してください</option>
            {evaluatorOptions.map((u) => <option key={u.email} value={u.email}>{u.name}</option>)}
          </select>
        </label>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, fontWeight: 700, color: "var(--ink-mute)" }}>
            <span>評価進捗</span><span>{answeredCount} / {total}</span>
          </div>
          <div style={{ height: 8, borderRadius: 999, background: "var(--line)", overflow: "hidden", marginTop: 4 }}>
            <div style={{ height: "100%", width: `${total ? (answeredCount / total) * 100 : 0}%`, background: "var(--accent)" }} />
          </div>
        </div>
      </div>

      {SD_CATEGORY_ORDER.map((cat) => (
        <div key={cat} style={{ background: "var(--card-2)", borderRadius: 14, overflow: "hidden" }}>
          <div style={{ padding: "8px 14px", fontWeight: 700, fontSize: 13.5, background: "var(--card)", borderBottom: "1px solid var(--line)" }}>
            {cat} <span style={{ fontWeight: 600, fontSize: 11, color: "var(--ink-mute)", marginLeft: 6 }}>
              {byCategory[cat].filter((q) => answers[q.id]).length}/{byCategory[cat].length}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 2, padding: "4px 8px" }}>
            {byCategory[cat].map((q) => (
              <div key={q.id} style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px 6px", borderBottom: "1px solid var(--line)" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ fontSize: 13, flex: 1, lineHeight: 1.4 }}>{q.text}</span>
                  <button
                    onClick={() => setOpenCriteriaId(openCriteriaId === q.id ? null : q.id)}
                    title="YES判定基準を表示"
                    style={{ width: 22, height: 22, borderRadius: "50%", border: "1px solid var(--line)", background: "#fff", cursor: "pointer", fontSize: 12, flexShrink: 0 }}
                  >?</button>
                </div>
                {openCriteriaId === q.id && (
                  <div style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", fontSize: 12.5, lineHeight: 1.6 }}>
                    <div style={{ fontWeight: 700, color: "var(--accent-ink)", fontSize: 10.5, marginBottom: 4 }}>YES判定基準</div>
                    <div>{q.yesCriteria}</div>
                    {q.criteriaDetail && (
                      <div style={{ marginTop: 6, paddingTop: 6, borderTop: "1px dashed var(--line)", whiteSpace: "pre-line", color: "var(--ink-soft)" }}>{q.criteriaDetail}</div>
                    )}
                  </div>
                )}
                <div style={{ display: "flex", border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden" }}>
                  <button style={sdAnswerBtnStyle(answers[q.id] === "YES", "YES")} onClick={() => setAnswer(q.id, "YES")}>YES</button>
                  <button style={sdAnswerBtnStyle(answers[q.id] === "NO", "NO")} onClick={() => setAnswer(q.id, "NO")}>NO</button>
                  <button style={sdAnswerBtnStyle(answers[q.id] === "UNCHECKED", "UNCHECKED")} onClick={() => setAnswer(q.id, "UNCHECKED")}>未確認</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, position: "sticky", bottom: 0, background: "var(--card)", padding: "10px 4px", borderTop: "1px solid var(--line)" }}>
        <div style={{ display: "flex", gap: 8, fontSize: 11, fontWeight: 700 }}>
          <span style={{ background: "#eafaf1", color: "#2e7d50", padding: "3px 10px", borderRadius: 999 }}>YES {yesCount}</span>
          <span style={{ background: "#fbeae4", color: "#b5563d", padding: "3px 10px", borderRadius: 999 }}>NO {noCount}</span>
          <span style={{ background: "#eef1f3", color: "#7a8a93", padding: "3px 10px", borderRadius: 999 }}>未確認 {unknownCount}</span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {error && <span style={{ color: "#b5563d", fontSize: 12.5, alignSelf: "center" }}>{error}</span>}
          <button className="btn btn-ghost" onClick={onCancel}>キャンセル</button>
          <button className="btn btn-primary" disabled={!canSave} onClick={save}>{saving ? "保存中…" : "評価を保存"}</button>
        </div>
      </div>
    </div>
  );
};

const SDEvalResult = ({ result, staffName, storeName, onBackToCard, onBackToList }) => {
  return (
    <div className="card" style={{ maxWidth: 480, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14, textAlign: "center" }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--accent-ink)" }}>🌱 評価完了</div>
      <div>
        <div style={{ fontSize: 11, color: "var(--ink-mute)" }}>🏬 {storeName}</div>
        <div style={{ fontSize: 20, fontWeight: 700 }}>{staffName}</div>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
        <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 40, height: 40, borderRadius: "50%", fontWeight: 700, background: sdRankColor(result.overallRank), color: "#fff" }}>
          {result.overallRank || "—"}
        </span>
        <span style={{ fontSize: 30, fontWeight: 700 }}>{sdScoreLabel(result.overallScore)}<span style={{ fontSize: 13, color: "var(--ink-mute)" }}>/100</span></span>
      </div>
      <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
        <button className="btn btn-primary" onClick={onBackToCard}>個人能力を見る →</button>
        <button className="btn btn-ghost" onClick={onBackToList}>一覧に戻る</button>
      </div>
    </div>
  );
};

Object.assign(window, { SDEvalInput, SDEvalResult });
