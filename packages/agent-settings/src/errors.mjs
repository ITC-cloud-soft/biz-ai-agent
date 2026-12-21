// The settings screen's error codes as sentences a person can act on (ja / en / zh). The API keeps its codes (embedding_required,
// insufficient_role …) for programs; the screen shows these sentences instead of the bare code.
// No Node APIs here: the web app (web/App.tsx) bundles this file, and the server tests use the same function.

const M = {
  embedding_required: {
    ja: 'RAG を使うには、先に「モデル」で Embedding モデルをオンにして保存してください。',
    en: 'RAG needs an embedding model. Turn on the embedding model under Models and save it first.',
    zh: '要用 RAG，请先在「模型」里打开 Embedding 模型并保存。',
  },
  base_model_required: {
    ja: 'ナレッジグラフを使うには、先に「モデル」で基本モデル（URL・モデル・キー）を設定して保存してください。',
    en: 'The knowledge graph needs the base model. Set it under Models (URL, model, key) and save it first.',
    zh: '要用知识图谱，请先在「模型」里设好基础模型（URL、模型、key）并保存。',
  },
  light_model_required: {
    ja: '軽作業モデルをオンにするには、URL・モデル・キーをすべて入れてください。',
    en: 'To turn the light-task model on, give its URL, model and key.',
    zh: '要打开轻任务模型，请填好 URL、模型和 key。',
  },
  daily_limit: {
    ja: 'このモデルは、上限（直近 24 時間のリクエスト数）に達しています。「モデル」の「使用量と上限」で確認してください。',
    en: 'This model has reached its limit (requests in the last 24 hours). See "Usage and limits" under Models.',
    zh: '这个模型已达到上限（最近 24 小时的请求数）。请在「模型」的「用量和上限」里查看。',
  },
  vector_db_unavailable: {
    ja: 'ベクトルデータベースがつながっていません（環境変数 AGENT_VECTOR_DB_URL）。「ファイル」を選んでください。',
    en: 'No vector database is connected (environment variable AGENT_VECTOR_DB_URL). Choose "File" instead.',
    zh: '没有连接向量数据库（环境变量 AGENT_VECTOR_DB_URL）。请改选「文件」。',
  },
  key_storage_disabled: {
    ja: 'ここではキーを保存できません（環境変数 AGENT_SETTINGS_KEY が未設定）。環境変数の名前で指定してください。',
    en: 'Keys cannot be stored here (AGENT_SETTINGS_KEY is not set). Give the name of an environment variable instead.',
    zh: '这里不能保存 key（没有设置环境变量 AGENT_SETTINGS_KEY）。请改为填写环境变量的名字。',
  },
  invalid_env_name: {
    ja: '環境変数の名前は、英大文字・数字・_ だけで書いてください（例：AZURE_OPENAI_KEY）。',
    en: 'An environment variable name uses only A–Z, 0–9 and _ (e.g. AZURE_OPENAI_KEY).',
    zh: '环境变量名只能用大写字母、数字和 _（例如 AZURE_OPENAI_KEY）。',
  },
  backup_model_required: {
    ja: '自動切り替えを使うには、先に予備モデル（URL・モデル・キー）を設定して保存してください。',
    en: 'Failover needs the backup model. Set it (URL, model, key) and save it first.',
    zh: '要用自动切换，请先设好备用模型（URL、模型、key）并保存。',
  },
  failover_consent_required: {
    ja: '自動切り替えをオンにするには、「障害のとき、会話と文書が予備モデルの送信先に送られる」ことへの同意にチェックを入れてください。',
    en: 'To turn failover on, tick the confirmation that conversations and documents go to the endpoint of the backup model when the base model fails.',
    zh: '要打开自动切换，请先勾选同意「故障时，对话和文档会发送到备用模型的地址」。',
  },
  gateway_token_required: {
    ja: '自動切り替えにはモデルゲートウェイが必要です。環境変数 AGENT_MODEL_GATEWAY_TOKEN（32 文字以上）を設定して、業務システムを再起動してください。',
    en: 'Failover needs the model gateway. Set the environment variable AGENT_MODEL_GATEWAY_TOKEN (32 characters or more) and restart the business system.',
    zh: '自动切换需要模型网关。请设置环境变量 AGENT_MODEL_GATEWAY_TOKEN（32 个字符以上），然后重启业务系统。',
  },
  invalid_key: { ja: 'API キーの形式が正しくありません（空白なし、400 文字まで）。', en: 'The API key is not valid (no spaces, up to 400 characters).', zh: 'API key 格式不对（不能有空格，最多 400 个字符）。' },
  invalid_url: { ja: 'URL は http(s):// で始め、ユーザー名やパスワードを含めないでください。', en: 'The URL must start with http(s):// and carry no user name or password.', zh: 'URL 要以 http(s):// 开头，不能包含用户名或密码。' },
  invalid_model: { ja: 'モデル名に使えない文字があります。', en: 'The model name has characters that are not allowed.', zh: '模型名里有不允许的字符。' },
  invalid_kind: { ja: 'プロバイダーを選び直してください。', en: 'Choose the provider again.', zh: '请重新选择提供方。' },
  invalid_mode: { ja: '検索方式を選び直してください。', en: 'Choose the search method again.', zh: '请重新选择检索方式。' },
  invalid_vector_store: { ja: 'ベクトルの保存先を選び直してください。', en: 'Choose where the vectors are kept again.', zh: '请重新选择向量的保存位置。' },
  invalid_settings: { ja: '設定の値が正しくありません。画面を読み込み直してから、もう一度保存してください。', en: 'A setting is not valid. Reload the screen and save again.', zh: '设置的值不对。请重新加载画面后再保存。' },
  invalid_roles: { ja: '役割を 1 つ以上選んでください。', en: 'Choose at least one role.', zh: '请至少选择一个角色。' },
  invalid_title: { ja: 'タイトルを入れてください（120 文字まで）。', en: 'Give a title (up to 120 characters).', zh: '请填写标题（最多 120 个字符）。' },
  invalid_keywords: { ja: 'キーワードが多すぎるか、長すぎます。', en: 'Too many or too long keywords.', zh: '关键词太多或太长。' },
  invalid_document: { ja: '文書の内容を読み取れませんでした。', en: 'The document could not be read.', zh: '无法读取文档内容。' },
  text_required: { ja: '本文が空です。ファイルを選ぶか、本文を貼り付けてください。', en: 'The text is empty. Choose a file or paste the text.', zh: '正文是空的。请选择文件或粘贴正文。' },
  document_too_large: { ja: '文書が 200 KB を超えています。分けてアップロードしてください。', en: 'The document is over 200 KB. Upload it in parts.', zh: '文档超过 200 KB，请拆开上传。' },
  role_not_permitted: { ja: 'この承認はできません（承認できる役割ではないか、自分でアップロードした文書です）。', en: 'You cannot decide this one (your role does not approve documents, or you uploaded it yourself).', zh: '你不能审批这一项（你的角色不能审批，或者这是你自己上传的文档）。' },
  already_decided: { ja: 'ほかの人がすでに判断しました。画面を読み込み直してください。', en: 'Someone has already decided this. Reload the screen.', zh: '已经有人处理过了，请重新加载画面。' },
  approval_expired: { ja: '承認の期限（7 日）が切れました。もう一度アップロードしてください。', en: 'The approval expired (7 days). Upload the document again.', zh: '审批已过期（7 天），请重新上传文档。' },
  not_found: { ja: '見つかりませんでした。画面を読み込み直してください。', en: 'Not found. Reload the screen.', zh: '没有找到，请重新加载画面。' },
  invalid_target: { ja: 'テストする対象を選び直してください。', en: 'Choose what to test again.', zh: '请重新选择要测试的对象。' },
  invalid_slot: { ja: '再確認するモデルを選び直してください。', en: 'Choose the model to re-check again.', zh: '请重新选择要再确认的模型。' },
  invalid_action: { ja: '操作を選び直してください。', en: 'Choose the action again.', zh: '请重新选择操作。' },
  invalid_role: { ja: '比べる役割を選び直してください。', en: 'Choose the role to compare again.', zh: '请重新选择要对比的角色。' },
  insufficient_role: { ja: 'この操作は管理者だけができます。', en: 'Only an administrator can do this.', zh: '只有管理员可以做这个操作。' },
  authentication_required: { ja: 'ログインが切れました。もう一度ログインしてください。', en: 'You are signed out. Sign in again.', zh: '登录已失效，请重新登录。' },
  invalid_glossary: { ja: '用語集の形が正しくありません（用語は 300 件まで）。画面を読み込み直してから、もう一度保存してください。', en: 'The glossary is not valid (up to 300 terms). Reload the screen and save again.', zh: '术语表的格式不对（最多 300 条）。请重新加载画面后再保存。' },
  invalid_term: { ja: '用語は 2〜60 文字で入れてください。', en: 'A term is 2 to 60 characters.', zh: '术语要 2 到 60 个字符。' },
  invalid_meaning: { ja: '意味を入れてください（400 文字まで）。', en: 'Give the meaning (up to 400 characters).', zh: '请填写含义（最多 400 个字符）。' },
  invalid_synonyms: { ja: '言い換えは 1 用語につき 10 個まで、それぞれ 2〜60 文字です。', en: 'Up to 10 other words per term, each 2 to 60 characters.', zh: '每个术语最多 10 个别称，每个 2 到 60 个字符。' },
  duplicate_term: { ja: '同じ用語が 2 回あります。', en: 'The same term appears twice.', zh: '同一个术语出现了两次。' },
  duplicate_word: { ja: '同じ言葉が 2 つの用語に使われています。1 つの言葉は 1 つの用語だけにしてください。', en: 'The same word is used by two terms. One word belongs to one term only.', zh: '同一个词被两个术语使用了。一个词只能属于一个术语。' },
  glossary_personal_data: { ja: '用語集に個人情報らしいものがあります（氏名・電話番号・メールなど）。用語集には言葉だけを入れてください。何も保存していません。', en: 'The glossary seems to hold personal data (a name, phone number, e-mail …). A glossary holds vocabulary only. Nothing was saved.', zh: '术语表里好像有个人信息（姓名、电话、邮箱等）。术语表只放词汇。什么都没有保存。' },
  q_required: { ja: '質問を入れてください（200 文字まで）。', en: 'Type a question (up to 200 characters).', zh: '请输入问题（最多 200 个字符）。' },
  // Word / Excel files
  invalid_file: { ja: 'ファイルを読み取れませんでした（.docx か .xlsx を選んでください。パスワード付きのファイルは読めません）。', en: 'The file could not be read (choose a .docx or .xlsx file; password-protected files cannot be read).', zh: '无法读取文件（请选择 .docx 或 .xlsx；带密码的文件读不了）。' },
  unsupported_file: { ja: '.docx・.xlsx・.md・.txt だけ読み込めます。ほかの形式は本文を貼り付けてください。', en: 'Only .docx, .xlsx, .md and .txt can be read. For other formats, paste the text.', zh: '只能读取 .docx、.xlsx、.md 和 .txt。其他格式请粘贴正文。' },
  file_too_large: { ja: 'ファイルが大きすぎます（5 MB まで）。分けてアップロードしてください。', en: 'The file is too large (up to 5 MB). Upload it in parts.', zh: '文件太大（最多 5 MB），请拆开上传。' },
  payload_too_large: { ja: '送信するデータが大きすぎます（ファイルは 5 MB まで）。', en: 'What was sent is too large (files up to 5 MB).', zh: '发送的数据太大（文件最多 5 MB）。' },
  // the change gate and the versions
  invalid_gate_floor: { ja: '合格ラインは 50〜100 % で指定してください。', en: 'The pass line is 50 to 100 %.', zh: '及格线要在 50% 到 100% 之间。' },
  invalid_gate_age: { ja: '評価レポートの有効期間は 1〜90 日です。', en: 'An eval report stays valid for 1 to 90 days.', zh: '评测报告的有效期是 1 到 90 天。' },
  not_pending: { ja: 'この版はもう待ち状態ではありません。画面を読み込み直してください。', en: 'This version is no longer waiting. Reload the screen.', zh: '这个版本已经不在等待中了。请重新加载画面。' },
  gate_not_passed: { ja: 'まだ反映できません。評価がそろっていないか、不合格です。ほかの管理者に承認を依頼できます。', en: 'This version cannot take effect yet: its evals are missing or failed. You can ask another administrator to approve it.', zh: '这个版本还不能生效：评测还没齐，或者没通过。可以请另一位管理员批准。' },
  gate_passed: { ja: '評価に合格しています。承認は要りません。「反映する」を押してください。', en: 'The evals passed: no approval is needed. Press "Put into effect".', zh: '评测已经通过，不需要批准。请点「生效」。' },
  approval_pending: { ja: 'すでに承認を依頼しています。', en: 'An approval has already been requested.', zh: '已经请求过批准了。' },
  cannot_roll_back: { ja: 'この版には戻せません（以前に反映された版だけに戻せます）。', en: 'You cannot go back to this version (only to one that was in effect before).', zh: '不能回到这个版本（只能回到以前生效过的版本）。' },
  no_knowledge_suite: { ja: 'この業務システムには検索の評価問題が登録されていません（開発者が evals/knowledge.evals.json を渡します）。', en: 'This business system has no retrieval eval questions (the developer passes evals/knowledge.evals.json).', zh: '这个业务系统没有登记检索评测题（由开发者提供 evals/knowledge.evals.json）。' },
  invalid_report: { ja: '評価レポートを読み取れませんでした（agent-evals.json をそのまま選んでください）。', en: 'The eval report could not be read (choose the agent-evals.json file as it is).', zh: '无法读取评测报告（请直接选择 agent-evals.json 文件）。' },
  invalid_token: { ja: 'トークンが正しくありません。', en: 'The token is not valid.', zh: 'token 不正确。' },
}

