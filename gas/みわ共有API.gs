/**
 * みわダッシュボード ─ 共有データ API（読み書き両対応 Web App）
 * =====================================================================
 * 1つの Google スプレッドシートを「クラウドのデータ置き場」として、
 * 全ページ・全端末から読み書きするための汎用 API です。
 *
 *  ・1ページ = 1タブ（シート）。例: フィードバック / 売上 / シフト …
 *  ・先頭行 = 見出し（列名）。各行はその見出しをキーにした JSON になる。
 *  ・「id」列を主キーとして 追加 / 更新 / 削除 する。
 *
 * ───────────────────────────────────────────────────────────────────
 * ■ 導入手順（1回だけ）
 *   1. 置き場にしたい Google スプレッドシートを新規作成（中身は空でOK）。
 *   2. 拡張機能 → Apps Script を開き、このコードを全文貼り付け。
 *   3. 上の SPREADSHEET_ID に、そのスプレッドシートのURLの
 *        https://docs.google.com/spreadsheets/d/【ここ】/edit
 *      の【ここ】を貼る。（同じスプレッドシートに紐付けたScriptなら空欄でも可）
 *   4. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *        実行するユーザー：自分
 *        アクセスできるユーザー：全員
 *      → デプロイ。表示された「ウェブアプリ URL（/exec で終わる）」を控える。
 *   5. その URL を polished-cloud.jsx の CLOUD_API_URL に貼る。以上。
 *
 *   ※ コードを直したら毎回「デプロイを管理 → 編集（鉛筆）→ 新バージョン → デプロイ」。
 *
 * ───────────────────────────────────────────────────────────────────
 * ■ 認証（Phase 0.5〜）
 *   verifyLogin で Google idToken を検証し、30日有効のセッショントークンを発行。
 *   以後の全リクエストに "session": "<トークン>" を付ける。詳細は「認証・アクセス制御」。
 *
 * ■ 読み取り（POST）
 *   { "sheet":"フィードバック", "action":"get", "session":"..." } → [ {id, ...}, ... ]
 *   （GET ?sheet= は AUTH_MODE=monitor の間だけ互換のため残す。enforce で廃止）
 *
 * ■ 書き込み（POST, body は JSON 文字列 / Content-Type: text/plain）
 *   { "sheet":"フィードバック", "action":"add",        "row": {...} }
 *   { "sheet":"フィードバック", "action":"update", "id":"...", "row": {...} }
 *   { "sheet":"フィードバック", "action":"delete", "id":"..." }
 *   { "sheet":"フィードバック", "action":"replaceAll", "rows": [ {...}, ... ] }
 *   返り値: { ok:true, ... }  失敗時: { error:true, message:"..." }
 * =====================================================================
 */

var SPREADSHEET_ID = '';   // ←（任意）対象スプレッドシートID。空ならScript紐付け先を使う。

// ═══════════════════════════════════════════════════════════════════
//  認証・アクセス制御（Phase 0.5）
//  ───────────────────────────────────────────────────────────────────
//  スクリプトプロパティ（プロジェクトの設定 → スクリプト プロパティ）:
//    AUTH_MODE            monitor（初期値）/ enforce
//                         monitor = 無認証でも従来どおり処理し「_認証ログ」に記録
//                         enforce = 無認証の読み書きを拒否
//    GOOGLE_CLIENT_ID     auth-config.js の CLIENT_ID と同じ値（idToken の aud 照合）
//    ADMIN_EMAILS         ロックアウト防止用の管理者メール（カンマ区切り）
//    REPLACEALL_ADMIN_ONLY  true にすると enforce 時の replaceAll を管理者のみに限定（初期値 false）
//  コードにメールアドレスや鍵を書かないこと。
// ═══════════════════════════════════════════════════════════════════
var SESSION_SHEET  = '_セッション';
var AUTHLOG_SHEET  = '_認証ログ';
var SESSION_DAYS   = 30;

// ログイン済みユーザーが汎用 get/add/update/delete/replaceAll で扱えるシート
var ALLOWED_SHEETS = [
  '共有事項', 'クレーム', 'フィードバック', 'フィードバックコメント',
  '車両', '給油', '整備', '請求書',
  'カルテ', 'カルテ商品', 'カルテ了解事項',
  'シフトデータ', 'シフト変更メモ', 'シフト編集履歴',
  '工場報告', 'ありがとうコメント', 'ありがとうリアクション',
  '売上_マミー安行', '売上取込履歴', '料金設定', '料金設定_青', 'FAQ資料',
  '工場コミュニティ投稿', '工場コミュニティ承認', '工場コミュニティコメント',
];
// どのモードでも汎用APIからは絶対に触らせないシート（専用 action のみ）
var PROTECTED_SHEETS = ['ユーザー', SESSION_SHEET, AUTHLOG_SHEET, '_削除ログ', 'FAQログ', 'FAQ設定'];
// ログイン不要ページ（formsite）が匿名で読み書きできるシート
var ANON_SHEETS = ['ありがとうコメント', 'ありがとうリアクション',
                   '工場コミュニティ投稿', '工場コミュニティ承認', '工場コミュニティコメント'];
var ANON_ROW_MAX_CHARS   = 4000;              // 匿名投稿1件の上限（JSON文字数）
var ANON_WRITES_PER_MIN  = 30;                // 匿名書き込みの全体上限（1分あたり）
var UPLOAD_MAX_BYTES     = 10 * 1024 * 1024;  // 添付の上限
var ANON_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
var UPLOAD_MIME_OK = /^(image\/(jpeg|png|gif|webp|heic|heif)|application\/pdf)$/i;
var DELKEY_COL = '_delKey';                   // 匿名投稿の削除キー（ハッシュ）列。読み出し時は除去

function prop_(k, dflt) {
  var v = PropertiesService.getScriptProperties().getProperty(k);
  return (v === null || v === undefined || v === '') ? dflt : v;
}
function authMode_() { return String(prop_('AUTH_MODE', 'monitor')).toLowerCase() === 'enforce' ? 'enforce' : 'monitor'; }
function adminEmails_() {
  return String(prop_('ADMIN_EMAILS', '')).split(',')
    .map(function (s) { return s.trim().toLowerCase(); }).filter(String);
}

