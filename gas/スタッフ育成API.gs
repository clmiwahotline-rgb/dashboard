/**
 * スタッフ育成状況（Staff Development Status）─ 専用 API（管理者限定・非公開）
 * =====================================================================
 * みわダッシュボードの共有API（gas/みわ共有API.gs）とは完全に別の、独立した
 * Google スプレッドシート／Apps Script プロジェクトです。
 * 一般スタッフには一切公開せず、みわダッシュボードにGoogleログインできる
 * 管理者（role === 'admin' かつ active === true）だけが全操作を行えます。
 * 権限チェックはこのAPI自身のサーバー側で必ず行い、クライアントの自己申告は信用しません。
 *
 * ■ 導入手順（1回だけ）
 *   1. このAPI専用の Google スプレッドシートを新規作成（中身は空でOK）。
 *   2. 拡張機能 → Apps Script を開き、このファイルの内容を全文貼り付け。
 *      （マニフェストは gas/スタッフ育成API.appsscript.json の内容を反映）
 *   3. エディタ左メニュー「プロジェクトの設定」（⚙）→「スクリプト プロパティ」で、
 *      下記3つを追加（値の取得方法は本文の案内を参照）：
 *        STAFFDEV_SPREADSHEET_ID          … 手順1で作ったこのAPI専用スプレッドシートのID
 *        EXISTING_DASHBOARD_SPREADSHEET_ID … 既存「みわダッシュボードデータ」スプレッドシートのID
 *        GOOGLE_CLIENT_ID                  … auth-config.js の CLIENT_ID と同じ値
 *      ハードコードはしない（このファイルにIDやシークレットを直書きしない）。
 *   4. エディタ上部の関数選択で setupStaffDevelopmentSheets を選び ▶実行。
 *      初回は「権限を確認」→ 対象の管理者アカウントで許可（スプレッドシートの読み書き、
 *      および外部リクエスト＝Googleのトークン検証エンドポイント向け）。
 *      → stores / staff / questions / evaluations / evaluation_answers /
 *         evaluation_scores / audit_log の7シートと見出し行、questionsへの
 *         初期66問の投入までを一括で行います（STAFFDEV_SPREADSHEET_IDのシートのみを対象とし、
 *         スクリプトの紐付け先スプレッドシート＝getActiveSpreadsheet()には依存しません）。
 *   5. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *        実行するユーザー：自分 ／ アクセスできるユーザー：全員
 *      → デプロイ。表示された「ウェブアプリ URL（/exec で終わる）」を控える。
 *      → polished-staffdev-data.jsx の STAFFDEV_API_URL に貼る。
 *   ※ コードを直したら毎回「デプロイを管理 → 編集（鉛筆）→ 新バージョン → デプロイ」。
 *   ※ スクリプト プロパティを変更した場合は再デプロイ不要（次回実行時から即反映）。
 *
 * ■ 運用ポリシー
 *   ・setupStaffDevelopmentSheets() 以外の通常API（doPost の各アクション）は、
 *     シートが存在しない場合に自動作成せず、CONFIG_ERROR として明示的に失敗します。
 *     （シート構成の事故を防ぐため。初期構築は必ずセットアップ関数で行う）
 *   ・currentUser（＝実際にログイン・保存操作した人）と evaluator（＝評価を実施した
 *     人として記録する人物）は別概念です。currentUser は idToken からサーバー側で
 *     必ず解決し、audit_log.actor_email に記録します。evaluator は既存「ユーザー」
 *     シートに登録された active な利用者の中からのみ選べ、evaluations.evaluator_email
 *     に保存します（自由入力不可）。
 *   ・doGet（URLだけで読み取れる無認証パス）は提供しません。すべて POST + idToken 必須。
 *   ・idTokenは Google の tokeninfo エンドポイントで署名・有効期限・email_verified を検証する
 *     ことに加え、aud（トークンの発行先クライアントID）が GOOGLE_CLIENT_ID と一致することも
 *     必ず確認します。aud を確認しないと「別のGoogleログイン画面で取得した本人のidToken」を
 *     このAPIにそのまま流用できてしまうため（本人確認済みでも、このアプリ宛のトークンとは
 *     限らない）、必須のチェックとしています。
 * =====================================================================
 */

// ─────────────────────────────────────────────────────────────────────
//  設定値（すべて Script Properties から取得。コード中に直書きしない）
// ─────────────────────────────────────────────────────────────────────
function scriptProp_(key) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) throw new Error('CONFIG_ERROR: スクリプト プロパティ「' + key + '」が未設定です。' +
    'Apps Scriptエディタ左の「プロジェクトの設定」→「スクリプト プロパティ」で設定してください。');
  return v;
}

// このAPI専用スプレッドシートのID（setupStaffDevelopmentSheets / 通常APIの読み書き先）
function staffDevSpreadsheetId_() { return scriptProp_('STAFFDEV_SPREADSHEET_ID'); }

// 既存「みわダッシュボードデータ」スプレッドシートのID（管理者判定・評価者候補を読み取る先）
function existingDashboardSpreadsheetId_() { return scriptProp_('EXISTING_DASHBOARD_SPREADSHEET_ID'); }

// みわダッシュボードのGoogleログインで使っている OAuth クライアントID（auth-config.js の CLIENT_ID と同じ値）。
// idTokenの aud 検証に使う。
function googleClientId_() { return scriptProp_('GOOGLE_CLIENT_ID'); }

// 既存スプレッドシート側のシート名（gas/みわ共有API.gs の USER_SHEET と同じ）
var EXISTING_USER_SHEET = 'ユーザー';

var CATEGORY_ORDER = ['勤務姿勢', 'マナー', '接客', '受付', '知識', '提案力', 'お渡し', '店舗運営'];

// ─────────────────────────────────────────────────────────────────────
//  エントリポイント
// ─────────────────────────────────────────────────────────────────────
function doGet(e) {
  return reply_({ ok: false, message: 'このAPIはGETに対応していません。POSTでaction・idTokenを指定してください。' });
}

