// Staff Development Status — data layer (prototype).
// Mirrors the production Google Spreadsheet: 1 record = 1 row, snake_case columns.
// Production: every function in `api` becomes a fetch to the GAS endpoint (auth via the existing
// みわダッシュボード session, verified server-side). Nothing here should read Sheets directly from the browser.

export const CATEGORY_KEYS = { '勤務姿勢':'work_attitude', 'マナー':'manner', '接客':'service', '受付':'reception', '知識':'knowledge', '提案力':'proposal', 'お渡し':'handover', '店舗運営':'store_ops' };
export const CATEGORY_LABELS = Object.fromEntries(Object.entries(CATEGORY_KEYS).map(([k, v]) => [v, k]));
export const GROUP_KEYS = { '勤務':'work', 'スキル':'skill' };
const WEEKDAY_CODES = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const WEEKDAY_KEYS = { MON:'monday', TUE:'tuesday', WED:'wednesday', THU:'thursday', FRI:'friday', SAT:'saturday', SUN:'sunday' };
const WEEKDAY_CODE_OF = Object.fromEntries(Object.entries(WEEKDAY_KEYS).map(([c, k]) => [k, c]));
const AVAIL_TO_SHEET = { ok:'OK', partial:'PARTIAL', no:'NO' };
const AVAIL_FROM_SHEET = { OK:'ok', PARTIAL:'partial', NO:'no' };
const ANSWER_TO_SHEET = { yes:'YES', no:'NO', unknown:'UNCHECKED' };
const ANSWER_FROM_SHEET = { YES:'yes', NO:'no', UNCHECKED:'unknown' };
const WP_TO_SHEET = { agree:'AGREE', neutral:'NEUTRAL', disagree:'DISAGREE' };
const WP_FROM_SHEET = { AGREE:'agree', NEUTRAL:'neutral', DISAGREE:'disagree' };

const nowIso = () => new Date().toISOString();
let seq = 1000;
const newId = (prefix) => `${prefix}-${Date.now().toString(36)}${(seq++).toString(36)}`; // production: GAS issues collision-safe sequential IDs