function sha256_(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return d.map(function (b) { var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
}
function newToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

function deny_(code, message) { return { error: true, ok: false, code: code, message: message }; }

// 「_認証ログ」へ1行（monitor 期間の確認用。失敗しても本処理は止めない）
function authLog_(action, sheet, status, email) {
  try {
    var ss = book_();
    var sh = ss.getSheetByName(AUTHLOG_SHEET);
    if (!sh) { sh = ss.insertSheet(AUTHLOG_SHEET); sh.appendRow(['ts', 'mode', 'action', 'sheet', 'status', 'email']); }
    if (sh.getLastRow() > 20000) sh.deleteRows(2, 5000);   // 肥大化防止（古い順に削除）
    sh.appendRow([new Date().toISOString(), authMode_(), String(action || ''), String(sheet || ''), status, String(email || '')]);
  } catch (e) {}
}

// ─── セッション ─────────────────────────────────────────────────────
function sessionSheet_() {
  var ss = book_();
  var sh = ss.getSheetByName(SESSION_SHEET);
  if (!sh) { sh = ss.insertSheet(SESSION_SHEET); sh.appendRow(['hash', 'email', 'expiresAt', 'createdAt']); }
  return sh;
}

function createSession_(email) {
  var token = newToken_();
  var sh = sessionSheet_();
  var now = Date.now();
  // 期限切れ行の掃除
  var values = sh.getDataRange().getValues();
  for (var r = values.length - 1; r >= 1; r--) {
    if (Number(values[r][2]) < now) sh.deleteRow(r + 1);
  }
  var exp = now + SESSION_DAYS * 24 * 3600 * 1000;
  sh.appendRow([sha256_(token), String(email).toLowerCase(), exp, new Date(now).toISOString()]);
  return { token: token, expiresAt: exp };
}

// セッショントークン → { email, role, name } / null
// ユーザーの無効化・権限変更は最大5分で反映（キャッシュ）。ログアウトは即時。
function resolveSession_(token) {
  if (!token || typeof token !== 'string' || token.length < 40) return null;
  var hash = sha256_(token);
  var cache = CacheService.getScriptCache();
  var hit = cache.get('s:' + hash);
  if (hit === 'x') return null;
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  var values = sessionSheet_().getDataRange().getValues();
  var found = null;
  for (var i = 1; i < values.length; i++) {
    if (values[i][0] === hash) { found = values[i]; break; }
  }
  var who = null;
  if (found && Number(found[2]) > Date.now()) {
    var u = findUser_(found[1]);
    if (u && isActive_(u)) who = { email: String(found[1]), role: u.role === 'admin' ? 'admin' : 'staff', name: u.name || '' };
  }
  cache.put('s:' + hash, who ? JSON.stringify(who) : 'x', 300);
  return who;
}

function revokeSession_(token) {
  if (!token) return { ok: true };
  var hash = sha256_(token);
  var sh = sessionSheet_();
  var values = sh.getDataRange().getValues();
  for (var r = values.length - 1; r >= 1; r--) {
    if (values[r][0] === hash) sh.deleteRow(r + 1);
  }
  CacheService.getScriptCache().remove('s:' + hash);
  return { ok: true };
}

// 指定ユーザーの全セッションを削除（無効化・削除・権限変更時）
function revokeUserSessions_(email) {
  var lc = String(email || '').toLowerCase();
  var sh = sessionSheet_();
  var values = sh.getDataRange().getValues();
  var cache = CacheService.getScriptCache();
  for (var r = values.length - 1; r >= 1; r--) {
    if (String(values[r][1]).toLowerCase() === lc) { cache.remove('s:' + values[r][0]); sh.deleteRow(r + 1); }
  }
}

// ─── 匿名書き込みの簡易レート制限 ──────────────────────────────────
function anonRateOk_() {
  var cache = CacheService.getScriptCache();
  var key = 'anon:' + Math.floor(Date.now() / 60000);
  var n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 120);
  return n <= ANON_WRITES_PER_MIN;
}

function stripPrivateCols_(rows) {
  return rows.map(function (r) { if (r && r.hasOwnProperty(DELKEY_COL)) delete r[DELKEY_COL]; return r; });
}

function checkSheetName_(name) {
  if (!name) return deny_('bad_request', 'sheet が必要です');
  if (PROTECTED_SHEETS.indexOf(name) >= 0 || String(name).charAt(0) === '_') {
    return deny_('sheet_not_allowed', 'このシートは操作できません: ' + name);
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────
//  GET：enforce では廃止。monitor の間だけ従来の ?sheet= 読み取りを残す
// ─────────────────────────────────────────────────────────────────────
function doGet(e) {
  var p = (e && e.parameter) || {};
  var out;
  try {
    var sheetName = p.sheet || p.tab || '';
    if (authMode_() === 'enforce') {
      authLog_('GET:' + (p.action || 'get'), sheetName, 'rejected', '');
      return reply_(deny_('auth_required', 'この読み取り方法は廃止されました。ページを再読み込みしてサインインしてください。'), null);
    }
    // monitor：従来動作（ただし保護シートは不可、フォーム取込は POST のみ）
    if (p.action) { out = deny_('bad_request', 'GET での action は廃止されました'); }
    else {
      var bad = checkSheetName_(sheetName);
      if (bad) out = bad;
      else { out = stripPrivateCols_(readSheet_(sheetName)); authLog_('GET', sheetName, 'none', ''); }
    }
  } catch (err) {
    out = { error: true, message: String(err && err.message || err) };
  }
  return reply_(out, authMode_() === 'monitor' ? p.callback : null);
}

function doPost(e) {
  var out;
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents);
    }
    var action = body.action;
    var mode = authMode_();

    // ─ 認証不要の action ─
    if (action === 'verifyLogin') { return reply_(verifyLogin_(body.idToken), null); }
    if (action === 'logout')      { return reply_(revokeSession_(body.session), null); }
    // FAQ機能（logFaq / getFaqLog / fetchUrl / crawlSite）は FAQ知識ベース管理API.gs で処理（本番エディタと同じ）
    if (action === 'anonGet' || action === 'anonAdd' || action === 'anonDelete' || action === 'anonUpload') {
      return reply_(anonAction_(action, body), null);
    }

    // ─ ユーザー管理（管理者のみ。セッション または 従来の idToken）─
    if (action === 'listUsers' || action === 'addUser' || action === 'updateUser' || action === 'removeUser') {
      var adm = requireAdmin_(body.session, body.idToken);
      if (!adm.ok) return reply_(adm, null);
      if (action === 'listUsers')  return reply_(listUsers_(), null);
      if (action === 'addUser')    return reply_(addUser_(body.user), null);
      if (action === 'updateUser') return reply_(updateUser_(body.email, body.patch || {}), null);
      return reply_(removeUser_(body.email), null);
    }

    // ─ ここから先はログイン必須（monitor では無認証も記録して通す）─
    var who = resolveSession_(body.session);
    var sheetName = body.sheet || body.tab || '';
    if (!who) {
      authLog_(action, sheetName, body.session ? 'invalid' : 'none', '');
      if (mode === 'enforce') return reply_(deny_('auth_required', 'サインインの有効期限が切れました。もう一度サインインしてください。'), null);
    }
    var isAdmin = !!(who && who.role === 'admin');

    // ─ シフト（Excel取込は管理者のみ。閲覧は汎用 get）─
    if (action === 'whoami') {
      if (!who) return reply_(deny_('auth_required', 'サインインが必要です。'), null);
      return reply_(whoami_(who.email), null);
    }
    if (action === 'shiftPutMonth' || action === 'shiftDeleteMonth') {
      if (!isAdmin) return reply_(deny_('forbidden', 'シフトの取り込み・削除は管理者のみ操作できます。'), null);
      var lockS = LockService.getScriptLock();
      lockS.waitLock(20000);
      try {
        return reply_(action === 'shiftPutMonth' ? shiftPutMonth_(body.month, body.stores, who.email)
                                                 : shiftDeleteMonth_(body.month), null);
      } finally { lockS.releaseLock(); }
    }

    if (action === 'importClaimForm')    { return reply_(importClaimForm(), null); }
    if (action === 'importVehicleForm')  { return reply_(importVehicleForm(), null); }
    if (action === 'importFeedbackForm') { return reply_(importFeedbackForm(), null); }

    if (action === 'uploadFile') {
      return reply_(uploadFile_(body.name, body.type, body.data, UPLOAD_MAX_BYTES, false, body.folder === 'invoice' ? 'invoice' : ''), null);
    }

    var bad = checkSheetName_(sheetName);
    if (bad) { authLog_(action, sheetName, 'blocked', who && who.email); return reply_(bad, null); }
    if (ALLOWED_SHEETS.indexOf(sheetName) < 0) {
      authLog_(action, sheetName, 'not_in_list', who && who.email);
      if (mode === 'enforce') return reply_(deny_('sheet_not_allowed', '許可されていないシートです: ' + sheetName), null);
    }

    if (action === 'get') { return reply_(stripPrivateCols_(readSheet_(sheetName)), null); }

    // シフトデータの書き換え（セル編集・一括置換）は管理者のみ
    if (sheetName === SHIFT_DATA_SHEET && mode === 'enforce' && !isAdmin) {
      authLog_(action, sheetName, 'forbidden', who && who.email);
      return reply_(deny_('forbidden', 'シフトの編集は管理者のみ操作できます。'), null);
    }

    if (action === 'replaceAll' && mode === 'enforce' && !isAdmin &&
        String(prop_('REPLACEALL_ADMIN_ONLY', 'false')).toLowerCase() === 'true') {
      return reply_(deny_('forbidden', '一括置換は管理者のみ操作できます。'), null);
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (action === 'add')             out = addRow_(sheetName, body.row || {});
      else if (action === 'update')     out = updateRow_(sheetName, body.id, body.row || {});
      else if (action === 'delete')     out = deleteRow_(sheetName, body.id);
      else if (action === 'replaceAll') out = replaceAll_(sheetName, body.rows || []);
      else throw new Error('未知の action: ' + action);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    out = { error: true, message: String(err && err.message || err) };
  }
  return reply_(out, null);
}

// ─── ログイン不要ページ（formsite）用 ──────────────────────────────
//  anonGet    : { sheet }                 → 行の配列（削除キー列は除去）
//  anonAdd    : { sheet, row }            → { ok, id, delKey }（delKey は端末に保存）
//  anonDelete : { sheet, id, delKey }     → 投稿時の delKey と一致した場合のみ削除
//  anonUpload : { name, type, data }      → 画像/PDF のみ・サイズ上限あり
function anonAction_(action, body) {
  if (action === 'anonUpload') {
    if (!anonRateOk_()) return deny_('rate_limited', '混み合っています。少し待ってから再度お試しください。');
    return uploadFile_(body.name, body.type, body.data, ANON_UPLOAD_MAX_BYTES, true);
  }
  var sheet = String(body.sheet || '');
  if (ANON_SHEETS.indexOf(sheet) < 0) return deny_('sheet_not_allowed', 'このシートは操作できません');
  if (action === 'anonGet') return stripPrivateCols_(readSheet_(sheet));
  if (!anonRateOk_()) return deny_('rate_limited', '混み合っています。少し待ってから再度お試しください。');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (action === 'anonAdd') {
      var src = body.row || {};
      var row = {};
      Object.keys(src).forEach(function (k) {
        if (!k || k.charAt(0) === '_' || k === DELKEY_COL) return;
        var v = src[k];
        row[k] = (v !== null && typeof v === 'object') ? v : (v == null ? '' : String(v));
      });
      if (JSON.stringify(row).length > ANON_ROW_MAX_CHARS) return deny_('too_large', '内容が長すぎます');
      if (row.id && findRow_(getOrCreateSheet_(sheet), row.id)) delete row.id;   // 既存行の上書きを防ぐ
      var delKey = newToken_();
      row[DELKEY_COL] = sha256_(delKey);
      var res = addRow_(sheet, row);
      return { ok: true, id: res.id, ts: res.ts, delKey: delKey };
    }
    if (action === 'anonDelete') {
      var sh = getOrCreateSheet_(sheet);
      var info = findRow_(sh, body.id);
      if (!info) return { ok: true, deleted: 0 };
      var col = info.headers.indexOf(DELKEY_COL);
      var stored = col >= 0 ? String(info.values[col] || '') : '';
      if (!stored || !body.delKey || sha256_(body.delKey) !== stored) {
        return deny_('forbidden', '自分の投稿のみ削除できます');
      }
      sh.deleteRow(info.rowIndex);
      return { ok: true, deleted: 1 };
    }
  } finally {
    lock.releaseLock();
  }
  return deny_('bad_request', '未知の action');
}