/** The sentence for an error code in the language (ja / en / zh), or null when the code has none. */
export function errorMessage(code, lang = 'ja') {
  const m = M[String(code)]
  if (!m) return null
  return m[lang] ?? m.ja
}

export const ERROR_CODES = Object.freeze(Object.keys(M))

// The last rebuild's problems (status.failed: '<stage>:<reason>', e.g. graph:no_key, embedding:http_401, vector_db:no_vector_db,
// graph:3_chunk(s)_failed) as sentences. The search keeps working with BM25F meanwhile.
const STAGE = {
  embedding: { ja: 'RAG（Embedding モデル）', en: 'RAG (embedding model)', zh: 'RAG（Embedding 模型）' },
  graph: { ja: 'ナレッジグラフ（基本モデル）', en: 'Knowledge graph (base model)', zh: '知识图谱（基础模型）' },
  vector_db: { ja: 'ベクトルデータベース', en: 'Vector database', zh: '向量数据库' },
}
const REASON = {
  no_key: { ja: 'API キーがありません。「モデル」でキー（または環境変数の名前）を設定してください。', en: 'there is no API key. Set the key (or its environment variable) under Models.', zh: '没有 API key。请在「模型」里设置 key（或环境变量名）。' },
  not_configured: { ja: 'モデルが設定されていません。「モデル」で URL とモデルを入れてください。', en: 'the model is not set. Enter its URL and model under Models.', zh: '模型还没设置。请在「模型」里填 URL 和模型。' },
  bad_answer: { ja: 'モデルの答えを読めませんでした。モデル名を確かめてください。', en: "the model's answer could not be read. Check the model name.", zh: '无法读取模型的回答，请检查模型名。' },
  http: { ja: 'モデルにつながりません（HTTP {status}）。URL とキーを「接続テスト」で確かめてください。', en: 'the model refused or failed (HTTP {status}). Check the URL and key with "Test connection".', zh: '模型连接失败（HTTP {status}）。请用「连接测试」检查 URL 和 key。' },
  chunks: { ja: '{n} 個の区画を処理できませんでした（あとで「索引を作り直す」）。', en: '{n} section(s) could not be processed (try "Rebuild index" later).', zh: '有 {n} 个段落没能处理（稍后再「重建索引」）。' },
  no_vector_db: { ja: 'つながっていません（環境変数 AGENT_VECTOR_DB_URL）。', en: 'none is connected (environment variable AGENT_VECTOR_DB_URL).', zh: '没有连接（环境变量 AGENT_VECTOR_DB_URL）。' },
  pg_not_installed: { ja: 'pg パッケージが入っていません（npm install pg）。', en: 'the pg package is not installed (npm install pg).', zh: '没有安装 pg 包（npm install pg）。' },
  other: { ja: 'うまくいきませんでした（{code}）。', en: 'it failed ({code}).', zh: '失败了（{code}）。' },
}
const FALLBACK = { ja: 'それまでは BM25F で検索します。', en: 'Search uses BM25F meanwhile.', zh: '在此之前用 BM25F 检索。' }

/** One rebuild problem ('<stage>:<reason>') as a sentence in the language. */
export function problemMessage(problem, lang = 'ja') {
  const l = ['ja', 'en', 'zh'].includes(lang) ? lang : 'ja'
  const text = String(problem ?? '')
  const at = text.indexOf(':')
  const stage = at > 0 ? text.slice(0, at) : ''
  const reason = at > 0 ? text.slice(at + 1) : text
  const http = /^http_(\d{3})$/.exec(reason)
  const chunks = /^(\d+)_chunk\(s\)_failed$/.exec(reason)
  const r = http ? REASON.http[l].replace('{status}', http[1]) : chunks ? REASON.chunks[l].replace('{n}', chunks[1]) : (REASON[reason]?.[l] ?? REASON.other[l].replace('{code}', reason))
  const who = STAGE[stage]?.[l]
  const colon = l === 'en' ? ': ' : '：'
  const fallback = !chunks && STAGE[stage] ? `${l === 'en' ? ' ' : ''}${FALLBACK[l]}` : ''
  return `${who ? `${who}${colon}` : ''}${r}${fallback}`
}