// ---------- Sheets (mock rows) ----------
export const db = {
  stores: [
    { store_id: 'STR-001', store_name: '梅田店', active: true, display_order: 1 },
    { store_id: 'STR-002', store_name: '難波店', active: true, display_order: 2 },
    { store_id: 'STR-003', store_name: '天王寺店', active: true, display_order: 3 }
  ],
  users: [
    { user_id: 'USR-001', email: 'hq-sato@example.com', display_name: '本部 佐藤', role: 'ADMIN', staff_id: null, active: true },
    { user_id: 'USR-002', email: 'umeda-tanaka@example.com', display_name: '梅田店 店長 田中', role: 'EVALUATOR', staff_id: null, active: true },
    { user_id: 'USR-003', email: 'namba-yamamoto@example.com', display_name: '難波店 店長 山本', role: 'EVALUATOR', staff_id: null, active: true }
  ],
  staff: [
    { staff_id: '001', name: '田中 花子', store_id: 'STR-001', role: 'リーダー', employment_type: 'パート', status: 'ACTIVE', joined_date: '2023-04-01', created_at: '2023-04-01T00:00:00.000Z', updated_at: '2026-04-01T00:00:00.000Z' },
    { staff_id: '002', name: '佐藤 健', store_id: 'STR-002', role: 'スタッフ', employment_type: '正社員', status: 'ACTIVE', joined_date: '2024-10-01', created_at: '2024-10-01T00:00:00.000Z', updated_at: '2026-04-01T00:00:00.000Z' },
    { staff_id: '003', name: '鈴木 美咲', store_id: 'STR-001', role: 'スタッフ', employment_type: 'アルバイト', status: 'ACTIVE', joined_date: '2025-07-01', created_at: '2025-07-01T00:00:00.000Z', updated_at: '2026-04-01T00:00:00.000Z' }
  ],
  staff_profiles: [
    { staff_id: '001', saturday_availability: 'PARTIAL', sunday_availability: 'NO', busy_season_availability: 'OK', other_store_support: 'OK', updated_at: '2026-04-01T00:00:00.000Z' },
    { staff_id: '002', saturday_availability: 'OK', sunday_availability: 'NO', busy_season_availability: 'OK', other_store_support: 'PARTIAL', updated_at: '2026-04-01T00:00:00.000Z' },
    { staff_id: '003', saturday_availability: 'NO', sunday_availability: 'NO', busy_season_availability: 'PARTIAL', other_store_support: 'NO', updated_at: '2026-04-01T00:00:00.000Z' }
  ],
  staff_shift_patterns: [],
  shift_templates: [
    { shift_template_id: 'SFT-001', name: '早番', start_time: '09:00', end_time: '15:00', active: true, display_order: 1 },
    { shift_template_id: 'SFT-002', name: '中番', start_time: '10:00', end_time: '17:00', active: true, display_order: 2 },
    { shift_template_id: 'SFT-003', name: '遅番', start_time: '12:00', end_time: '18:00', active: true, display_order: 3 },
    { shift_template_id: 'SFT-004', name: 'フル', start_time: '09:00', end_time: '18:00', active: true, display_order: 4 },
    { shift_template_id: 'SFT-005', name: 'セパレート', start_time: null, end_time: null, active: true, display_order: 5 }
  ],
  staff_shift_templates: [
    { staff_id: '001', shift_template_id: 'SFT-001' }, { staff_id: '001', shift_template_id: 'SFT-002' }, { staff_id: '001', shift_template_id: 'SFT-004' },
    { staff_id: '002', shift_template_id: 'SFT-002' }, { staff_id: '002', shift_template_id: 'SFT-003' }, { staff_id: '002', shift_template_id: 'SFT-004' },
    { staff_id: '003', shift_template_id: 'SFT-001' }
  ],
  questions: [
  { question_id: "Q001", group: '勤務', category: '勤務姿勢', text: "五つの心を理解し、日常の業務で実践している", yes_criteria: "五つの心の意味を理解し、日常の業務や人との関わりの中で、その考え方に沿った行動が継続して見られる", criteria_detail: "「はい」という素直な心：素直に返事をする、自分を素直に表現する心。\n「すみません」という反省の心：自分の至らなさに気づき、謝る反省の心。\n「おかげさまで」という謙虚な心：周囲の支えや見えない力に気づく謙虚な心。\n「私がします」という奉仕の心：進んで主体的に動く、他者のために尽くす心。\n「ありがとう」という感謝の心：感謝の気持ちを言葉にして表す心。", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q002", group: '勤務', category: '勤務姿勢', text: "決められたルールを守っている", yes_criteria: "店舗・会社で定められた基本ルールを理解し、継続して守って業務を行っている", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q003", group: '勤務', category: '勤務姿勢', text: "業務上の指示を理解し、適切に行動している", yes_criteria: "指示された内容を理解して行動でき、不明点がある場合は内容を確認したうえで進めている", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q004", group: '勤務', category: '勤務姿勢', text: "勤務時間内に適切に休憩をとっている", yes_criteria: "業務状況を考慮しながら、決められた休憩を適切に取得している", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q005", group: '勤務', category: '勤務姿勢', text: "自分の担当業務を勤務時間内に完了できるよう行動している", yes_criteria: "業務量と残り時間を意識し、優先順位を考えながら担当業務を進めている", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q006", group: '勤務', category: '勤務姿勢', text: "任された仕事について、完了まで責任を持って対応している", yes_criteria: "任された業務を途中で放置せず、完了または必要な引き継ぎ・報告まで行っている", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q007", group: '勤務', category: '勤務姿勢', text: "手が空いた際に、必要な仕事を自分で見つけて行動している", yes_criteria: "指示を待つだけでなく、その時に必要な業務を自ら見つけて行動している", criteria_detail: "", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q008", group: '勤務', category: 'マナー', text: "業務に支障が出ないよう、私語や会話に配慮している", yes_criteria: "お客様がいる場面や作業状況を考え、業務・接客に支障を与える私語をしていない", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q009", group: '勤務', category: 'マナー', text: "他のスタッフに対して、相手に配慮した言葉遣いや態度で接している", yes_criteria: "挨拶・返事・依頼・確認などを、相手を尊重した言葉遣いや態度で行っている", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q010", group: '勤務', category: 'マナー', text: "相手を不快にさせたり、尊厳を傷つけたりする言動をしていない", yes_criteria: "威圧的・侮辱的・差別的な発言、必要以上の叱責など、職場で不適切な言動をしていない", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q011", group: 'スキル', category: '接客', text: "お客様の来店に気づき、速やかに対応している", yes_criteria: "来店に気づいたら、対応中などやむを得ない場合を除き、お客様を放置せず挨拶・受付へ移っている", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q012", group: 'スキル', category: '接客', text: "お客様の方を見て、笑顔で聞き取りやすい声で対応している", yes_criteria: "表情・視線・声量に配慮し、お客様が話しやすく聞き取りやすい対応をしている", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q013", group: 'スキル', category: '接客', text: "接客に適した丁寧な言葉遣いができている", yes_criteria: "基本的な敬語を使用し、馴れ馴れしい・威圧的・乱暴な言葉遣いをしていない", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q014", group: 'スキル', category: '接客', text: "お客様の話を遮らず、要望を最後まで聞いている", yes_criteria: "結論を決めつけたり途中で遮ったりせず、まずお客様の話を聞いている", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q015", group: 'スキル', category: '接客', text: "お客様の要望を確認し、認識違いがないよう対応している", yes_criteria: "コース・加工・仕上がり日など重要な内容について、必要に応じて復唱・確認している", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q016", group: 'スキル', category: '接客', text: "お客様の状況に応じた心配り・気遣いのある対応をしている", yes_criteria: "荷物の多い方、高齢の方、急いでいる方など、状況を見て必要な声掛けや対応をしている", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q017", group: 'スキル', category: '接客', text: "専門的な内容を、お客様に分かりやすく説明している", yes_criteria: "専門用語だけに頼らず、クリーニングに詳しくないお客様にも理解できる言葉で説明している", criteria_detail: "", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q018", group: 'スキル', category: '接客', text: "お客様からの質問に、内容に応じて適切に回答している", yes_criteria: "質問内容を理解し、自分が持っている知識の範囲で正確かつ分かりやすく回答している", criteria_detail: "", display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q019", group: 'スキル', category: '接客', text: "電話での問い合わせに、丁寧かつ適切に対応している", yes_criteria: "店名・挨拶・用件確認など基本的な電話応対を行い、必要事項を正確に聞き取り・案内している", criteria_detail: "", display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q020", group: 'スキル', category: '接客', text: "トラブルやご不満があった際、まずお客様の話を聞き、必要な対応ができている", yes_criteria: "言い訳や反論を先にせず状況を確認し、必要に応じて謝意・謝罪を伝え、適切な対応につなげている", criteria_detail: "", display_order: 10, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q021", group: 'スキル', category: '接客', text: "来店から退店まで、丁寧な接客を維持している", yes_criteria: "受付開始時だけでなく、説明・会計・お見送りまで態度を大きく変えず丁寧に対応している", criteria_detail: "", display_order: 11, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q022", group: 'スキル', category: '受付', text: "預かる品物の種類を正しく見極めて受付している", yes_criteria: "品物の種類・形状などを確認し、適切な商品区分で受付・登録している", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q023", group: 'スキル', category: '受付', text: "受付時に品物の点数を正しく確認している", yes_criteria: "預かる品物を確認し、実際の点数と受付内容に相違がない", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q024", group: 'スキル', category: '受付', text: "ポケットの中身を確認している", yes_criteria: "ポケットのある品物を確認し、残置物があった場合はお客様への返却・確認を行っている", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q025", group: 'スキル', category: '受付', text: "シミ・汚れの位置と状態を確認している", yes_criteria: "目立つシミや汚れを受付時に確認し、必要な案内・記録につなげている", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q026", group: 'スキル', category: '受付', text: "キズ・破れ・ほつれなど、品物の状態を確認している", yes_criteria: "受付時に既存の損傷を確認し、必要に応じてお客様への確認・記録を行っている", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q027", group: 'スキル', category: '受付', text: "ボタン・ファスナー・装飾品などの付属品を確認している", yes_criteria: "欠損・破損・特殊な装飾などを確認し、必要な案内・記録を行っている", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q028", group: 'スキル', category: '受付', text: "ブランド・素材・特殊品など、注意が必要な品物を見分けている", yes_criteria: "高級ブランド、デリケート素材、皮革・装飾品など、通常品と異なる注意が必要な品物を見分けている", criteria_detail: "", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q029", group: 'スキル', category: '受付', text: "仕上がり日・料金を正しく登録し、お客様へ案内している", yes_criteria: "受付内容に応じた料金・仕上がり日を正しく登録し、お客様へ伝えている", criteria_detail: "", display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q030", group: 'スキル', category: '知識', text: "ドライコース4種の違いを説明できる", yes_criteria: "各コースの特徴・違い・適した品物や要望について説明できる", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q031", group: 'スキル', category: '知識', text: "ワイシャツコース3種の違いを説明できる", yes_criteria: "各コースの特徴・違いを理解し、お客様の要望に合わせて説明できる", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q032", group: 'スキル', category: '知識', text: "ドライクリーニングと水洗いの違いを説明できる", yes_criteria: "洗浄方法や得意な汚れなど、基本的な違いを分かりやすく説明できる", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q033", group: 'スキル', category: '知識', text: "衣類の主な素材の特徴と注意点を説明できる", yes_criteria: "ウール・綿・麻・シルク・カシミヤなど、主な素材の特徴と注意点を説明できる", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q034", group: 'スキル', category: '知識', text: "シミ抜きメニューの内容を説明できる", yes_criteria: "店舗で受付するシミ抜きの種類・料金・基本的な違いを説明できる", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q035", group: 'スキル', category: '知識', text: "さらさらドライ・汗抜き加工の特徴と違いを説明できる", yes_criteria: "それぞれの目的・効果・違いと、どのような場合に適しているかを説明できる", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q036", group: 'スキル', category: '知識', text: "撥水加工の目的と効果を説明できる", yes_criteria: "加工の目的・効果・適した品物など、基本的な内容を説明できる", criteria_detail: "", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q037", group: 'スキル', category: '知識', text: "防虫加工の目的と効果を説明できる", yes_criteria: "防虫加工の目的と、どのような衣類・保管時に適しているかを説明できる", criteria_detail: "", display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q038", group: 'スキル', category: '知識', text: "シロセット加工の効果と加工後のお手入れ方法を説明できる", yes_criteria: "加工の目的・効果・加工後の基本的な取り扱いを説明できる", criteria_detail: "", display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q039", group: 'スキル', category: '知識', text: "デリケート素材や特殊な衣類の主な注意点を説明できる", yes_criteria: "高級衣料、シルク・カシミヤ、皮革・装飾品など、通常品と異なる主な注意点を説明できる", criteria_detail: "", display_order: 10, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q040", group: 'スキル', category: '知識', text: "クリーニング後の取り扱いについて説明できる", yes_criteria: "包装の外し方・保管方法など、仕上がり品の基本的な取り扱いを案内できる", criteria_detail: "", display_order: 11, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q041", group: 'スキル', category: '知識', text: "店舗で取り扱っている主要サービスの内容を説明できる", yes_criteria: "リフォームや特殊クリーニングなど、主要サービスの基本内容や受付可否を案内できる", criteria_detail: "", display_order: 12, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q042", group: 'スキル', category: '提案力', text: "お客様の困りごとや要望を確認してから提案している", yes_criteria: "汚れ・着用状況・希望などを確認してから、必要なサービスを提案している", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q043", group: 'スキル', category: '提案力', text: "品物の状態に応じて、適切なコース・加工・サービスを提案している", yes_criteria: "素材・汚れ・着用状況などを確認し、その品物に適した選択肢を提案している", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q044", group: 'スキル', category: '提案力', text: "シミの状態に応じて、必要なシミ抜きを案内している", yes_criteria: "シミを確認し、シミ抜きが適している場合に案内している", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q045", group: 'スキル', category: '提案力', text: "キャンペーンや季節商品を、適切なお客様へ案内している", yes_criteria: "対象となる品物・季節・お客様の状況を見て適切に案内している", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q046", group: 'スキル', category: '提案力', text: "衣類を長く使用するために必要なメンテナンスを提案している", yes_criteria: "衣類の状態に応じ、加工・リフォームなど長持ちにつながる提案をしている", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q047", group: 'スキル', category: '提案力', text: "料金やサービス内容を説明し、お客様が選択できるよう提案している", yes_criteria: "料金・内容・主な効果を説明したうえで、一方的に決めずお客様の意思を確認している", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q048", group: 'スキル', category: '提案力', text: "お客様に必要性の低いサービスを無理に勧めていない", yes_criteria: "売上だけを目的に不要なサービスを勧めず、お客様や品物に合った提案をしている", criteria_detail: "", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q049", group: 'スキル', category: 'お渡し', text: "入荷予定の品物が揃っているか確認している", yes_criteria: "仕上がり予定品について未入荷・不足がないか確認し、問題があれば必要な対応につなげている", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q050", group: 'スキル', category: 'お渡し', text: "アッセンブリ時に、プレスや仕上がり状態を確認している", yes_criteria: "シワ・型崩れ・プレス不良などがないか確認し、問題のある品物をそのままお渡しに回していない", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q051", group: 'スキル', category: 'お渡し', text: "アッセンブリ時に、包装状態を確認している", yes_criteria: "包装の破れ・乱れ・品物の挟み込みなど、お渡しに適さない状態がないか確認している", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q052", group: 'スキル', category: 'お渡し', text: "お渡し前に、品物と伝票を照合している", yes_criteria: "お客様の品物・伝票・受付内容を照合し、取り違えがないことを確認している", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q053", group: 'スキル', category: 'お渡し', text: "シミ・汚れの処理結果を確認している", yes_criteria: "受付時に確認したシミ・汚れについて処理結果を確認している", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q054", group: 'スキル', category: 'お渡し', text: "仕上がりに問題を発見した場合、そのままお渡しせず適切に対応している", yes_criteria: "再処理・確認等が必要な品物をそのまま渡さず、店舗ルールに沿って対応している", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q055", group: 'スキル', category: 'お渡し', text: "仕上がり状態を確認してからお渡ししている", yes_criteria: "お客様へ渡す際に品物の状態を目視し、問題がないことを最終確認してからお渡ししている", criteria_detail: "", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q056", group: 'スキル', category: 'お渡し', text: "お渡しする品物の点数をお客様と確認している", yes_criteria: "お渡し時に点数を確認し、渡し忘れや取り違えを防いでいる", criteria_detail: "", display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q057", group: 'スキル', category: 'お渡し', text: "仕上がり結果や必要な注意事項をお客様へ説明している", yes_criteria: "シミの処理結果・再処理・加工・取り扱いなど、伝える必要がある内容を正しく説明している", criteria_detail: "", display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q058", group: 'スキル', category: '店舗運営', text: "レジ・受付システムの基本操作を一人で行える", yes_criteria: "通常の受付・会計・お渡しなど、日常的に必要な基本操作を一人で行える", criteria_detail: "", display_order: 1, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q059", group: 'スキル', category: '店舗運営', text: "入荷品・仕上がり品を決められた方法で整理している", yes_criteria: "所定の場所・ルールに従って整理し、取り違えや紛失につながる状態にしていない", criteria_detail: "", display_order: 2, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q060", group: 'スキル', category: '店舗運営', text: "店内・受付カウンターを整理された状態に保っている", yes_criteria: "接客スペースや作業場所を確認し、必要な清掃・整理整頓を行っている", criteria_detail: "", display_order: 3, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q061", group: 'スキル', category: '店舗運営', text: "混雑時に業務の優先順位を判断して対応している", yes_criteria: "お客様対応・電話・受付・店舗作業などの状況から、優先すべき業務を判断している", criteria_detail: "", display_order: 4, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q062", group: 'スキル', category: '店舗運営', text: "自分で判断できないことや確認が必要なことを、適切な相手に確認してから対応している", yes_criteria: "推測や無理な自己判断で進めず、内容に応じて同僚・責任者・工場などへ確認して対応している", criteria_detail: "", display_order: 5, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q063", group: 'スキル', category: '店舗運営', text: "次の勤務者に必要な情報を正確に引き継ぎ・申し送りしている", yes_criteria: "未完了業務・お客様対応・注意品など、次の勤務者に必要な情報を正確に伝えている", criteria_detail: "", display_order: 6, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q064", group: 'スキル', category: '店舗運営', text: "一人勤務中でも店舗のルール・品質基準を維持している", yes_criteria: "他スタッフや責任者がその場にいなくても、受付・接客・判断・品質管理・店舗ルールを維持し、一人で店舗業務を行える状態にある", criteria_detail: "一人で店舗に立てることを育成目標とするため、一人勤務を任せられる水準に達していない場合はNOで評価する。", display_order: 7, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q065", group: 'スキル', category: '店舗運営', text: "ワイシャツ・ドライ品のボタン付けができる", yes_criteria: "必要なボタンを確認し、店舗で定められた方法で適切に取り付けることができる", criteria_detail: "", display_order: 8, answer_format: 'YES_NO_UNCHECKED', active: true },
  { question_id: "Q066", group: 'スキル', category: '店舗運営', text: "サイドワーク業務を適切に行っている", yes_criteria: "担当するサイドワークの内容と実施タイミングを理解し、清掃・棚詰め・資材の在庫確認や補充・お引き取りコールなど必要な業務を適切に行っている", criteria_detail: "店舗や勤務時間帯により担当内容が異なる場合は、本人が担当するサイドワークを基準に評価する。", display_order: 9, answer_format: 'YES_NO_UNCHECKED', active: true }
  ],
  workplace_questions: [
    { question_id: 'WQ001', text: '業務上必要な情報がスタッフ間で共有されている', display_order: 1, active: true },
    { question_id: 'WQ002', text: '引継ぎや申し送りが適切に行われている', display_order: 2, active: true },
    { question_id: 'WQ003', text: '分からないことを相談・質問しやすい', display_order: 3, active: true },
    { question_id: 'WQ004', text: 'ミスや問題が起きたときに報告しやすい', display_order: 4, active: true },
    { question_id: 'WQ005', text: '他のスタッフから必要な協力を得られる', display_order: 5, active: true },
    { question_id: 'WQ006', text: 'スタッフ同士がお互いに配慮して働いている', display_order: 6, active: true },
    { question_id: 'WQ007', text: '店長・責任者に意見や相談を伝えやすい', display_order: 7, active: true },
    { question_id: 'WQ008', text: '店舗内で決められたルールや仕事の進め方が共有されている', display_order: 8, active: true },
    { question_id: 'WQ009', text: '業務上の困りごとや問題が放置されず対応されている', display_order: 9, active: true },
    { question_id: 'WQ010', text: 'この店舗は働きやすい環境だと感じる', display_order: 10, active: true }
  ],
  evaluations: [],
  evaluation_answers: [],
  evaluation_scores: [],
  workplace_check_records: [],
  workplace_check_answers: [],
  special_abilities: [
    { ability_id: 'ABL-001', name: '接客上手', type: 'SPECIAL_ABILITY', description: '接客カテゴリ90点以上', icon: '★', active: true, display_order: 1 },
    { ability_id: 'ABL-002', name: '受付の達人', type: 'SPECIAL_ABILITY', description: '受付カテゴリ90点以上', icon: '★', active: true, display_order: 2 },
    { ability_id: 'ABL-003', name: '技術知識', type: 'SPECIAL_ABILITY', description: '知識カテゴリ90点以上', icon: '★', active: true, display_order: 3 },
    { ability_id: 'ABL-004', name: '提案上手', type: 'SPECIAL_ABILITY', description: '提案力カテゴリ90点以上', icon: '★', active: true, display_order: 4 },
    { ability_id: 'ABL-005', name: '品質番人', type: 'SPECIAL_ABILITY', description: 'お渡しカテゴリ90点以上', icon: '★', active: true, display_order: 5 },
    { ability_id: 'ABL-006', name: '店舗運営力', type: 'SPECIAL_ABILITY', description: '店舗運営カテゴリ90点以上', icon: '★', active: true, display_order: 6 },
    { ability_id: 'ABL-007', name: '信頼されるスタッフ', type: 'TITLE', description: '勤務姿勢90点以上 かつ マナー90点以上', icon: '👑', active: true, display_order: 7 },
    { ability_id: 'ABL-008', name: '繁忙対応', type: 'SPECIAL_ABILITY', description: '店舗運営80点以上 かつ「混雑時に業務の優先順位を判断して対応している」がYES', icon: '★', active: true, display_order: 8 },
    { ability_id: 'ABL-009', name: 'オールラウンダー', type: 'TITLE', description: '8カテゴリすべて80点以上', icon: '👑', active: true, display_order: 9 },
    { ability_id: 'ABL-010', name: 'エーススタッフ', type: 'TITLE', description: '総合90点以上 かつ 8カテゴリすべて70点以上', icon: '👑', active: true, display_order: 10 }
  ],
  // rule_type: CATEGORY_SCORE (target=category name | ALL) / OVERALL_SCORE / ANSWER (target=question_id, value=YES|NO)
  // rules sharing an ability are AND-ed; rule_group reserved for future OR groups.
  special_ability_rules: [
    { rule_id: 'RUL-001', ability_id: 'ABL-001', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '接客', operator: '>=', value: 90 },
    { rule_id: 'RUL-002', ability_id: 'ABL-002', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '受付', operator: '>=', value: 90 },
    { rule_id: 'RUL-003', ability_id: 'ABL-003', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '知識', operator: '>=', value: 90 },
    { rule_id: 'RUL-004', ability_id: 'ABL-004', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '提案力', operator: '>=', value: 90 },
    { rule_id: 'RUL-005', ability_id: 'ABL-005', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: 'お渡し', operator: '>=', value: 90 },
    { rule_id: 'RUL-006', ability_id: 'ABL-006', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '店舗運営', operator: '>=', value: 90 },
    { rule_id: 'RUL-007', ability_id: 'ABL-007', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '勤務姿勢', operator: '>=', value: 90 },
    { rule_id: 'RUL-008', ability_id: 'ABL-007', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: 'マナー', operator: '>=', value: 90 },
    { rule_id: 'RUL-009', ability_id: 'ABL-008', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: '店舗運営', operator: '>=', value: 80 },
    { rule_id: 'RUL-010', ability_id: 'ABL-008', rule_group: 1, rule_type: 'ANSWER', target: 'Q061', operator: '==', value: 'YES' },
    { rule_id: 'RUL-011', ability_id: 'ABL-009', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: 'ALL', operator: '>=', value: 80 },
    { rule_id: 'RUL-012', ability_id: 'ABL-010', rule_group: 1, rule_type: 'OVERALL_SCORE', target: null, operator: '>=', value: 90 },
    { rule_id: 'RUL-013', ability_id: 'ABL-010', rule_group: 1, rule_type: 'CATEGORY_SCORE', target: 'ALL', operator: '>=', value: 70 }
  ],
  audit_log: [],
  // MANUAL grants (AUTO grants are derived on read from the latest evaluation, not stored).
  staff_special_abilities: [
    { staff_special_ability_id: 'SSA-0001', staff_id: '002', ability_id: 'ABL-011', source: 'MANUAL', granted_by_user_id: 'USR-001', granted_at: '2026-04-05T00:00:00.000Z', note: '新人スタッフのトレーナーを担当', active: true }
  ]
};
// MANUAL-only abilities (no rules) appended to the master.
db.special_abilities.push(
  { ability_id: 'ABL-011', name: '新人指導', type: 'SPECIAL_ABILITY', description: '新人スタッフの指導・フォローを担っている（管理者付与）', icon: '★', active: true, display_order: 11 },
  { ability_id: 'ABL-012', name: '工場連携', type: 'SPECIAL_ABILITY', description: '工場との確認・調整を任せられる（管理者付与）', icon: '★', active: true, display_order: 12 },
  { ability_id: 'ABL-013', name: 'リフォーム受付', type: 'SPECIAL_ABILITY', description: 'リフォーム・お直しの受付ができる（管理者付与）', icon: '★', active: true, display_order: 13 },
  { ability_id: 'ABL-014', name: 'クレーム対応', type: 'SPECIAL_ABILITY', description: 'クレームの一次対応を任せられる（管理者付与）', icon: '★', active: true, display_order: 14 },
  { ability_id: 'ABL-015', name: '電話応対', type: 'SPECIAL_ABILITY', description: '電話問い合わせを一人で完結できる（管理者付与）', icon: '★', active: true, display_order: 15 }
);