// ─── 添付ファイルを Drive に保存（共有ボード用）─────────────────────
//   body: { action:'uploadFile', name, type, data(base64), folder? }
//   返り値: { ok:true, fileId, url }
//   folder:'invoice' のときは請求書用の限定フォルダ（スクリプトプロパティ INVOICE_FOLDER_ID）に
//   「制限付き」で保存する（フォルダを共有されたユーザーだけが閲覧可。リンク共有はしない）。
var DRIVE_FOLDER_NAME = 'みわ共有ボード添付';

// 請求書用の限定フォルダ（未設定なら null）
function invoiceFolder_() {
  var id = prop_('INVOICE_FOLDER_ID', '');
  if (!id) return null;
  try { return DriveApp.getFolderById(id); } catch (e) { return null; }
}

// ユーザーの追加・有効化・無効化・削除に合わせて、請求書フォルダの閲覧権限を付け外しする。
// 失敗してもユーザー管理そのものは止めない（結果は返り値の invoiceAccess に入れる）。
function syncInvoiceViewer_(email, allow) {
  var folder = invoiceFolder_();
  if (!folder || !email) return 'skipped';
  var lc = String(email).trim().toLowerCase();
  try {
    if (folder.getOwner() && String(folder.getOwner().getEmail()).toLowerCase() === lc) return 'owner';
  } catch (e) {}
  try {
    if (allow) folder.addViewer(lc); else folder.removeViewer(lc);
    return allow ? 'added' : 'removed';
  } catch (e) {
    return 'error: ' + String(e && e.message || e).slice(0, 100);
  }
}

// ★★★ クラウド保存（写真・テキスト）が失敗する時はこれを実行 ★★★
//   Apps Script エディタ上部の関数選択で「authorizeAll」を選び ▶実行。
//   「権限を確認」→ Google アカウントで【スプレッドシートとドライブの両方】を許可。
//   ※必ず両方許可すること（片方だけだと反対側が保存できません）。
//   実行後に必ず「デプロイを管理 → 編集 → 新バージョン → デプロイ」で再デプロイ。
function authorizeAll() {
  // ① スプレッドシート権限を要求（テキストデータ保存に必要）
  var ss = book_();
  var shName = ss.getSheets()[0] ? ss.getSheets()[0].getName() : '(なし)';
  // ② ドライブ権限を要求（写真保存に必要）
  var folder = getOrCreateFolder_(DRIVE_FOLDER_NAME);
  var test = folder.createFile(Utilities.newBlob('ok', 'text/plain', '_auth_check.txt'));
  test.setTrashed(true);
  var msg = 'OK: スプレッドシート「' + ss.getName() + '」（先頭シート: ' + shName +
            '）とドライブ「' + DRIVE_FOLDER_NAME + '」の両方が使用可能になりました。再デプロイしてください。';
  Logger.log(msg);
  return msg;
}
// 旧名（ドライブのみ）— 互換のため残置。通常は authorizeAll を使う。
function authorizeDrive() { return authorizeAll(); }

