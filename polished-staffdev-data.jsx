// スタッフ育成状況（Staff Development Status）─ データ層
// =====================================================================
// gas/スタッフ育成API.gs 専用のAPIを呼ぶ。既存の共有クラウド（polished-cloud.jsx /
// gas/みわ共有API.gs）とは完全に別系統。管理者以外はサーバー側で必ず拒否される。
// =====================================================================

// ★★★ ここに gas/スタッフ育成API.gs をデプロイした /exec URL を貼る ★★★
const STAFFDEV_API_URL = "https://script.google.com/macros/s/AKfycby8nekm7k9Gbzu0w54sRuEqFeQ0EOHsyOis5amMBtMVJHSQcHiv_MpWKxiS30AZbYo8ng/exec";

const SD_CATEGORY_ORDER = ["勤務姿勢", "マナー", "接客", "受付", "知識", "提案力", "お渡し", "店舗運営"];
const SD_RANK_COLORS = { S: "#f8b4c0", A: "#f06292", B: "#e53935", C: "#ffd54f", D: "#c9a227", E: "#4a90d9" };
const sdRankColor = (rank) => SD_RANK_COLORS[rank] || "#c7d0d8";
const sdScoreLabel = (v) => (v === null || v === undefined ? "—" : String(v));

async function sdPost(action, payload) {
  if (!STAFFDEV_API_URL) return { ok: false, message: "STAFFDEV_API_URL が未設定です（polished-staffdev-data.jsx）。" };
  const idToken = (window.MiwaAuth && window.MiwaAuth.idToken && window.MiwaAuth.idToken()) || "";
  const body = Object.assign({ action, idToken }, payload || {});
  try {
    const res = await fetch(STAFFDEV_API_URL, {
      method: "POST",
      redirect: "follow",
      cache: "no-store",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (parseErr) {
      throw new Error(`StaffDev API returned non-JSON response: status=${res.status}, contentType=${res.headers.get("content-type")}`);
    }
    return data;
  } catch (e) {
    return { ok: false, message: String(e) };
  }
}

const sdApi = {
  getBootstrapData: () => sdPost("getBootstrapData"),
  getCurrentUser: () => sdPost("getCurrentUser"),
  getStores: () => sdPost("getStores"),
  getStaffList: () => sdPost("getStaffList"),
  getQuestions: () => sdPost("getQuestions"),
  getEvaluatorOptions: () => sdPost("getEvaluatorOptions"),
  getStaffCard: (staffId) => sdPost("getStaffCard", { staffId }),
  getEvaluationDetail: (evaluationId) => sdPost("getEvaluationDetail", { evaluationId }),
  createStaff: (staff) => sdPost("createStaff", { staff }),
  updateStaff: (staff) => sdPost("updateStaff", { staff }),
  saveEvaluation: (evaluation) => sdPost("saveEvaluation", { evaluation }),
};

Object.assign(window, { STAFFDEV_API_URL, SD_CATEGORY_ORDER, sdRankColor, sdScoreLabel, sdApi });