// ---------- Special-ability evaluation (runs in GAS in production) ----------
function compare(actual, operator, value) {
  if (actual === null || actual === undefined) return false;
  switch (operator) {
    case '>=': return actual >= value; case '>': return actual > value; case '<=': return actual <= value; case '<': return actual < value;
    case '==': return actual === value; case '!=': return actual !== value; default: return false;
  }
}
function ruleSatisfied(rule, scoreRows, answerRows, evaluation) {
  if (rule.rule_type === 'CATEGORY_SCORE') {
    if (rule.target === 'ALL') return scoreRows.length === CATEGORY_ORDER.length && scoreRows.every(s => compare(s.score, rule.operator, rule.value));
    const row = scoreRows.find(s => s.category === rule.target);
    return !!row && compare(row.score, rule.operator, rule.value);
  }
  if (rule.rule_type === 'OVERALL_SCORE') return compare(evaluation.overall_score, rule.operator, rule.value);
  if (rule.rule_type === 'ANSWER') { const a = answerRows.find(x => x.question_id === rule.target); return !!a && compare(a.answer, rule.operator, rule.value); }
  return false;
}
export function evaluateSpecialAbilities(evaluation) {
  if (!evaluation) return [];
  const scoreRows = db.evaluation_scores.filter(s => s.evaluation_id === evaluation.evaluation_id);
  const answerRows = db.evaluation_answers.filter(a => a.evaluation_id === evaluation.evaluation_id);
  return db.special_abilities.filter(ab => ab.active).sort((a, b) => a.display_order - b.display_order).filter(ab => {
    const rules = db.special_ability_rules.filter(r => r.ability_id === ab.ability_id);
    return rules.length > 0 && rules.every(r => ruleSatisfied(r, scoreRows, answerRows, evaluation));
  }).map(ab => ({ id: ab.ability_id, name: ab.name, type: ab.type, description: ab.description, icon: ab.icon }));
}
// Current abilities = AUTO (derived from latest evaluation) ∪ MANUAL (active rows). One entry per ability, sources kept.
function currentAbilitiesFor(staff_id) {
  const latest = db.evaluations.filter(e => e.staff_id === staff_id).sort((a, b) => a.evaluation_date.localeCompare(b.evaluation_date)).pop();
  const autoIds = new Set(evaluateSpecialAbilities(latest).map(a => a.id));
  const manualRows = db.staff_special_abilities.filter(r => r.staff_id === staff_id && r.active && r.source === 'MANUAL');
  const manualById = Object.fromEntries(manualRows.map(r => [r.ability_id, r]));
  return db.special_abilities.filter(ab => ab.active).sort((a, b) => a.display_order - b.display_order)
    .filter(ab => autoIds.has(ab.ability_id) || manualById[ab.ability_id])
    .map(ab => {
      const m = manualById[ab.ability_id];
      const sources = [autoIds.has(ab.ability_id) ? 'AUTO' : null, m ? 'MANUAL' : null].filter(Boolean);
      return { id: ab.ability_id, name: ab.name, type: ab.type, description: ab.description, icon: ab.icon, sources, isAuto: sources.includes('AUTO'), isManual: !!m,
        grantedBy: m ? (db.users.find(u => u.user_id === m.granted_by_user_id) || {}).display_name || '' : '', grantedAt: m ? m.granted_at.slice(0, 10) : '', note: m ? m.note || '' : '' };
    });
}