function getOrCreateFolder_(name) {
  var it = DriveApp.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(name);
}
//   imagesOnly=true（ログイン不要ページ）は画像・PDFのみ受け付ける。
//   ログイン済みは共有ボードで Excel 等も添付するため、種類は制限せずサイズのみ制限。
function uploadFile_(name, type, dataBase64, maxBytes, imagesOnly, folderKind) {
  if (!dataBase64) throw new Error('data が必要です');
  if (imagesOnly && !UPLOAD_MIME_OK.test(String(type || ''))) return deny_('bad_type', '画像またはPDFのみアップロードできます');
  type = type || 'application/octet-stream';
  if (String(dataBase64).length * 0.75 > (maxBytes || UPLOAD_MAX_BYTES)) return deny_('too_large', 'ファイルが大きすぎます');
  var bytes = Utilities.base64Decode(dataBase64);
  var safeName = String(name || ('file_' + Date.now())).replace(/[\\\/:*?"<>|]/g, '_').slice(0, 120);
  var blob = Utilities.newBlob(bytes, type, safeName);
  if (folderKind === 'invoice') {
    // 請求書：限定フォルダに保存し、リンク共有はしない（フォルダの共有設定を引き継ぐ）
    var inv = invoiceFolder_();
    if (!inv) return deny_('invoice_folder_unset', '請求書の保存先フォルダが設定されていません。管理者に連絡してください。');
    var invFile = inv.createFile(blob);
    try { invFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (e) {}
    return { ok: true, fileId: invFile.getId(), url: 'https://drive.google.com/file/d/' + invFile.getId() + '/view' };
  }
  var folder = getOrCreateFolder_(DRIVE_FOLDER_NAME);
  var file = folder.createFile(blob);
  // リンクを知っている全員が閲覧可（サムネイル表示に必要）
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  return { ok: true, fileId: file.getId(), url: 'https://drive.google.com/file/d/' + file.getId() + '/view' };
}

// ═══════════════════════════════════════════════════════════════════
//  クレーム・事故品 — Googleフォーム回答の取込
//  回答スプレッドシート（フォーム連携）の各行を「クレーム」シートへ
//  1回だけ取り込む（フォームのタイムスタンプで重複防止）。
//  取り込んだ後は、通常のクレームとしてダッシュボードで状況・コメント・
//  写真を管理できる。
//
//  ■ 使い方
//   ・手動  : ダッシュボードの「フォームから取込」ボタン
//             もしくは エディタで importClaimForm を ▶実行
//   ・自動  : setupClaimFormTrigger を【1度だけ】▶実行
//             → 以後5分ごとに自動取込
//  ※ 別スプレッドシート（フォーム回答）を読むため、初回実行時に
//    「権限を確認」が出たら許可してください。
// ═══════════════════════════════════════════════════════════════════
var CLAIM_FORM_SS_ID    = '1669Edp_ZwJgVbZOkO-wxa9pq2x1oZG40kIZkb8Oaxbw'; // 回答スプレッドシートID
var CLAIM_FORM_SHEET    = '';            // 空 = 先頭シート（「フォームの回答 1」）
var CLAIM_SHEET_NAME    = 'クレーム';
var CLAIM_STATUS_VALID  = ['受付', '対応中', '解決', '弁償'];

function claimFormSheet_() {
  var ss = CLAIM_FORM_SS_ID ? SpreadsheetApp.openById(CLAIM_FORM_SS_ID) : book_();
  if (CLAIM_FORM_SHEET) { var s = ss.getSheetByName(CLAIM_FORM_SHEET); if (s) return s; }
  return ss.getSheets()[0];
}

// 見出し文（長い質問文）から、対応するクレーム項目キーを推定
function claimFieldOf_(header) {
  var h = String(header || '');
  if (/タイムスタンプ|timestamp/i.test(h)) return '_ts';
  if (/発生時刻|時刻/.test(h))             return '_occurredTime';
  if (/発生日/.test(h))                    return 'occurredOn';
  if (/受付日/.test(h))                    return 'receivedOn';
  if (/店舗|拠点|どちらの店/.test(h))       return 'store';
  if (/種別/.test(h))                      return 'type';
  if (/連絡先/.test(h))                    return 'makerContact'; // メーカーより先に判定
  if (/メーカー/.test(h))                  return 'maker';
  if (/顧客|お客様|氏名/.test(h))           return 'customer';
  if (/会員/.test(h))                      return 'memberNo';
  if (/品目|品名|品/.test(h))              return 'item';
  if (/内容|状況|詳細/.test(h))            return 'detail';
  if (/対応状況|ステータス|状態/.test(h))   return 'status';
  if (/弁償|返金|金額/.test(h))            return 'amount';
  if (/担当/.test(h))                      return 'staff';
  if (/写真|添付|画像|ファイル/.test(h))    return '_photos';
  return null;
}

// Googleフォームの写真URL（複数可）→ [{name,type,size,isImg,fileId}]。共有も付与。
function claimExtractPhotos_(cellValue) {
  var s = String(cellValue || '').trim();
  if (!s) return [];
  var ids = [];
  s.split(/[\s,、]+/).forEach(function (p) {
    var m = p.match(/[?&]id=([-\w]{20,})/) || p.match(/\/d\/([-\w]{20,})/) || p.match(/^([-\w]{25,})$/);
    if (m && ids.indexOf(m[1]) < 0) ids.push(m[1]);
  });
  return ids.map(function (id) {
    try {
      var f = DriveApp.getFileById(id);
      try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
      var mt = '';
      try { mt = f.getMimeType(); } catch (e) {}
      return { name: f.getName(), type: mt || 'image/jpeg', size: 0, isImg: /^image\//.test(mt || 'image/'), fileId: id };
    } catch (e) {
      return { name: '写真', type: 'image/jpeg', size: 0, isImg: true, fileId: id };
    }
  });
}

function claimToIso_(v) {
  if (v instanceof Date) return v.toISOString();
  if (!v) return '';
  var d = new Date(v);
  return isNaN(d.getTime()) ? String(v) : d.toISOString();
}
function claimDateOnly_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  var s = String(v || '').trim();
  if (!s) return '';
  var d = new Date(s);
  return isNaN(d.getTime()) ? s : Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd');
}

// 回答シート → 「クレーム」シートへ取込（重複は formTs でスキップ）
function importClaimForm() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { ok: false, message: '混雑しています。少し待って再実行してください。' }; }
  try {
    var fsh = claimFormSheet_();
    var values = fsh.getDataRange().getValues();
    if (values.length < 2) return { ok: true, imported: 0, total: 0 };
    var headers = values[0];
    var fieldByCol = headers.map(claimFieldOf_);

    // 既存クレームの formTs を集めて重複防止（＋削除済みは再取込しない）
    var existing = readSheet_(CLAIM_SHEET_NAME);
    var seen = {};
    existing.forEach(function (r) { if (r.formTs) seen[String(r.formTs)] = 1; });
    var delC = deletedFormTsSet_(CLAIM_SHEET_NAME);
    Object.keys(delC).forEach(function (ft) { seen[ft] = 1; });

    var imported = 0, total = 0;
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      if (row.every(function (c) { return c === '' || c === null; })) continue;
      total++;
      var rec = {
        occurredOn: '', receivedOn: '', store: '', type: 'その他', customer: '',
        memberNo: '', maker: '', makerContact: '', item: '', detail: '',
        status: '受付', amount: 0, staff: '', files: [], comments: [],
      };
      var ts = '', occTime = '', photos = [];
      for (var c = 0; c < headers.length; c++) {
        var key = fieldByCol[c], val = row[c];
        if (!key) continue;
        if (key === '_ts') ts = claimToIso_(val);
        else if (key === '_occurredTime') occTime = String(val == null ? '' : val).trim();
        else if (key === '_photos') photos = claimExtractPhotos_(val);
        else if (key === 'occurredOn' || key === 'receivedOn') rec[key] = claimDateOnly_(val);
        else if (key === 'amount') rec.amount = Number(String(val).replace(/[^\d.\-]/g, '')) || 0;
        else if (key === 'status') { var sv = String(val || '').trim(); rec.status = CLAIM_STATUS_VALID.indexOf(sv) >= 0 ? sv : '受付'; }
        else if (key === 'type') { var tv = String(val || '').trim(); rec.type = tv || 'その他'; }
        else rec[key] = (val === '' || val == null) ? '' : String(val).trim();
      }
      if (!ts) ts = claimToIso_(new Date());
      if (seen[ts]) continue;                 // 取込済み
      if (!rec.receivedOn) rec.receivedOn = claimDateOnly_(ts);
      rec.files = photos;
      rec.formTs = ts;                         // 重複防止キー（クレームシートに保持）
      if (occTime) rec.occurredTime = occTime; // 発生時刻メモ（任意）
      rec.id = 'F' + new Date(ts).getTime() + Math.floor(Math.random() * 100);
      rec.ts = ts;
      addRow_(CLAIM_SHEET_NAME, rec);
      seen[ts] = 1;
      imported++;
    }
    return { ok: true, imported: imported, total: total };
  } catch (err) {
    return { ok: false, message: String(err && err.message || err) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

// 5分ごとの自動取込トリガーを設置（1度だけ実行）
function setupClaimFormTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importClaimForm') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importClaimForm').timeBased().everyMinutes(5).create();
  Logger.log('OK: 5分ごとにフォーム取込を実行します。');
  return 'OK: 5分ごとにフォーム取込を実行します。';
}

// ═══════════════════════════════════════════════════════════════════
//  車両管理 — Googleフォーム回答の取込（給油 / 整備 に振り分け）
//  「車両報告フォーム（回答）」スプレッドシートの各行を、列D（報告種別）
//  で判定して 給油シート / 整備シート へ取込む（タイムスタンプで重複防止）。
//  車両マスタ（車両シート）はページ側で手動管理。取込は記録のみ。
//
//  ■ 使い方
//   ・手動 : 車両管理ページの「フォームから取込」ボタン／importVehicleForm を ▶実行
//   ・自動 : setupVehicleFormTrigger を【1度だけ】▶実行 → 以後5分ごと
// ═══════════════════════════════════════════════════════════════════
var VEHICLE_FORM_SS_ID = '1gkGDEGAO8NW-70lk_HmA1e0Elhb1rka9iDMAFfDGlxQ'; // 車両報告フォーム（回答）ID
var VEHICLE_FORM_SHEET = '';        // 空 = 先頭シート
var FUEL_SHEET_NAME    = '給油';
var MAINT_SHEET_NAME   = '整備';
var VEHICLE_SHEET_NAME = '車両';

function vehicleFormSheet_() {
  var ss = VEHICLE_FORM_SS_ID ? SpreadsheetApp.openById(VEHICLE_FORM_SS_ID) : book_();
  if (VEHICLE_FORM_SHEET) { var s = ss.getSheetByName(VEHICLE_FORM_SHEET); if (s) return s; }
  return ss.getSheets()[0];
}
function vehNum_(v) { return Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, '')) || 0; }