function doPost(e) {
  var out;
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) body = JSON.parse(e.postData.contents);
    var action = body.action;

    var auth = requireAdmin_(body.idToken);
    if (!auth.ok) return reply_(auth);

    if (action === 'getCurrentUser') out = { ok: true, email: auth.email, name: auth.name };
    else if (action === 'getStores') out = { ok: true, stores: getStores_() };
    else if (action === 'getStaffList') out = { ok: true, staff: getStaffList_() };
    else if (action === 'getQuestions') out = { ok: true, questions: getQuestions_() };
    else if (action === 'getEvaluatorOptions') out = { ok: true, evaluators: getEvaluatorOptions_(auth.users) };
    else if (action === 'getStaffCard') out = getStaffCard_(body.staffId);
    else if (action === 'getEvaluationDetail') out = getEvaluationDetail_(body.evaluationId);
    else if (action === 'getBootstrapData') out = getBootstrapData_(auth);
    else if (action === 'createStaff') out = createStaff_(body.staff, auth.email);
    else if (action === 'updateStaff') out = updateStaff_(body.staff, auth.email);
    else if (action === 'saveEvaluation') out = saveEvaluation_(body.evaluation, auth.email);
    else out = { ok: false, message: '未知の action: ' + action };
  } catch (err) {
    out = { ok: false, message: String(err && err.message || err) };
  }
  return reply_(out);
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ─────────────────────────────────────────────────────────────────────
//  初期セットアップ（管理者がApps Scriptエディタから手動実行）
// ─────────────────────────────────────────────────────────────────────
function setupStaffDevelopmentSheets() {
  var ss = book_();
  var results = [];

  createSheetWithHeaders_(ss, 'stores', ['store_id', 'store_name', 'active', 'display_order'], results);
  createSheetWithHeaders_(ss, 'staff', ['staff_id', 'name', 'store_id', 'role', 'employment_type', 'status', 'joined_date', 'created_at', 'updated_at'], results);
  createSheetWithHeaders_(ss, 'questions', ['question_id', 'group', 'category', 'text', 'yes_criteria', 'criteria_detail', 'display_order', 'answer_format', 'active'], results);
  createSheetWithHeaders_(ss, 'evaluations', ['evaluation_id', 'staff_id', 'evaluation_date', 'evaluator_email', 'overall_score', 'overall_rank', 'created_at', 'updated_at'], results);
  createSheetWithHeaders_(ss, 'evaluation_answers', ['evaluation_id', 'question_id', 'question_text_snapshot', 'group_snapshot', 'category_snapshot', 'answer'], results);
  createSheetWithHeaders_(ss, 'evaluation_scores', ['evaluation_id', 'category', 'score', 'rank', 'yes_count', 'no_count', 'unchecked_count'], results);
  createSheetWithHeaders_(ss, 'audit_log', ['audit_id', 'actor_email', 'action', 'entity_type', 'entity_id', 'before_data', 'after_data', 'created_at'], results);

  seedQuestionsIfEmpty_(ss, results);

  var msg = 'スタッフ育成状況：初期セットアップ結果\n' + results.join('\n');
  Logger.log(msg);
  return msg;
}

function createSheetWithHeaders_(ss, name, headers, results) {
  var sh = ss.getSheetByName(name);
  if (sh) { results.push('・「' + name + '」は既に存在するためスキップしました'); return sh; }
  sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  results.push('・「' + name + '」を作成しました（列: ' + headers.join(', ') + '）');
  return sh;
}

function seedQuestionsIfEmpty_(ss, results) {
  var sh = ss.getSheetByName('questions');
  if (!sh) { results.push('・questions シートが見つからないため初期投入をスキップしました'); return; }
  if (sh.getLastRow() > 1) { results.push('・questions には既にデータがあるため初期投入をスキップしました'); return; }
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var rows = SEED_QUESTIONS.map(function (q) {
    return headers.map(function (h) { return q[h] === undefined || q[h] === null ? '' : q[h]; });
  });
  var range = sh.getRange(2, 1, rows.length, headers.length);
  range.setNumberFormat('@');
  range.setValues(rows);
  results.push('・questions に初期66問を投入しました');
}

// ─────────────────────────────────────────────────────────────────────
//  認証・管理者判定
//  （既存みわダッシュボードの「ユーザー」シートを読み取り専用で参照する。
//    このAPI自身は users テーブルを持たない）
// ─────────────────────────────────────────────────────────────────────
function verifyIdToken_(idToken) {
  if (!idToken) return null;
  try {
    var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    var p = JSON.parse(res.getContentText());
    if (!p || !p.email) return null;
    if (String(p.email_verified) !== 'true' && p.email_verified !== true) return null;
    if (p.exp && (Number(p.exp) * 1000 < Date.now())) return null;
    if (String(p.aud) !== googleClientId_()) return null; // このアプリ（みわダッシュボード）向けに発行されたトークンであることを確認
    return p;
  } catch (e) { return null; }
}

function dashboardBook_() {
  return SpreadsheetApp.openById(existingDashboardSpreadsheetId_());
}

function dashboardUserSheet_() {
  var sh = dashboardBook_().getSheetByName(EXISTING_USER_SHEET);
  if (!sh) throw new Error('CONFIG_ERROR: 既存スプレッドシートに「' + EXISTING_USER_SHEET + '」シートが見つかりません。');
  return sh;
}

function readDashboardUsers_() {
  var sh = dashboardUserSheet_();
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var col = {}; headers.forEach(function (h, i) { col[h] = i; });
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (row.every(function (c) { return c === '' || c === null; })) continue;
    out.push({ email: row[col.email], name: row[col.name], role: row[col.role], active: row[col.active] });
  }
  return out;
}

function isActiveUser_(u) {
  return !!(u && (u.active === true || String(u.active).toLowerCase() === 'true' || u.active === 1 || u.active === '1'));
}

// idToken を検証し、既存「ユーザー」シートで role==='admin' かつ active===true であることを確認する。
// Staff Development Status 独自のロール（ADMIN/EVALUATOR等）は持たない。
// 性能上のポイント：既存「ユーザー」シートの読み取りはここで1回だけ行い、その結果（users）を
// 呼び出し元（doPost）に返す。getEvaluatorOptions・getBootstrapData 等はこの users を再利用する
// ことで、1リクエストの中で同じシートを重複して読み取らないようにする（idToken検証・管理者判定
// そのものは省略しない）。
function requireAdmin_(idToken) {
  var payload = verifyIdToken_(idToken);
  if (!payload) return { ok: false, message: 'サインインが必要です。もう一度サインインしてください。' };
  var users = readDashboardUsers_();
  var lc = String(payload.email || '').toLowerCase();
  var me = null;
  for (var i = 0; i < users.length; i++) {
    if (String(users[i].email || '').toLowerCase() === lc) { me = users[i]; break; }
  }
  if (!me || !isActiveUser_(me)) return { ok: false, message: 'アクセス権がありません。' };
  if (String(me.role) !== 'admin') return { ok: false, message: 'このツールは管理者のみ利用できます。' };
  return { ok: true, email: payload.email, name: me.name || payload.name || payload.email, users: users };
}

// 評価者候補：既存「ユーザー」シートの active なユーザー全員（role不問）。
// アクセス権（admin限定）とは別の概念 ─ 評価者は「実際に評価を実施した人」を記録するためのもの。
// users を渡した場合はそれを使う（追加のシート読み取りなし）。省略時は自前で読み取る
// （saveEvaluation_ からの単体呼び出しなど、既存の呼び出し方との後方互換のため）。
function getEvaluatorOptions_(users) {
  return (users || readDashboardUsers_())
    .filter(isActiveUser_)
    .map(function (u) { return { email: u.email, name: u.name || u.email }; });
}