// ---------- Scoring (identical logic will live in GAS) ----------
export const CATEGORY_ORDER = ['勤務姿勢', 'マナー', '接客', '受付', '知識', '提案力', 'お渡し', '店舗運営'];
export function scoreToRank(s) { return s >= 90 ? 'S' : s >= 80 ? 'A' : s >= 70 ? 'B' : s >= 60 ? 'C' : s >= 50 ? 'D' : 'E'; }
export function computeScores(answerRows) {
  const scores = CATEGORY_ORDER.map(cat => {
    const rows = answerRows.filter(a => a.category_snapshot === cat);
    const yes = rows.filter(a => a.answer === 'YES').length;
    const no = rows.filter(a => a.answer === 'NO').length;
    const unchecked = rows.filter(a => a.answer === 'UNCHECKED').length;
    const score = (yes + no) === 0 ? null : Math.round(yes / (yes + no) * 100);
    return { category: cat, score, rank: score === null ? null : scoreToRank(score), yes_count: yes, no_count: no, unchecked_count: unchecked };
  });
  const valid = scores.map(s => s.score).filter(s => s !== null);
  const overall = valid.length === 0 ? null : Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
  return { scores, overall_score: overall, overall_rank: overall === null ? null : scoreToRank(overall) };
}

function audit(user_id, action, entity_type, entity_id, before_data, after_data) {
  db.audit_log.push({ audit_id: newId('AUD'), user_id, action, entity_type, entity_id, before_data: before_data ? JSON.stringify(before_data) : null, after_data: after_data ? JSON.stringify(after_data) : null, created_at: nowIso() });
}
function assertAdmin(userId) {
  const u = db.users.find(x => x.user_id === userId);
  if (!u || u.role !== 'ADMIN') throw new Error('FORBIDDEN: ADMIN role required');
}
// Sequential IDs never reuse a number (max existing + 1). Production: GAS issues these under a lock.
function nextSeqId(prefix, existing, pad) {
  const nums = existing.map(id => parseInt(String(id).replace(/^[A-Z]+-?/, ''), 10)).filter(n => !isNaN(n));
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  return prefix + (prefix.endsWith('-') || prefix === 'Q' ? '' : '-') + String(next).padStart(pad, '0');
}