function importVehicleForm() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { ok: false, message: '混雑しています。少し待って再実行してください。' }; }
  try {
    var fsh = vehicleFormSheet_();
    var values = fsh.getDataRange().getValues();
    if (values.length < 2) return { ok: true, fuel: 0, maint: 0, total: 0 };
    var headers = values[0].map(function (h) { return String(h || ''); });
    function col(re) { for (var i = 0; i < headers.length; i++) { if (re.test(headers[i])) return i; } return -1; }
    var cTs = 0;
    var cDate = col(/日付/), cVeh = col(/車両/), cType = col(/どのような報告/);
    var cLiters = col(/給油量/), cAmount = col(/金額/), cOdo = col(/走行距離/);
    var cMaintType = col(/どんな整備|整備.*行/), cCost = col(/費用/), cDetail = col(/内容/), cShop = col(/店舗|整備工場/);

    var fuelExisting = readSheet_(FUEL_SHEET_NAME);
    var maintExisting = readSheet_(MAINT_SHEET_NAME);
    var seenF = {}, seenM = {};
    fuelExisting.forEach(function (r) { if (r.formTs) seenF[String(r.formTs)] = 1; });
    maintExisting.forEach(function (r) { if (r.formTs) seenM[String(r.formTs)] = 1; });
    // 削除済みのトゥームストーンを参照（削除した投稿が再取込されるのを防ぐ）
    var delF = deletedFormTsSet_(FUEL_SHEET_NAME);
    var delM = deletedFormTsSet_(MAINT_SHEET_NAME);
    Object.keys(delF).forEach(function (ft) { seenF[ft] = 1; });
    Object.keys(delM).forEach(function (ft) { seenM[ft] = 1; });

    var fuelN = 0, maintN = 0, total = 0;
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      if (row.every(function (c) { return c === '' || c === null; })) continue;
      total++;
      var ts = claimToIso_(row[cTs]); if (!ts) ts = claimToIso_(new Date());
      var date = (cDate >= 0 ? claimDateOnly_(row[cDate]) : '') || claimDateOnly_(ts);
      var vehicle = String(cVeh >= 0 ? row[cVeh] : '').trim();
      var typeRaw = String(cType >= 0 ? row[cType] : '').trim();
      var liters = cLiters >= 0 ? vehNum_(row[cLiters]) : 0;
      var amount = cAmount >= 0 ? vehNum_(row[cAmount]) : 0;
      var odo = cOdo >= 0 ? vehNum_(row[cOdo]) : 0;
      var maintType = String(cMaintType >= 0 ? row[cMaintType] : '').trim();
      var cost = cCost >= 0 ? vehNum_(row[cCost]) : 0;
      var detail = String(cDetail >= 0 ? row[cDetail] : '').trim();
      var shop = String(cShop >= 0 ? row[cShop] : '').trim();

      var isWash = /洗車/.test(typeRaw);
      var isFuel = /給油/.test(typeRaw) || (liters > 0 && !maintType && !detail && !isWash);
      var isMaint = isWash || /整備|修理|点検|車検|タイヤ|オイル/.test(typeRaw) || !!maintType || !!detail;

      if (isFuel && !seenF[ts]) {
        addRow_(FUEL_SHEET_NAME, { id: 'VF' + new Date(ts).getTime() + Math.floor(Math.random() * 100), formTs: ts, date: date, vehicle: vehicle, liters: liters, amount: amount, odometer: odo });
        seenF[ts] = 1; fuelN++;
      }
      if (isMaint && !seenM[ts]) {
        addRow_(MAINT_SHEET_NAME, { id: 'VM' + new Date(ts).getTime() + Math.floor(Math.random() * 100), formTs: ts, date: date, vehicle: vehicle, type: isWash ? '洗車' : (maintType || '整備'), detail: detail, cost: cost, shop: shop });
        seenM[ts] = 1; maintN++;
      }
    }
    return { ok: true, fuel: fuelN, maint: maintN, total: total };
  } catch (err) {
    return { ok: false, message: String(err && err.message || err) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function setupVehicleFormTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importVehicleForm') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importVehicleForm').timeBased().everyMinutes(5).create();
  Logger.log('OK: 5分ごとに車両フォーム取込を実行します。');
  return 'OK: 5分ごとに車両フォーム取込を実行します。';
}

// ═══════════════════════════════════════════════════════════════════
//  フィードバック報告 — Googleフォーム回答の取込
//  「フィードバック報告フォーム（回答）」スプレッドシートの各行を
//  「フィードバック」シートへ1回だけ取り込む（タイムスタンプで重複防止）。
//  取り込んだ後は、ダッシュボードのフィードバックページに表示され、
//  編集・削除・写真表示ができる。
//
//  ■ 使い方
//   ・手動 : フィードバックページの「フォームから取込」ボタン
//            もしくは エディタで importFeedbackForm を ▶実行
//   ・自動 : setupFeedbackFormTrigger を【1度だけ】▶実行 → 以後5分ごと
//  ※ 別スプレッドシート（フォーム回答）を読むため、初回実行時に
//    「権限を確認」が出たら許可してください（スプレッドシート＋ドライブ）。
// ═══════════════════════════════════════════════════════════════════
var FEEDBACK_FORM_SS_ID = '1Hp6-7Yww77YgZtKEYr-CKp6rWrhYDUGDSzih6ku97d0'; // フィードバック回答スプレッドシートID
var FEEDBACK_FORM_SHEET = '';              // 空 = 先頭シート（「フォームの回答 1」）
var FEEDBACK_SHEET_NAME = 'フィードバック';

function feedbackFormSheet_() {
  var ss = FEEDBACK_FORM_SS_ID ? SpreadsheetApp.openById(FEEDBACK_FORM_SS_ID) : book_();
  if (FEEDBACK_FORM_SHEET) { var s = ss.getSheetByName(FEEDBACK_FORM_SHEET); if (s) return s; }
  return ss.getSheets()[0];
}

// 見出し文（長い質問文）→ フィードバック項目キーを推定
//  ※ 判定順が重要（「商品名」の前に「アイテム」を先に判定 等）
function feedbackFieldOf_(header) {
  var h = String(header || '');
  if (/タイムスタンプ|timestamp/i.test(h)) return '_ts';
  if (/報告日|日付/.test(h))               return 'reportDate';
  if (/工場/.test(h))                      return 'factory';
  if (/店舗|拠点/.test(h))                 return 'store';
  if (/アイテム/.test(h))                  return 'item';        // 「対象商品のアイテム」
  if (/種類|区分/.test(h))                 return 'type';
  if (/写真|添付|画像|ファイル/.test(h))    return '_photo';
  if (/原因/.test(h))                      return 'cause';
  if (/改善|対策/.test(h))                 return 'improvement';
  if (/内容|詳細|状況/.test(h))            return 'content';
  if (/タグ/.test(h))                      return 'tag';
  if (/商品名/.test(h))                    return 'itemOther';   // 「その他を選んだ場合の商品名」
  return null;
}