// ─────────────────────────────────────────────────────────────────────
//  このAPI専用スプレッドシートへのシート・行アクセス
//  （通常運用では自動作成しない。無ければ CONFIG_ERROR として明示的に失敗する）
// ─────────────────────────────────────────────────────────────────────
function book_() {
  return SpreadsheetApp.openById(staffDevSpreadsheetId_());
}

function requireSheet_(name) {
  var sh = book_().getSheetByName(name);
  if (!sh) throw new Error('CONFIG_ERROR: シート「' + name + '」が見つかりません。setupStaffDevelopmentSheets() を実行してください。');
  return sh;
}

function headerRow_(sh) {
  var lastCol = sh.getLastColumn();
  return lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); }) : [];
}

function readSheet_(name) {
  var sh = requireSheet_(name);
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (r.every(function (c) { return c === '' || c === null; })) continue;
    var o = {};
    for (var c = 0; c < headers.length; c++) { if (headers[c]) o[headers[c]] = r[c]; }
    rows.push(o);
  }
  return rows;
}

function asTextRow_(headers, obj) {
  return headers.map(function (h) {
    var v = obj[h];
    if (v === undefined || v === null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  });
}

function nowIso_() { return new Date().toISOString(); }
function numOrNull_(v) { return v === '' || v === null || v === undefined ? null : Number(v); }
function isTrue_(v) { return v === true || String(v).toLowerCase() === 'true' || v === 1 || v === '1'; }

// ─────────────────────────────────────────────────────────────────────
//  読み取りAPI
// ─────────────────────────────────────────────────────────────────────
function storeNameOf_(storesRows, storeId) {
  var s = storesRows.filter(function (x) { return x.store_id === storeId; })[0];
  return s ? s.store_name : '';
}

// storesRows を渡した場合はそれを使う（追加の読み取りなし）。省略時は自前で読み取る
// （getStores 単体アクションからの呼び出しなど、既存の呼び出し方との後方互換のため）。
function getStores_(storesRows) {
  return (storesRows || readSheet_('stores'))
    .filter(function (s) { return isTrue_(s.active); })
    .sort(function (a, b) { return Number(a.display_order) - Number(b.display_order); })
    .map(function (s) { return { id: s.store_id, name: s.store_name }; });
}

// staffRows/storesRows/evaluationsRows を渡した場合はそれを使う（追加の読み取りなし）。
// 省略時は自前で読み取る（getStaffList 単体アクションからの呼び出しとの後方互換のため）。
function getStaffList_(staffRows, storesRows, evaluationsRows) {
  var stores = storesRows || readSheet_('stores');
  var evaluations = evaluationsRows || readSheet_('evaluations');
  var staff = staffRows || readSheet_('staff');
  var latestByStaff = {};
  evaluations.forEach(function (e) {
    var cur = latestByStaff[e.staff_id];
    if (!cur || String(e.evaluation_date) > String(cur.evaluation_date)) latestByStaff[e.staff_id] = e;
  });
  return staff.map(function (s) {
    var le = latestByStaff[s.staff_id];
    return {
      id: s.staff_id, name: s.name, storeId: s.store_id, store: storeNameOf_(stores, s.store_id),
      role: s.role, employmentType: s.employment_type, status: s.status,
      joinedDate: s.joined_date || '', updatedAt: (s.updated_at || '').slice(0, 10),
      latestOverallScore: le ? numOrNull_(le.overall_score) : null,
      latestOverallRank: le ? (le.overall_rank || null) : null,
      latestEvaluationDate: le ? le.evaluation_date : null
    };
  }).sort(function (a, b) {
    var rank = function (st) { return st === 'ACTIVE' ? 0 : st === 'INACTIVE' ? 1 : 2; };
    return rank(a.status) - rank(b.status) || String(a.id).localeCompare(String(b.id));
  });
}

// questionsRows を渡した場合はそれを使う（追加の読み取りなし）。省略時は自前で読み取る
// （getQuestions 単体アクションからの呼び出しとの後方互換のため）。
function getQuestions_(questionsRows) {
  return (questionsRows || readSheet_('questions'))
    .filter(function (q) { return isTrue_(q.active); })
    .map(function (q) {
      return {
        id: q.question_id, group: q.group, category: q.category, text: q.text,
        yesCriteria: q.yes_criteria, criteriaDetail: q.criteria_detail, displayOrder: Number(q.display_order) || 0
      };
    })
    .sort(function (a, b) { return CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || a.displayOrder - b.displayOrder; });
}

// 一覧画面の初期表示専用の集約API。
// 認証（idToken検証・管理者判定）は doPost が既に1回行っており、その結果（auth.users＝既存
// 「ユーザー」シートの読み取り結果）をそのまま再利用する。STAFFDEVスプレッドシートは1回だけ開き、
// 必要な4シート（stores/staff/evaluations/questions）をそれぞれ1回ずつ読み取る。
function getBootstrapData_(auth) {
  var ss = book_(); // STAFFDEVスプレッドシートを開くのはこの1回だけ
  var storesRows = readSheetFrom_(requireSheetIn_(ss, 'stores'));
  var staffRows = readSheetFrom_(requireSheetIn_(ss, 'staff'));
  var evaluationsRows = readSheetFrom_(requireSheetIn_(ss, 'evaluations'));
  var questionsRows = readSheetFrom_(requireSheetIn_(ss, 'questions'));
  return {
    ok: true,
    currentUser: { email: auth.email, name: auth.name },
    stores: getStores_(storesRows),
    staff: getStaffList_(staffRows, storesRows, evaluationsRows),
    questions: getQuestions_(questionsRows),
    evaluators: getEvaluatorOptions_(auth.users)
  };
}

// I/O方針：STAFFDEVスプレッドシートは1回だけ開き（ss）、各シートの読み取りも1回にする
// （latestが無い場合はevaluation_scoresは読み取らない＝不要な読み取りをしない）。
function getStaffCard_(staffId) {
  if (!staffId) return { ok: false, message: 'staffId が必要です。' };
  var ss = book_();
  var stores = readSheetFrom_(requireSheetIn_(ss, 'stores'));
  var staffRow = readSheetFrom_(requireSheetIn_(ss, 'staff')).filter(function (s) { return s.staff_id === staffId; })[0];
  if (!staffRow) return { ok: false, message: '対象のスタッフが見つかりません。' };

  var evaluations = readSheetFrom_(requireSheetIn_(ss, 'evaluations'))
    .filter(function (e) { return e.staff_id === staffId; })
    .sort(function (a, b) { return String(a.evaluation_date).localeCompare(String(b.evaluation_date)); });
  var latest = evaluations.length ? evaluations[evaluations.length - 1] : null;
  var scores = latest ? readSheetFrom_(requireSheetIn_(ss, 'evaluation_scores')).filter(function (s) { return s.evaluation_id === latest.evaluation_id; }) : [];

  return {
    ok: true,
    staff: {
      id: staffRow.staff_id, name: staffRow.name, storeId: staffRow.store_id, store: storeNameOf_(stores, staffRow.store_id),
      role: staffRow.role, employmentType: staffRow.employment_type, status: staffRow.status
    },
    latestEvaluation: latest ? {
      evaluationId: latest.evaluation_id, evaluationDate: latest.evaluation_date, evaluatorEmail: latest.evaluator_email,
      overallScore: numOrNull_(latest.overall_score), overallRank: latest.overall_rank || null,
      categories: CATEGORY_ORDER.map(function (cat) {
        var s = scores.filter(function (x) { return x.category === cat; })[0];
        return s ? { category: cat, score: numOrNull_(s.score), rank: s.rank || null, yesCount: Number(s.yes_count) || 0, noCount: Number(s.no_count) || 0, uncheckedCount: Number(s.unchecked_count) || 0 }
                 : { category: cat, score: null, rank: null, yesCount: 0, noCount: 0, uncheckedCount: 0 };
      })
    } : null,
    history: evaluations.map(function (e) {
      return { evaluationId: e.evaluation_id, evaluationDate: e.evaluation_date, evaluatorEmail: e.evaluator_email, overallScore: numOrNull_(e.overall_score), overallRank: e.overall_rank || null };
    })
  };
}

// I/O方針：STAFFDEVスプレッドシートは1回だけ開き（ss）、各シートの読み取りも1回にする。
function getEvaluationDetail_(evaluationId) {
  if (!evaluationId) return { ok: false, message: 'evaluationId が必要です。' };
  var ss = book_();
  var ev = readSheetFrom_(requireSheetIn_(ss, 'evaluations')).filter(function (e) { return e.evaluation_id === evaluationId; })[0];
  if (!ev) return { ok: false, message: '対象の評価が見つかりません。' };
  var answers = readSheetFrom_(requireSheetIn_(ss, 'evaluation_answers')).filter(function (a) { return a.evaluation_id === evaluationId; });
  var scores = readSheetFrom_(requireSheetIn_(ss, 'evaluation_scores')).filter(function (s) { return s.evaluation_id === evaluationId; });
  return {
    ok: true,
    evaluation: {
      id: ev.evaluation_id, staffId: ev.staff_id, evaluationDate: ev.evaluation_date, evaluatorEmail: ev.evaluator_email,
      overallScore: numOrNull_(ev.overall_score), overallRank: ev.overall_rank || null
    },
    answers: answers.map(function (a) {
      return { questionId: a.question_id, questionTextSnapshot: a.question_text_snapshot, groupSnapshot: a.group_snapshot, categorySnapshot: a.category_snapshot, answer: a.answer };
    }),
    scores: scores.map(function (s) {
      return { category: s.category, score: numOrNull_(s.score), rank: s.rank || null, yesCount: Number(s.yes_count) || 0, noCount: Number(s.no_count) || 0, uncheckedCount: Number(s.unchecked_count) || 0 };
    })
  };
}

// ─────────────────────────────────────────────────────────────────────
//  書き込みAPI
// ─────────────────────────────────────────────────────────────────────
// I/O方針：STAFFDEVスプレッドシートは1回だけ開き（ss）、staffシートの読み取りは1回
// （見出し取得・重複IDチェックを兼ねる）。バリデーション（ID必須・重複チェック）が
// 完了してからロックを取得し、staff追記＋audit_log追記の書き込みだけをその中で行う。
// 認証・権限判定・staff_idの不変性・データ構造・audit_log仕様・正常系レスポンス形式は無変更。
function createStaff_(view, actorEmail) {
  if (!view || !view.id) return { ok: false, message: 'スタッフIDが必要です。' };
  var id = String(view.id).trim();
  if (!id) return { ok: false, message: 'スタッフIDが必要です。' };

  var ss = book_();
  var staffSheet = requireSheetIn_(ss, 'staff');
  var staffValues = staffSheet.getDataRange().getValues(); // 読み取り1回（見出し取得＋重複チェックを兼ねる）
  var staffHeaders = sheetHeaders_(staffValues);
  var idCol = staffHeaders.indexOf('staff_id');
  for (var i = 1; i < staffValues.length; i++) {
    if (String(staffValues[i][idCol]) === id) return { ok: false, message: 'このスタッフIDは既に登録されています。' };
  }

  var now = nowIso_();
  var row = {
    staff_id: id, name: view.name || '', store_id: view.storeId || '', role: view.role || '',
    employment_type: view.employmentType || '', status: view.status || 'ACTIVE',
    joined_date: view.joinedDate || '', created_at: now, updated_at: now
  };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    appendRowsBatch_(staffSheet, staffHeaders, [row]); // 書き込み1回
    writeAuditLogIn_(ss, actorEmail, 'CREATE', 'staff', id, null, row); // 読み取り1回＋書き込み1回
  } finally {
    lock.releaseLock();
  }
  return { ok: true, id: id };
}