// ---------- Seed helpers ----------
function seedWeek(staff_id, pattern, spec) {
  WEEKDAY_CODES.forEach((code, i) => {
    const t = spec[code];
    db.staff_shift_patterns.push({ staff_id, pattern, weekday: code, enabled: !!t, start_time: t ? t[0] : null, end_time: t ? t[1] : null, display_order: i + 1, updated_at: '2026-04-01T00:00:00.000Z' });
  });
}
seedWeek('001', 'A', { MON: ['09:00', '15:00'], TUE: ['10:00', '17:00'], THU: ['09:00', '18:00'], FRI: ['09:00', '15:00'] });
seedWeek('001', 'B', { MON: ['09:00', '15:00'], WED: ['09:00', '15:00'], FRI: ['10:00', '18:00'] });
seedWeek('002', 'A', { TUE: ['10:00', '19:00'], WED: ['10:00', '19:00'], THU: ['10:00', '19:00'], FRI: ['10:00', '19:00'], SAT: ['09:00', '18:00'] });
seedWeek('002', 'B', { MON: ['10:00', '19:00'], TUE: ['10:00', '19:00'], THU: ['10:00', '19:00'], FRI: ['10:00', '19:00'], SAT: ['09:00', '18:00'] });
seedWeek('003', 'A', { MON: ['09:00', '15:00'], WED: ['09:00', '15:00'], FRI: ['09:00', '15:00'] });
seedWeek('003', 'B', { TUE: ['10:00', '16:00'], THU: ['10:00', '16:00'] });

function writeEvaluation({ evaluation_id, staff_id, evaluation_date, evaluator_user_id, answers, created_at }) {
  const qs = db.questions.filter(q => q.active);
  const answerRows = qs.map(q => ({ evaluation_id, question_id: q.question_id, question_text_snapshot: q.text, group_snapshot: q.group, category_snapshot: q.category, answer: answers[q.question_id] || 'UNCHECKED' }));
  const { scores, overall_score, overall_rank } = computeScores(answerRows);
  db.evaluations.push({ evaluation_id, staff_id, evaluation_date, evaluator_user_id, overall_score, overall_rank, created_at, updated_at: created_at });
  db.evaluation_answers.push(...answerRows);
  db.evaluation_scores.push(...scores.map(s => ({ evaluation_id, ...s })));
  return evaluation_id;
}
function seedEvaluation(id, staff_id, date, evaluator_user_id, yesMap) {
  const answers = {};
  CATEGORY_ORDER.forEach(cat => {
    const qs = db.questions.filter(q => q.category === cat && q.active).sort((a, b) => a.display_order - b.display_order);
    qs.forEach((q, i) => { answers[q.question_id] = i < (yesMap[cat] || 0) ? 'YES' : 'NO'; });
  });
  writeEvaluation({ evaluation_id: id, staff_id, evaluation_date: date, evaluator_user_id, answers, created_at: date + 'T00:00:00.000Z' });
}
seedEvaluation('EVL-0001', '001', '2025-10-01', 'USR-001', { '勤務姿勢': 5, 'マナー': 2, '接客': 9, '受付': 6, '知識': 7, '提案力': 5, 'お渡し': 8, '店舗運営': 7 });
seedEvaluation('EVL-0002', '001', '2026-04-01', 'USR-001', { '勤務姿勢': 6, 'マナー': 3, '接客': 11, '受付': 7, '知識': 8, '提案力': 6, 'お渡し': 9, '店舗運営': 8 });
seedEvaluation('EVL-0003', '002', '2025-10-01', 'USR-002', { '勤務姿勢': 5, 'マナー': 2, '接客': 8, '受付': 5, '知識': 9, '提案力': 4, 'お渡し': 6, '店舗運営': 6 });
seedEvaluation('EVL-0004', '002', '2026-04-01', 'USR-002', { '勤務姿勢': 5, 'マナー': 2, '接客': 9, '受付': 6, '知識': 10, '提案力': 5, 'お渡し': 7, '店舗運営': 7 });
seedEvaluation('EVL-0005', '003', '2025-10-01', 'USR-003', { '勤務姿勢': 3, 'マナー': 2, '接客': 5, '受付': 4, '知識': 4, '提案力': 2, 'お渡し': 4, '店舗運営': 4 });
seedEvaluation('EVL-0006', '003', '2026-04-01', 'USR-003', { '勤務姿勢': 4, 'マナー': 2, '接客': 6, '受付': 5, '知識': 6, '提案力': 3, 'お渡し': 5, '店舗運営': 5 });