// Drive の共有URL/ID（複数可）→ 先頭の fileId（共有も付与）
function feedbackExtractFileId_(cellValue) {
  var s = String(cellValue || '').trim();
  if (!s) return '';
  var ids = [];
  s.split(/[\s,、]+/).forEach(function (p) {
    var m = p.match(/[?&]id=([-\w]{20,})/) || p.match(/\/d\/([-\w]{20,})/) || p.match(/^([-\w]{25,})$/);
    if (m && ids.indexOf(m[1]) < 0) ids.push(m[1]);
  });
  if (!ids.length) return '';
  try {
    var f = DriveApp.getFileById(ids[0]);
    try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  } catch (e) {}
  return ids[0];
}

// 回答シート → 「フィードバック」シートへ取込（重複は formTs でスキップ）
function importFeedbackForm() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { ok: false, message: '混雑しています。少し待って再実行してください。' }; }
  try {
    var fsh = feedbackFormSheet_();
    var values = fsh.getDataRange().getValues();
    if (values.length < 2) return { ok: true, imported: 0, total: 0 };
    var headers = values[0];
    var fieldByCol = headers.map(feedbackFieldOf_);

    // 既存フィードバックの formTs を集めて重複防止（＋削除済みは再取込しない）
    var existing = readSheet_(FEEDBACK_SHEET_NAME);
    var seen = {};
    existing.forEach(function (r) { if (r.formTs) seen[String(r.formTs)] = 1; });
    var delF = deletedFormTsSet_(FEEDBACK_SHEET_NAME);
    Object.keys(delF).forEach(function (ft) { seen[ft] = 1; });

    var imported = 0, total = 0;
    for (var i = 1; i < values.length; i++) {
      var row = values[i];
      if (row.every(function (c) { return c === '' || c === null; })) continue;
      total++;
      var rec = {
        reportDate: '', factory: '', store: '', item: '', type: '',
        content: '', cause: '', improvement: '', fileId: '', tag: '',
      };
      var ts = '', itemOther = '';
      for (var c = 0; c < headers.length; c++) {
        var key = fieldByCol[c], val = row[c];
        if (!key) continue;
        if (key === '_ts') ts = claimToIso_(val);
        else if (key === '_photo') rec.fileId = feedbackExtractFileId_(val);
        else if (key === 'reportDate') rec.reportDate = claimDateOnly_(val);
        else if (key === 'itemOther') itemOther = (val === '' || val == null) ? '' : String(val).trim();
        else rec[key] = (val === '' || val == null) ? '' : String(val).trim();
      }
      if (!ts) ts = claimToIso_(new Date());
      if (seen[ts]) continue;                 // 取込済み
      if (!rec.reportDate) rec.reportDate = claimDateOnly_(ts);
      if ((!rec.item || /その他/.test(rec.item)) && itemOther) rec.item = itemOther;
      if (!rec.type) rec.type = 'その他';
      rec.formTs = ts;                         // 重複防止キー
      rec.id = 'FB' + new Date(ts).getTime() + Math.floor(Math.random() * 100);
      rec.ts = ts;
      addRow_(FEEDBACK_SHEET_NAME, rec);
      seen[ts] = 1;
      imported++;
    }
    return { ok: true, imported: imported, total: total };
  } catch (err) {
    return { ok: false, message: String(err && err.message || err) };
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

function setupFeedbackFormTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importFeedbackForm') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importFeedbackForm').timeBased().everyMinutes(5).create();
  Logger.log('OK: 5分ごとにフィードバックフォーム取込を実行します。');
  return 'OK: 5分ごとにフィードバックフォーム取込を実行します。';
}

// ═══════════════════════════════════════════════════════════════════
//  Google サインイン認証 ＆ アカウント管理
//  ・ユーザー一覧はシート「ユーザー」（列: email / name / role / active / addedAt）
//  ・role: 'admin'（アカウント管理可）/ 'staff'（通常）
//  ・スクリプトプロパティ ADMIN_EMAILS の管理者は常に管理者扱い（ロックアウト防止）
//    メールアドレスはコードに書かない
// ═══════════════════════════════════════════════════════════════════
var USER_SHEET = 'ユーザー';

// Google の id_token を検証し、payload(email,name,picture等)を返す。不正なら null。
function verifyIdToken_(idToken) {
  if (!idToken) return null;
  try {
    var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    var p = JSON.parse(res.getContentText());
    if (!p || !p.email) return null;
    // 発行先（aud）照合：このアプリ向けに発行されたトークンだけを受け付ける
    var cid = prop_('GOOGLE_CLIENT_ID', '');
    if (cid) { if (p.aud !== cid) return null; }
    else if (authMode_() === 'enforce') return null;   // enforce では設定必須
    if (String(p.email_verified) !== 'true' && p.email_verified !== true) return null;
    // 期限切れチェック
    if (p.exp && (Number(p.exp) * 1000 < Date.now())) return null;
    return p;
  } catch (e) { return null; }
}

function userSheet_() {
  var ss = book_();
  var sh = ss.getSheetByName(USER_SHEET);
  if (!sh) {
    sh = ss.insertSheet(USER_SHEET);
    sh.appendRow(['email', 'name', 'role', 'active', 'addedAt', 'shiftName']);
  }
  ensureUserCol_(sh, 'shiftName');
  // 先頭管理者を自動登録（無ければ）
  var existing = readSheet_(USER_SHEET).map(function (u) { return String(u.email || '').toLowerCase(); });
  adminEmails_().forEach(function (em) {
    if (existing.indexOf(em.toLowerCase()) < 0) {
      sh.appendRow([em, '管理者', 'admin', true, new Date().toISOString()]);
    }
  });
  return sh;
}

// ユーザーシートに列が無ければ末尾に追加（シフト上の名前など）
function ensureUserCol_(sh, name) {
  var lastCol = sh.getLastColumn();
  if (!lastCol) return;
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  if (head.indexOf(name) < 0) sh.getRange(1, lastCol + 1).setValue(name);
}

function findUser_(email) {
  if (!email) return null;
  var rows = readSheet_(USER_SHEET);
  var lc = String(email).toLowerCase();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].email || '').toLowerCase() === lc) return rows[i];
  }
  // シード管理者は常に許可
  if (adminEmails_().indexOf(lc) >= 0) {
    return { email: email, name: '管理者', role: 'admin', active: true };
  }
  return null;
}

function isActive_(u) { return u && (u.active === true || String(u.active).toLowerCase() === 'true' || u.active === 1 || u.active === '1'); }

// ログイン：トークン検証→許可リスト照合→ユーザー情報を返す
function verifyLogin_(idToken) {
  userSheet_(); // シート・シード保証
  var payload = verifyIdToken_(idToken);
  if (!payload) return { ok: false, reason: 'invalid_token', message: 'トークンを確認できませんでした。もう一度サインインしてください。' };
  var u = findUser_(payload.email);
  if (!u) return { ok: false, reason: 'not_allowed', email: payload.email, message: 'このアカウントは許可されていません。' };
  if (!isActive_(u)) return { ok: false, reason: 'disabled', email: payload.email, message: 'このアカウントは現在無効です。' };
  var sess = createSession_(payload.email);
  return {
    ok: true,
    email: payload.email,
    name: u.name || payload.name || payload.email,
    picture: payload.picture || '',
    role: u.role === 'admin' ? 'admin' : 'staff',
    shiftName: u.shiftName || '',
    sessionToken: sess.token,
    sessionExpiresAt: sess.expiresAt,
  };
}

// 管理者を要求するヘルパ（セッション優先。移行期間は従来の idToken も可）
function requireAdmin_(session, idToken) {
  var email = null;
  var who = resolveSession_(session);
  if (who) email = who.email;
  else {
    var payload = verifyIdToken_(idToken);
    if (payload) email = payload.email;
  }
  if (!email) return { ok: false, code: 'auth_required', message: 'サインインが必要です。' };
  var u = findUser_(email);
  if (!u || !isActive_(u)) return { ok: false, code: 'forbidden', message: 'アクセス権がありません。' };
  if (String(u.role) !== 'admin') return { ok: false, code: 'forbidden', message: '管理者のみ操作できます。' };
  return { ok: true, email: email };
}