// I/O方針：STAFFDEVスプレッドシートは1回だけ開き（ss）、staffシートの読み取りは1回
// （見出し取得・対象行特定・beforeスナップショット取得を兼ねる。対象行の特定はメモリ上で行い、
// 再読み取りしない）。バリデーション（対象行の存在確認）が完了してからロックを取得し、
// staffの更新＋audit_log追記の書き込みだけをその中で行う。
// 認証・権限判定・staff_idの不変性・データ構造・audit_log仕様・正常系レスポンス形式は無変更。
function updateStaff_(view, actorEmail) {
  if (!view || !view.id) return { ok: false, message: 'スタッフIDが必要です。' };

  var ss = book_();
  var staffSheet = requireSheetIn_(ss, 'staff');
  var staffValues = staffSheet.getDataRange().getValues(); // 読み取り1回
  var staffHeaders = sheetHeaders_(staffValues);
  var idCol = staffHeaders.indexOf('staff_id');
  var rowIndex = -1, beforeValues = null;
  for (var i = 1; i < staffValues.length; i++) {
    if (String(staffValues[i][idCol]) === view.id) { rowIndex = i + 1; beforeValues = staffValues[i]; break; }
  }
  if (rowIndex === -1) return { ok: false, message: '対象のスタッフが見つかりません。' };

  var before = {}; staffHeaders.forEach(function (h, i) { before[h] = beforeValues[i]; });
  var merged = {}; staffHeaders.forEach(function (h, i) { merged[h] = beforeValues[i]; });
  var patch = {
    name: view.name, store_id: view.storeId, role: view.role, employment_type: view.employmentType,
    status: view.status, joined_date: view.joinedDate || '', updated_at: nowIso_()
  };
  Object.keys(patch).forEach(function (k) { merged[k] = patch[k]; });

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var range = staffSheet.getRange(rowIndex, 1, 1, staffHeaders.length);
    range.setNumberFormat('@');
    range.setValues([asTextRow_(staffHeaders, merged)]); // 書き込み1回
    writeAuditLogIn_(ss, actorEmail, 'UPDATE', 'staff', view.id, before, merged); // 読み取り1回＋書き込み1回
  } finally {
    lock.releaseLock();
  }
  return { ok: true, id: view.id };
}