function seedWorkplace(id, staff_id, date, counts) {
  const values = [...Array(counts.agree).fill('AGREE'), ...Array(counts.neutral).fill('NEUTRAL'), ...Array(counts.disagree).fill('DISAGREE')];
  db.workplace_check_records.push({ workplace_check_id: id, staff_id, check_date: date, created_at: date + 'T00:00:00.000Z' });
  db.workplace_questions.forEach((q, i) => db.workplace_check_answers.push({ workplace_check_id: id, question_id: q.question_id, answer: values[i] || 'NEUTRAL' }));
}
seedWorkplace('WPC-0001', '001', '2026-04-01', { agree: 8, neutral: 1, disagree: 1 });
seedWorkplace('WPC-0002', '002', '2026-04-01', { agree: 5, neutral: 3, disagree: 2 });
seedWorkplace('WPC-0003', '003', '2026-04-01', { agree: 3, neutral: 4, disagree: 3 });

// ---------- View mappers (sheet rows -> UI models) ----------
const storeName = (id) => (db.stores.find(s => s.store_id === id) || {}).store_name || '';
const userName = (id) => (db.users.find(u => u.user_id === id) || {}).display_name || '';

function evaluationView(ev) {
  const scoreRows = db.evaluation_scores.filter(s => s.evaluation_id === ev.evaluation_id);
  const scores = {}; const ranks = {};
  scoreRows.forEach(s => { const k = CATEGORY_KEYS[s.category]; scores[k] = s.score; ranks[k] = s.rank; });
  scores.overall = ev.overall_score; ranks.overall = ev.overall_rank;
  const answers = db.evaluation_answers.filter(a => a.evaluation_id === ev.evaluation_id).map(a => ({
    questionId: a.question_id, questionTextSnapshot: a.question_text_snapshot, groupSnapshot: GROUP_KEYS[a.group_snapshot], categorySnapshot: CATEGORY_KEYS[a.category_snapshot], answer: ANSWER_FROM_SHEET[a.answer]
  }));
  return { id: ev.evaluation_id, staffId: ev.staff_id, evaluationDate: ev.evaluation_date, evaluatorUserId: ev.evaluator_user_id, evaluator: userName(ev.evaluator_user_id), answers, scores, ranks, createdAt: ev.created_at };
}

function profileView(staff_id) {
  const st = db.staff.find(s => s.staff_id === staff_id);
  const pr = db.staff_profiles.find(p => p.staff_id === staff_id) || {};
  const shiftPatterns = { A: {}, B: {} };
  ['A', 'B'].forEach(p => WEEKDAY_CODES.forEach(code => {
    const row = db.staff_shift_patterns.find(r => r.staff_id === staff_id && r.pattern === p && r.weekday === code);
    shiftPatterns[p][WEEKDAY_KEYS[code]] = row && row.enabled ? { enabled: true, start: row.start_time, end: row.end_time } : { enabled: false, start: null, end: null };
  }));
  return {
    id: st.staff_id, name: st.name, storeId: st.store_id, store: storeName(st.store_id), role: st.role, employmentType: st.employment_type, status: st.status,
    shiftPatterns,
    availableShiftTemplateIds: db.staff_shift_templates.filter(r => r.staff_id === staff_id).map(r => r.shift_template_id),
    saturdayAvailability: AVAIL_FROM_SHEET[pr.saturday_availability] || 'no', sundayAvailability: AVAIL_FROM_SHEET[pr.sunday_availability] || 'no',
    busySeasonAvailability: AVAIL_FROM_SHEET[pr.busy_season_availability] || 'no', otherStoreSupport: AVAIL_FROM_SHEET[pr.other_store_support] || 'no'
  };
}