// ─── シフト（Excel取込）─────────────────────────────────────────────
// 「シフトデータ」シート：拠点ごと1行（id = 月__拠点, month, store, json, ts）。シフト画面の従来形式と同じ。
var SHIFT_DATA_SHEET = 'シフトデータ';
var SHIFT_MAX_STORES = 30;

// 指定月の行だけを入れ替える（他の月はそのまま）
function shiftPutMonth_(month, stores, byEmail) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return deny_('invalid_request', '月の形式が正しくありません（例 2026-07）。');
  if (!stores || !stores.length || stores.length > SHIFT_MAX_STORES) return deny_('invalid_request', '拠点のデータがありません。');
  var rows = [];
  for (var i = 0; i < stores.length; i++) {
    var s = stores[i];
    if (!s || !s.store || !s.staff) return deny_('invalid_request', '拠点のデータが正しくありません。');
    var json = JSON.stringify(s);
    if (json.length > 45000) return deny_('too_large', '「' + s.store + '」のデータが大きすぎます。');
    rows.push({ id: month + '__' + s.store, month: month, store: String(s.store), json: json, ts: String(Date.now()), by: byEmail || '' });
  }
  var sh = getOrCreateSheet_(SHIFT_DATA_SHEET);
  var headers = ensureHeaders_(sh, ['month', 'store', 'json', 'by']);
  var removed = removeShiftMonthRows_(sh, month);
  var start = sh.getLastRow() + 1;
  var range = sh.getRange(start, 1, rows.length, headers.length);
  range.setNumberFormat('@');
  range.setValues(rows.map(function (r) { return asTextRow_(headers, r); }));
  return { ok: true, month: month, stores: rows.length, replaced: removed };
}

function shiftDeleteMonth_(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return deny_('invalid_request', '月の形式が正しくありません。');
  var sh = getOrCreateSheet_(SHIFT_DATA_SHEET);
  return { ok: true, month: month, removed: removeShiftMonthRows_(sh, month) };
}

function removeShiftMonthRows_(sh, month) {
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var values = sh.getRange(1, 1, last, sh.getLastColumn()).getValues();
  var col = values[0].map(function (h) { return String(h).trim(); }).indexOf('month');
  if (col < 0) return 0;
  var n = 0;
  for (var r = values.length - 1; r >= 1; r--) {
    if (String(values[r][col]) === month) { sh.deleteRow(r + 1); n++; }
  }
  return n;
}

// ログイン中の本人の情報（シフト上の名前を含む）
function whoami_(email) {
  var u = findUser_(email) || {};
  return { ok: true, email: email, name: u.name || '', role: u.role === 'admin' ? 'admin' : 'staff', shiftName: u.shiftName || '' };
}

function listUsers_() {
  userSheet_();
  return { ok: true, users: readSheet_(USER_SHEET) };
}

function addUser_(user) {
  if (!user || !user.email) return { ok: false, message: 'メールアドレスが必要です。' };
  var sh = userSheet_();
  if (findUser_(user.email) && readSheet_(USER_SHEET).some(function (u) { return String(u.email).toLowerCase() === String(user.email).toLowerCase(); })) {
    return { ok: false, message: 'すでに登録済みのメールアドレスです。' };
  }
  sh.appendRow([
    String(user.email).trim(),
    user.name || '',
    user.role === 'admin' ? 'admin' : 'staff',
    true,
    new Date().toISOString(),
  ]);
  if (user.shiftName) {
    var hd = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
    var sc = hd.indexOf('shiftName');
    if (sc >= 0) sh.getRange(sh.getLastRow(), sc + 1).setValue(String(user.shiftName).trim());
  }
  return { ok: true, invoiceAccess: syncInvoiceViewer_(user.email, true) };
}

function updateUser_(email, patch) {
  var sh = userSheet_();
  var values = sh.getDataRange().getValues();
  var head = values[0];
  var col = {}; head.forEach(function (h, i) { col[h] = i; });
  var lc = String(email).toLowerCase();
  for (var r = 1; r < values.length; r++) {
    if (String(values[r][col['email']]).toLowerCase() === lc) {
      if (patch.hasOwnProperty('name'))   sh.getRange(r + 1, col['name'] + 1).setValue(patch.name);
      if (patch.hasOwnProperty('role'))   sh.getRange(r + 1, col['role'] + 1).setValue(patch.role === 'admin' ? 'admin' : 'staff');
      if (patch.hasOwnProperty('active')) sh.getRange(r + 1, col['active'] + 1).setValue(!!patch.active);
      if (patch.hasOwnProperty('shiftName') && col.hasOwnProperty('shiftName')) sh.getRange(r + 1, col['shiftName'] + 1).setValue(String(patch.shiftName || '').trim());
      // 無効化・権限変更は、その人の全端末のセッションを失効させる（次回から再サインイン）
      if (patch.hasOwnProperty('active') || patch.hasOwnProperty('role')) revokeUserSessions_(email);
      // 有効化・無効化に合わせて請求書フォルダの閲覧権限も付け外し
      if (patch.hasOwnProperty('active')) return { ok: true, invoiceAccess: syncInvoiceViewer_(email, !!patch.active) };
      return { ok: true };
    }
  }
  return { ok: false, message: '対象が見つかりません。' };
}

function removeUser_(email) {
  // ADMIN_EMAILS の管理者は削除不可（ロックアウト防止）
  if (adminEmails_().indexOf(String(email).toLowerCase()) >= 0) {
    return { ok: false, message: 'この管理者は削除できません。' };
  }
  var sh = userSheet_();
  var values = sh.getDataRange().getValues();
  var head = values[0];
  var emailCol = head.indexOf('email');
  var lc = String(email).toLowerCase();
  for (var r = values.length - 1; r >= 1; r--) {
    if (String(values[r][emailCol]).toLowerCase() === lc) {
      sh.deleteRow(r + 1); revokeUserSessions_(email);
      return { ok: true, invoiceAccess: syncInvoiceViewer_(email, false) };
    }
  }
  return { ok: false, message: '対象が見つかりません。' };
}

// ═══════════════════════════════════════════════════════════════════
//  FAQログ（第3段階：全端末ログ共有）
//  スタッフFAQで質問のたびに logFaq_ でシート「FAQログ」へ追記。
//  管理画面の「🔄 全端末から取得」は getFaqLog_ で新しい順に返す。
//  logFaq は認証なし（スタッフFAQは非ログイン）。項目長と件数に上限あり。
//  getFaqLog はログイン必須（enforce 時）。
// ═══════════════════════════════════════════════════════════════════
var FAQ_LOG_SHEET = 'FAQログ';

function logFaq_(entry) {
  if (!entry) return { error: true, message: 'entry が必要です' };
  var row = {
    ts:       String(entry.ts  || new Date().toISOString()),
    q:        String(entry.q   || '').slice(0, 500),
    a:        String(entry.a   || '').slice(0, 2000),
    answered: (entry.answered === true || entry.answered === 'true') ? 'true' : 'false',
    store:    String(entry.store  || '').slice(0, 50),
    device:   String(entry.device || '').slice(0, 100),
  };
  try {
    return addRow_(FAQ_LOG_SHEET, row);
  } catch(e) {
    return { error: true, message: String(e && e.message || e) };
  }
}

function getFaqLog_() {
  try {
    var rows = readSheet_(FAQ_LOG_SHEET);
    rows.sort(function(a, b) {
      return String(b.ts || '').localeCompare(String(a.ts || ''));
    });
    var logs = rows.map(function(r) {
      return {
        q:        String(r.q  || ''),
        a:        String(r.a  || ''),
        answered: r.answered === 'true' || r.answered === true,
        store:    String(r.store  || ''),
        device:   String(r.device || ''),
        ts:       String(r.ts || ''),
      };
    });
    return { ok: true, logs: logs };
  } catch(e) {
    return { error: true, message: String(e && e.message || e) };
  }
}