function scoreToRank_(s) { return s >= 90 ? 'S' : s >= 80 ? 'A' : s >= 70 ? 'B' : s >= 60 ? 'C' : s >= 50 ? 'D' : 'E'; }

function computeScores_(answerRows) {
  var scores = CATEGORY_ORDER.map(function (cat) {
    var rows = answerRows.filter(function (a) { return a.category_snapshot === cat; });
    var yes = rows.filter(function (a) { return a.answer === 'YES'; }).length;
    var no = rows.filter(function (a) { return a.answer === 'NO'; }).length;
    var unchecked = rows.filter(function (a) { return a.answer === 'UNCHECKED'; }).length;
    var score = (yes + no) === 0 ? null : Math.round(yes / (yes + no) * 100);
    return { category: cat, score: score, rank: score === null ? null : scoreToRank_(score), yes_count: yes, no_count: no, unchecked_count: unchecked };
  });
  var valid = scores.map(function (s) { return s.score; }).filter(function (s) { return s !== null; });
  var overall = valid.length === 0 ? null : Math.round(valid.reduce(function (a, b) { return a + b; }, 0) / valid.length);
  return { scores: scores, overall_score: overall, overall_rank: overall === null ? null : scoreToRank_(overall) };
}

// ─────────────────────────────────────────────────────────────────────
//  性能最適化ヘルパー
//  （getBootstrapData_ / getStaffCard_ / getEvaluationDetail_ / saveEvaluation_ /
//   createStaff_ / updateStaff_ が使用。他のAPIのI/Oパターンは変更しない。
//   66問の回答・8カテゴリのスコアを1行ずつ appendRow_ していると、評価1件の保存で
//   Sheets APIへの読み書きが100回を超え、保存に非常に時間がかかっていた。同様に、画面表示系
//   ・スタッフ登録/編集APIも、呼び出しごとに book_() で開き直し・同じシートを重複読み取りする
//   実装になっていたため、1回の操作でスプレッドシートを何度も開いていた。
//   ここでは「スプレッドシートは1回だけ開く」「各シートの読み取りは1回」「書き込みは
//   setValues() で1回にまとめる」ことだけを目的とした専用ヘルパーを用意する。
//   データ構造・認証・権限判定・staff_idの不変性・audit_log仕様・スコア計算ロジックは
//   一切変更しない。）
// ─────────────────────────────────────────────────────────────────────
// 既に開いた Spreadsheet オブジェクト（ss）からシートを取得する（book_() を再度呼ばない）
function requireSheetIn_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) throw new Error('CONFIG_ERROR: シート「' + name + '」が見つかりません。setupStaffDevelopmentSheets() を実行してください。');
  return sh;
}

// 渡された Sheet オブジェクトを1回の getDataRange().getValues() で読み取る
function readSheetFrom_(sh) {
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = sheetHeaders_(values);
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (r.every(function (c) { return c === '' || c === null; })) continue;
    var o = {};
    for (var c = 0; c < headers.length; c++) { if (headers[c]) o[headers[c]] = r[c]; }
    rows.push(o);
  }
  return rows;
}

function sheetHeaders_(values) {
  return values.length ? values[0].map(function (h) { return String(h).trim(); }) : [];
}

// 既に読み取った values（1回の getDataRange().getValues() の結果）から最大IDを求める。
// I/Oは発生しない（nextSeqId_ と違い、ここではロック取得もシート読み取りも行わない）。
function nextSeqIdFromValues_(values, idField, prefix, pad) {
  var headers = sheetHeaders_(values);
  var idCol = headers.indexOf(idField);
  var max = 0;
  if (idCol !== -1) {
    var re = new RegExp('^' + prefix + '-(\\d+)$');
    for (var i = 1; i < values.length; i++) {
      var m = re.exec(String(values[i][idCol] || ''));
      if (m) { var n = parseInt(m[1], 10); if (n > max) max = n; }
    }
  }
  return prefix + '-' + String(max + 1).padStart(pad, '0');
}

// 複数行を1回の setValues() でまとめて追記する（見出しは呼び出し側が渡す＝再読み取りしない）。
function appendRowsBatch_(sh, headers, rows) {
  if (!rows.length) return;
  var startRow = sh.getLastRow() + 1;
  var matrix = rows.map(function (row) { return asTextRow_(headers, row); });
  var range = sh.getRange(startRow, 1, matrix.length, headers.length);
  range.setNumberFormat('@');
  range.setValues(matrix);
}

// audit_log への追記を、既に開いた ss を使って行う（book_() を再度呼ばない）。
// 列構成・JSON化の仕様は旧 audit_() と同一（audit_log仕様は変更していない）。
function writeAuditLogIn_(ss, actorEmail, action, entityType, entityId, beforeData, afterData) {
  var sh = requireSheetIn_(ss, 'audit_log');
  var values = sh.getDataRange().getValues(); // 読み取り1回（見出し取得とID採番を兼ねる）
  var id = nextSeqIdFromValues_(values, 'audit_id', 'AUD', 6);
  appendRowsBatch_(sh, sheetHeaders_(values), [{
    audit_id: id,
    actor_email: actorEmail,
    action: action,
    entity_type: entityType,
    entity_id: entityId,
    before_data: beforeData ? JSON.stringify(beforeData) : '',
    after_data: afterData ? JSON.stringify(afterData) : '',
    created_at: nowIso_()
  }]); // 書き込み1回
  return id;
}