// ---------- API (future: each call -> GAS web app) ----------
export const api = {
  // ---------- Staff admin (ADMIN only; GAS re-checks) ----------
  async getStaffAdminList(userId) {
    assertAdmin(userId);
    return db.staff.slice().sort((a, b) => (a.status === 'ACTIVE' ? 0 : 1) - (b.status === 'ACTIVE' ? 0 : 1) || a.staff_id.localeCompare(b.staff_id)).map(s => ({
      id: s.staff_id, name: s.name, storeId: s.store_id, store: storeName(s.store_id), role: s.role, employmentType: s.employment_type, status: s.status, joinedDate: s.joined_date || '', updatedAt: (s.updated_at || '').slice(0, 10)
    }));
  },
  async createStaff(view, userId) {
    assertAdmin(userId);
    // staff_id = 既存スタッフ名簿番号を管理者が手入力（文字列・先頭ゼロ保持・重複不可・自動発番なし）
    const id = String(view.id || '').trim();
    if (!id) throw new Error('STAFF_ID_REQUIRED');
    if (db.staff.some(s => s.staff_id === id)) throw new Error('STAFF_ID_DUPLICATE');
    const now = nowIso();
    const row = { staff_id: id, name: view.name, store_id: view.storeId, role: view.role, employment_type: view.employmentType, status: view.status || 'ACTIVE', joined_date: view.joinedDate || null, created_at: now, updated_at: now };
    db.staff.push(row);
    db.staff_profiles.push({ staff_id: id, saturday_availability: 'NO', sunday_availability: 'NO', busy_season_availability: 'NO', other_store_support: 'NO', updated_at: now });
    ['A', 'B'].forEach(p => WEEKDAY_CODES.forEach((code, i) => db.staff_shift_patterns.push({ staff_id: id, pattern: p, weekday: code, enabled: false, start_time: null, end_time: null, display_order: i + 1, updated_at: now })));
    audit(userId, 'CREATE', 'staff', id, null, row);
    return id;
  },
  async updateStaff(view, userId) {
    assertAdmin(userId);
    const row = db.staff.find(s => s.staff_id === view.id);
    if (!row) throw new Error('NOT_FOUND');
    const before = { ...row };
    const changes = [
      ['name', view.name, 'STAFF_RENAME'], ['store_id', view.storeId, 'STAFF_TRANSFER'], ['role', view.role, 'STAFF_ROLE_CHANGE'],
      ['employment_type', view.employmentType, 'STAFF_EMPLOYMENT_CHANGE'], ['joined_date', view.joinedDate || null, 'UPDATE'], ['status', view.status, 'STAFF_STATUS_CHANGE']
    ];
    changes.forEach(([field, value, action]) => {
      if (row[field] !== value) { const b = { ...row }; row[field] = value; row.updated_at = nowIso(); audit(userId, action, 'staff', row.staff_id, { [field]: b[field] }, { [field]: value }); }
    });
    if (JSON.stringify(before) !== JSON.stringify(row)) row.updated_at = nowIso();
    return row.staff_id;
  },
  // ---------- Master management (ADMIN only; GAS re-checks) ----------
  async getMasterData(userId) {
    assertAdmin(userId);
    return {
      stores: db.stores.slice().sort((a, b) => a.display_order - b.display_order).map(s => ({ id: s.store_id, name: s.store_name, active: s.active, displayOrder: s.display_order, inUse: db.staff.some(x => x.store_id === s.store_id) })),
      shiftTemplates: db.shift_templates.slice().sort((a, b) => a.display_order - b.display_order).map(t => ({ id: t.shift_template_id, name: t.name, startTime: t.start_time, endTime: t.end_time, active: t.active, displayOrder: t.display_order, inUse: db.staff_shift_templates.some(x => x.shift_template_id === t.shift_template_id) })),
      abilities: db.special_abilities.slice().sort((a, b) => a.display_order - b.display_order).map(ab => ({
        id: ab.ability_id, name: ab.name, type: ab.type, description: ab.description, icon: ab.icon, active: ab.active, displayOrder: ab.display_order,
        inUse: db.staff_special_abilities.some(x => x.ability_id === ab.ability_id && x.active),
        rules: db.special_ability_rules.filter(r => r.ability_id === ab.ability_id).map(r => ({ id: r.rule_id, ruleType: r.rule_type, target: r.target, operator: r.operator, value: r.value }))
      })),
      questions: db.questions.slice().sort((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || a.display_order - b.display_order).map(q => ({
        id: q.question_id, group: q.group, category: q.category, text: q.text, yesCriteria: q.yes_criteria, criteriaDetail: q.criteria_detail, displayOrder: q.display_order, active: q.active
      }))
    };
  },
  async saveStore(view, userId) {
    assertAdmin(userId);
    let row = db.stores.find(s => s.store_id === view.id);
    if (!row) { row = { store_id: nextSeqId('STR', db.stores.map(s => s.store_id), 3), store_name: view.name, active: true, display_order: view.displayOrder || db.stores.length + 1 }; db.stores.push(row); audit(userId, 'CREATE', 'store', row.store_id, null, row); return row.store_id; }
    const before = { ...row };
    Object.assign(row, { store_name: view.name, display_order: Number(view.displayOrder) || row.display_order });
    audit(userId, 'UPDATE', 'store', row.store_id, before, { ...row });
    if (before.active !== !!view.active) { row.active = !!view.active; audit(userId, row.active ? 'ACTIVATE' : 'DEACTIVATE', 'store', row.store_id, before, { ...row }); }
    return row.store_id;
  },
  async saveShiftTemplate(view, userId) {
    assertAdmin(userId);
    let row = db.shift_templates.find(t => t.shift_template_id === view.id);
    const start = view.startTime || null, end = view.endTime || null;
    if (!row) { row = { shift_template_id: nextSeqId('SFT', db.shift_templates.map(t => t.shift_template_id), 3), name: view.name, start_time: start, end_time: end, active: true, display_order: view.displayOrder || db.shift_templates.length + 1 }; db.shift_templates.push(row); audit(userId, 'CREATE', 'shift_template', row.shift_template_id, null, row); return row.shift_template_id; }
    const before = { ...row };
    Object.assign(row, { name: view.name, start_time: start, end_time: end, display_order: Number(view.displayOrder) || row.display_order });
    audit(userId, 'UPDATE', 'shift_template', row.shift_template_id, before, { ...row });
    if (before.active !== !!view.active) { row.active = !!view.active; audit(userId, row.active ? 'ACTIVATE' : 'DEACTIVATE', 'shift_template', row.shift_template_id, before, { ...row }); }
    return row.shift_template_id;
  },
  async saveSpecialAbility(view, userId) {
    assertAdmin(userId);
    let row = db.special_abilities.find(a => a.ability_id === view.id);
    const isNew = !row;
    if (isNew) { row = { ability_id: nextSeqId('ABL', db.special_abilities.map(a => a.ability_id), 3), active: true, display_order: view.displayOrder || db.special_abilities.length + 1 }; db.special_abilities.push(row); }
    const before = isNew ? null : { ...row, rules: db.special_ability_rules.filter(r => r.ability_id === row.ability_id) };
    Object.assign(row, { name: view.name, type: view.type || 'SPECIAL_ABILITY', description: view.description || '', icon: view.icon || '★', display_order: Number(view.displayOrder) || row.display_order });
    db.special_ability_rules = db.special_ability_rules.filter(r => r.ability_id !== row.ability_id);
    (view.rules || []).filter(r => r.ruleType).forEach(r => db.special_ability_rules.push({
      rule_id: r.id && r.id.startsWith('RUL-') && !db.special_ability_rules.some(x => x.rule_id === r.id) ? r.id : nextSeqId('RUL', db.special_ability_rules.map(x => x.rule_id), 3),
      ability_id: row.ability_id, rule_group: 1, rule_type: r.ruleType, target: r.ruleType === 'OVERALL_SCORE' ? null : r.target,
      operator: r.operator || (r.ruleType === 'ANSWER' ? '==' : '>='), value: r.ruleType === 'ANSWER' ? String(r.value || 'YES') : Number(r.value)
    }));
    const after = { ...row, rules: db.special_ability_rules.filter(r => r.ability_id === row.ability_id) };
    audit(userId, isNew ? 'CREATE' : 'UPDATE', 'special_ability', row.ability_id, before, after);
    if (!isNew && before.active !== !!view.active) { row.active = !!view.active; audit(userId, row.active ? 'ACTIVATE' : 'DEACTIVATE', 'special_ability', row.ability_id, before, { ...row }); }
    return row.ability_id;
  },
  async saveQuestion(view, userId) {
    // Only the master row changes. evaluation_answers / evaluation_scores snapshots are never touched; IDs are never reused.
    assertAdmin(userId);
    let row = db.questions.find(q => q.question_id === view.id);
    if (!row) {
      row = { question_id: nextSeqId('Q', db.questions.map(q => q.question_id), 3), group: view.group, category: view.category, text: view.text, yes_criteria: view.yesCriteria || '', criteria_detail: view.criteriaDetail || '', display_order: Number(view.displayOrder) || db.questions.filter(q => q.category === view.category).length + 1, answer_format: 'YES_NO_UNCHECKED', active: true };
      db.questions.push(row); audit(userId, 'CREATE', 'question', row.question_id, null, row); return row.question_id;
    }
    const before = { ...row };
    Object.assign(row, { group: view.group, category: view.category, text: view.text, yes_criteria: view.yesCriteria || '', criteria_detail: view.criteriaDetail || '', display_order: Number(view.displayOrder) || row.display_order });
    audit(userId, 'UPDATE', 'question', row.question_id, before, { ...row });
    if (before.active !== !!view.active) { row.active = !!view.active; audit(userId, row.active ? 'ACTIVATE' : 'DEACTIVATE', 'question', row.question_id, before, { ...row }); }
    return row.question_id;
  },
  // Production: resolved server-side from the みわダッシュボード Google session; never trusted from the client.
  async getCurrentUser() { const u = db.users.find(x => x.user_id === 'USR-001'); return { userId: u.user_id, email: u.email, displayName: u.display_name, role: u.role, staffId: u.staff_id }; },
  async getStores() { return db.stores.filter(s => s.active).sort((a, b) => a.display_order - b.display_order).map(s => ({ id: s.store_id, name: s.store_name })); },
  async getUsers() { return db.users.filter(u => u.active).map(u => ({ id: u.user_id, name: u.display_name, role: u.role })); },
  async getStaff() { return db.staff.filter(s => s.status === 'ACTIVE').map(s => ({ id: s.staff_id, name: s.name, storeId: s.store_id, store: storeName(s.store_id), role: s.role, employmentType: s.employment_type })); },
  async getStaffProfile(staffId) { return profileView(staffId); },
  async getAllStaffProfiles() { const out = {}; db.staff.forEach(s => { out[s.staff_id] = profileView(s.staff_id); }); return out; },
  async getShiftTemplates() { return db.shift_templates.filter(t => t.active).sort((a, b) => a.display_order - b.display_order).map(t => ({ id: t.shift_template_id, name: t.name, startTime: t.start_time, endTime: t.end_time, active: t.active })); },
  async getQuestions() {
    return db.questions.filter(q => q.active).map(q => ({ id: q.question_id, group: GROUP_KEYS[q.group], category: CATEGORY_KEYS[q.category], text: q.text, yesCriteria: q.yes_criteria, criteriaDetail: q.criteria_detail, displayOrder: q.display_order, answerFormat: q.answer_format, active: q.active }));
  },
  async getWorkplaceQuestions() { return db.workplace_questions.filter(q => q.active).sort((a, b) => a.display_order - b.display_order).map(q => ({ id: q.question_id, text: q.text, displayOrder: q.display_order })); },
  async getEvaluations() { return db.evaluations.map(evaluationView); },
  async saveEvaluation({ staffId, evaluationDate, evaluatorUserId, answers }) {
    // answers: { [questionId]: 'yes'|'no'|'unknown' } — scores are computed here (server-side in production) and stored as snapshot.
    const sheetAnswers = {}; Object.entries(answers).forEach(([qid, v]) => { sheetAnswers[qid] = ANSWER_TO_SHEET[v] || 'UNCHECKED'; });
    const id = newId('EVL');
    writeEvaluation({ evaluation_id: id, staff_id: staffId, evaluation_date: evaluationDate, evaluator_user_id: evaluatorUserId, answers: sheetAnswers, created_at: nowIso() });
    audit(evaluatorUserId, 'EVALUATION_SAVE', 'evaluation', id, null, { staffId, evaluationDate });
    return evaluationView(db.evaluations.find(e => e.evaluation_id === id));
  },
  async getStaffSpecialAbilities(staffId) { return currentAbilitiesFor(staffId); },
  async getAllStaffSpecialAbilities() { const out = {}; db.staff.forEach(s => { out[s.staff_id] = currentAbilitiesFor(s.staff_id); }); return out; },
  async getSpecialAbilityMaster() {
    return db.special_abilities.filter(ab => ab.active).sort((a, b) => a.display_order - b.display_order)
      .map(ab => ({ id: ab.ability_id, name: ab.name, type: ab.type, description: ab.description, icon: ab.icon, hasAutoRule: db.special_ability_rules.some(r => r.ability_id === ab.ability_id) }));
  },
  // ADMIN only (enforced in GAS). Sets the MANUAL grant list for a staff member; AUTO grants are untouched.
  async setManualSpecialAbilities(staffId, abilityIds, userId, notes) {
    const user = db.users.find(u => u.user_id === userId);
    if (!user || user.role !== 'ADMIN') throw new Error('FORBIDDEN: manual grant requires ADMIN');
    const before = db.staff_special_abilities.filter(r => r.staff_id === staffId && r.active).map(r => r.ability_id);
    const wanted = new Set(abilityIds);
    db.staff_special_abilities.forEach(r => { if (r.staff_id === staffId && r.source === 'MANUAL' && r.active && !wanted.has(r.ability_id)) r.active = false; });
    wanted.forEach(aid => {
      const existing = db.staff_special_abilities.find(r => r.staff_id === staffId && r.ability_id === aid && r.source === 'MANUAL');
      if (existing) { existing.active = true; if (notes && notes[aid] !== undefined) existing.note = notes[aid]; }
      else db.staff_special_abilities.push({ staff_special_ability_id: newId('SSA'), staff_id: staffId, ability_id: aid, source: 'MANUAL', granted_by_user_id: userId, granted_at: nowIso(), note: (notes && notes[aid]) || '', active: true });
    });
    audit(userId, 'SPECIAL_ABILITY_MANUAL_UPDATE', 'staff', staffId, { manual: before }, { manual: [...wanted] });
    return currentAbilitiesFor(staffId);
  },
  async getWorkplaceChecks() {
    return db.workplace_check_records.map(r => ({
      id: r.workplace_check_id, staffId: r.staff_id, storeId: (db.staff.find(s => s.staff_id === r.staff_id) || {}).store_id, responseDate: r.check_date, createdAt: r.created_at,
      answers: db.workplace_check_answers.filter(a => a.workplace_check_id === r.workplace_check_id).map(a => ({ questionId: a.question_id, value: WP_FROM_SHEET[a.answer] }))
    }));
  },
  async saveWorkplaceCheck({ staffId, checkDate, answers, userId }) {
    const id = newId('WPC');
    db.workplace_check_records.push({ workplace_check_id: id, staff_id: staffId, check_date: checkDate, created_at: nowIso() });
    Object.entries(answers).forEach(([qid, v]) => db.workplace_check_answers.push({ workplace_check_id: id, question_id: qid, answer: WP_TO_SHEET[v] || 'NEUTRAL' }));
    audit(userId || null, 'WORKPLACE_CHECK_SAVE', 'workplace_check', id, null, { staffId, checkDate });
    return id;
  },
  async saveStaffProfile(view, userId) {
    const before = profileView(view.id);
    const st = db.staff.find(s => s.staff_id === view.id);
    Object.assign(st, { name: view.name, store_id: view.storeId, role: view.role, employment_type: view.employmentType, updated_at: nowIso() });
    let pr = db.staff_profiles.find(p => p.staff_id === view.id);
    if (!pr) { pr = { staff_id: view.id }; db.staff_profiles.push(pr); }
    Object.assign(pr, { saturday_availability: AVAIL_TO_SHEET[view.saturdayAvailability], sunday_availability: AVAIL_TO_SHEET[view.sundayAvailability], busy_season_availability: AVAIL_TO_SHEET[view.busySeasonAvailability], other_store_support: AVAIL_TO_SHEET[view.otherStoreSupport], updated_at: nowIso() });
    db.staff_shift_patterns = db.staff_shift_patterns.filter(r => r.staff_id !== view.id);
    ['A', 'B'].forEach(p => WEEKDAY_CODES.forEach((code, i) => {
      const d = view.shiftPatterns[p][WEEKDAY_KEYS[code]] || { enabled: false };
      db.staff_shift_patterns.push({ staff_id: view.id, pattern: p, weekday: code, enabled: !!d.enabled, start_time: d.enabled ? d.start : null, end_time: d.enabled ? d.end : null, display_order: i + 1, updated_at: nowIso() });
    }));
    db.staff_shift_templates = db.staff_shift_templates.filter(r => r.staff_id !== view.id);
    (view.availableShiftTemplateIds || []).forEach(tid => db.staff_shift_templates.push({ staff_id: view.id, shift_template_id: tid }));
    audit(userId || null, 'STAFF_PROFILE_UPDATE', 'staff', view.id, before, profileView(view.id));
    return profileView(view.id);
  }
};