// ─── 応答ヘルパ（JSON / JSONP） ──────────────────────────────────────
function reply_(obj, callback) {
  var json = JSON.stringify(obj);
  if (callback) {
    return ContentService
      .createTextOutput(callback + '(' + json + ')')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService
    .createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

// ─── スプレッドシート / シート取得 ──────────────────────────────────
function book_() {
  return SPREADSHEET_ID
    ? SpreadsheetApp.openById(SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
}

function getOrCreateSheet_(name) {
  var ss = book_();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  return sh;
}

// ─── 読み取り：行→オブジェクト配列 ─────────────────────────────────
function readSheet_(name) {
  var ss = book_();
  var sh = ss.getSheetByName(name);
  if (!sh) return [];                       // 無ければ空配列
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return [];         // 見出しのみ or 空
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (r.every(function (c) { return c === '' || c === null; })) continue; // 空行スキップ
    var o = {};
    for (var c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      o[headers[c]] = r[c];
    }
    rows.push(o);
  }
  return rows;
}

// ─── 見出し行を取得（無ければ作る）、必要なら列を増やす ───────────────
function ensureHeaders_(sh, keys) {
  var lastCol = sh.getLastColumn();
  var headers = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0]
                            .map(function (h) { return String(h).trim(); }) : [];
  var changed = false;
  // id, ts は先頭に確保
  ['id', 'ts'].forEach(function (k) {
    if (headers.indexOf(k) === -1) { headers.unshift(k); changed = true; }
  });
  keys.forEach(function (k) {
    if (k && headers.indexOf(k) === -1) { headers.push(k); changed = true; }
  });
  if (changed || lastCol === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return headers;
}

// ─── 値を「文字列のまま」保つため、書き込み範囲を text 書式に ──────────
function asTextRow_(headers, obj) {
  var CELL_LIMIT = 45000; // Spreadsheet セル上限50,000文字に余裕を持たせる
  return headers.map(function (h) {
    var v = obj[h];
    if (v === undefined || v === null) return '';
    var s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
    if (s.length > CELL_LIMIT) s = s.slice(0, CELL_LIMIT);
    return s;
  });
}

// ─── 追加 ──────────────────────────────────────────────────────────
// 請求書の番号（YYYY-NNNN、年内連番）をサーバー側で確定する。
// 書き込みはスクリプトロック内で1件ずつ行われるため、複数端末から同時に追加しても重複しない。
// 送られてきた番号が形式どおりで未使用ならそのまま使い、空・形式外・使用済みなら「その年の最大番号＋1」を振る。
var INVOICE_SHEET = '請求書';
function assignInvoiceNo_(sh, row) {
  var m = String(row.no || '').match(/^(\d{4})-(\d+)$/);
  var year = m ? m[1] : Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy');
  var used = {};
  var max = 0;
  var values = sh.getLastRow() >= 1 ? sh.getDataRange().getValues() : [];
  var col = values.length ? values[0].indexOf('no') : -1;
  if (col >= 0) {
    for (var r = 1; r < values.length; r++) {
      var v = String(values[r][col] || '').trim();
      used[v] = true;
      var mm = v.match(/^(\d{4})-(\d+)$/);
      if (mm && mm[1] === year) max = Math.max(max, parseInt(mm[2], 10));
    }
  }
  if (m && !used[String(row.no).trim()]) return;
  row.no = year + '-' + ('000' + (max + 1)).slice(-Math.max(4, String(max + 1).length));
}

function addRow_(name, row) {
  var sh = getOrCreateSheet_(name);
  if (name === INVOICE_SHEET) assignInvoiceNo_(sh, row);
  if (!row.id) row.id = String(Date.now()) + Math.floor(Math.random() * 1000);
  if (!row.ts) row.ts = new Date().toISOString();
  var headers = ensureHeaders_(sh, Object.keys(row));
  var rowIndex = sh.getLastRow() + 1;
  var range = sh.getRange(rowIndex, 1, 1, headers.length);
  range.setNumberFormat('@');               // 文字列固定（日付/数値の自動変換を防ぐ）
  range.setValues([asTextRow_(headers, row)]);
  var res = { ok: true, id: row.id, ts: row.ts };
  if (name === INVOICE_SHEET) res.no = row.no;
  return res;
}

// ─── 更新（id 一致行を上書き） ──────────────────────────────────────
function updateRow_(name, id, row) {
  if (id == null || id === '') throw new Error('update には id が必要です');
  var sh = getOrCreateSheet_(name);
  var info = findRow_(sh, id);
  if (!info) {
    // 無ければ追加扱い
    row.id = id;
    return addRow_(name, row);
  }
  var merged = {};
  // 既存値を残しつつ row で上書き
  info.headers.forEach(function (h, i) { merged[h] = info.values[i]; });
  Object.keys(row).forEach(function (k) { merged[k] = row[k]; });
  merged.id = id;
  var headers = ensureHeaders_(sh, Object.keys(merged));
  var range = sh.getRange(info.rowIndex, 1, 1, headers.length);
  range.setNumberFormat('@');
  range.setValues([asTextRow_(headers, merged)]);
  return { ok: true, id: id };
}

// ─── 削除トゥームストーン（フォーム再取込での復活防止） ───────────────
//  フォーム取込で作られた行（formTs を持つ）を削除したら、その formTs を
//  記録しておく。次回の取込で「すでに削除済み」として再取込をスキップする。
var DELETED_LOG_SHEET = '_削除ログ';   // 列: sheet, formTs, deletedAt

function recordDeletedFormTs_(sheetName, formTs) {
  if (!formTs) return;
  var ss = book_();
  var sh = ss.getSheetByName(DELETED_LOG_SHEET);
  if (!sh) { sh = ss.insertSheet(DELETED_LOG_SHEET); sh.appendRow(['sheet', 'formTs', 'deletedAt']); }
  sh.appendRow([String(sheetName || ''), String(formTs), new Date().toISOString()]);
}

function deletedFormTsSet_(sheetName) {
  var set = {};
  var ss = book_();
  var sh = ss.getSheetByName(DELETED_LOG_SHEET);
  if (!sh) return set;
  var values = sh.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    var s = String(values[i][0] || ''); var ft = String(values[i][1] || '');
    if (ft && (s === sheetName || s === '')) set[ft] = 1;
  }
  return set;
}

// ─── 削除 ──────────────────────────────────────────────────────────
function deleteRow_(name, id) {
  if (id == null || id === '') throw new Error('delete には id が必要です');
  var sh = getOrCreateSheet_(name);
  var info = findRow_(sh, id);
  if (!info) return { ok: true, deleted: 0 };
  // formTs を控えてトゥームストーン登録（フォーム再取込での復活を防ぐ）
  var ftCol = info.headers.indexOf('formTs');
  var formTs = ftCol >= 0 ? info.values[ftCol] : '';
  sh.deleteRow(info.rowIndex);
  if (formTs) recordDeletedFormTs_(name, formTs);
  return { ok: true, deleted: 1 };
}

// ─── 全置換（一括取込用） ───────────────────────────────────────────
function replaceAll_(name, rows) {
  var sh = getOrCreateSheet_(name);
  // 全列キーを収集
  var keySet = {};
  rows.forEach(function (r) { Object.keys(r).forEach(function (k) { keySet[k] = 1; }); });
  sh.clear();
  var headers = ensureHeaders_(sh, Object.keys(keySet));
  if (rows.length) {
    var matrix = rows.map(function (r) {
      if (!r.id) r.id = String(Date.now()) + Math.floor(Math.random() * 100000);
      if (!r.ts) r.ts = new Date().toISOString();
      return asTextRow_(headers, r);
    });
    var range = sh.getRange(2, 1, matrix.length, headers.length);
    range.setNumberFormat('@');
    range.setValues(matrix);
  }
  return { ok: true, count: rows.length };
}

// ─── id で行を探す ─────────────────────────────────────────────────
function findRow_(sh, id) {
  var values = sh.getDataRange().getValues();
  if (values.length < 2) return null;
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var idCol = headers.indexOf('id');
  if (idCol === -1) return null;
  var target = String(id);
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][idCol]) === target) {
      return { rowIndex: i + 1, headers: headers, values: values[i] };
    }
  }
  return null;
}