// 評価の保存：evaluations + evaluation_answers + evaluation_scores + audit_log を書く。
// スコア・ランクはこの関数（サーバー側）で計算し、クライアントの計算結果は信用しない。
// I/O方針：スプレッドシートは1回だけ開き（ss）、各シートの読み取りは1回、書き込みも
// シートごとに1回の setValues() にまとめる。全バリデーション・スコア計算が終わって
// から書き込みを開始する。
function saveEvaluation_(view, actorEmail) {
  if (!view || !view.staffId) return { ok: false, message: 'staffId が必要です。' };
  if (!view.evaluatorEmail) return { ok: false, message: '評価者を選択してください。' };
  if (!view.evaluationDate) return { ok: false, message: '評価日を入力してください。' };

  var ss = book_(); // ★ このAPI専用スプレッドシートを開くのはこの1回だけ

  var staffSheet = requireSheetIn_(ss, 'staff');
  var staffExists = readSheetFrom_(staffSheet).some(function (s) { return s.staff_id === view.staffId; });
  if (!staffExists) return { ok: false, message: '対象のスタッフが見つかりません。' };

  // 評価者検証：既存「ユーザー」シート（別スプレッドシート）を1回だけ参照
  var evaluatorOk = getEvaluatorOptions_().some(function (u) { return String(u.email).toLowerCase() === String(view.evaluatorEmail).toLowerCase(); });
  if (!evaluatorOk) return { ok: false, message: '評価者は既存ユーザー一覧の中から選択してください。' };

  var questionsSheet = requireSheetIn_(ss, 'questions');
  var questions = readSheetFrom_(questionsSheet).filter(function (q) { return isTrue_(q.active); });
  if (!questions.length) return { ok: false, message: '有効な質問がありません。' };
  var answersIn = view.answers || {};
  var answerRows = questions.map(function (q) {
    var a = answersIn[q.question_id] || 'UNCHECKED';
    if (a !== 'YES' && a !== 'NO' && a !== 'UNCHECKED') a = 'UNCHECKED';
    return { question_id: q.question_id, question_text_snapshot: q.text, group_snapshot: q.group, category_snapshot: q.category, answer: a };
  });

  var computed = computeScores_(answerRows); // メモリ上で計算（I/Oなし）

  // ここまでで全バリデーション・スコア計算が完了。ここから先だけをロックで直列化し、書き込みを行う。
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var now = nowIso_();

    var evaluationsSheet = requireSheetIn_(ss, 'evaluations');
    var evaluationsValues = evaluationsSheet.getDataRange().getValues(); // 読み取り1回（見出し取得とID採番を兼ねる）
    var evaluationId = nextSeqIdFromValues_(evaluationsValues, 'evaluation_id', 'EVL', 4);
    appendRowsBatch_(evaluationsSheet, sheetHeaders_(evaluationsValues), [{
      evaluation_id: evaluationId, staff_id: view.staffId, evaluation_date: view.evaluationDate,
      evaluator_email: view.evaluatorEmail, overall_score: computed.overall_score, overall_rank: computed.overall_rank,
      created_at: now, updated_at: now
    }]); // 書き込み1回

    var answerSheet = requireSheetIn_(ss, 'evaluation_answers');
    appendRowsBatch_(answerSheet, headerRow_(answerSheet), answerRows.map(function (a) {
      return {
        evaluation_id: evaluationId, question_id: a.question_id, question_text_snapshot: a.question_text_snapshot,
        group_snapshot: a.group_snapshot, category_snapshot: a.category_snapshot, answer: a.answer
      };
    })); // 66件を1回の書き込みにまとめる

    var scoreSheet = requireSheetIn_(ss, 'evaluation_scores');
    appendRowsBatch_(scoreSheet, headerRow_(scoreSheet), computed.scores.map(function (s) {
      return {
        evaluation_id: evaluationId, category: s.category, score: s.score, rank: s.rank,
        yes_count: s.yes_count, no_count: s.no_count, unchecked_count: s.unchecked_count
      };
    })); // 8件を1回の書き込みにまとめる

    var auditSheet = requireSheetIn_(ss, 'audit_log');
    var auditValues = auditSheet.getDataRange().getValues(); // 読み取り1回（見出し取得とID採番を兼ねる）
    var auditId = nextSeqIdFromValues_(auditValues, 'audit_id', 'AUD', 6);
    appendRowsBatch_(auditSheet, sheetHeaders_(auditValues), [{
      audit_id: auditId, actor_email: actorEmail, action: 'EVALUATION_SAVE', entity_type: 'evaluation', entity_id: evaluationId,
      before_data: '', after_data: JSON.stringify({ staffId: view.staffId, evaluationDate: view.evaluationDate, evaluatorEmail: view.evaluatorEmail }),
      created_at: now
    }]); // 書き込み1回

    return { ok: true, evaluationId: evaluationId, overallScore: computed.overall_score, overallRank: computed.overall_rank };
  } finally {
    lock.releaseLock();
  }
}

