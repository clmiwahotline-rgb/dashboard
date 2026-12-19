// =====================================================================
//  FAQ管理 — ロジック本体（miwa_faq_demo の管理画面を流用）
//  既存の知識ベースCRUD / 未回答対応 / 資料からAI一括取り込み（重複判定）
//  / GAS経由のAI呼び出し をそのまま移植。スタッフ用FAQチャットは含めない。
//  暫定で localStorage に永続化（第2段階のスプレッドシート化までのブリッジ）。
// =====================================================================

// ═══════════════════════════════════════════════
//  ★設定：GASプロキシのURL（APIキーはGAS側で秘匿）
// ═══════════════════════════════════════════════
const GAS_URL = 'https://script.google.com/macros/s/AKfycbwgjgqVJNFNnNwNyzc8DsskESrfvoSSTgpK6T2twFPTVyDrhnR2NhNy_CLiajfB1pC_OA/exec';


// ═══════════════════════════════════════════════
//  データストア（暫定：localStorage。後日スプレッドシート化）
// ═══════════════════════════════════════════════
const FAQ_LS_KEY = 'miwa.faq.kb.v1';
const FAQ_CLOUD_KEY = 'miwa.faq.cloud.v1'; // { gasUrl, token, enabled }

// ── クラウド設定の読み書き ──
const DEFAULT_KB_GAS = 'https://script.google.com/macros/s/AKfycbwQMEFeVHd6NEpEGNo6K1CySZUrSH3OwI6-ESz4G78WIfjyH3sCCLwSeIaemPh6tbIq/exec';
// 書き込み用トークンはコードに埋め込まない（公開リポジトリのため）。
// 各端末の「クラウド設定」で1回入力し、その端末の localStorage にだけ保存する。
// GAS 側のスクリプトプロパティ AUTH_TOKEN と一致させること。
const DEFAULT_KB_TOKEN = '';

// クラウド初回同期完了フラグ（false の間は persistFaq からクラウド書き込みしない）
let _cloudSyncReady = false;
function loadCloudCfg() {
  // GAS URL は常にコード埋め込みの DEFAULT_KB_GAS を使う（localStorage に古いURLが残っても無視）
  // token のみ localStorage から補完する
  let cfg = { gasUrl: DEFAULT_KB_GAS, token: DEFAULT_KB_TOKEN, enabled: true };
  try { const s = localStorage.getItem(FAQ_CLOUD_KEY); if (s) {
    const saved = JSON.parse(s);
    if (saved.token) cfg.token = saved.token;
  }} catch(e) {}
  return cfg;
}
function saveCloudCfg(cfg) {
  try { localStorage.setItem(FAQ_CLOUD_KEY, JSON.stringify(cfg)); } catch(e) {}
}

// ═══════════════════════════════════════════════
//  FAQ専用クラウド関数（FAQ知識ベース管理APIを使用）
//  polished-cloud.jsx の cloudGet/cloudReplaceAll とは別物
// ═══════════════════════════════════════════════
function faqCloudEnabled() { return !!DEFAULT_KB_GAS; }

async function faqCloudGet(sheet) {
  if (!DEFAULT_KB_GAS) return null;
  const url = DEFAULT_KB_GAS + (DEFAULT_KB_GAS.includes('?') ? '&' : '?')
    + 'sheet=' + encodeURIComponent(sheet) + '&t=' + Date.now();
  let data = null;
  try {
    const res = await fetch(url, { redirect: 'follow' });
    data = await res.json();
  } catch(e) {
    // JSONPフォールバック（CORS/リダイレクト対応）
    try {
      data = await new Promise((resolve, reject) => {
        const cb = '__faqcg' + Date.now();
        const s = document.createElement('script');
        s.src = url + '&callback=' + cb;
        window[cb] = d => { delete window[cb]; document.head.removeChild(s); resolve(d); };
        s.onerror = () => reject(new Error('JSONP failed'));
        document.head.appendChild(s);
        setTimeout(() => reject(new Error('timeout')), 8000);
      });
    } catch(e2) { return null; }
  }
  return Array.isArray(data) ? data : (data && data.rows ? data.rows : null);
}

async function faqCloudReplaceAll(sheet, rows) {
  if (!DEFAULT_KB_GAS) return { ok: false };
  let data;
  try {
    const res = await fetch(DEFAULT_KB_GAS, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ sheet, action: 'replaceAll', rows, token: loadCloudCfg().token || '' })
    });
    data = await res.json();
  } catch(e) { data = { ok: false, error: 'network', message: String(e) }; }
  const failed = !data || data.ok === false || !!data.error;
  if (failed) _faqSaveFailed(sheet, data);
  else if (sheet === '知識ベース') _faqSaveSucceeded();
  return failed ? Object.assign({ ok: false }, data || {}) : data;
}

// ── 保存失敗の表示（以前は失敗しても何も表示されず、更新で消えたように見えていた） ──
const FAQ_UNSYNCED_KEY = 'miwa.faq.kb.unsynced';
function _faqUnsynced() { try { return localStorage.getItem(FAQ_UNSYNCED_KEY) === '1'; } catch(e) { return false; } }
function _faqSaveFailed(sheet, data) {
  const err = data && (data.error || data.code);
  const reason = err === 'unauthorized'
    ? '合言葉（認証トークン）が違います。「☁️ Googleスプレッドシート連携」の認証トークン欄を確認してください。'
    : err === 'network'
      ? '通信できませんでした。電波の良いところで、もう一度保存してください。'
      : '理由：' + String((data && (data.message || data.error)) || '不明');
  if (sheet === '知識ベース' || sheet === '未回答') { try { localStorage.setItem(FAQ_UNSYNCED_KEY, '1'); } catch(e) {} }
  _cldSt = 'error'; _cldBadge();
  _faqBanner('⚠️ クラウドに保存できませんでした（' + sheet + '）。' + reason + ' この端末には残っています。');
  console.warn('FAQ cloud save failed:', sheet, err);
}
function _faqSaveSucceeded() {
  try { localStorage.removeItem(FAQ_UNSYNCED_KEY); } catch(e) {}
  const b = document.getElementById('faq-save-banner'); if (b) b.remove();
}
function _faqBanner(text) {
  let b = document.getElementById('faq-save-banner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'faq-save-banner';
    b.setAttribute('role', 'alert');
    b.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;max-width:min(640px,calc(100vw - 24px));background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;border-radius:12px;padding:12px 40px 12px 14px;font-size:13px;font-weight:600;line-height:1.6;box-shadow:0 6px 20px rgba(0,0,0,.15)';
    const x = document.createElement('button');
    x.textContent = '×'; x.setAttribute('aria-label', '閉じる');
    x.style.cssText = 'position:absolute;top:6px;right:8px;border:0;background:none;font-size:18px;color:#991b1b;cursor:pointer';
    x.onclick = () => b.remove();
    const t = document.createElement('span'); t.className = 'faq-save-banner-text';
    b.appendChild(t); b.appendChild(x);
    document.body.appendChild(b);
  }
  b.querySelector('.faq-save-banner-text').textContent = text;
}