// ─────────────────────────────────────────────────────────────────────
//  質問マスタ初期データ（66問）
//  出典：Claude Design/Fableで作成した業務プロトタイプ（docs/staff-development-status/prototype/sds-data.js）
//  の実データをそのまま採用。質問文・YES判定基準・評価基準詳細は実際の評価文言。
// ─────────────────────────────────────────────────────────────────────
var SEED_QUESTIONS = [
  { question_id: 'Q001', group: '勤務', category: '勤務姿勢', text: '五つの心を理解し、日常の業務で実践している', yes_criteria: '五つの心の意味を理解し、日常の業務や人との関わりの中で、その考え方に沿った行動が継続して見られる', criteria_detail: '「はい」という素直な心：素直に返事をする、自分を素直に表現する心。\n「すみません」という反省の心：自分の至らなさに気づき、謝る反省の心。\n「おかげさまで」という謙虚な心：周囲の支えや見えない力に気づく謙虚な心。\n「私がします」という奉仕の心：進んで主体的に動く、他者のために尽くす心。\n「ありがとう」という感謝の心：感謝の気持ちを言葉にして表す心。', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q002', group: '勤務', category: '勤務姿勢', text: '決められたルールを守っている', yes_criteria: '店舗・会社で定められた基本ルールを理解し、継続して守って業務を行っている', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q003', group: '勤務', category: '勤務姿勢', text: '業務上の指示を理解し、適切に行動している', yes_criteria: '指示された内容を理解して行動でき、不明点がある場合は内容を確認したうえで進めている', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q004', group: '勤務', category: '勤務姿勢', text: '勤務時間内に適切に休憩をとっている', yes_criteria: '業務状況を考慮しながら、決められた休憩を適切に取得している', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q005', group: '勤務', category: '勤務姿勢', text: '自分の担当業務を勤務時間内に完了できるよう行動している', yes_criteria: '業務量と残り時間を意識し、優先順位を考えながら担当業務を進めている', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q006', group: '勤務', category: '勤務姿勢', text: '任された仕事について、完了まで責任を持って対応している', yes_criteria: '任された業務を途中で放置せず、完了または必要な引き継ぎ・報告まで行っている', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q007', group: '勤務', category: '勤務姿勢', text: '手が空いた際に、必要な仕事を自分で見つけて行動している', yes_criteria: '指示を待つだけでなく、その時に必要な業務を自ら見つけて行動している', criteria_detail: '', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q008', group: '勤務', category: 'マナー', text: '業務に支障が出ないよう、私語や会話に配慮している', yes_criteria: 'お客様がいる場面や作業状況を考え、業務・接客に支障を与える私語をしていない', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q009', group: '勤務', category: 'マナー', text: '他のスタッフに対して、相手に配慮した言葉遣いや態度で接している', yes_criteria: '挨拶・返事・依頼・確認などを、相手を尊重した言葉遣いや態度で行っている', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q010', group: '勤務', category: 'マナー', text: '相手を不快にさせたり、尊厳を傷つけたりする言動をしていない', yes_criteria: '威圧的・侮辱的・差別的な発言、必要以上の叱責など、職場で不適切な言動をしていない', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q011', group: 'スキル', category: '接客', text: 'お客様の来店に気づき、速やかに対応している', yes_criteria: '来店に気づいたら、対応中などやむを得ない場合を除き、お客様を放置せず挨拶・受付へ移っている', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q012', group: 'スキル', category: '接客', text: 'お客様の方を見て、笑顔で聞き取りやすい声で対応している', yes_criteria: '表情・視線・声量に配慮し、お客様が話しやすく聞き取りやすい対応をしている', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q013', group: 'スキル', category: '接客', text: '接客に適した丁寧な言葉遣いができている', yes_criteria: '基本的な敬語を使用し、馴れ馴れしい・威圧的・乱暴な言葉遣いをしていない', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q014', group: 'スキル', category: '接客', text: 'お客様の話を遮らず、要望を最後まで聞いている', yes_criteria: '結論を決めつけたり途中で遮ったりせず、まずお客様の話を聞いている', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q015', group: 'スキル', category: '接客', text: 'お客様の要望を確認し、認識違いがないよう対応している', yes_criteria: 'コース・加工・仕上がり日など重要な内容について、必要に応じて復唱・確認している', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q016', group: 'スキル', category: '接客', text: 'お客様の状況に応じた心配り・気遣いのある対応をしている', yes_criteria: '荷物の多い方、高齢の方、急いでいる方など、状況を見て必要な声掛けや対応をしている', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q017', group: 'スキル', category: '接客', text: '専門的な内容を、お客様に分かりやすく説明している', yes_criteria: '専門用語だけに頼らず、クリーニングに詳しくないお客様にも理解できる言葉で説明している', criteria_detail: '', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q018', group: 'スキル', category: '接客', text: 'お客様からの質問に、内容に応じて適切に回答している', yes_criteria: '質問内容を理解し、自分が持っている知識の範囲で正確かつ分かりやすく回答している', criteria_detail: '', display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q019', group: 'スキル', category: '接客', text: '電話での問い合わせに、丁寧かつ適切に対応している', yes_criteria: '店名・挨拶・用件確認など基本的な電話応対を行い、必要事項を正確に聞き取り・案内している', criteria_detail: '', display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q020', group: 'スキル', category: '接客', text: 'トラブルやご不満があった際、まずお客様の話を聞き、必要な対応ができている', yes_criteria: '言い訳や反論を先にせず状況を確認し、必要に応じて謝意・謝罪を伝え、適切な対応につなげている', criteria_detail: '', display_order: 10, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q021', group: 'スキル', category: '接客', text: '来店から退店まで、丁寧な接客を維持している', yes_criteria: '受付開始時だけでなく、説明・会計・お見送りまで態度を大きく変えず丁寧に対応している', criteria_detail: '', display_order: 11, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q022', group: 'スキル', category: '受付', text: '預かる品物の種類を正しく見極めて受付している', yes_criteria: '品物の種類・形状などを確認し、適切な商品区分で受付・登録している', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q023', group: 'スキル', category: '受付', text: '受付時に品物の点数を正しく確認している', yes_criteria: '預かる品物を確認し、実際の点数と受付内容に相違がない', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q024', group: 'スキル', category: '受付', text: 'ポケットの中身を確認している', yes_criteria: 'ポケットのある品物を確認し、残置物があった場合はお客様への返却・確認を行っている', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q025', group: 'スキル', category: '受付', text: 'シミ・汚れの位置と状態を確認している', yes_criteria: '目立つシミや汚れを受付時に確認し、必要な案内・記録につなげている', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q026', group: 'スキル', category: '受付', text: 'キズ・破れ・ほつれなど、品物の状態を確認している', yes_criteria: '受付時に既存の損傷を確認し、必要に応じてお客様への確認・記録を行っている', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q027', group: 'スキル', category: '受付', text: 'ボタン・ファスナー・装飾品などの付属品を確認している', yes_criteria: '欠損・破損・特殊な装飾などを確認し、必要な案内・記録を行っている', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q028', group: 'スキル', category: '受付', text: 'ブランド・素材・特殊品など、注意が必要な品物を見分けている', yes_criteria: '高級ブランド、デリケート素材、皮革・装飾品など、通常品と異なる注意が必要な品物を見分けている', criteria_detail: '', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q029', group: 'スキル', category: '受付', text: '仕上がり日・料金を正しく登録し、お客様へ案内している', yes_criteria: '受付内容に応じた料金・仕上がり日を正しく登録し、お客様へ伝えている', criteria_detail: '', display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q030', group: 'スキル', category: '知識', text: 'ドライコース4種の違いを説明できる', yes_criteria: '各コースの特徴・違い・適した品物や要望について説明できる', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q031', group: 'スキル', category: '知識', text: 'ワイシャツコース3種の違いを説明できる', yes_criteria: '各コースの特徴・違いを理解し、お客様の要望に合わせて説明できる', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q032', group: 'スキル', category: '知識', text: 'ドライクリーニングと水洗いの違いを説明できる', yes_criteria: '洗浄方法や得意な汚れなど、基本的な違いを分かりやすく説明できる', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q033', group: 'スキル', category: '知識', text: '衣類の主な素材の特徴と注意点を説明できる', yes_criteria: 'ウール・綿・麻・シルク・カシミヤなど、主な素材の特徴と注意点を説明できる', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q034', group: 'スキル', category: '知識', text: 'シミ抜きメニューの内容を説明できる', yes_criteria: '店舗で受付するシミ抜きの種類・料金・基本的な違いを説明できる', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q035', group: 'スキル', category: '知識', text: 'さらさらドライ・汗抜き加工の特徴と違いを説明できる', yes_criteria: 'それぞれの目的・効果・違いと、どのような場合に適しているかを説明できる', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q036', group: 'スキル', category: '知識', text: '撥水加工の目的と効果を説明できる', yes_criteria: '加工の目的・効果・適した品物など、基本的な内容を説明できる', criteria_detail: '', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q037', group: 'スキル', category: '知識', text: '防虫加工の目的と効果を説明できる', yes_criteria: '防虫加工の目的と、どのような衣類・保管時に適しているかを説明できる', criteria_detail: '', display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q038', group: 'スキル', category: '知識', text: 'シロセット加工の効果と加工後のお手入れ方法を説明できる', yes_criteria: '加工の目的・効果・加工後の基本的な取り扱いを説明できる', criteria_detail: '', display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q039', group: 'スキル', category: '知識', text: 'デリケート素材や特殊な衣類の主な注意点を説明できる', yes_criteria: '高級衣料、シルク・カシミヤ、皮革・装飾品など、通常品と異なる主な注意点を説明できる', criteria_detail: '', display_order: 10, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q040', group: 'スキル', category: '知識', text: 'クリーニング後の取り扱いについて説明できる', yes_criteria: '包装の外し方・保管方法など、仕上がり品の基本的な取り扱いを案内できる', criteria_detail: '', display_order: 11, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q041', group: 'スキル', category: '知識', text: '店舗で取り扱っている主要サービスの内容を説明できる', yes_criteria: 'リフォームや特殊クリーニングなど、主要サービスの基本内容や受付可否を案内できる', criteria_detail: '', display_order: 12, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q042', group: 'スキル', category: '提案力', text: 'お客様の困りごとや要望を確認してから提案している', yes_criteria: '汚れ・着用状況・希望などを確認してから、必要なサービスを提案している', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q043', group: 'スキル', category: '提案力', text: '品物の状態に応じて、適切なコース・加工・サービスを提案している', yes_criteria: '素材・汚れ・着用状況などを確認し、その品物に適した選択肢を提案している', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q044', group: 'スキル', category: '提案力', text: 'シミの状態に応じて、必要なシミ抜きを案内している', yes_criteria: 'シミを確認し、シミ抜きが適している場合に案内している', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q045', group: 'スキル', category: '提案力', text: 'キャンペーンや季節商品を、適切なお客様へ案内している', yes_criteria: '対象となる品物・季節・お客様の状況を見て適切に案内している', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q046', group: 'スキル', category: '提案力', text: '衣類を長く使用するために必要なメンテナンスを提案している', yes_criteria: '衣類の状態に応じ、加工・リフォームなど長持ちにつながる提案をしている', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q047', group: 'スキル', category: '提案力', text: '料金やサービス内容を説明し、お客様が選択できるよう提案している', yes_criteria: '料金・内容・主な効果を説明したうえで、一方的に決めずお客様の意思を確認している', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q048', group: 'スキル', category: '提案力', text: 'お客様に必要性の低いサービスを無理に勧めていない', yes_criteria: '売上だけを目的に不要なサービスを勧めず、お客様や品物に合った提案をしている', criteria_detail: '', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q049', group: 'スキル', category: 'お渡し', text: '入荷予定の品物が揃っているか確認している', yes_criteria: '仕上がり予定品について未入荷・不足がないか確認し、問題があれば必要な対応につなげている', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q050', group: 'スキル', category: 'お渡し', text: 'アッセンブリ時に、プレスや仕上がり状態を確認している', yes_criteria: 'シワ・型崩れ・プレス不良などがないか確認し、問題のある品物をそのままお渡しに回していない', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q051', group: 'スキル', category: 'お渡し', text: 'アッセンブリ時に、包装状態を確認している', yes_criteria: '包装の破れ・乱れ・品物の挟み込みなど、お渡しに適さない状態がないか確認している', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q052', group: 'スキル', category: 'お渡し', text: 'お渡し前に、品物と伝票を照合している', yes_criteria: 'お客様の品物・伝票・受付内容を照合し、取り違えがないことを確認している', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q053', group: 'スキル', category: 'お渡し', text: 'シミ・汚れの処理結果を確認している', yes_criteria: '受付時に確認したシミ・汚れについて処理結果を確認している', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q054', group: 'スキル', category: 'お渡し', text: '仕上がりに問題を発見した場合、そのままお渡しせず適切に対応している', yes_criteria: '再処理・確認等が必要な品物をそのまま渡さず、店舗ルールに沿って対応している', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q055', group: 'スキル', category: 'お渡し', text: '仕上がり状態を確認してからお渡ししている', yes_criteria: 'お客様へ渡す際に品物の状態を目視し、問題がないことを最終確認してからお渡ししている', criteria_detail: '', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q056', group: 'スキル', category: 'お渡し', text: 'お渡しする品物の点数をお客様と確認している', yes_criteria: 'お渡し時に点数を確認し、渡し忘れや取り違えを防いでいる', criteria_detail: '', display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q057', group: 'スキル', category: 'お渡し', text: '仕上がり結果や必要な注意事項をお客様へ説明している', yes_criteria: 'シミの処理結果・再処理・加工・取り扱いなど、伝える必要がある内容を正しく説明している', criteria_detail: '', display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q058', group: 'スキル', category: '店舗運営', text: 'レジ・受付システムの基本操作を一人で行える', yes_criteria: '通常の受付・会計・お渡しなど、日常的に必要な基本操作を一人で行える', criteria_detail: '', display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q059', group: 'スキル', category: '店舗運営', text: '入荷品・仕上がり品を決められた方法で整理している', yes_criteria: '所定の場所・ルールに従って整理し、取り違えや紛失につながる状態にしていない', criteria_detail: '', display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q060', group: 'スキル', category: '店舗運営', text: '店内・受付カウンターを整理された状態に保っている', yes_criteria: '接客スペースや作業場所を確認し、必要な清掃・整理整頓を行っている', criteria_detail: '', display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q061', group: 'スキル', category: '店舗運営', text: '混雑時に業務の優先順位を判断して対応している', yes_criteria: 'お客様対応・電話・受付・店舗作業などの状況から、優先すべき業務を判断している', criteria_detail: '', display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q062', group: 'スキル', category: '店舗運営', text: '自分で判断できないことや確認が必要なことを、適切な相手に確認してから対応している', yes_criteria: '推測や無理な自己判断で進めず、内容に応じて同僚・責任者・工場などへ確認して対応している', criteria_detail: '', display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q063', group: 'スキル', category: '店舗運営', text: '次の勤務者に必要な情報を正確に引き継ぎ・申し送りしている', yes_criteria: '未完了業務・お客様対応・注意品など、次の勤務者に必要な情報を正確に伝えている', criteria_detail: '', display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q064', group: 'スキル', category: '店舗運営', text: '一人勤務中でも店舗のルール・品質基準を維持している', yes_criteria: '他スタッフや責任者がその場にいなくても、受付・接客・判断・品質管理・店舗ルールを維持し、一人で店舗業務を行える状態にある', criteria_detail: '一人で店舗に立てることを育成目標とするため、一人勤務を任せられる水準に達していない場合はNOで評価する。', display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q065', group: 'スキル', category: '店舗運営', text: 'ワイシャツ・ドライ品のボタン付けができる', yes_criteria: '必要なボタンを確認し、店舗で定められた方法で適切に取り付けることができる', criteria_detail: '', display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: 'Q066', group: 'スキル', category: '店舗運営', text: 'サイドワーク業務を適切に行っている', yes_criteria: '担当するサイドワークの内容と実施タイミングを理解し、清掃・棚詰め・資材の在庫確認や補充・お引き取りコールなど必要な業務を適切に行っている', criteria_detail: '店舗や勤務時間帯により担当内容が異なる場合は、本人が担当するサイドワークを基準に評価する。', display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true }
];