const FAQ_KB_SEED = [
  { id: 1, q: "高級ダウンの素材確認方法", a: "タグの素材表示を必ず確認してください。「ダウン80%以上」かつ「表地：ナイロン・ポリエステル製」であれば高級ダウン扱いとなります。ブランドタグ（モンクレール・タトラス等）がある場合は受付時に専用袋に入れて識別してください。", category: "素材確認", source: "社内マニュアル", addedAt: "2026-06-01" },
  { id: 2, q: "シミ抜きの追加料金はいくらか", a: "シミ抜きは基本料金にプラスして1箇所あたり550円（税込）です。広範囲（手のひらサイズ以上）は1,100円になります。受付時にお客様に必ず説明し了承を得てください。", category: "料金", source: "料金表2026年版", addedAt: "2026-06-01" },
  { id: 3, q: "集配の締め切り時間", a: "集配の受付締め切りは午前10時です。10時以降の受付分は翌日の集配便となります。ドライバーの出発は11時のため、10時〜11時の間に受けた分は翌日扱いで対応してください。", category: "集配", source: "運用ルール", addedAt: "2026-06-01" },
  { id: 4, q: "毛皮・レザーの取扱い可否", a: "【知識】\n- 本毛皮（ミンク・フォックス等）は工場での対応不可\n- フェイクファーは通常クリーニングで対応可能\n- レザー（本革）は専門業者への外注\n【対応手順】\n- 本毛皮は受付しない\n- レザーは外注となり、仕上がりまで3〜4週間かかる旨をお伝えする\n【ベスト提案】\n- レザーは納期に余裕をもって早めのお預けをおすすめする", category: "素材確認", source: "社内マニュアル", addedAt: "2026-06-01" },
  { id: 5, q: "仕上がり日数の目安", a: "通常品は3〜5営業日が目安です。繁忙期（12〜1月・3〜4月）は5〜7営業日になることがあります。特急（翌日仕上げ）は別途特急料金が発生します。受付時に必ずお伝えください。", category: "受付", source: "社内マニュアル", addedAt: "2026-06-01" },
  { id: 6, q: "高級ダウンの判断基準", a: "【知識】\n以下のいずれかに該当する場合、高級ダウン扱いとします。\n- ブランド品：モンクレール、タトラス、カナダグース、デュベティカ、ヘルノなどの高級ブランド\n- ダウン率80%以上かつ販売価格が概ね5万円以上と思われるもの\n- お客様自身が「高級品として扱ってほしい」と申告されたもの\n【対応手順】\n- 通常品と区別して専用袋に入れる\n- 判断に迷う場合は店長または工場（八潮）に確認する\n【ベスト提案】\n- 高級ダウン専用コースをご案内する\n- 撥水加工の追加をおすすめする（保温性・防汚の観点）", category: "素材確認", source: "社内マニュアル", addedAt: "2026-06-10" },
  { id: 7, q: "ケアラベル（品質表示）の必須項目は", a: "ケアラベルには次の4項目の表示が義務付けられています。\n- 繊維の組成（例：綿100%）\n- はっ水性（はっ水加工の有無。永久的ではない旨も記載）\n- 家庭洗濯等の取り扱い方法\n- 表示者名及び連絡先\n並行輸入品（海外製品）にも必ず日本語で表示する義務があります。ただしマフラー・水着・靴下などは表示が不要な場合もあります。", category: "表示・ケアラベル", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 8, q: "手洗いコースと手洗い表示は同じか", a: "違います。洗濯機の「手洗いコース」「ドライコース」は、機械力を標準より弱くしてはいますが、結果的に機械の力を使って洗う方法です。水による縮みや風合い変化からデリケートな衣類を守る目的のもので、洗濯表示の「手洗い」とは異なります。", category: "洗濯表示", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 9, q: "シミ・汚れの付いた衣類を受付するときのポイント", a: "次の4ステップで対応します。項目がひとつ欠けると全く違った接客になります。\n1. 見た目で判断（検品・現状把握）：撥水加工、不溶性・合皮・本革・デニムなどを確認\n2. お客様に聞いてみる（事情聴取）：いつ何が付いたか／何か処理をしたか／状態は変化したか\n3. どんなお手伝いができるか（提案）：汗抜き、部分シミ抜き、部位漂白、全体漂白、特殊洗浄など\n4. 今後のアドバイス：シミ抜き困難な素材、シワ加工・プリーツなどには一言アドバイスを添える", category: "接客・受付", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 10, q: "検品のときに注意すること", a: "風合いやニオイの確認に加え、日焼け・退色の可能性、キズ・スレにも注意します。撥水加工の有無や、不溶性・合皮・本革・デニムといった素材かどうかも見ます。気になる点はお客様への事情聴取につなげます。", category: "接客・受付", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 11, q: "お客様がクリーニングに求めていること", a: "「洋服をキレイにしてほしい」＋「なるべく安い方法で」の両方です。洋服がキレイになることを前提に、最もお得な提案をすることが大切です。お客様は提案を待っています。", category: "接客・心構え", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 12, q: "シミ抜きとは（定義）", a: "シミ抜きとは、通常のクリーニングでは落としきれないものを、特殊な薬品を用いて処理することです。", category: "シミ抜き知識", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 13, q: "シミの種類にはどんなものがあるか", a: "シミは主に8種類に分類されます。\n- 油溶性：油ジミ、マニキュア、口紅 など\n- 水油性：花粉 など\n- 水溶性：飲料、ヤニ、調味料 など\n- たんぱく質：血液、乳製品 など\n- 色素：ボールペン、水性・油性マジック、ワイン など\n- 不溶性：ボールペン（カーボン）、泥、墨汁、歯磨き粉 など\n- 変色：サビ、黄ばみ、汗ジミ など\n- 変色Ⅱ：やけ、ガス変色、退色 など", category: "シミ抜き知識", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 14, q: "シルクのシミ抜きは難しいのか", a: "【知識】\n難しいです。シミ抜きの多くは温度を上げて処理しますが、シルクは30℃くらいが限度です。染色の際の温度が低いため色が出やすく、その分シミ抜きが困難になります。単色なら修整できるものもありますが、柄や異色使いは修整が不可です。\n【対応手順】\n- 柄物・異色使いかどうかを確認する\n- 完全に落とせない可能性・色泣きのリスクを受付時にお客様へ説明する\n- 判断に迷う場合は工場に確認する\n【ベスト提案】\n- リスクを説明したうえで部分シミ抜きを提案する\n- 無理な処理は避け、目立たなくする方向での仕上げも選択肢として案内する", category: "シミ抜き知識・素材", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 15, q: "金糸はシミ抜きできるか", a: "基本的にできません（×）。金糸は最近は主にアルミニウムですが、少し前までは銅糸・鉄糸が使われていました。銅や鉄の糸は酸素系漂白で錆びて変色します。アルミニウムは糸に蒸着させていて薄いため、漂白でなくなる可能性があります。ステンレスはシミ抜き可能ですが肉眼で判別できないため、基本的に危険です。変色・脆化の原因になります。", category: "シミ抜き知識・素材", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" },
  { id: 16, q: "酸素系漂白とは", a: "繊維に大量の酸素を与えて酸化させ、シミを取る方法です。", category: "シミ抜き知識", source: "研修資料（シミ抜き接客応対）", addedAt: "2026-06-10" }
];

let knowledgeBase = [];
let unansweredList = [];
let historyLog = [];
let nextId = 100;
// 新しい番号は「今ある最大の番号 + 1」以上にする。
// 端末ごとの nextId だけに頼ると、別の端末で追加された番号と重なる（101〜111 が重複していた原因）。
function newKbId() {
  let max = 0;
  (knowledgeBase || []).concat(unansweredList || []).forEach(function(k) {
    const n = Number(k && k.id);
    if (isFinite(n) && n < 1e12 && n > max) max = n;   // 時刻由来の大きな番号は除外
  });
  const id = Math.max(Number(nextId) || 100, max + 1);
  nextId = id + 1;
  return id;
}
// 同じ番号の知識が複数あれば、2件目以降に新しい番号を振り直す（削除・編集で巻き込まないため）
function fixDuplicateKbIds() {
  const seen = new Set(); let changed = 0;
  (knowledgeBase || []).forEach(function(k) {
    const key = String(k.id);
    if (seen.has(key)) { k.id = newKbId(); changed++; }
    seen.add(String(k.id));
  });
  return changed;
}
let statsAnswered = 0;
let editingKBId = null;

// ─── 永続化 ───
function persistFaq() {
  try {
    localStorage.setItem(FAQ_LS_KEY, JSON.stringify({
      knowledgeBase, unansweredList, nextId, statsAnswered
    }));
  } catch (e) {}
  // クラウドにも同期（全端末共有）
  // _cloudSyncReady が true になるまで（初回同期完了前）は空データで上書きしない
  if (faqCloudEnabled() && _cloudSyncReady) {
    if (knowledgeBase.length > 0) {
      faqCloudReplaceAll('知識ベース', knowledgeBase).catch(e => console.warn('FAQ知識ベースクラウド同期失敗:', e));
    }
    faqCloudReplaceAll('未回答', unansweredList).catch(e => console.warn('FAQ未回答クラウド同期失敗:', e));
  }
}
function loadFaq() {
  let loaded = null;
  try { const s = localStorage.getItem(FAQ_LS_KEY); if (s) loaded = JSON.parse(s); } catch (e) {}
  if (loaded && Array.isArray(loaded.knowledgeBase)) {
    knowledgeBase = loaded.knowledgeBase;
    unansweredList = Array.isArray(loaded.unansweredList) ? loaded.unansweredList : [];
    nextId = typeof loaded.nextId === 'number' ? loaded.nextId : 100;
    statsAnswered = typeof loaded.statsAnswered === 'number' ? loaded.statsAnswered : 0;
  } else {
    // 初回：シードを複製して採用
    knowledgeBase = JSON.parse(JSON.stringify(FAQ_KB_SEED));
    unansweredList = [];
    nextId = 100;
    statsAnswered = 0;
  }
  // クラウド同期は syncKBFromCloud()（initFaqAdmin内）が担当するためここでは不要
}

// ═══════════════════════════════════════════════
//  クラウド同期（Googleスプレッドシート経由）
// ═══════════════════════════════════════════════
let _cldSt = 'idle'; // idle | syncing | ok | error

function _cldBadge() {
  const b = document.getElementById('cloud-badge');
  if (!b) return;
  const cfg = loadCloudCfg();
  if (!cfg.enabled || !cfg.gasUrl) { b.textContent = '☁️ 未設定'; b.style.cssText = 'background:#f3f4f6;color:#6b7280'; return; }
  const M = { idle:'☁️ クラウド', syncing:'⏳ 同期中…', ok:'✅ 同期済み', error:'⚠️ エラー' };
  const C = { idle:'#e0f2fe;color:#0369a1', syncing:'#fef9c3;color:#854d0e', ok:'#dcfce7;color:#166534', error:'#fee2e2;color:#991b1b' };
  b.textContent = M[_cldSt] || M.idle;
  b.style.cssText = 'padding:2px 10px;border-radius:20px;font-weight:700;font-size:12px;background:' + (C[_cldSt] || C.idle);
}

async function _cldPost(action, extra) {
  const cfg = loadCloudCfg();
  if (!cfg.enabled || !cfg.gasUrl) return null;
  _cldSt = 'syncing'; _cldBadge();
  try {
    const body = Object.assign({ action }, extra || {});
    if (cfg.token && action !== 'add_ua') body.token = cfg.token;
    const res = await fetch(cfg.gasUrl, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (data && data.error === 'unauthorized') throw new Error('認証エラー：トークンを確認してください');
    if (data && data.error) throw new Error(data.message || String(data.error));
    _cldSt = 'ok'; _cldBadge();
    return data;
  } catch(e) {
    _cldSt = 'error'; _cldBadge();
    _cldMsg('⚠️ ' + e.message, 5000);
    console.warn('FAQ cloud:', e);
    return null;
  }
}

function _cldMsg(text, ms) {
  const el = document.getElementById('cloud-sync-msg');
  if (!el) return;
  el.textContent = text; el.style.display = 'block';
  setTimeout(() => { if(el) el.style.display = 'none'; }, ms || 3000);
}

async function syncKBFromCloud() {
  if (!faqCloudEnabled()) return;
  _cldSt = 'syncing'; _cldBadge();
  try {
    const [kbData, uaData] = await Promise.all([
      faqCloudGet('知識ベース'),
      faqCloudGet('未回答'),
    ]);
    if (Array.isArray(kbData) && kbData.length > 0 && _faqUnsynced() && (knowledgeBase || []).length > 0) {
      // この端末にクラウド未保存の変更がある → クラウドの内容で上書きしない（消えたように見えるのを防ぐ）
      _faqBanner('⚠️ この端末に、クラウドへ保存できていない変更があります。認証トークンを確認してから、知識を1件保存し直すか「全件送信」を押してください。');
    } else if (Array.isArray(kbData) && kbData.length > 0) {
      // ローカルの承認状態を退避（クラウド同期で上書きされないよう保護）
      const localApproved = {};
      (knowledgeBase || []).forEach(function(item) {
        if (item && item.approved) localApproved[String(item.id || '')] = true;
      });
      // クラウドにまだ届いていないローカル限定の項目（追加直後にpushが完了する前に
      // pullが走ると全上書きで消えてしまう既知バグの対策）を退避しておき、
      // クラウド側の内容とマージする。
      const cloudIds = new Set(kbData.map(function(item) { return String(item.id || ''); }));
      // 初めて開いた端末では、組み込みの初期データ（FAQ_KB_SEED）が入っている。
      // それを「この端末で追加した項目」と見なすと、クラウドで削除済みの初期項目が復活してしまうため除外する。
      const seedQ = new Map(FAQ_KB_SEED.map(function(k) { return [String(k.id), k.q]; }));
      const localOnly = (knowledgeBase || []).filter(function(item) {
        if (!item || cloudIds.has(String(item.id || ''))) return false;
        if (seedQ.get(String(item.id)) === item.q) return false;
        return true;
      });
      knowledgeBase = kbData.map(function(item) {
        const id = String(item.id || '');
        const v = item.images;
        const imgs = Array.isArray(v) ? v.filter(Boolean)
          : typeof v === 'string' ? (function(){
              try { const p = JSON.parse(v); if (Array.isArray(p)) return p.filter(function(s){ return s && /^https?:\/\//.test(s); }); } catch(e){}
              return v.split(',').map(function(s){return s.trim();}).filter(function(s){ return s && /^https?:\/\//.test(s); });
            })()
          : [];
        const cloudApproved = item.approved === true || item.approved === 'true' || item.approved === 'TRUE' || item.approved === 1 || item.approved === '1';
        const obj = Object.assign({}, item);
        obj.images = imgs;
        obj.enabled = item.enabled !== false;
        obj.approved = cloudApproved || !!localApproved[id];
        return obj;
      });
      if (localOnly.length > 0) {
        knowledgeBase = knowledgeBase.concat(localOnly);
        // マージ結果をクラウドにも反映して他端末に伝播させる
        faqCloudReplaceAll('知識ベース', knowledgeBase).catch(function(e) { console.warn('FAQ知識ベースマージ後の再送信失敗:', e); });
      }
    // クラウドKBが空の場合は自動プッシュしない
    }
    if (Array.isArray(uaData) && uaData.length > 0) {
      const mergedUa = uaData
        .filter(item => !_suppressedUAQuestions.has((item.q || '').trim()))
        .map(item => ({ ...item, answered: item.status === '回答済み' }));
      // 未回答リストも同様に、クラウド未反映のローカル限定項目を保護する
      const uaCloudQs = new Set(mergedUa.map(u => (u.q || '').trim()));
      const uaLocalOnly = (unansweredList || []).filter(u => u && !uaCloudQs.has((u.q || '').trim()) && !_suppressedUAQuestions.has((u.q || '').trim()));
      unansweredList = uaLocalOnly.length > 0 ? mergedUa.concat(uaLocalOnly) : mergedUa;
    }
    const _dupFixed = fixDuplicateKbIds();
    if (_dupFixed > 0) {
      console.log('[FAQ] 重複していた番号を振り直しました:', _dupFixed);
      faqCloudReplaceAll('知識ベース', knowledgeBase).catch(function(e) { console.warn('番号振り直し後の送信失敗:', e); });
    }
    try { localStorage.setItem(FAQ_LS_KEY, JSON.stringify({ knowledgeBase, unansweredList, nextId, statsAnswered })); } catch(e) {}
    _cldSt = _faqUnsynced() ? 'error' : 'ok'; _cldBadge();
    updateStats(); renderKB(); renderUnanswered();
    _cldMsg(`✅ クラウドから取得しました（知識 ${knowledgeBase.length} 件）`);
  } catch(e) { _cldSt = 'error'; _cldBadge(); console.warn('syncKBFromCloud:', e); }
  // 初回同期完了 → 以降は persistFaq からのクラウド書き込みを許可
  _cloudSyncReady = true;
  console.log('[FAQ] クラウド同期完了。persistFaqのクラウド書き込みを有効化');
}

async function forceSyncFromCloud() { await syncKBFromCloud(); }

async function forcePushToCloud() {
  const cfg = loadCloudCfg();
  if (!cfg.enabled || !cfg.gasUrl || !cfg.token) { alert('GAS URL とトークンを設定してください'); return; }
  if (!confirm(`知識ベース ${knowledgeBase.length} 件をクラウドへ全件送信しますか？\n（スプレッドシートの既存データは上書きされます）`)) return;
  const r1 = await faqCloudReplaceAll('知識ベース', knowledgeBase);
  const r2 = await faqCloudReplaceAll('未回答', unansweredList);
  if (r1 && r1.ok !== false && r2 && r2.ok !== false) {
    _cldSt = 'ok'; _cldBadge();
    _cldMsg(`✅ ${knowledgeBase.length} 件を送信しました`);
    alert(`✅ ${knowledgeBase.length} 件をクラウドへ送信しました`);
  } else {
    alert('送信できませんでした。画面下の赤いお知らせを確認してください。');
  }
}

function saveCloudSettingsFromUI() {
  const url = (document.getElementById('cloud-gas-url')?.value || '').trim();
  const token = (document.getElementById('cloud-token')?.value || '').trim();
  const enabled = document.getElementById('cloud-enable-toggle')?.dataset.on === '1';
  saveCloudCfg({ gasUrl: url, token, enabled });
  _cldBadge();
  _cldMsg('設定を保存しました');
  if (enabled && url) syncKBFromCloud();
}

function toggleCloudEnabled() {
  const tg = document.getElementById('cloud-enable-toggle');
  const kn = document.getElementById('cloud-toggle-knob');
  const lb = document.getElementById('cloud-enable-label');
  if (!tg) return;
  const on = tg.dataset.on !== '1';
  tg.dataset.on = on ? '1' : '0';
  tg.style.background = on ? '#059669' : 'var(--border)';
  if (kn) kn.style.transform = on ? 'translateX(20px)' : 'translateX(0)';
  if (lb) lb.textContent = on ? 'ON（クラウド同期する）' : 'OFF（ローカルのみ）';
}

function initCloudUI() {
  const cfg = loadCloudCfg();
  const urlEl = document.getElementById('cloud-gas-url');
  const tokEl = document.getElementById('cloud-token');
  const tg = document.getElementById('cloud-enable-toggle');
  const kn = document.getElementById('cloud-toggle-knob');
  const lb = document.getElementById('cloud-enable-label');
  if (urlEl) urlEl.value = cfg.gasUrl || '';
  if (tokEl) tokEl.value = cfg.token || '';
  const on = !!(cfg.enabled && cfg.gasUrl);
  if (tg) { tg.dataset.on = on ? '1' : '0'; tg.style.background = on ? '#059669' : 'var(--border)'; }
  if (kn) kn.style.transform = on ? 'translateX(20px)' : 'translateX(0)';
  if (lb) lb.textContent = on ? 'ON（クラウド同期する）' : 'OFF（ローカルのみ）';
  _cldBadge();
}

// ═══════════════════════════════════════════════
//  AI呼び出し（生テキストを返す共通関数。GAS経由）
// ═══════════════════════════════════════════════
async function callAIRaw(systemPrompt, userContent, maxTokens) {
  // AI専用GAS（Anthropic中継）を使用。AI設定カードで上書き可。
  const aiUrl = localStorage.getItem('miwa_faq_ai_url') || GAS_URL;
  const useGas = !!aiUrl;
  const endpoint = useGas ? aiUrl : 'https://api.anthropic.com/v1/messages';
  const body = {
    model: 'claude-haiku-4-5',
    max_tokens: maxTokens || 1500,
    system: systemPrompt,
    messages: [{ role: 'user', content: userContent }]
  };
  const aiToken = localStorage.getItem('miwa_faq_ai_token') || '';
  if (useGas && aiToken) body.token = aiToken;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': useGas ? 'text/plain;charset=utf-8' : 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error?.message || err.error || `API Error ${response.status}`);
  }
  const data = await response.json();
  if (data.error) throw new Error(typeof data.error === 'string' ? data.error : (data.error.message || 'APIエラー'));
  return data.content?.find(c => c.type === 'text')?.text || '';
}

// ═══════════════════════════════════════════════
//  ページネーション
// ═══════════════════════════════════════════════
function renderPagination(page, total, totalPages, setFn) {
  if (totalPages <= 1) return '';
  const start = page * PAGE_SIZE + 1;
  const end = Math.min((page + 1) * PAGE_SIZE, total);
  return `<div class="faq-pagination">
    <button class="btn btn-sm btn-outline" onclick="${setFn}(${page - 1})" ${page === 0 ? 'disabled' : ''}>&larr; 前へ</button>
    <span class="faq-page-info">${start}〜${end} / 全${total}件</span>
    <button class="btn btn-sm btn-outline" onclick="${setFn}(${page + 1})" ${page >= totalPages - 1 ? 'disabled' : ''}>次へ &rarr;</button>
  </div>`;
}
function setFaqLogPage(n) { _logPage = n; renderFaqLog(); }
function setUAPage(n)     { _uaPage  = n; renderUnanswered(); }
function setKBPage(n)     { _kbPage  = n; renderKB(); }

// ═══════════════════════════════════════════════
//  未回答リスト
// ═══════════════════════════════════════════════
function renderUnanswered() {
  const list = document.getElementById('ua-list');
  const badge = document.getElementById('ua-badge');
  if (!list) return;
  const pending = unansweredList.filter(u => !u.answered);

  if (unansweredList.length === 0) {
    list.innerHTML = '<div class="kb-empty">未回答の質問はありません ✨</div>';
    if (badge) badge.style.display = 'none';
    return;
  }

  if (badge) {
    badge.textContent = pending.length;
    badge.style.display = pending.length > 0 ? 'inline-flex' : 'none';
  }

  const totalUAPages = Math.ceil(unansweredList.length / PAGE_SIZE);
  if (_uaPage >= totalUAPages) _uaPage = Math.max(0, totalUAPages - 1);
  const sortedUA = [...unansweredList].sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
  const pagedUA = sortedUA.slice(_uaPage * PAGE_SIZE, (_uaPage + 1) * PAGE_SIZE);

  list.innerHTML = pagedUA.map(item => `
    <div class="ua-item ${item.answered ? 'ua-answered' : ''}" id="ua-${item.id}">
      <div class="ua-item-head">
        <div class="ua-item-info">
          <div class="ua-item-q">${escHtml(item.q)}</div>
          <div class="ua-item-meta">${item.addedAt}${item.answered ? ' · ✅ 回答済み・知識化済み' : ''}</div>
        </div>
        ${!item.answered ? `
          <button class="btn btn-sm btn-success" onclick="toggleUAForm(${item.id})">回答して知識化</button>
          <button class="btn btn-sm btn-outline" onclick="deleteUA(${item.id})" style="color:#dc2626;border-color:#fecaca;margin-left:4px">🗑 削除</button>
        ` : `
          <button class="btn btn-sm btn-outline" onclick="deleteUA(${item.id})" style="color:#dc2626;border-color:#fecaca">🗑 削除</button>
        `}
      </div>
      <div class="ua-answer-form" id="ua-form-${item.id}">
        <div id="ua-drop-${item.id}"
          ondragover="event.preventDefault();this.style.borderColor='#059669'"
          ondragleave="this.style.borderColor='#d1fae5'"
          ondrop="onDropDoc(event,${item.id})"
          style="border:2px dashed #d1fae5;border-radius:8px;padding:8px 12px;font-size:12px;color:var(--text-muted);text-align:center;margin-bottom:6px;cursor:copy">
          📄 知識資料をここにドラッグ＆ドロップで内容を挿入
        </div>
        <label style="font-size:12px;font-weight:600;color:var(--success)">回答内容</label>
        <textarea class="form-textarea" id="ua-a-${item.id}" placeholder="この質問への正しい回答を入力..."></textarea>
        <label style="font-size:12px;font-weight:600;color:var(--success)">カテゴリ（任意）</label>
        <input class="form-input" id="ua-cat-${item.id}" placeholder="例：受付・料金・素材確認">
        <label style="font-size:12px;font-weight:600;color:var(--success)">参考画像URL（任意・最大5枚・改行かカンマ区切り）</label>
        <textarea class="form-textarea" id="ua-img-${item.id}" placeholder="https://..." style="min-height:48px"></textarea>
        <div id="ua-dup-${item.id}"></div>
        <div class="form-row">
          <button class="btn btn-success btn-sm" onclick="approveAnswer(${item.id})">✅ 知識ベースに追加</button>
          <button class="btn btn-outline btn-sm" onclick="toggleUAForm(${item.id})">キャンセル</button>
        </div>
      </div>
    </div>
  `).join('') + renderPagination(_uaPage, unansweredList.length, totalUAPages, 'setUAPage');
}

function toggleUAForm(id) {
  const form = document.getElementById(`ua-form-${id}`);
  if (form) form.classList.toggle('open');
}

function approveAnswer(id) {
  const item = unansweredList.find(u => u.id === id);
  if (!item) return;
  const a = document.getElementById(`ua-a-${id}`).value.trim();
  if (!a) { alert('回答内容を入力してください'); return; }
  if (!_uaDup[id]) {
    const dup = findSimilarKnowledge(item.q);
    if (dup) { _uaDup[id] = dup; renderUaDupWarning(id, dup); return; }
  }
  commitApproveAnswer(id, 'new');
}

let _uaDup = {};
function renderUaDupWarning(id, dup) {
  const el = document.getElementById(`ua-dup-${id}`);
  if (!el) return;
  const ex = dup.item;
  const exPreview = escHtml((ex.a || '').replace(/【.*?】/g, '').replace(/\n/g, ' ').slice(0, 80));
  el.innerHTML = `<div class="dup-warn">
    <div class="dup-warn-title">⚠️ 既存の知識と似ています（類似度${dup.score}%）</div>
    <div class="dup-compare">
      <div style="color:var(--text-muted);margin-bottom:2px">既存（旧）：</div>
      <div style="font-weight:600">${escHtml(ex.q)}</div>
      <div style="color:var(--text-sub)">${exPreview}…</div>
      <div style="color:var(--text-muted);font-size:11px;margin-top:3px">追加日: ${escHtml(ex.addedAt || '—')}｜カテゴリ: ${escHtml(ex.category || '—')}</div>
    </div>
    <div style="color:var(--text-sub)">どう扱いますか？</div>
    <div class="dup-actions">
      <button class="sel-separate" onclick="commitApproveAnswer(${id},'new')">＋ 別物として追加</button>
      <button onclick="commitApproveAnswer(${id},'overwrite')">↻ 上書き更新（既存を置き換え）</button>
      <button onclick="cancelUaDup(${id})">キャンセル</button>
    </div>
  </div>`;
}
function cancelUaDup(id) {
  delete _uaDup[id];
  const el = document.getElementById(`ua-dup-${id}`); if (el) el.innerHTML = '';
}
function commitApproveAnswer(id, decision) {
  const item = unansweredList.find(u => u.id === id);
  if (!item) return;
  const a = document.getElementById(`ua-a-${id}`).value.trim();
  const cat = document.getElementById(`ua-cat-${id}`).value.trim();
  const imgs = parseImageUrls(document.getElementById(`ua-img-${id}`).value);
  if (!a) { alert('回答内容を入力してください'); return; }

  const dup = _uaDup[id];
  if (decision === 'overwrite' && dup) {
    const target = knowledgeBase.find(k => k.id === dup.item.id);
    if (target) {
      target.q = item.q; target.a = a;
      target.category = cat || target.category || '未分類';
      if (imgs.length) target.images = imgs;
      target.source = '未回答リストから追加（更新）';
      target.addedAt = nowStr();
    }
  } else {
    const newKb = {
      id: newKbId(), q: item.q, a,
      category: cat || '未分類', source: '未回答リストから追加',
      images: imgs, addedAt: nowStr()
    };
    knowledgeBase.push(newKb);
  }

  delete _uaDup[id];
  item.answered = true;
  // 回答済みはクラウド同期後も未回答リストに戻らないよう抑制
  _suppressedUAQuestions.add((item.q || '').trim());
  saveSuppressedUAQuestions();
  persistFaq();
  renderUnanswered();
  renderKB();
  updateStats();

  const el = document.getElementById(`ua-${id}`);
  if (el) el.style.background = '#ecfdf5';
}

function deleteUA(id) {
  if (!confirm('この質問を未回答リストから削除しますか？')) return;
  // id は string / number 混在の可能性があるため String() で統一比較
  const item = unansweredList.find(u => String(u.id) === String(id));
  if (item) {
    const q = (item.q || '').trim();
    // 質問テキストで永続抑制（ts不一致でも再追加されない）
    _suppressedUAQuestions.add(q);
    saveSuppressedUAQuestions();
    // 対応するfaqLogエントリも不要マーク
    faqLog.forEach(r => {
      if ((r.q || '').trim() === q && !r.answered) {
        _needlessLogIds.add(logRowId(r));
      }
    });
    saveNeedlessLogIds();
  }
  unansweredList = unansweredList.filter(u => String(u.id) !== String(id));
  persistFaq(); renderUnanswered(); renderFaqLog(); updateStats();
}

// 未回答を手動で1件追加（管理画面の手入力用）
function addUnansweredManual() {
  const el = document.getElementById('ua-manual-input');
  const q = (el?.value || '').trim();
  if (!q) return;
  if (unansweredList.find(u => u.q === q)) { alert('同じ質問がすでに未回答リストにあります'); el.value = ''; return; }
  const newUa = { id: newKbId(), q, addedAt: nowStr(), answered: false };
  unansweredList.unshift(newUa);
  el.value = '';
  persistFaq();
  renderUnanswered();
  updateStats();
  // persistFaq()内のcloudReplaceAllで未回答リストが同期される
}

// ── 長文チャンク分割 ──────────────────────────────────────────
function splitIntoChunks(text, maxLen = 1400) {
  // 段落・見出し・改行で区切ってから結合してチャンク化
  const lines = text.split(/\n/);
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    // 見出し行（第1条 / 第○章 / ●● など）でも区切る
    const isHeading = /^(第\d|\d+\.|第[一二三四五六七八九十百]+|[●◆■▶【]|={3,})/.test(line.trim());
    if ((cur.length + line.length > maxLen && cur.length > 100) || (isHeading && cur.length > 300)) {
      chunks.push(cur.trim());
      cur = '';
    }
    cur += line + '\n';
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks.filter(c => c.length > 20);
}

// ── 堅牢なJSONパーサー ────────────────────────────────────────
function robustParseJsonArray(raw) {
  // 1. コードフェンス除去
  let text = raw.trim()
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/\n?```$/i, '')
    .trim();
  // 2. [ 〜 ] 抽出
  const s = text.indexOf('['), e = text.lastIndexOf(']');
  if (s !== -1 && e !== -1) text = text.slice(s, e + 1);
  // 3. 末尾が不完全な場合（途中切れ）は最後の完全なオブジェクトまで切り詰め
  try {
    return JSON.parse(text);
  } catch(e1) {
    const last = text.lastIndexOf('},');
    if (last > 0) {
      try { return JSON.parse(text.slice(0, last + 1) + ']'); } catch(e2) {}
    }
    throw new Error('JSONパース失敗: ' + (e1.message || e1));
  }
}

// ── 資料一括取り込み ────────────────────────────────────────────
let importCandidates = [];

function existingCategories() {
  return [...new Set(knowledgeBase.map(k => k.category).filter(Boolean))];
}

// 質問文ベースの類似既存知識を探す（重複検出用）
// 2文字bigramのDice係数で類似度(0〜1)を算出し、しきい値以上を「類似」と判定する
// （以前は「部分文字列を含むか」で+40点、短い共通部分文字列でも加点する方式で、
// 　助詞や短い共通語だけでもすぐ閾値を超えてしまい判定が甘すぎた）
function _kbBigrams(s) {
  const arr = [];
  for (let i = 0; i < s.length - 1; i++) arr.push(s.slice(i, i + 2));
  return arr;
}
function _kbDiceSim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = _kbBigrams(a), B = _kbBigrams(b);
  if (A.length === 0 || B.length === 0) return 0;
  const bCount = {};
  B.forEach(g => { bCount[g] = (bCount[g] || 0) + 1; });
  let inter = 0;
  A.forEach(g => { if (bCount[g] > 0) { inter++; bCount[g]--; } });
  return (2 * inter) / (A.length + B.length);
}
const KB_SIMILARITY_THRESHOLD = 0.55; // bigram一致率がこれ以上で「似ている」と判定（55%）
function findSimilarKnowledge(question) {
  const q = (question || '').replace(/[？。、！\s]/g, '').toLowerCase();
  if (!q) return null;
  let best = null, bestSim = 0;
  for (const item of knowledgeBase) {
    const qT = (item.q || '').replace(/[？。、！\s]/g, '').toLowerCase();
    const sim = _kbDiceSim(q, qT);
    if (sim > bestSim) { bestSim = sim; best = item; }
  }
  return bestSim >= KB_SIMILARITY_THRESHOLD ? { item: best, score: Math.round(bestSim * 100) } : null;
}

// 「AIで仕分け」
async function bulkSort() {
  const src = document.getElementById('import-src').value.trim();
  if (!src) { alert('資料テキストを貼り付けてください'); return; }

  const btn = document.getElementById('import-btn');
  const result = document.getElementById('import-result');
  btn.disabled = true;

  const cats = existingCategories();
  const systemPrompt = `あなたはクリーニング店「クリーニングみわ」の知識ベース編集アシスタントです。
渡された資料テキストを、社内FAQ用の「知識候補」に分解してください。

【ルール】
- 1つの話題ごとに1件の候補に分ける
- 各候補は次の項目を持つ：
  - question：受付・工場スタッフが実際に聞きそうな質問文
  - knowledge：事実・基準・理由
  - procedure：受付や処理での手順（資料に無ければ空文字 ""）
  - proposal：お客様への提案（資料に無ければ空文字 ""）
  - category：カテゴリ
- categoryは可能な限り既存カテゴリから選ぶ。合うものが無いときだけ新しいカテゴリ名を付ける
- 資料に書かれていないことは創作しない。手順・提案が無ければ空文字にする
- 既存カテゴリ一覧：${cats.join('、') || '（まだ無し）'}

【出力形式】
JSONの配列だけを返す。前置き・説明・コードフェンス(\`\`\`)は絶対に付けない。
[{"question":"...","knowledge":"...","procedure":"...","proposal":"...","category":"..."}]`;

  const chunks = splitIntoChunks(src);
  const total = chunks.length;
  let allCandidates = [];
  let errors = [];

  const setProgress = (done, msg) => {
    result.innerHTML = `
      <div style="font-size:13px;color:var(--text-sub);margin-bottom:10px">${msg}</div>
      <div style="background:#e2e8f0;border-radius:6px;height:8px;overflow:hidden">
        <div style="height:100%;background:var(--primary);border-radius:6px;transition:width .3s;width:${Math.round(done/total*100)}%"></div>
      </div>
      <div style="font-size:11.5px;color:var(--text-muted);margin-top:6px">チャンク ${done}/${total}</div>`;
  };

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    btn.textContent = `⏳ 処理中 ${i+1}/${total}`;
    setProgress(i, `AIが資料を読んでいます…（${i+1}/${total} チャンク）`);
    try {
      const raw = await callAIRaw(systemPrompt, chunk, 3500);
      const arr = robustParseJsonArray(raw);
      allCandidates = allCandidates.concat(arr);
    } catch(err) {
      errors.push(`チャンク${i+1}: ${err.message}`);
    }
  }

  btn.disabled = false;
  btn.textContent = '🪄 AIで仕分け';

  if (allCandidates.length === 0) {
    result.innerHTML = `<div class="dup-warn">
      <div class="dup-warn-title">⚠️ 仕分けに失敗しました</div>
      <div>${errors.map(escHtml).join('<br>')}</div>
      <div style="margin-top:6px;color:var(--text-muted)">資料が短すぎるか、形式が想定外の可能性があります。</div>
    </div>`;
    return;
  }

  importCandidates = allCandidates.map((c, i) => {
    const q = c.question || '';
    const dup = findSimilarKnowledge(q);
    return {
      id: 'imp' + i,
      q,
      knowledge: c.knowledge || '',
      procedure: c.procedure || '',
      proposal: c.proposal || '',
      category: c.category || '未分類',
      image: '',
      catMode: cats.includes(c.category) ? 'existing' : (c.category ? 'new' : 'existing'),
      dup,
      decision: 'new'
    };
  });

  if (errors.length) {
    result.innerHTML = `<div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;font-size:12px;color:#92400e;margin-bottom:10px">
      ⚠️ ${errors.length}チャンクで取込エラーが発生しましたが、残り${allCandidates.length}件は取込成功しました。<br>${errors.map(escHtml).join('<br>')}
    </div>`;
  }

  renderImport();
}

// 編集中のDOM値を状態へ反映（再描画前に呼ぶ）
function syncImportFromDom() {
  for (const c of importCandidates) {
    const get = (suf) => { const el = document.getElementById(`${suf}-${c.id}`); return el ? el.value : undefined; };
    const q = get('imp-q'); if (q !== undefined) c.q = q;
    const k = get('imp-k'); if (k !== undefined) c.knowledge = k;
    const p = get('imp-p'); if (p !== undefined) c.procedure = p;
    const b = get('imp-b'); if (b !== undefined) c.proposal = b;
    const img = get('imp-img'); if (img !== undefined) c.image = img;
    if (c.catMode === 'new') { const cn = get('imp-catnew'); if (cn !== undefined) c.category = cn; }
    else { const cs = get('imp-cat'); if (cs !== undefined && cs !== '__new__') c.category = cs; }
  }
}

function renderImport() {
  const result = document.getElementById('import-result');
  const active = importCandidates.filter(c => c.decision !== 'discard');
  if (importCandidates.length === 0) { result.innerHTML = ''; return; }

  const cats = existingCategories();

  let html = `<div class="import-summary">
    <span style="color:var(--primary)">✨ ${importCandidates.length}件の知識候補に仕分けしました</span>
    <span style="font-size:12px;color:var(--text-muted);font-weight:400">確認・修正してから追加してください</span>
  </div>`;

  importCandidates.forEach((c, idx) => {
    const discarded = c.decision === 'discard';
    if (discarded) {
      html += `<div class="import-candidate" style="opacity:.55">
        <div class="import-cand-head">
          <span class="import-badge">候補 ${idx + 1}</span>
          <span style="flex:1;font-size:13px;color:var(--text-muted)">🗑 破棄予定：${escHtml(c.q)}</span>
          <button class="btn btn-sm btn-outline" onclick="setDecision('${c.id}','new')">戻す</button>
        </div>
      </div>`;
      return;
    }

    let dupHtml = '';
    if (c.dup) {
      const ex = c.dup.item;
      const exPreview = escHtml((ex.a || '').replace(/【.*?】/g, '').replace(/\n/g, ' ').slice(0, 80));
      dupHtml = `<div class="dup-warn">
        <div class="dup-warn-title">⚠️ 既存の知識と似ています（類似度${c.dup.score}%）</div>
        <div class="dup-compare">
          <div style="color:var(--text-muted);margin-bottom:2px">既存（旧）：</div>
          <div style="font-weight:600">${escHtml(ex.q)}</div>
          <div style="color:var(--text-sub)">${exPreview}…</div>
          <div style="color:var(--text-muted);font-size:11px;margin-top:3px">追加日: ${escHtml(ex.addedAt || '—')}｜カテゴリ: ${escHtml(ex.category || '—')}</div>
        </div>
        <div style="color:var(--text-sub)">どう扱いますか？</div>
        <div class="dup-actions">
          <button class="${c.decision === 'overwrite' ? 'sel-overwrite' : ''}" onclick="setDecision('${c.id}','overwrite')">↻ 上書き更新（新で置き換え）</button>
          <button class="${c.decision === 'new' ? 'sel-separate' : ''}" onclick="setDecision('${c.id}','new')">＋ 別物として追加</button>
          <button class="${c.decision === 'discard' ? 'sel-discard' : ''}" onclick="setDecision('${c.id}','discard')">🗑 この候補を破棄</button>
        </div>
      </div>`;
    }

    const catOptions = cats.map(cat =>
      `<option value="${escHtml(cat)}" ${c.catMode === 'existing' && c.category === cat ? 'selected' : ''}>${escHtml(cat)}</option>`
    ).join('');
    const catSelect = c.catMode === 'new'
      ? `<input class="form-input" id="imp-catnew-${c.id}" value="${escHtml(c.category)}" placeholder="新しいカテゴリ名">
         <div style="margin-top:3px"><button class="btn btn-sm btn-outline" onclick="setCatMode('${c.id}','existing')">既存から選ぶ</button></div>`
      : `<select class="form-input" id="imp-cat-${c.id}" onchange="onCatChange('${c.id}',this.value)">
           ${catOptions}
           <option value="__new__">＋ 新しいカテゴリ…</option>
         </select>`;

    html += `<div class="import-candidate">
      <div class="import-cand-head">
        <span class="import-badge">候補 ${idx + 1}</span>
        <input class="form-input" id="imp-q-${c.id}" value="${escHtml(c.q)}" style="flex:1;font-weight:600" placeholder="質問文">
        <button class="btn btn-outline import-del" onclick="setDecision('${c.id}','discard')" title="破棄">✕</button>
      </div>
      ${dupHtml}
      <div class="import-field">
        <label class="lbl-k">📘 知識</label>
        <textarea class="form-textarea" id="imp-k-${c.id}" style="min-height:44px">${escHtml(c.knowledge)}</textarea>
      </div>
      <div class="import-field">
        <label class="lbl-p">🛠 対応手順<span style="font-weight:400;color:var(--text-muted)">（無ければ空欄でOK）</span></label>
        <textarea class="form-textarea" id="imp-p-${c.id}" style="min-height:44px">${escHtml(c.procedure)}</textarea>
      </div>
      <div class="import-field">
        <label class="lbl-b">💡 ベスト提案<span style="font-weight:400;color:var(--text-muted)">（無ければ空欄でOK）</span></label>
        <textarea class="form-textarea" id="imp-b-${c.id}" style="min-height:44px">${escHtml(c.proposal)}</textarea>
      </div>
      <div class="import-cat-row">
        <div>
          <label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:3px">カテゴリ</label>
          ${catSelect}
        </div>
        <div>
          <label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:3px">画像URL（任意）</label>
          <input class="form-input" id="imp-img-${c.id}" value="${escHtml(c.image)}" placeholder="https://...">
        </div>
      </div>
    </div>`;
  });

  html += `<div class="form-row" style="margin-top:6px;align-items:center">
    <button class="btn btn-primary btn-sm" onclick="commitImport()">✅ ${active.length}件を知識ベースに追加</button>
    <button class="btn btn-outline btn-sm" onclick="clearImport()">すべて破棄</button>
    <span style="font-size:12px;color:var(--text-muted);margin-left:4px">追加後はFAQですぐ回答に使われます</span>
  </div>`;

  result.innerHTML = html;
}

function setDecision(id, decision) {
  syncImportFromDom();
  const c = importCandidates.find(x => x.id === id);
  if (c) c.decision = decision;
  renderImport();
}

function onCatChange(id, val) {
  syncImportFromDom();
  const c = importCandidates.find(x => x.id === id);
  if (!c) return;
  if (val === '__new__') { c.catMode = 'new'; c.category = ''; }
  else { c.category = val; }
  renderImport();
}

function setCatMode(id, mode) {
  syncImportFromDom();
  const c = importCandidates.find(x => x.id === id);
  if (c) c.catMode = mode;
  renderImport();
}

function buildAnswerField(c) {
  const parts = [];
  if (c.knowledge && c.knowledge.trim()) parts.push('【知識】\n' + c.knowledge.trim());
  if (c.procedure && c.procedure.trim()) parts.push('【対応手順】\n' + c.procedure.trim());
  if (c.proposal && c.proposal.trim()) parts.push('【ベスト提案】\n' + c.proposal.trim());
  return parts.join('\n');
}

function commitImport() {
  syncImportFromDom();
  const toAdd = importCandidates.filter(c => c.decision !== 'discard');
  if (toAdd.length === 0) { alert('追加する候補がありません'); return; }

  let added = 0, updated = 0;
  for (const c of toAdd) {
    if (!c.q.trim()) continue;
    const a = buildAnswerField(c);
    const imgs = parseImageUrls(c.image);

    if (c.decision === 'overwrite' && c.dup) {
      const target = knowledgeBase.find(k => k.id === c.dup.item.id);
      if (target) {
        target.q = c.q.trim();
        target.a = a;
        target.category = c.category || '未分類';
        if (imgs.length) target.images = imgs;
        target.source = '一括取り込み（更新）';
        target.addedAt = nowStr();
        updated++;
        continue;
      }
    }
    knowledgeBase.push({
      id: newKbId(), q: c.q.trim(), a,
      category: c.category || '未分類', source: '一括取り込み',
      images: imgs, addedAt: nowStr()
    });
    added++;
  }

  importCandidates = [];
  document.getElementById('import-src').value = '';
  document.getElementById('import-result').innerHTML =
    `<div class="dup-warn" style="background:var(--success-light);border-color:#a7f3d0">
      <div class="dup-warn-title" style="color:var(--success)">✅ 取り込み完了</div>
      <div>新規追加 ${added}件${updated ? ` ／ 上書き更新 ${updated}件` : ''} を知識ベースに反映しました。</div>
    </div>`;
  persistFaq();
  renderKB();
  updateStats();
  // クラウドへ一括添加
  const cloudNewItems = toAdd.filter(c => c.decision !== 'discard' && c.decision !== 'overwrite').map(c => knowledgeBase[knowledgeBase.length - toAdd.filter(x => x.decision !== 'discard').indexOf(c) - 1]).filter(Boolean);
  const cloudUpdItems = toAdd.filter(c => c.decision === 'overwrite' && c.dup);
}

function clearImport() {
  importCandidates = [];
  document.getElementById('import-src').value = '';
  document.getElementById('import-result').innerHTML = '';
}

// ═══════════════════════════════════════════════
//  知識ベース管理
// ═══════════════════════════════════════════════
let kbFilter = 'all'; // all | approved | unapproved
const PAGE_SIZE = 7;
let _logPage = 0, _uaPage = 0, _kbPage = 0;
function isAdmin() { return !!(window.MiwaAuth && window.MiwaAuth.isAdmin && window.MiwaAuth.isAdmin()); }
function setKbFilter(f) { kbFilter = f; _kbPage = 0; renderKB(); }
function renderKB() {
  const list = document.getElementById('kb-list');
  if (!list) return;
  const searchVal = document.getElementById('kb-search')?.value.toLowerCase() || '';
  const items = knowledgeBase.filter(item => {
    const matchSearch = !searchVal ||
      item.q.toLowerCase().includes(searchVal) ||
      item.a.toLowerCase().includes(searchVal) ||
      (item.category || '').toLowerCase().includes(searchVal);
    const matchFilter = kbFilter === 'approved' ? !!item.approved :
                        kbFilter === 'unapproved' ? !item.approved : true;
    return matchSearch && matchFilter;
  });

  // KBフィルタチップ更新
  document.querySelectorAll('#kb-filter-chips .kb-chip').forEach(c => {
    c.classList.toggle('active', c.dataset.f === kbFilter);
  });

  if (items.length === 0) {
    list.innerHTML = '<div class="kb-empty">該当する知識がありません</div>';
    return;
  }

  const totalKBPages = Math.ceil(items.length / PAGE_SIZE);
  if (_kbPage >= totalKBPages) _kbPage = Math.max(0, totalKBPages - 1);
  const sortedKB = [...items].sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
  const pagedKB = sortedKB.slice(_kbPage * PAGE_SIZE, (_kbPage + 1) * PAGE_SIZE);

  list.innerHTML = pagedKB.map(item => {
    const approvedBadge = item.approved
      ? '<span style="display:inline-flex;align-items:center;gap:3px;background:#dcfce7;color:#166534;font-size:11px;font-weight:700;padding:2px 8px;border-radius:20px;margin-left:6px">✅ 承認済み</span>'
      : '';
    const isEditing = editingKBId === item.id;

    const viewHtml =
      mdToHtml(item.a) +
      imagesHtml([item]) +
      '<div class="kb-item-source">出典: ' + escHtml(item.source || '—') + ' | 追加日: ' + escHtml(item.addedAt || '—') +
      ((item.images||[]).length ? ' | 🖼 画像' + item.images.length + '枚' : '') +
      (item.approved ? ' | 承認: ' + escHtml(item.approvedAt||'') : '') + '</div>' +
      '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
        '<button class="btn btn-sm btn-outline" onclick="editKB(' + item.id + ')">✏️ 編集</button>' +
        '<button class="btn btn-sm btn-outline" onclick="deleteKB(' + item.id + ')">🗑 削除</button>' +
        '<button class="btn btn-sm" onclick="approveKB(' + item.id + ')" style="' +
          (item.approved ? 'background:#dcfce7;color:#166534;border:1px solid #a7f3d0' : 'background:#f3f4f6;color:var(--text-sub);border:1px solid var(--border)') + '">' +
          (item.approved ? '✅ 承認済み（取消）' : '　承認する　') +
        '</button>' +
      '</div>';

    const editHtml =
      '<div style="display:flex;flex-direction:column;gap:10px;padding:4px 0">' +
        '<div><label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:3px">質問・キーワード</label>' +
        '<input class="form-input" id="edit-q-' + item.id + '" value="' + escHtml(item.q) + '" style="width:100%"></div>' +
        '<div><label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:3px">回答内容</label>' +
        '<textarea class="form-textarea" id="edit-a-' + item.id + '" style="min-height:80px">' + escHtml(item.a) + '</textarea></div>' +
        '<div style="display:flex;gap:10px">' +
          '<div style="flex:1"><label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:3px">カテゴリ</label>' +
          '<input class="form-input" id="edit-cat-' + item.id + '" value="' + escHtml(item.category||'') + '"></div>' +
          '<div style="flex:1"><label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:3px">出典メモ</label>' +
          '<input class="form-input" id="edit-src-' + item.id + '" value="' + escHtml(item.source||'') + '"></div>' +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
          '<button class="btn btn-sm btn-primary" onclick="saveEditKB(' + item.id + ')">💾 保存</button>' +
          '<button class="btn btn-sm btn-outline" onclick="cancelEditKB()">キャンセル</button>' +
        '</div>' +
      '</div>';

    return '<div class="kb-item">' +
      '<div class="kb-item-head" onclick="' + (isEditing ? '' : 'toggleKB(' + item.id + ')') + '" style="' + (isEditing ? 'cursor:default' : '') + '">' +
        '<div class="kb-item-q">' +
          '<span class="kb-tag">' + escHtml(item.category || '未分類') + '</span>' +
          approvedBadge +
          escHtml(item.q) +
        '</div>' +
        '<span style="color:var(--text-muted);font-size:12px">' + (isEditing ? '✏️' : '▼') + '</span>' +
      '</div>' +
      '<div class="kb-item-body ' + (isEditing ? 'open' : '') + '" id="kb-body-' + item.id + '">' +
        (isEditing ? editHtml : viewHtml) +
      '</div>' +
    '</div>';
  }).join('') + renderPagination(_kbPage, items.length, totalKBPages, 'setKBPage');
}

function toggleKB(id) {
  const body = document.getElementById(`kb-body-${id}`);
  if (body) body.classList.toggle('open');
}

function deleteKB(id) {
  if (!confirm('この知識を削除しますか？')) return;
  knowledgeBase = knowledgeBase.filter(k => Number(k.id) !== Number(id) && k.id !== id);
  if (editingKBId === id) editingKBId = null;
  persistFaq();
  renderKB();
  updateStats();
}

function editKB(id) {
  id = Number(id) || id;
  editingKBId = id;
  // 開いていなければ開く
  const body = document.getElementById('kb-body-' + id);
  if (body && !body.classList.contains('open')) body.classList.add('open');
  renderKB();
  setTimeout(() => { const el = document.getElementById('edit-q-' + id); if (el) el.focus(); }, 50);
}

function cancelEditKB() {
  editingKBId = null;
  renderKB();
}

function saveEditKB(id) {
  const item = knowledgeBase.find(k => k.id === id);
  if (!item) return;
  const q   = (document.getElementById('edit-q-'   + id)?.value || '').trim();
  const a   = (document.getElementById('edit-a-'   + id)?.value || '').trim();
  const cat = (document.getElementById('edit-cat-' + id)?.value || '').trim();
  const src = (document.getElementById('edit-src-' + id)?.value || '').trim();
  if (!q || !a) { alert('質問と回答は必須です'); return; }
  item.q = q;
  item.a = a;
  item.category = cat || '未分類';
  if (src) item.source = src;
  editingKBId = null;
  persistFaq();
  renderKB();
  updateStats();
}

function approveKB(id) {
  id = Number(id) || id;
  const item = knowledgeBase.find(k => Number(k.id) === Number(id) || k.id === id);
  if (!item) return;
  item.approved = !item.approved;
  if (item.approved) item.approvedAt = nowStr();
  else delete item.approvedAt;
  persistFaq();
  renderKB();
}

let addFormOpen = false;
function toggleAddForm() {
  addFormOpen = !addFormOpen;
  document.getElementById('add-form-wrap').style.display = addFormOpen ? 'block' : 'none';
  if (addFormOpen) renderNewImgPreview();
}

// ── ファイル添付（画像・PDF を GAS 経由で Drive へアップロード）──────────
async function uploadFaqFile(inputEl) {
  const file = inputEl.files && inputEl.files[0];
  if (!file) return;
  const cfg = loadCloudCfg();
  if (!DEFAULT_KB_GAS) { alert('FAQ知識ベース管理APIのURLが未設定です'); inputEl.value=''; return; }
  const MAXMB = 15;
  if (file.size > MAXMB*1024*1024) { alert('ファイルが大きすぎます（最大'+MAXMB+'MB）'); inputEl.value=''; return; }
  const statusEl = document.getElementById('upload-status');
  const setStatus = (t) => { if(statusEl){ statusEl.style.display='inline'; statusEl.textContent=t; } };
  setStatus('⏳ アップロード中… ' + file.name);
  try {
    const dataUrl = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result); fr.onerror = rej;
      fr.readAsDataURL(file);
    });
    const base64 = String(dataUrl).split(',')[1];
    const res = await fetch(DEFAULT_KB_GAS, {
      method:'POST', redirect:'follow', headers:{'Content-Type':'text/plain;charset=utf-8'},
      body: JSON.stringify({ action:'uploadFile', name:file.name, mimeType:file.type, data:base64 })
    });
    const data = await res.json();
    if (!data || !data.ok) throw new Error((data && (data.error||data.message)) || '失敗');
    const isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name);
    const tagged = data.viewUrl + (isPdf ? '#pdf' : '#img');
    const ta = document.getElementById('new-img');
    ta.value = (ta.value.trim() ? ta.value.trim()+'\n' : '') + tagged;
    renderNewImgPreview();
    setStatus('✅ 追加しました: ' + file.name);
  } catch(e) {
    setStatus('⚠️ ' + e.message);
    alert('アップロード失敗: ' + e.message);
  } finally {
    inputEl.value = '';
    setTimeout(()=>{ if(statusEl) statusEl.style.display='none'; }, 4000);
  }
}

// Driveリンクから fileId / PDF判定を抽出（未該当は null）
function faqDriveInfo(url) {
  const u = String(url||'');
  const m = u.match(/\/file\/d\/([-\w]{20,})/) || u.match(/[?&]id=([-\w]{20,})/);
  if (!m) return null;
  return { fileId: m[1], isPdf: /#pdf/i.test(u) || /\.pdf/i.test(u) };
}

// 追加フォームの画像・PDFプレビュー（サムネイル＋削除）
function renderNewImgPreview() {
  const wrap = document.getElementById('new-img-preview');
  if (!wrap) return;
  const urls = parseImageUrls(document.getElementById('new-img').value);
  if (!urls.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = urls.slice(0,5).map((u, i) => {
    const d = faqDriveInfo(u);
    const thumb = d ? ('https://drive.google.com/thumbnail?id='+d.fileId+'&sz=w400') : u;
    const badge = (d && d.isPdf) ? '<span style="position:absolute;top:2px;left:2px;background:#dc2626;color:#fff;font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px">PDF</span>' : '';
    return '<div style="position:relative;width:64px;height:64px;border-radius:8px;overflow:hidden;border:1px solid var(--border);background:#f3f4f6">'
      + '<img src="'+thumb.replace(/"/g,'&quot;')+'" style="width:100%;height:100%;object-fit:cover" onerror="this.style.opacity=.3">'
      + badge
      + '<button onclick="removeNewImg('+i+')" title="削除" style="position:absolute;top:2px;right:2px;width:18px;height:18px;border:none;border-radius:50%;background:rgba(0,0,0,.6);color:#fff;font-size:12px;line-height:1;cursor:pointer;padding:0">×</button>'
      + '</div>';
  }).join('');
}
function removeNewImg(i) {
  const urls = parseImageUrls(document.getElementById('new-img').value);
  urls.splice(i, 1);
  document.getElementById('new-img').value = urls.join('\n');
  renderNewImgPreview();
}

function addKB() {
  const q = document.getElementById('new-q').value.trim();
  const a = document.getElementById('new-a').value.trim();
  if (!q || !a) { alert('質問と回答は必須です'); return; }
  if (!_newKbDup) {
    const dup = findSimilarKnowledge(q);
    if (dup) { _newKbDup = dup; renderNewKbDupWarning(dup); return; }
  }
  commitAddKB('new');
}

let _newKbDup = null;
function renderNewKbDupWarning(dup) {
  const el = document.getElementById('new-dup-warn');
  if (!el) return;
  const ex = dup.item;
  const exPreview = escHtml((ex.a || '').replace(/【.*?】/g, '').replace(/\n/g, ' ').slice(0, 80));
  el.innerHTML = `<div class="dup-warn">
    <div class="dup-warn-title">⚠️ 既存の知識と似ています（類似度${dup.score}%）</div>
    <div class="dup-compare">
      <div style="color:var(--text-muted);margin-bottom:2px">既存（旧）：</div>
      <div style="font-weight:600">${escHtml(ex.q)}</div>
      <div style="color:var(--text-sub)">${exPreview}…</div>
      <div style="color:var(--text-muted);font-size:11px;margin-top:3px">追加日: ${escHtml(ex.addedAt || '—')}｜カテゴリ: ${escHtml(ex.category || '—')}</div>
    </div>
    <div style="color:var(--text-sub)">どう扱いますか？</div>
    <div class="dup-actions">
      <button class="sel-separate" onclick="commitAddKB('new')">＋ 別物として追加</button>
      <button onclick="commitAddKB('overwrite')">↻ 上書き更新（既存を置き換え）</button>
      <button onclick="cancelNewKbDup()">キャンセル</button>
    </div>
  </div>`;
}
function cancelNewKbDup() {
  _newKbDup = null;
  const el = document.getElementById('new-dup-warn'); if (el) el.innerHTML = '';
}
function commitAddKB(decision) {
  const q = document.getElementById('new-q').value.trim();
  const a = document.getElementById('new-a').value.trim();
  const cat = document.getElementById('new-cat').value.trim();
  const src = document.getElementById('new-src').value.trim();
  const imgs = parseImageUrls(document.getElementById('new-img').value);
  if (!q || !a) { alert('質問と回答は必須です'); return; }

  if (decision === 'overwrite' && _newKbDup) {
    const target = knowledgeBase.find(k => k.id === _newKbDup.item.id);
    if (target) {
      target.q = q; target.a = a;
      target.category = cat || target.category || '未分類';
      target.source = src || '手動追加（更新）';
      if (imgs.length) target.images = imgs;
      target.addedAt = nowStr();
    }
  } else {
    const addedKb = {
      id: newKbId(), q, a,
      category: cat || '未分類', source: src || '手動追加',
      images: imgs, addedAt: nowStr()
    };
    knowledgeBase.push(addedKb);
  }

  _newKbDup = null;
  const dw = document.getElementById('new-dup-warn'); if (dw) dw.innerHTML = '';
  document.getElementById('new-q').value = '';
  document.getElementById('new-a').value = '';
  document.getElementById('new-cat').value = '';
  document.getElementById('new-src').value = '';
  document.getElementById('new-img').value = '';
  const _pv = document.getElementById('new-img-preview'); if (_pv) _pv.innerHTML = '';
  toggleAddForm();
  persistFaq();
  renderKB();
  updateStats();
}

// ═══════════════════════════════════════════════
//  知識資料ストック（長文資料をそのまま保存して検索参照）
// ═══════════════════════════════════════════════
const FAQ_DOCS_KEY = 'miwa.faq.docs.v1';
let faqDocs = [];

function loadFaqDocs() {
  try { const s=localStorage.getItem(FAQ_DOCS_KEY); if(s) faqDocs=JSON.parse(s); } catch(e){ faqDocs=[]; }
  // polished-cloud.jsx はBabelで非同期ロードされるため、少し待ってから同期
  setTimeout(() => {
    if (faqCloudEnabled()) {
      faqCloudGet('FAQ資料').then(remote => {
        if (Array.isArray(remote) && remote.length) {
          // クラウドにデータあり → ローカルとマージ（クラウド未反映のローカル限定資料を保護）
          const cloudIds = new Set(remote.map(d => String(d.id || '')));
          const localOnly = (faqDocs || []).filter(d => d && !cloudIds.has(String(d.id || '')));
          faqDocs = localOnly.length > 0 ? remote.concat(localOnly) : remote;
          try { localStorage.setItem(FAQ_DOCS_KEY, JSON.stringify(faqDocs)); } catch(e) {}
          if (typeof renderDocs === 'function') renderDocs();
          console.log('[FAQ] 知識資料をクラウドから同期:', faqDocs.length, '件');
          if (localOnly.length > 0) {
            faqCloudReplaceAll('FAQ資料', faqDocs).catch(e => console.warn('FAQ資料マージ後の再送信失敗:', e));
          }
        // クラウドが空の場合は自動プッシュしない（手動で「クラウドへ送信」ボタンを使うこと）
        }
      }).catch(() => {});
    }
  }, 2000); // Babel処理完了を待つ
  return faqDocs;
}
function saveFaqDocs() {
  try { localStorage.setItem(FAQ_DOCS_KEY, JSON.stringify(faqDocs)); } catch(e) {}
  // クラウドにも同期（全端末共有）
  if (faqCloudEnabled()) {
    faqCloudReplaceAll('FAQ資料', faqDocs).catch(e => console.warn('FAQ資料クラウド同期失敗:', e));
  }
}
function addDoc() {
  const title   = (document.getElementById('doc-title')?.value||'').trim();
  const category= (document.getElementById('doc-cat')?.value||'').trim();
  const content = (document.getElementById('doc-content')?.value||'').trim();
  if (!title)   { alert('タイトルを入力してください'); return; }
  if (!content) { alert('内容を入力してください'); return; }
  faqDocs.push({ id:Date.now(), title, category:category||'未分類', content, addedAt:new Date().toISOString().slice(0,10) });
  saveFaqDocs();
  document.getElementById('doc-title').value='';
  document.getElementById('doc-cat').value='';
  document.getElementById('doc-content').value='';
  document.getElementById('doc-form').style.display='none';
  renderDocs();
}
function deleteDoc(id) {
  if (!confirm('この資料を削除しますか？')) return;
  faqDocs = faqDocs.filter(d=>d.id!==id);
  saveFaqDocs();
  renderDocs();
}
function toggleDocForm() {
  const f=document.getElementById('doc-form');
  if(f) f.style.display = f.style.display==='none'?'':'none';
}
const DOC_PAGE_SIZE = 7;
let _docPage = 0;
function setDocPage(n) { _docPage = n; renderDocs(); }

function renderDocs() {
  if (!Array.isArray(faqDocs)) faqDocs = [];
  const list=document.getElementById('doc-list');
  if(!list) return;
  const cnt=document.getElementById('doc-count');
  if(cnt) cnt.textContent=`${faqDocs.length}件`;
  if(!faqDocs.length){
    list.innerHTML=`<div class="kb-empty">資料がありません。<br><span style="font-size:12px">就業規則・研修資料・マニュアルなどを追加してください。<br>スタッフFAQで質問すると、登録した資料からキーワード検索してAIに参考として渡します。</span></div>`;
    return;
  }
  const sorted = [...faqDocs].sort((a,b) => Number(b.id) - Number(a.id));
  const total = sorted.length;
  const maxPage = Math.max(0, Math.ceil(total / DOC_PAGE_SIZE) - 1);
  if (_docPage > maxPage) _docPage = maxPage;
  const page = sorted.slice(_docPage * DOC_PAGE_SIZE, (_docPage + 1) * DOC_PAGE_SIZE);
  list.innerHTML = page.map(doc=>{
    if(_docEditState[doc.id]){
      return `<div style="border:2px solid var(--primary,#2563eb);border-radius:10px;padding:14px;margin-bottom:8px;background:#f0f6ff">
        <div style="font-size:12px;font-weight:700;color:var(--primary,#2563eb);margin-bottom:10px">✏️ 編集中</div>
        <div style="display:flex;gap:8px;margin-bottom:8px">
          <input class="form-input" id="dedit-title-${doc.id}" value="${escHtml(doc.title)}" placeholder="タイトル" style="flex:2">
          <input class="form-input" id="dedit-cat-${doc.id}" value="${escHtml(doc.category)}" placeholder="カテゴリ" style="flex:1">
        </div>
        <textarea class="form-textarea" id="dedit-content-${doc.id}" style="min-height:180px;font-size:12px;font-family:inherit">${escHtml(doc.content)}</textarea>
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn btn-primary btn-sm" onclick="saveDocEdit(${doc.id})">💾 保存</button>
          <button class="btn btn-outline btn-sm" onclick="closeDocEdit(${doc.id})">キャンセル</button>
        </div>
      </div>`;
    }
    const isExp=!!_docExpanded[doc.id];
    return `<div data-docid="${doc.id}" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','${doc.id}')" style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:8px;background:#fff">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <div style="flex:1;min-width:0;cursor:pointer" onclick="toggleDocExpand(${doc.id})">
          <div style="font-weight:700;font-size:13.5px;color:var(--text);margin-bottom:3px">${escHtml(doc.title)}</div>
          <div style="font-size:11.5px;color:var(--text-muted);display:flex;gap:10px;flex-wrap:wrap">
            <span>📁 ${escHtml(doc.category)}</span>
            <span>📅 ${escHtml(doc.addedAt)}</span>
            <span>📝 ${doc.content.length.toLocaleString()}文字</span>
            ${doc.sourceUrl?`<a href="${escHtml(doc.sourceUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="color:var(--primary,#2563eb);font-size:11px;text-decoration:none">🔗 出典</a>`:''}
          </div>
          <div style="font-size:12px;color:var(--text-sub);margin-top:5px;${isExp?'white-space:pre-wrap':'overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical'}">${escHtml(isExp?doc.content:doc.content.slice(0,150))}${!isExp&&doc.content.length>150?'…':''}</div>
          <div style="font-size:11px;margin-top:4px;color:${isExp?'var(--text-muted)':'var(--primary,#2563eb)'}">${isExp?'▲ 折りたたむ':'▼ 全文表示'}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;flex-shrink:0">
          <button onclick="openDocEdit(${doc.id})" class="btn btn-sm" style="background:#eff6ff;color:#2563eb;border:none" title="編集">✏️</button>
          <button onclick="deleteDoc(${doc.id})" class="btn btn-sm" style="background:#fee2e2;color:#dc2626;border:none" title="削除">🗑</button>
        </div>
      </div>
    </div>`;
  }).join('');
  // ページネーション
  if (total > DOC_PAGE_SIZE) {
    const start = _docPage * DOC_PAGE_SIZE + 1;
    const end = Math.min((_docPage + 1) * DOC_PAGE_SIZE, total);
    list.innerHTML += `<div style="display:flex;align-items:center;justify-content:center;gap:10px;margin-top:12px;font-size:13px;color:var(--text-muted)">
      <button class="btn btn-sm btn-outline" onclick="setDocPage(${_docPage - 1})" ${_docPage === 0 ? 'disabled' : ''}>← 前へ</button>
      <span>${start}〜${end} / 全${total}件</span>
      <button class="btn btn-sm btn-outline" onclick="setDocPage(${_docPage + 1})" ${_docPage >= maxPage ? 'disabled' : ''}>次へ →</button>
    </div>`;
  }
}

// 知識資料ストック：展開・編集状態
const _docExpanded = {};
const _docEditState = {};
function toggleDocExpand(id) { _docExpanded[id] = !_docExpanded[id]; renderDocs(); }
function openDocEdit(id) { _docEditState[id] = true; delete _docExpanded[id]; renderDocs(); }
function closeDocEdit(id) { delete _docEditState[id]; renderDocs(); }
function saveDocEdit(id) {
  const doc = faqDocs.find(d => d.id === id);
  if (!doc) return;
  const title   = (document.getElementById(`dedit-title-${id}`)?.value   || '').trim();
  const cat     = (document.getElementById(`dedit-cat-${id}`)?.value     || '').trim();
  const content = (document.getElementById(`dedit-content-${id}`)?.value || '').trim();
  if (!title)   { alert('タイトルを入力してください'); return; }
  if (!content) { alert('内容を入力してください');    return; }
  doc.title = title; doc.category = cat || '未分類'; doc.content = content;
  doc.addedAt = new Date().toISOString().slice(0, 10);
  delete _docEditState[id];
  saveFaqDocs(); renderDocs();
}

// ═══════════════════════════════════════════════
//  WEBサイト取り込み（指定URLの本文を知識資料ストックに保存）
//  ・本文はGAS経由で取得（ブラウザのCORS制限を回避）。取得自体はAI課金ゼロ。
//  ・取得した本文は faqDocs（知識資料ストック）に source:'web' で保存し、
//    質問時のキーワード検索で参照される（KBには入れない）。
//  ・週1自動更新＋手動更新。本文ハッシュが変わらなければ何もしない。
//  ・AI仕分け（知識ベース化）は各ソースの「AIで知識化」ボタン押下時のみ。
// ═══════════════════════════════════════════════
const FAQ_WEB_KEY = 'miwa.faq.websrc.v1';
const FAQ_WEB_AUTO_KEY = 'miwa.faq.websrc.lastauto.v1';
const FAQ_WEB_MAXLEN = 50000;            // 1ページあたり保存する最大文字数
const FAQ_WEB_AUTO_INTERVAL = 7 * 24 * 60 * 60 * 1000; // 7日
let webSources = [];

function _webHash(str) {
  let h = 5381; for (let i = 0; i < str.length; i++) { h = ((h << 5) + h + str.charCodeAt(i)) | 0; }
  return String(h >>> 0);
}
function loadWebSources() {
  try { const s = localStorage.getItem(FAQ_WEB_KEY); if (s) webSources = JSON.parse(s); } catch (e) { webSources = []; }
  setTimeout(() => {
    if (faqCloudEnabled()) {
      faqCloudGet('FAQウェブソース').then(remote => {
        if (Array.isArray(remote) && remote.length) {
          // スプレッドシート経由で文字列化されたidを数値に戻す
          webSources = remote.map(s => Object.assign({}, s, { id: Number(s.id) }));
          try { localStorage.setItem(FAQ_WEB_KEY, JSON.stringify(webSources)); } catch (e) {}
          if (typeof renderWebSources === 'function') renderWebSources();
        // クラウドが空の場合は自動プッシュしない（手動で更新ボタンを使うこと）
        }
      }).catch(() => {});
    }
  }, 2200);
  return webSources;
}
function saveWebSources() {
  try { localStorage.setItem(FAQ_WEB_KEY, JSON.stringify(webSources)); } catch (e) {}
  if (faqCloudEnabled()) {
    faqCloudReplaceAll('FAQウェブソース', webSources).catch(e => console.warn('WEBソースのクラウド同期失敗:', e));
  }
}

// GAS経由でページ本文を取得
async function gasFetchUrl(url) {
  // fetch/crawl はFAQ知識ベース管理APIを使用（cfg.gasUrlの古いURLは使わない）
  const gasUrl = DEFAULT_KB_GAS;
  if (!gasUrl) throw new Error('FAQ知識ベース管理APIのURLが未設定です');
  console.log('[gasFetchUrl] URL:', url);
  let rawText = '';
  try {
    const resp = await fetch(gasUrl, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'fetchUrl', url, maxLen: FAQ_WEB_MAXLEN }),
    });
    rawText = await resp.text();
    const res = JSON.parse(rawText);
    if (!res || res.error) throw new Error(res?.message || 'GASがエラーを返しました');
    return res; // {ok,title,text,len,truncated}
  } catch (e) {
    // JSON.parse失敗 or fetchエラー
    const hint = rawText ? `\nGAS応答: ${rawText.slice(0, 200)}` : '';
    const urlHint = `\n▶ GAS(FAQ知識ベース管理API)末尾40: ...${gasUrl.slice(-40)}`;
    const msg = e.message || String(e);
    console.error('[gasFetchUrl] 失敗:', msg, rawText);
    throw new Error(msg + hint + urlHint);
  }
}

// 取得結果を faqDocs に反映（無ければ追加・あれば内容更新）
function _upsertWebDoc(src, fetched) {
  const title = src.title || fetched.title || src.url;
  const category = src.category || 'WEBサイト';
  const content = `【出典URL】${src.url}\n\n${fetched.text}`;
  let doc = faqDocs.find(d => d.id === src.docId);
  if (doc) {
    doc.title = title; doc.category = category; doc.content = content;
    doc.source = 'web'; doc.sourceUrl = src.url; doc.addedAt = new Date().toISOString().slice(0, 10);
  } else {
    doc = { id: Date.now() + Math.floor(Math.random() * 1000), title, category, content,
            source: 'web', sourceUrl: src.url, addedAt: new Date().toISOString().slice(0, 10) };
    faqDocs.push(doc); src.docId = doc.id;
  }
  saveFaqDocs();
  return doc;
}

async function addWebSource() {
  const urlEl = document.getElementById('web-url');
  const catEl = document.getElementById('web-cat');
  const url = (urlEl?.value || '').trim();
  const category = (catEl?.value || '').trim();
  if (!/^https?:\/\//i.test(url)) { alert('http(s):// で始まるURLを入力してください'); return; }
  if (webSources.some(s => s.url === url)) { alert('このURLは既に登録されています'); return; }
  const btn = document.getElementById('web-add-btn');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 取得中…'; }
  try {
    const fetched = await gasFetchUrl(url);
    const src = { id: Date.now(), url, title: fetched.title || url, category: category || 'WEBサイト',
                  lastFetched: new Date().toISOString(), hash: _webHash(fetched.text),
                  contentLen: fetched.len, truncated: !!fetched.truncated, error: '', docId: null };
    _upsertWebDoc(src, fetched);
    webSources.push(src);
    saveWebSources();
    if (urlEl) urlEl.value = ''; if (catEl) catEl.value = '';
    const form = document.getElementById('web-form'); if (form) form.style.display = 'none';
    renderWebSources(); renderDocs();
  } catch (e) {
    alert('取り込みに失敗しました：\n' + (e.message || e));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

// 1件を再取得（手動・自動共通）。changedを返す。silent=trueで自動時のアラート抑制。
async function refreshWebSource(id, silent) {
  id = Number(id);
  const src = webSources.find(s => Number(s.id) === id);
  if (!src) return false;
  const card = document.querySelector(`[data-websrc="${id}"] .web-refresh`);
  if (card) { card.disabled = true; card.textContent = '⏳'; }
  let changed = false;
  try {
    const fetched = await gasFetchUrl(src.url);
    const newHash = _webHash(fetched.text);
    src.lastFetched = new Date().toISOString();
    src.error = '';
    src.truncated = !!fetched.truncated;
    if (newHash !== src.hash) {
      src.hash = newHash; src.contentLen = fetched.len;
      if (fetched.title) src.title = fetched.title;
      _upsertWebDoc(src, fetched);
      changed = true;
    }
    saveWebSources();
  } catch (e) {
    src.error = e.message || String(e);
    saveWebSources();
    if (!silent) alert('更新に失敗しました：\n' + src.error);
  }
  renderWebSources();
  if (changed) renderDocs();
  if (!silent && !src.error) {
    // 軽いフィードバック
    const note = document.getElementById('web-note');
    if (note) { note.textContent = changed ? '✅ 内容が更新されました' : '変更はありませんでした'; setTimeout(() => { note.textContent = ''; }, 4000); }
  }
  return changed;
}

async function refreshAllWebSources(silent) {
  if (!webSources.length) { if (!silent) alert('登録されたWEBサイトがありません'); return; }
  const btn = document.getElementById('web-refresh-all');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 更新中…'; }
  let changedCount = 0;
  for (const s of webSources.slice()) {
    const ch = await refreshWebSource(s.id, true);
    if (ch) changedCount++;
  }
  if (btn) { btn.disabled = false; btn.textContent = orig; }
  const note = document.getElementById('web-note');
  if (note && !silent) { note.textContent = `✅ 更新完了（${changedCount}件に変更あり）`; setTimeout(() => { note.textContent = ''; }, 5000); }
  try { localStorage.setItem(FAQ_WEB_AUTO_KEY, String(Date.now())); } catch (e) {}
}

// 週1自動更新（本文の再取得のみ・AIは呼ばない）
function maybeAutoRefreshWeb() {
  if (!webSources.length) return;
  let last = 0;
  try { last = Number(localStorage.getItem(FAQ_WEB_AUTO_KEY)) || 0; } catch (e) {}
  if (Date.now() - last >= FAQ_WEB_AUTO_INTERVAL) {
    console.log('[FAQ] WEBソースの週次自動更新を実行');
    refreshAllWebSources(true);
  }
}

function deleteWebSource(id) {
  id = Number(id);
  const src = webSources.find(s => Number(s.id) === id);
  if (!src) return;
  if (!confirm('このWEBサイトを削除しますか？\n（取り込んだ資料も一緒に削除されます）')) return;
  if (src.docId) { faqDocs = faqDocs.filter(d => d.id !== src.docId); saveFaqDocs(); }
  webSources = webSources.filter(s => s.id !== id);
  saveWebSources();
  renderWebSources(); renderDocs();
}

// サイト全体をクロールして全ページを知識資料ストックに取り込む
async function crawlAndImportSite(srcId) {
  srcId = Number(srcId);
  const src = webSources.find(s => Number(s.id) === srcId);
  if (!src) return;
  if (!confirm(`「${src.title || src.url}」のサイト全体を取り込みます。\n（最大50ページ。既存の同URLページは上書き）`)) return;
  // crawlSite もFAQ知識ベース管理APIを使用
  const crawlGasUrl = DEFAULT_KB_GAS;
  if (!crawlGasUrl) { alert('FAQ知識ベース管理APIのURLが未設定です'); return; }
  const btn  = document.querySelector(`[data-websrc="${srcId}"] .web-crawl`);
  const note = document.getElementById('web-note');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ リンク取得中…'; }
  try {
    const linksRes = await fetch(crawlGasUrl, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'crawlSite', url: src.url, maxPages: 50 }),
    }).then(r => r.json());
    if (!linksRes || linksRes.error) throw new Error((linksRes && linksRes.message) || 'リンク取得失敗');
    const links = linksRes.links || [];
    if (!links.length) throw new Error('ページリンクが見つかりませんでした');
    let ok = 0;
    for (let i = 0; i < links.length; i++) {
      const url = links[i];
      if (btn)  btn.textContent  = `⏳ ${i+1}/${links.length} 取得中…`;
      if (note) note.textContent = `${i+1}/${links.length} ページ取得中…`;
      try {
        const fetched = await gasFetchUrl(url);
        const content = `【出典URL】${url}\n\n${fetched.text}`;
        const existing = faqDocs.find(d => d.sourceUrl === url && d.source === 'web');
        if (existing) {
          existing.title = fetched.title || url;
          existing.content = content;
          existing.addedAt = new Date().toISOString().slice(0, 10);
        } else {
          faqDocs.push({ id: Date.now() + i * 17, title: fetched.title || url,
            category: src.category || 'WEBサイト', content,
            source: 'web', sourceUrl: url, addedAt: new Date().toISOString().slice(0, 10) });
        }
        ok++; saveFaqDocs();
      } catch(e) { console.warn('[crawl] skip:', url, e.message); }
    }
    src.lastFetched = new Date().toISOString();
    src.contentLen  = faqDocs.filter(d => d.source === 'web' && d.sourceUrl?.startsWith(src.url))
                             .reduce((s, d) => s + (d.content?.length || 0), 0);
    saveWebSources(); renderDocs(); renderWebSources();
    if (note) { note.textContent = `✅ ${ok}ページ取り込み完了`; setTimeout(() => { note.textContent = ''; }, 6000); }
  } catch(e) {
    alert('取り込みに失敗しました：\n' + (e.message || e));
    if (note) note.textContent = '';
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🌐 全ページ取込'; }
  }
}

// このサイトの本文をAIで仕分け（知識ベース候補化）。手動時のみAI課金が発生。
function aiSortWebSource(id) {
  id = Number(id);
  const src = webSources.find(s => Number(s.id) === id);
  if (!src) return;
  const doc = faqDocs.find(d => d.id === src.docId);
  if (!doc || !doc.content) { alert('本文がありません。先に取得してください'); return; }
  const ta = document.getElementById('import-src');
  if (ta) {
    ta.value = doc.content;
    ta.scrollIntoView ? null : null; // scrollIntoViewは使わない
    const card = ta.closest('.card');
    if (card) window.scrollTo({ top: card.getBoundingClientRect().top + window.scrollY - 80, behavior: 'smooth' });
    if (typeof bulkSort === 'function') bulkSort();
  }
}

function toggleWebForm() {
  const f = document.getElementById('web-form');
  if (f) f.style.display = f.style.display === 'none' ? '' : 'none';
}

function renderWebSources() {
  const list = document.getElementById('websrc-list');
  if (!list) return;
  const cnt = document.getElementById('websrc-count');
  if (cnt) cnt.textContent = `${webSources.length}件`;
  if (!webSources.length) {
    list.innerHTML = `<div class="kb-empty">登録されたWEBサイトがありません。<br><span style="font-size:12px">公式サイトやお役立ちページのURLを追加すると、本文を知識資料として取り込みます。<br>週1回 自動更新され、いつでも手動更新もできます。</span></div>`;
    return;
  }
  const fmt = (iso) => { try { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; } catch (e) { return '-'; } };
  list.innerHTML = [...webSources].sort((a,b)=>b.id-a.id).map(s => `
    <div data-websrc="${s.id}" style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:8px;background:#fff">
      <div style="display:flex;align-items:flex-start;gap:10px">
        <div style="flex:1;min-width:0">
          <div style="font-weight:700;font-size:13.5px;color:var(--text);margin-bottom:3px">${escHtml(s.title || s.url)}</div>
          <a href="${escHtml(s.url)}" target="_blank" rel="noopener" style="font-size:11.5px;color:var(--brand,#2563eb);word-break:break-all;text-decoration:none">${escHtml(s.url)}</a>
          <div style="font-size:11.5px;color:var(--text-muted);display:flex;gap:10px;flex-wrap:wrap;margin-top:5px">
            <span>📁 ${escHtml(s.category || 'WEBサイト')}</span>
            <span>🔄 ${fmt(s.lastFetched)}</span>
            <span>📝 ${Number(s.contentLen || 0).toLocaleString()}文字</span>
            ${s.truncated ? '<span style="color:#b45309">⚠️ 上限まで取得</span>' : ''}
          </div>
          ${s.error && !s.contentLen ? `<div style="font-size:11.5px;color:#dc2626;margin-top:5px">⚠️ ${escHtml(s.error)}</div>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0">
          <button class="btn btn-sync btn-sm web-refresh" onclick="refreshWebSource(${s.id})" title="今すぐ再取得"><svg class="sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> 更新</button>
          <button class="btn btn-sm web-crawl" onclick="crawlAndImportSite(${s.id})" title="サイト全ページを一括取り込み" style="background:#f0fdf4;color:#16a34a;border:1px solid #bbf7d0">🌐 全ページ取込</button>
          <button class="btn btn-sm faq-admin-only" onclick="aiSortWebSource(${s.id})" title="本文をAIで知識ベース候補に分解" style="background:#f5f3ff;color:#7c3aed;border:none">🪄 AIで知識化</button>
          <button class="btn btn-sm" onclick="deleteWebSource(${s.id})" style="background:#fee2e2;color:#dc2626;border:none">🗑</button>
        </div>
      </div>
    </div>`).join('');
}

// ═══════════════════════════════════════════════
//  質問ログ（全端末の質問・回答の記録）
//  ・全端末共有は GAS+スプレッドシート（第3段階）が必要。
//    GASに getFaqLog アクションを実装すると「全端末から取得」で一覧表示される。
//  ・GAS契約：POST {action:'getFaqLog'} → { ok:true, logs:[{q,a,answered,store,device,ts}] }
//    （ts は ISO文字列 or 表示用文字列。新しい順で返す想定）
//  ・スタッフFAQ側は質問のたびに POST {action:'logFaq', entry:{q,a,answered,store,device,ts}}
//    を送る（第3段階で実装）。同一端末ぶんは下の MiwaFaqLog.append でも記録できる。
// ═══════════════════════════════════════════════
const FAQ_LOG_KEY = 'miwa.faq.log.v1';
let faqLog = [];
let faqLogFilter = 'unconfirmed'; // unconfirmed | unanswered | answered | archived
let faqLogSource = 'local';   // local | gas
let faqLogSearch = '';

// ── アーカイブ管理 ──────────────────────────────────────────────────
const FAQ_LOG_ARCHIVE_KEY = 'miwa.faq.log.archive.v1';
let _archivedLogIds = new Set();
function loadArchivedLogIds() {
  try { const s = localStorage.getItem(FAQ_LOG_ARCHIVE_KEY); if (s) _archivedLogIds = new Set(JSON.parse(s)); } catch(e) {}
}
function saveArchivedLogIds() {
  try { localStorage.setItem(FAQ_LOG_ARCHIVE_KEY, JSON.stringify([..._archivedLogIds])); } catch(e) {}
  pushLogStateToCloud();
}
function logRowId(r) { return String(r.ts || '') + '_' + String(r.q || '').slice(0, 20); }

// ─── 未回答リストの永続抑制（削除した質問を再追加しない） ───
const FAQ_UA_SUPPRESSED_KEY = 'miwa.faq.ua.suppressed.v1';
let _suppressedUAQuestions = new Set();
function loadSuppressedUAQuestions() {
  try { const s = localStorage.getItem(FAQ_UA_SUPPRESSED_KEY); if (s) _suppressedUAQuestions = new Set(JSON.parse(s)); } catch(e) {}
}
function saveSuppressedUAQuestions() {
  try { localStorage.setItem(FAQ_UA_SUPPRESSED_KEY, JSON.stringify([..._suppressedUAQuestions])); } catch(e) {}
  pushLogStateToCloud();
}
function toggleArchiveLog(rowId) {
  if (_archivedLogIds.has(rowId)) {
    _archivedLogIds.delete(rowId);
  } else {
    _archivedLogIds.add(rowId);
    // アーカイブ時は未回答リストからも削除
    const r = faqLog.find(lr => logRowId(lr) === rowId);
    if (r) {
      const q = (r.q || '').trim();
      if (q) {
        _suppressedUAQuestions.add(q);
        const before = unansweredList.length;
        unansweredList = unansweredList.filter(u => u.q.trim() !== q);
        saveSuppressedUAQuestions();
        if (unansweredList.length !== before) { persistFaq(); renderUnanswered(); updateStats(); }
      }
    }
  }
  saveArchivedLogIds();
  renderFaqLog();
}

// ── 不要ログ管理 (タイプミス・無意味) ──────────────────────────
const FAQ_LOG_NEEDLESS_KEY = 'miwa.faq.log.needless.v1';
let _needlessLogIds = new Set();
function loadNeedlessLogIds() {
  try { const s = localStorage.getItem(FAQ_LOG_NEEDLESS_KEY); if (s) _needlessLogIds = new Set(JSON.parse(s)); } catch(e) {}
}
function saveNeedlessLogIds() {
  try { localStorage.setItem(FAQ_LOG_NEEDLESS_KEY, JSON.stringify([..._needlessLogIds])); } catch(e) {}
  pushLogStateToCloud();
}
function toggleNeedlessLog(rowId, q) {
  if (_needlessLogIds.has(rowId)) {
    _needlessLogIds.delete(rowId);
  } else {
    _needlessLogIds.add(rowId);
    // 対応する質問を未回答リストからも削除
    if (q) {
      const before = unansweredList.length;
      unansweredList = unansweredList.filter(u => u.q.trim() !== q.trim());
      if (unansweredList.length !== before) { persistFaq(); renderUnanswered(); updateStats(); }
    }
  }
  saveNeedlessLogIds();
  renderFaqLog();
}

// ── 閉覧履歴管理 (未確認タブ用) ─────────────────────────
const FAQ_LOG_SEEN_KEY = 'miwa.faq.log.seen.v1';
let _seenLogIds = new Set();
function loadSeenLogIds() {
  try { const s = localStorage.getItem(FAQ_LOG_SEEN_KEY); if (s) _seenLogIds = new Set(JSON.parse(s)); } catch(e) {}
}
function markLogsAsSeen(rows) {
  rows.forEach(r => _seenLogIds.add(logRowId(r)));
  try { localStorage.setItem(FAQ_LOG_SEEN_KEY, JSON.stringify([..._seenLogIds])); } catch(e) {}
}
function autoAddUnansweredToList(logs) {
  let added = false;
  (logs || []).forEach(r => {
    if (r.answered) return;
    const q = (r.q || '').trim();
    if (!q) return;
    // 不要・アーカイブ済みはスキップ（リロード後に戻るバグの主因）
    if (_needlessLogIds.has(logRowId(r))) return;
    if (_archivedLogIds.has(logRowId(r))) return;
    if (_suppressedUAQuestions.has(q)) return; // 手動削除された質問は再追加しない
    const already = unansweredList.some(u => u.q.trim() === q);
    if (!already) {
      unansweredList.unshift({ id: newKbId(), q, addedAt: r.ts ? r.ts.slice(0,10) : nowStr(), status: '未回答', answered: false });
      added = true;
    }
  });
  if (added) { persistFaq(); renderUnanswered(); updateStats(); }
}

function loadLocalLog() {
  try { const s = localStorage.getItem(FAQ_LOG_KEY); const a = s ? JSON.parse(s) : []; return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}

function logTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return String(ts);
  return d.toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function setFaqLogFilter(f) { faqLogFilter = f; _logPage = 0; renderFaqLog(); }

function onFaqLogSearch(v) { faqLogSearch = (v || '').toLowerCase(); _logPage = 0; renderFaqLog(); }

function renderFaqLog() {
  const list = document.getElementById('faqlog-list');
  if (!list) return;

  // フィルタチップの選択状態
  document.querySelectorAll('#faqlog-filters .log-chip').forEach(c => {
    c.classList.toggle('active', c.dataset.f === faqLogFilter);
  });

  // ソース表示
  const src = document.getElementById('faqlog-source');
  if (src) {
    src.textContent = faqLogSource === 'gas'
      ? '🟢 全端末（スプレッドシート）'
      : 'この端末の記録のみ';
  }

  // フィルタチップ選択状態更新
  document.querySelectorAll('#faqlog-filters .log-chip').forEach(c => {
    c.classList.toggle('active', c.dataset.f === faqLogFilter);
  });

  let rows = faqLog.slice();
  const isNeedless = r => _needlessLogIds.has(logRowId(r));
  const isSeen    = r => _seenLogIds.has(logRowId(r));
  const isAnswered = r => r.answered === true || r.answered === 'true' || r.answered === 'TRUE';
  const isArchived = r => _archivedLogIds.has(logRowId(r));
  if (faqLogFilter === 'unconfirmed') rows = rows.filter(r => !isAnswered(r) && !isArchived(r) && !isNeedless(r) && !isSeen(r));
  else if (faqLogFilter === 'unanswered')  rows = rows.filter(r => !isAnswered(r) && !isArchived(r) && !isNeedless(r));
  else if (faqLogFilter === 'answered')    rows = rows.filter(r =>  isAnswered(r) && !isArchived(r));
  else if (faqLogFilter === 'archived')    rows = rows.filter(r => isArchived(r));
  else if (faqLogFilter === 'needless')    rows = rows.filter(r => isNeedless(r));
  // 未確認タブを開いたときは表示後に既読化
  if (faqLogFilter === 'unconfirmed') setTimeout(() => markLogsAsSeen(rows), 2000);

  if (faqLogSearch) {
    rows = rows.filter(r =>
      String(r.q || '').toLowerCase().includes(faqLogSearch) ||
      String(r.a || '').toLowerCase().includes(faqLogSearch) ||
      String(r.store || '').toLowerCase().includes(faqLogSearch)
    );
  }

  // バッジ更新（未確認数）
  const isAnsweredFn = r => r.answered === true || r.answered === 'true' || r.answered === 'TRUE';
  const unconfirmedCount = faqLog.filter(r => !isAnsweredFn(r) && !_archivedLogIds.has(logRowId(r)) && !_needlessLogIds.has(logRowId(r)) && !_seenLogIds.has(logRowId(r))).length;
  const count = document.getElementById('faqlog-count');
  if (count) count.textContent = `${rows.length}件`;
  const badge = document.getElementById('faqlog-badge');
  if (badge) { badge.textContent = unconfirmedCount; badge.style.display = unconfirmedCount > 0 ? 'inline-flex' : 'none'; }

  if (faqLog.length === 0) {
    list.innerHTML = `<div class="kb-empty" style="line-height:1.8">まだ記録がありません。<br>
      <span style="font-size:12px;color:var(--text-muted)">「🔄 全端末から取得」を押すとスプレッドシートのログを読み込みます。</span></div>`;
    return;
  }
  if (rows.length === 0) { list.innerHTML = '<div class="kb-empty">該当する記録がありません</div>'; return; }

  const totalLogPages = Math.ceil(rows.length / PAGE_SIZE);
  if (_logPage >= totalLogPages) _logPage = Math.max(0, totalLogPages - 1);
  const sortedLog = [...rows].sort((a, b) => (b.ts || '').localeCompare(a.ts || ''));
  const pagedRows = sortedLog.slice(_logPage * PAGE_SIZE, (_logPage + 1) * PAGE_SIZE);

  list.innerHTML = pagedRows.map((r) => {
    const ans = isAnswered(r);
    const rid = logRowId(r);
    const isArchived2 = _archivedLogIds.has(rid);
    const isNeedless2 = _needlessLogIds.has(rid);
    const aPreview = escHtml(String(r.a || '').replace(/【.*?】/g, '').replace(/\n+/g, ' ').slice(0, 90));
    return `<div class="log-row ${ans ? '' : 'log-unanswered'}" style="${isArchived2 ? 'opacity:.55' : ''}">
      <div class="log-row-top">
        <span class="log-status ${ans ? 'ok' : 'ng'}">${ans ? '回答済み' : '未回答'}</span>
        ${r.store ? `<span class="log-store">${escHtml(r.store)}</span>` : ''}
        <span class="log-time">${logTime(r.ts)}</span>
        <span style="flex:1"></span>
        <button onclick="toggleNeedlessLog('${rid.replace(/'/g,'')}','${(r.q||'').replace(/'/g,'').slice(0,30)}')" class="btn btn-sm" style="background:${isNeedless2?'#fce7f3':'#f3f4f6'};color:${isNeedless2?'#be185d':'#6b7280'};border:none;font-size:11px;padding:2px 8px;margin-right:4px">${isNeedless2?'↩ 有効化':'🚫 不要'}</button>
        <button onclick="toggleArchiveLog('${rid.replace(/'/g, '')}')" class="btn btn-sm" style="background:${isArchived2 ? '#e0f2fe' : '#f3f4f6'};color:${isArchived2 ? '#0369a1' : '#6b7280'};border:none;font-size:11px;padding:2px 8px">${isArchived2 ? '↩ 取消' : '📁 アーカイブ'}</button>
      </div>
      <div class="log-q">${escHtml(r.q || '')}</div>
      ${r.a ? `<div class="log-a" onclick="this.classList.toggle('open')"><span class="log-a-label">AI回答</span> ${aPreview}${String(r.a||'').length > 90 ? '…' : ''}
        <div class="log-a-full">${mdToHtml(r.a)}</div></div>` : ''}
    </div>`;
  }).join('') + renderPagination(_logPage, rows.length, totalLogPages, 'setFaqLogPage');
}

async function refreshFaqLogRemote() {
  const btn = document.getElementById('faqlog-refresh');
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 取得中...'; }
  let okRemote = false;
  try {
    if (!DEFAULT_KB_GAS) throw new Error('FAQ知識ベース管理APIのURLが未設定です');
    const res = await fetch(DEFAULT_KB_GAS, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'getFaqLog',
        idToken: (window.MiwaAuth && window.MiwaAuth.idToken && window.MiwaAuth.idToken()) || ''
      })
    }).then(r => r.json()).catch(() => null);
    if (res && res.ok && Array.isArray(res.logs)) {
      // GASログとローカルログをマージ（重複はtsで除去）
      const localLogs = loadLocalLog();
      const gasLogs = res.logs;
      const seen = new Set(gasLogs.map(r => r.ts + '|' + (r.q || '')));
      const merged = [...gasLogs];
      localLogs.forEach(r => {
        const key = r.ts + '|' + (r.q || '');
        if (!seen.has(key)) { seen.add(key); merged.push(r); }
      });
      merged.sort((a, b) => (b.ts || '').localeCompare(a.ts || ''));
      faqLog = merged;
      try { localStorage.setItem('miwa.faq.log.cache.v1', JSON.stringify(faqLog)); } catch(e) {}
      faqLogSource = gasLogs.length > 0 ? 'gas' : 'local';
      okRemote = true;
    }
  } catch (e) {}

  if (btn) { btn.disabled = false; btn.textContent = old; }

  if (!okRemote) {
    faqLog = loadLocalLog();
    faqLogSource = 'local';
    const note = document.getElementById('faqlog-note');
    if (note) {
      note.textContent = '全端末ログを取得できませんでした。クラウドKB設定のGAS URLを確認するか、GASを再デプロイしてください。現在はこの端末の記録のみ表示しています。';
      note.style.display = 'block';
    }
  } else {
    const note = document.getElementById('faqlog-note');
    if (note) note.style.display = 'none';
  }
  autoAddUnansweredToList(faqLog);
  renderFaqLog();
}

// D&D: 知識資料を未回答モーダルにドロップ
function onDropDoc(event, id) {
  event.preventDefault();
  const docId = event.dataTransfer.getData('text/plain');
  const doc = faqDocs.find(d => String(d.id) === String(docId));
  if (!doc) return;
  const ta = document.getElementById('ua-a-' + id);
  if (ta) { const ex = ta.value.trim(); ta.value = (ex ? ex + '\n\n' : '') + doc.content; }
  const zone = document.getElementById('ua-drop-' + id);
  if (zone) { zone.style.borderColor = '#059669'; zone.textContent = '✅ ' + doc.title + ' を挿入しました'; }
}

// 同一端末でスタッフFAQが質問するたびに呼べる記録API（任意・将来用）
window.MiwaFaqLog = {
  append(entry) {
    try {
      const arr = loadLocalLog();
      arr.unshift(Object.assign({ ts: new Date().toISOString() }, entry || {}));
      localStorage.setItem(FAQ_LOG_KEY, JSON.stringify(arr.slice(0, 500)));
    } catch (e) {}
  },
  all() { return loadLocalLog(); }
};

// ═══════════════════════════════════════════════
//  統計
// ═══════════════════════════════════════════════
function updateStats() {
  const k = document.getElementById('stat-kb');
  const a = document.getElementById('stat-answered');
  const u = document.getElementById('stat-unanswered');
  if (k) k.textContent = knowledgeBase.length;
  if (a) a.textContent = statsAnswered;
  if (u) u.textContent = unansweredList.filter(x => !x.answered).length;
}

// ═══════════════════════════════════════════════
//  ユーティリティ
// ═══════════════════════════════════════════════
function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function mdToHtml(s) {
  const escaped = escHtml(s);
  const lines = escaped.split('\n');
  let html = '';
  let inList = false;
  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };

  const sectionStyle = {
    '知識': { color: '#2563eb', icon: '📘' },
    '対応手順': { color: '#d97706', icon: '🛠' },
    'ベスト提案': { color: '#059669', icon: '💡' }
  };

  for (const line of lines) {
    const t = line.trim();
    const head = t.match(/^【(.+?)】(.*)$/);
    if (head) {
      closeList();
      const label = head[1];
      const st = sectionStyle[label] || { color: 'var(--text-sub)', icon: '' };
      html += `<div style="font-weight:700;font-size:12px;color:${st.color};margin:10px 0 4px;letter-spacing:.03em">${st.icon} ${label}</div>`;
      if (head[2].trim()) html += `<div>${head[2].trim()}</div>`;
    } else if (t.startsWith('- ') || t.startsWith('・')) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${t.replace(/^(- |・)/, '')}</li>`;
    } else {
      closeList();
      if (t) html += `<div>${t}</div>`;
    }
  }
  closeList();
  return html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function imagesHtml(items) {
  const urls = [];
  for (const item of (items || [])) {
    for (const url of (item.images || [])) {
      if (url && !urls.includes(url)) urls.push(url);
    }
  }
  if (urls.length === 0) return '';
  return `<div class="answer-images">${
    urls.slice(0, 5).map(u => {
      const d = faqDriveInfo(u);
      const thumb = d ? ('https://drive.google.com/thumbnail?id='+d.fileId+'&sz=w1000') : u;
      const open = d ? ('https://drive.google.com/file/d/'+d.fileId+'/view') : u;
      const badge = (d && d.isPdf) ? '<span style="position:absolute;top:3px;left:3px;background:#dc2626;color:#fff;font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px">PDF</span>' : '';
      return `<span style="position:relative;display:inline-block">`
        + `<img src="${escHtml(thumb)}" alt="参考資料" onclick="window.open('${escHtml(open)}','_blank')" onerror="this.style.opacity=.3">`
        + badge + `</span>`;
    }).join('')
  }</div>`;
}

function parseImageUrls(text) {
  return (text || '')
    .split(/[\n,]/)
    .map(s => s.trim())
    .filter(s => s.startsWith('http'))
    .slice(0, 5);
}

function nowStr() {
  return new Date().toLocaleDateString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  });
}

// ═══════════════════════════════════════════════
//  文字サイズ設定（スタッフFAQチャットの表示サイズ）
// ═══════════════════════════════════════════════
function setChatFontSize(px) {
  document.documentElement.style.setProperty('--chat-fs', px + 'px');
  try { localStorage.setItem('miwa_chat_fs', String(px)); } catch (e) {}
  const btns = document.querySelectorAll('.fs-btn');
  btns.forEach(b => b.classList.toggle('active', Number(b.dataset.fs) === px));
}

// ═══════════════════════════════════════════════
//  料金マスキングトグル
// ═══════════════════════════════════════════════
const PRICE_MASK_KEY = 'miwa_price_mask';
function applyPriceMaskUI(enabled) {
  const wrap = document.getElementById('price-mask-toggle');
  const lbl  = document.getElementById('price-mask-label');
  if (!wrap || !lbl) return;
  wrap.style.background = enabled ? 'var(--primary, #1a8f5c)' : 'var(--border)';
  wrap.querySelector('.toggle-knob').style.transform = enabled ? 'translateX(20px)' : 'translateX(0)';
  lbl.textContent = enabled ? 'ON（料金をマスクして「💴 料金表参照」表示）' : 'OFF（料金をそのまま表示）';
}
function togglePriceMask() {
  const cur = localStorage.getItem(PRICE_MASK_KEY) === '1';
  const next = !cur;
  try { localStorage.setItem(PRICE_MASK_KEY, next ? '1' : '0'); } catch (e) {}
  applyPriceMaskUI(next);
}
function initChatFontSize() {
  let px = 15;
  try { const s = localStorage.getItem('miwa_chat_fs'); if (s) px = Number(s); } catch (e) {}
  setChatFontSize(px);
}

// カードの折りたたみトグル（ボタン・リンク等の内部クリックは無視）
function toggleCardCollapse(headEl, event) {
  if (event && event.target.closest('button,a,input,select,textarea')) return;
  const body = headEl.parentElement.querySelector('.card-body');
  if (!body) return;
  const isHidden = body.style.display === 'none';
  // アコーディオン：他の折りたたみカードを閉じる
  if (isHidden) {
    document.querySelectorAll('.card-head[onclick]').forEach(h => {
      if (h === headEl) return;
      const b = h.parentElement.querySelector('.card-body');
      const ic = h.querySelector('.card-toggle-icon');
      if (b && b.style.display !== 'none') {
        b.style.display = 'none';
        if (ic) ic.textContent = '▸';
      }
    });
  }
  const icon = headEl.querySelector('.card-toggle-icon');
  body.style.display = isHidden ? '' : 'none';
  if (icon) icon.textContent = isHidden ? '▾' : '▸';
}

// ═══════════════════════════════════════════════
//  管理画面マークアップ（miwa_faq_demo の #tab-admin を移植）
// ═══════════════════════════════════════════════
const FAQ_ADMIN_MARKUP = `
  <div class="stats-bar">
    <div class="stat-card">
      <div class="stat-num" id="stat-kb">0</div>
      <div class="stat-label">登録済み知識</div>
    </div>
    <div class="stat-card">
      <div class="stat-num" id="stat-answered">0</div>
      <div class="stat-label">回答できた質問</div>
    </div>
    <div class="stat-card">
      <div class="stat-num" id="stat-unanswered">0</div>
      <div class="stat-label">未回答（確認待ち）</div>
    </div>
  </div>


  <!-- 質問ログ -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-head">
      <span>🗒</span>
      <h2>質問ログ</h2>
      <span id="faqlog-count" class="log-count">0件</span>
      <span style="flex:1"></span>
      <span id="faqlog-source" style="font-size:12px;color:var(--text-muted)">この端末の記録のみ</span>
      <button class="btn btn-sync btn-sm" id="faqlog-refresh" onclick="refreshFaqLogRemote()" style="margin-left:8px"><svg class="sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> 全端末から取得</button>
    </div>
    <div class="card-body">
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:10px">スタッフFAQに届いた質問と、AIがどう回答したかの記録です。未回答（答えが無かった質問）はここで把握し、上の未回答リスト／知識ベースに反映できます。</p>
      <div id="faqlog-note" style="display:none;background:var(--warn-light);border:1px solid #fde68a;border-radius:8px;padding:9px 12px;font-size:12px;color:var(--warn);margin-bottom:10px"></div>
      <div class="log-toolbar">
        <div class="log-chips" id="faqlog-filters">
          <button class="log-chip active" data-f="unconfirmed" onclick="setFaqLogFilter('unconfirmed')">未確認 <span id="faqlog-badge" style="display:none;background:#ef4444;color:#fff;border-radius:20px;padding:0 6px;font-size:11px;margin-left:3px">0</span></button>
          <button class="log-chip" data-f="unanswered" onclick="setFaqLogFilter('unanswered')">未回答</button>
          <button class="log-chip" data-f="answered" onclick="setFaqLogFilter('answered')">回答済み</button>
          <button class="log-chip" data-f="archived" onclick="setFaqLogFilter('archived')">アーカイブ</button>
          <button class="log-chip" data-f="needless" onclick="setFaqLogFilter('needless')">不要</button>
        </div>
        <input class="form-input" id="faqlog-search" placeholder="🔍 質問・回答・拠点で検索" oninput="onFaqLogSearch(this.value)" style="flex:1;min-width:160px">
      </div>
      <div class="log-list" id="faqlog-list">
        <div class="kb-empty">まだ記録がありません</div>
      </div>
    </div>
  </div>

  <!-- 未回答リスト -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-head">
      <span>🔶</span>
      <h2>未回答リスト</h2>
      <span id="ua-badge" class="badge" style="margin-left:4px;display:none">0</span>
      <span style="flex:1"></span>
      <span style="font-size:12px;color:var(--text-muted)">回答を入力すると知識ベースに追加されます</span>
    </div>
    <div class="card-body">
      <div class="form-row" style="margin-bottom:12px">
        <input class="form-input" id="ua-manual-input" placeholder="未回答として手動で記録する質問（任意）" style="flex:1">
        <button class="btn btn-outline btn-sm" onclick="addUnansweredManual()">＋ 記録</button>
      </div>
      <div class="unanswered-list" id="ua-list">
        <div class="kb-empty">未回答の質問はありません ✨</div>
      </div>
    </div>
  </div>

  <!-- 資料から一括取り込み -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>📥</span>
      <h2>資料から一括取り込み</h2>
      <span style="flex:1"></span>
      <span style="font-size:12px;color:var(--text-muted)">AIが仕分け→確認して追加</span>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:8px">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:10px">就業規則・研修資料・マニュアルなどを貼り付けて「AIで仕分け」を押すと、自動で知識候補に分解します。<strong>長文も自動でチャンク分割して処理します。</strong>確認・修正してから知識ベースに追加してください。</p>
      <textarea class="form-textarea" id="import-src" placeholder="例：毛100%のセーターはネットに入れて洗う。タンブル乾燥不可。裏返して洗うのがおすすめ。乾燥機は避けてスチームでうかしながらアイロン。毛玉は引っぱらず毛玉取り器で…" style="min-height:90px"></textarea>
      <div class="form-row" style="margin-top:10px">
        <button class="btn btn-primary btn-sm" id="import-btn" onclick="bulkSort()">🪄 AIで仕分け</button>
        <button class="btn btn-outline btn-sm" onclick="clearImport()">クリア</button>
      </div>
      <div id="import-result" style="margin-top:16px"></div>
    </div>
  </div>
  <!-- WEBサイト取り込み -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>🌐</span>
      <h2>WEBサイトから取り込み</h2>
      <span id="websrc-count" class="log-count">0件</span>
      <span id="web-note" style="font-size:12px;color:var(--success,#16a34a);margin-left:10px"></span>
      <span style="flex:1"></span>
      <button class="btn btn-sync btn-sm" id="web-refresh-all" onclick="refreshAllWebSources()"><svg class="sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> すべて更新</button>
      <button class="btn btn-primary btn-sm" onclick="toggleWebForm()">＋ サイトを追加</button>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:8px">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:12px">公式サイトやお役立ちページのURLを登録すると、本文を取得して<b>知識資料ストック</b>に保存し、スタッフFAQの回答参考に使います。<b>週1回 自動更新</b>（内容に変化が無ければ何もしません）。AIでの知識ベース化は各サイトの「🪄 AIで知識化」を押したときだけ実行します。</p>
      <!-- 追加フォーム -->
      <div id="web-form" style="display:none;background:var(--surface-1,#f7f9fd);border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:12px">
        <div class="form-row" style="margin-bottom:10px">
          <input class="form-input" id="web-url" placeholder="https://example.com/page" style="flex:2">
          <input class="form-input" id="web-cat" placeholder="カテゴリ（例：公式サイト）" style="flex:1">
        </div>
        <div class="form-row" style="margin-top:4px">
          <button class="btn btn-primary btn-sm" id="web-add-btn" onclick="addWebSource()">📥 取り込む</button>
          <button class="btn btn-outline btn-sm" onclick="toggleWebForm()">キャンセル</button>
        </div>
      </div>
      <div id="websrc-list"><div class="kb-empty">登録されたWEBサイトがありません</div></div>
    </div>
  </div>

  <!-- 資料ストック -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>📚</span>
      <h2>知識資料ストック</h2>
      <span id="doc-count" class="log-count">0件</span>
      <button class="btn btn-primary btn-sm" onclick="toggleDocForm()" style="margin-left:auto">＋ 資料を追加</button>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:8px">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:12px">就業規則・研修資料・マニュアルなどをそのまま登録。質問時にキーワードで該当箇所を抽出し、AIの回答参考に渡します。</p>
      <!-- 追加フォーム -->
      <div id="doc-form" style="display:none;background:var(--surface-1,#f7f9fd);border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:12px">
        <div class="form-row" style="margin-bottom:10px">
          <input class="form-input" id="doc-title" placeholder="資料名（例：就業規則 2026年版）" style="flex:1">
          <input class="form-input" id="doc-cat" placeholder="カテゴリ（例：規則・制度）" style="flex:1">
        </div>
        <textarea class="form-textarea" id="doc-content" placeholder="内容を貼り付け（長文OK）" style="min-height:120px"></textarea>
        <div class="form-row" style="margin-top:10px">
          <button class="btn btn-primary btn-sm" onclick="addDoc()">💾 保存</button>
          <button class="btn btn-outline btn-sm" onclick="toggleDocForm()">キャンセル</button>
        </div>
      </div>
      <div id="doc-list"><div class="kb-empty">資料がありません</div></div>
    </div>
  </div>

  <!-- 知識ベース管理 -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>📚</span>
      <h2>知識ベース</h2>
      <span style="flex:1"></span>
      <button class="btn btn-sm btn-primary" onclick="toggleAddForm()">＋ 追加</button>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:8px">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <div id="add-form-wrap" style="display:none">
        <div class="kb-add-form">
          <label>質問・キーワード</label>
          <input class="form-input" id="new-q" placeholder="例：高級ダウンの素材確認方法">
          <label>回答内容（【知識】【対応手順】【ベスト提案】の見出しが使えます）</label>
          <textarea class="form-textarea" id="new-a" placeholder="【知識】事実・基準・理由&#10;【対応手順】受付・処理でどう動くか&#10;【ベスト提案】お客様への提案&#10;（観点が無いものは省略可。単純な用語説明は本文だけでOK）"></textarea>
          <label>カテゴリ（任意）</label>
          <input class="form-input" id="new-cat" placeholder="例：受付・素材確認・シミ抜き・料金">
          <label>出典メモ（任意）</label>
          <input class="form-input" id="new-src" placeholder="例：社内マニュアルVer.3">
          <label>参考画像・PDF（任意・最大5件）</label>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <label class="btn btn-sm btn-outline" style="cursor:pointer;margin:0">
              📎 ファイルを選んでアップロード
              <input type="file" accept="image/*,application/pdf" style="display:none" onchange="uploadFaqFile(this)">
            </label>
            <span id="upload-status" style="display:none;font-size:12px;color:var(--text-sub)"></span>
          </div>
          <div id="new-img-preview" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px"></div>
          <textarea class="form-textarea" id="new-img" placeholder="https://... （直接URLや既存のGoogleドライブ共有リンクを貼ってもOK・改行かカンマ区切り）" style="min-height:48px" oninput="renderNewImgPreview()"></textarea>
          <div id="new-dup-warn"></div>
          <div class="form-row">
            <button class="btn btn-primary btn-sm" onclick="addKB()">登録する</button>
            <button class="btn btn-outline btn-sm" onclick="toggleAddForm()">キャンセル</button>
          </div>
        </div>
      </div>

      <div id="kb-filter-chips" style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">
        <button class="kb-chip log-chip active" data-f="all" onclick="setKbFilter('all')">すべて</button>
        <button class="kb-chip log-chip" data-f="unapproved" onclick="setKbFilter('unapproved')">未承認</button>
        <button class="kb-chip log-chip" data-f="approved" onclick="setKbFilter('approved')">承認済み</button>
      </div>
      <div id="search-kb-wrap" style="margin-bottom:14px">
        <input class="form-input" id="kb-search" placeholder="🔍 知識を検索..." oninput="renderKB()" style="width:100%">
      </div>

      <div class="kb-list" id="kb-list">
        <div class="kb-empty">知識がまだ登録されていません</div>
      </div>
    </div>
  </div>

  <!-- 表示設定 -->
  <div class="card">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>🔤</span>
      <h2>表示設定</h2>
      <span style="flex:1"></span>
      <span style="font-size:12px;color:var(--text-muted)">スタッフFAQチャットの文字サイズ</span>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:8px">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <div class="fs-options" id="fs-options">
        <button class="fs-btn" data-fs="14" onclick="setChatFontSize(14)">小</button>
        <button class="fs-btn" data-fs="15" onclick="setChatFontSize(15)">標準</button>
        <button class="fs-btn" data-fs="17" onclick="setChatFontSize(17)">大</button>
        <button class="fs-btn" data-fs="19" onclick="setChatFontSize(19)">特大</button>
      </div>
      <div class="fs-preview">
        <div class="fs-preview-bubble">あ、こんにちは！文字サイズの見え方はこのくらいです。</div>
      </div>

      <div style="margin-top:20px;border-top:1px solid var(--border);padding-top:16px;">
        <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:var(--text)">💴 料金表示ルール</div>
        <div style="font-size:12px;color:var(--text-muted);line-height:1.6;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 12px;">
          ✅ 知識ベース内の料金は<b>常に非表示</b>（古い可能性があるため）<br>
          ✅ <b>price_seed.js の最新料金</b>を優先してチャットに表示<br>
          ✅ 料金表にない品目は「担当スタッフにお問い合わせください」と回答
        </div>
      </div>
    </div>
  </div>

  <!-- AI GAS トークン設定 -->
  <div class="card faq-admin-only" style="margin-top:16px">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>🤖</span>
      <h2>AI設定（一括取り込み用）</h2>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:auto">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:14px;line-height:1.7">
        「資料からAI一括取り込み」で使うAIプロキシGASのURLとトークンを設定します。<br>
        <span style="font-size:12px;color:var(--text-muted)">GASスクリプトの <code>AUTH_TOKEN</code> に設定した値を入力してください</span>
      </p>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px">
        <div>
          <label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:4px">AI GAS URL（省略すると既定URLを使用）</label>
          <input class="form-input" id="ai-gas-url" placeholder="https://script.google.com/macros/s/..." style="width:100%">
        </div>
        <div>
          <label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:4px">AI GAS トークン</label>
          <div style="display:flex;gap:8px">
            <input class="form-input" id="ai-gas-token" type="password" placeholder="GASスクリプトに設定したトークン値" style="flex:1">
            <button class="btn btn-primary btn-sm" onclick="saveAiGasToken()">保存</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- クラウド設定 -->
  <div class="card faq-admin-only" style="margin-top:16px">
    <div class="card-head" onclick="toggleCardCollapse(this,event)" style="cursor:pointer">
      <span>☁️</span>
      <h2>Googleスプレッドシート連携</h2>
      <span style="flex:1"></span>
      <button class="btn btn-sync btn-sm" onclick="forceSyncFromCloud()"><svg class="sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg> 取得</button>
      <button class="btn btn-sync btn-sm" onclick="forcePushToCloud()" style="margin-left:6px;background:linear-gradient(135deg,#059669,#0d9488)"><svg class="sync-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="12 5 12 19"/><polyline points="19 12 12 5 5 12"/></svg> 全件送信</button>
      <span class="card-toggle-icon" style="font-size:12px;color:var(--text-muted);margin-left:8px">▸</span>
    </div>
    <div class="card-body" style="display:none">
      <p style="font-size:13px;color:var(--text-sub);margin-bottom:14px;line-height:1.7">
        GASウェブアプリのURLを設定すると、知識ベース・未回答リストが全店舗で共有されます。<br>
        <span style="font-size:12px;color:var(--text-muted)">スクリプト: <code>gas/faq-knowledge-base.gs</code> をコピペしてデプロイしてください</span>
      </p>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:14px">
        <div>
          <label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:4px">GAS ウェブアプリ URL</label>
          <input class="form-input" id="cloud-gas-url" placeholder="https://script.google.com/macros/s/..." style="width:100%">
        </div>
        <div>
          <label style="font-size:11px;font-weight:600;color:var(--text-sub);display:block;margin-bottom:4px">認証トークン（書き込み用・AUTH_TOKEN）</label>
          <input class="form-input" id="cloud-token" type="password" placeholder="スクリプトプロパティに設定した値" style="width:100%">
        </div>
      </div>
      <label style="display:flex;align-items:center;gap:12px;cursor:pointer;margin-bottom:14px">
        <div id="cloud-enable-toggle" data-on="0" onclick="toggleCloudEnabled()" style="width:44px;height:24px;border-radius:12px;background:var(--border);position:relative;transition:background .2s;cursor:pointer;flex-shrink:0">
          <div id="cloud-toggle-knob" style="position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:transform .2s;box-shadow:0 1px 3px rgba(0,0,0,.3)"></div>
        </div>
        <span style="font-size:13px;font-weight:600" id="cloud-enable-label">OFF（ローカルのみ）</span>
      </label>
      <button class="btn btn-primary btn-sm" onclick="saveCloudSettingsFromUI()">保存して同期</button>
      <div id="cloud-sync-msg" style="display:none;margin-top:10px;font-size:12px;color:var(--text-sub);padding:8px 12px;background:var(--surface2);border-radius:8px"></div>
    </div>
  </div>
`;

// ═══════════════════════════════════════════════
//  初期化
// ═══════════════════════════════════════════════
async function saveAiGasToken() {
  const url = (document.getElementById('ai-gas-url')?.value || '').trim();
  const val = (document.getElementById('ai-gas-token')?.value || '').trim();
  try {
    if (url) localStorage.setItem('miwa_faq_ai_url', url);
    else localStorage.removeItem('miwa_faq_ai_url');
    localStorage.setItem('miwa_faq_ai_token', val);
  } catch(e) {}
  // AI設定はこの端末にだけ保存する（シートへの共有は廃止：トークンが誰でも読める状態になるため）
  alert(val ? 'AI設定をこの端末に保存しました。' : 'トークンをクリアしました。');
}
async function initAiGasTokenUI() {
  const urlEl = document.getElementById('ai-gas-url');
  const tokEl = document.getElementById('ai-gas-token');
  try {
    const u = localStorage.getItem('miwa_faq_ai_url');
    const t = localStorage.getItem('miwa_faq_ai_token');
    if (urlEl && u) urlEl.value = u;
    if (tokEl && t) tokEl.value = t;
  } catch(e) {}
  // （旧：シート「FAQ設定」から読み込み → 廃止。AI設定は端末ごとに保存）
}

// ═══════════════════════════════════════════════
//  質問ログの状態（アーカイブ／不要／未回答抑制）を全端末共有
//  共有クラウド（polished-cloud.jsx）の専用シートに保存。
//  行: { kind:'archive'|'needless'|'suppressed', value }
// ═══════════════════════════════════════════════
const FAQ_LOGSTATE_SHEET = 'FAQログ状態';
let _pushLogStateTimer = null;

async function loadLogStateFromCloud() {
  if (!faqCloudEnabled()) return;
  try {
    const rows = await faqCloudGet(FAQ_LOGSTATE_SHEET);
    if (!Array.isArray(rows)) return;
    const arch = new Set(), need = new Set(), supp = new Set();
    rows.forEach(r => {
      const kind = String(r.kind || ''); const val = String(r.value || '');
      if (!val) return;
      if (kind === 'archive') arch.add(val);
      else if (kind === 'needless') need.add(val);
      else if (kind === 'suppressed') supp.add(val);
    });
    // ローカルとクラウドを結合（初回同期でどちらの状態も失わない）
    _archivedLogIds = new Set([..._archivedLogIds, ...arch]);
    _needlessLogIds = new Set([..._needlessLogIds, ...need]);
    _suppressedUAQuestions = new Set([..._suppressedUAQuestions, ...supp]);
    try { localStorage.setItem(FAQ_LOG_ARCHIVE_KEY, JSON.stringify([..._archivedLogIds])); } catch(e) {}
    try { localStorage.setItem(FAQ_LOG_NEEDLESS_KEY, JSON.stringify([..._needlessLogIds])); } catch(e) {}
    try { localStorage.setItem(FAQ_UA_SUPPRESSED_KEY, JSON.stringify([..._suppressedUAQuestions])); } catch(e) {}
    if (typeof renderFaqLog === 'function') renderFaqLog();
    if (typeof renderUnanswered === 'function') renderUnanswered();
  } catch(e) {}
}

function pushLogStateToCloud() {
  if (!faqCloudEnabled()) return;
  // 連続トグルをまとめて1回だけ送信（デバウンス）
  if (_pushLogStateTimer) clearTimeout(_pushLogStateTimer);
  _pushLogStateTimer = setTimeout(() => {
    const rows = [];
    _archivedLogIds.forEach(v => rows.push({ kind: 'archive', value: String(v) }));
    _needlessLogIds.forEach(v => rows.push({ kind: 'needless', value: String(v) }));
    _suppressedUAQuestions.forEach(v => rows.push({ kind: 'suppressed', value: String(v) }));
    faqCloudReplaceAll(FAQ_LOGSTATE_SHEET, rows).catch(() => {});
  }, 800);
}

function initFaqAdmin() {
  loadFaq();
  loadFaqDocs();
  loadWebSources();
  initAiGasTokenUI();
  renderDocs();
  renderWebSources();
  faqLog = loadLocalLog();
  faqLogSource = 'local';
  updateStats();
  try { const v = localStorage.getItem(PRICE_MASK_KEY); if (v !== null) applyPriceMaskUI(v === '1'); } catch (e) {}
  initChatFontSize();
  renderKB();
  renderUnanswered();
  loadArchivedLogIds();
  loadNeedlessLogIds();
  loadSeenLogIds();
  loadSuppressedUAQuestions();
  // キャッシュからログを先に表示（初回読み込み時に白画にならないよう）
  const _cachedLog = localStorage.getItem('miwa.faq.log.cache.v1');
  if (_cachedLog) { try { faqLog = JSON.parse(_cachedLog); faqLogSource = 'local'; } catch(e) {} }
  renderFaqLog();
  // 初回ロード時に最新ログを取得
  setTimeout(() => refreshFaqLogRemote(), 500);
  // クラウドUI初期化と同期（すぐ実行・cloudGet待機はsyncKBFromCloud内で対応）
  setTimeout(() => { initCloudUI(); syncKBFromCloud(); loadLogStateFromCloud(); }, 0);
  // WEBソースの週次自動更新（ロード後、クラウド同期が落ち着いてから判定）
  setTimeout(() => maybeAutoRefreshWeb(), 8000);
  // 60秒ごとに質問ログを自動更新
  setInterval(() => refreshFaqLogRemote(), 60000);
  // 管理者専用セクションの表示制御
  if (!isAdmin()) {
    document.querySelectorAll('.faq-admin-only').forEach(el => { el.style.display = 'none'; });
  }
}

// グローバル公開（jsx 側 / inline onclick から参照）
window.FAQ_ADMIN_MARKUP = FAQ_ADMIN_MARKUP;
window.initFaqAdmin = initFaqAdmin;
