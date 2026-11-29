#!/usr/bin/env node
// Builds the README animation "an AI agent, as open as a web app" (docs/demo/open-agent/<lang>.html).
// An illustration of the flow of this repository: describe the business → an AI coding tool builds the agent with the
// agent-builder skill → an ordinary Node.js project in git → deployed like a website, with the model you choose → staff use it
// in their own chat with their own rights. The project, its files and its numbers are those of examples/equipment-loans
// (built with the skill; `npm test` there: 87 tests, conformance 52 / 52); the chat answers are written for the illustration
// from that example's documents (knowledge/lending-rules.md). Fictional data only.
//
//   node docs/demo/open-agent/build.mjs [--lang en|ja|zh|all]     then record.mjs → docs/images/open-agent-<lang>.gif / .mp4
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const langArg = argv.includes('--lang') ? argv[argv.indexOf('--lang') + 1] : 'all'
const LANGS = langArg === 'all' ? ['en', 'ja', 'zh'] : [langArg]

const UI = {
  en: {
    htmlLang: 'en',
    headline: 'An AI agent,|as open as a web app.',
    steps: ['Describe the business: an AI coding tool builds it', 'Your code, in your git: an ordinary Node.js project', 'Deploy it like a website: your server, your model', 'Staff use it in their own chat, with their own rights'],
    compare: { head: ['', 'Web app', 'AI agent'], rows: [['Built with', 'your tools', 'your AI coding tool'], ['Code', 'your git', 'your git'], ['Runs on', 'your server', 'your server + model'], ['Used from', 'any browser', 'any chat (13 SNS)']] },
    prompt: 'Use the agent-builder skill to build an "equipment loans" agent: staff borrow laptops, projectors and cameras; a high-value item or a loan over 7 days needs a manager\'s approval.',
    built: ['AGENT_PLAN.md: decisions, "to confirm"', 'bridge.manifest.yaml: validate --strict → ok', 'knowledge/ (en · ja · zh) + evals', 'conformance 52 / 52', 'npm test → 87 tests, 0 fail'],
    tree: { title: 'examples/equipment-loans', sub: 'git · pull requests · code review', files: [['AGENT_PLAN.md', 'the decisions'], ['bridge.manifest.yaml', 'roles, events, tools'], ['src/app.mjs', 'the business system'], ['src/server.mjs', 'the entry point'], ['knowledge/*.md', 'documents + who may read'], ['evals/', 'eval questions'], ['test/*.test.mjs', 'rules, permissions'], ['README.md', 'how to run it']] },
    deploy: { title: 'deploy', web: 'your domain, behind nginx / Caddy', dsh: 'AI plane (DSH): one more process, 127.0.0.1 only', models: 'Conversation model — your choice' },
    chat: { who: 'Staff member', sub: 'chat · Equipment Loans AI' },
    q1: 'Can I borrow a camera for 10 days?',
    a1: 'Yes, with approval: all cameras are high value, and 10 days is longer than 7, so a manager approves the loan. Request it in Equipment Loans — nobody approves their own loan.',
    src: 'Sources: Equipment lending rules › When a loan needs approval',
    q2: 'How many high-value items may one person hold?',
    a2: 'I could not find that in the documents you can read. A manager can tell you.',
    rights: 'answered with the staff member\'s own rights',
    foot: 'Illustration · examples/equipment-loans in this repository · fictional data',
  },
  ja: {
    htmlLang: 'ja',
    headline: 'AI エージェントを、|Web アプリのようにオープンに。',
    steps: ['業務を言葉で伝えると、AI コーディングツールが作る', 'コードは自社の git に。普通の Node.js プロジェクト', 'Web サイトのようにデプロイ。サーバーもモデルも自由', '社員はいつものチャットで、本人の権限のまま使う'],
    compare: { head: ['', 'Web アプリ', 'AI エージェント'], rows: [['作り方', '自社の開発ツール', 'AI コーディングツール'], ['コード', '自社の git', '自社の git'], ['動く場所', '自社のサーバー', '自社のサーバー + モデル'], ['使う場所', 'どのブラウザでも', 'どのチャットでも (13 SNS)']] },
    prompt: 'agent-builder スキルで「備品貸出」の AI エージェントを作って。社員はノート PC・プロジェクター・カメラを借りる。高額品か 7 日を超える貸出は上長の承認が必要。',
    built: ['AGENT_PLAN.md: 決定事項と「要確認」', 'bridge.manifest.yaml: validate --strict → ok', 'knowledge/ (en · ja · zh) + evals', 'conformance 52 / 52', 'npm test → 87 tests, 0 fail'],
    tree: { title: 'examples/equipment-loans', sub: 'git・プルリクエスト・コードレビュー', files: [['AGENT_PLAN.md', '決定事項'], ['bridge.manifest.yaml', 'ロール・イベント・ツール'], ['src/app.mjs', '業務システム本体'], ['src/server.mjs', '起動ファイル'], ['knowledge/*.md', '文書と閲覧できる人'], ['evals/', '評価用の質問'], ['test/*.test.mjs', 'ルール・権限のテスト'], ['README.md', '動かし方']] },
    deploy: { title: 'deploy', web: '自社ドメイン、nginx / Caddy の後ろで', dsh: 'AI プレーン (DSH): 同じマシンのもう 1 プロセス、127.0.0.1 のみ', models: '会話モデルは自由に選べる' },
    chat: { who: '社員', sub: '備品貸出 AI とのチャット' },
    q1: 'カメラを 10 日間借りられますか？',
    a1: '承認があれば借りられます。カメラはすべて高額品で、10 日は 7 日を超えるため、上長の承認が必要です。備品貸出から申請してください（自分の貸出を自分で承認することはできません）。',
    src: '出典: 備品貸出のきまり › 承認が必要な貸出',
    q2: '高額品は一人何点まで借りられますか？',
    a2: 'あなたが閲覧できる文書には見つかりませんでした。上長に確認してください。',
    rights: '社員本人の権限で回答',
    foot: '説明用のイメージ・このリポジトリの examples/equipment-loans・架空のデータ',
  },
  zh: {
    htmlLang: 'zh-CN',
    headline: 'AI Agent，|像 Web 应用一样开放。',
    steps: ['用自己的话描述业务，AI 编程工具来构建', '代码在你自己的 git 里：普通的 Node.js 项目', '像网站一样部署：服务器、模型都由你选', '员工在常用的聊天里使用，按本人权限'],
    compare: { head: ['', 'Web 应用', 'AI Agent'], rows: [['怎么做', '你的开发工具', '你的 AI 编程工具'], ['代码', '你的 git', '你的 git'], ['运行在', '你的服务器', '你的服务器 + 模型'], ['从哪用', '任意浏览器', '任意聊天 (13 种 SNS)']] },
    prompt: '用 agent-builder skill 做一个「设备借用」AI Agent：员工借笔记本、投影仪和相机；高价值设备或借用超过 7 天需要经理审批。',
    built: ['AGENT_PLAN.md：决策与「待确认」', 'bridge.manifest.yaml: validate --strict → ok', 'knowledge/ (en · ja · zh) + evals', 'conformance 52 / 52', 'npm test → 87 tests, 0 fail'],
    tree: { title: 'examples/equipment-loans', sub: 'git · Pull Request · 代码评审', files: [['AGENT_PLAN.md', '决策记录'], ['bridge.manifest.yaml', '角色、事件、工具'], ['src/app.mjs', '业务系统本体'], ['src/server.mjs', '启动入口'], ['knowledge/*.md', '文档及可阅读的人'], ['evals/', '评测问题'], ['test/*.test.mjs', '规则与权限测试'], ['README.md', '怎么运行']] },
    deploy: { title: 'deploy', web: '你的域名，放在 nginx / Caddy 后面', dsh: 'AI 平面 (DSH)：同一台机器上再多一个进程，只听 127.0.0.1', models: '对话模型由你选' },
    chat: { who: '员工', sub: '与设备借用 AI 的对话' },
    q1: '我能借相机 10 天吗？',
    a1: '可以，但需要审批：相机都属于高价值设备，而且 10 天超过了 7 天，所以要经理批准。请在设备借用系统里提交申请（不能自己批准自己的借用）。',
    src: '来源：设备借用指南 › 需要经理批准的借用',
    q2: '一个人最多能同时借几件高价值设备？',
    a2: '在你有权阅读的文档里没有找到这条。可以问一下你的经理。',
    rights: '按员工本人的权限回答',
    foot: '示意图 · 本仓库的 examples/equipment-loans · 虚构数据',
  },
}

const MODELS = ['OpenAI', 'Azure OpenAI', 'Anthropic', 'DeepSeek', 'self-hosted (vLLM …)']
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

// the timeline (ms): one scene per step
const T = { scenes: [0, 6400, 10600, 15000], end: 22500 }

function page(lang) {
  const ui = UI[lang]
  const s1 = T.scenes[0]
  const s2 = T.scenes[1]
  const s3 = T.scenes[2]
  const s4 = T.scenes[3]
  const items = (list) => list.map((it) => `<div class="item${it.cls ? ` ${it.cls}` : ''}" data-at="${it.at}"${it.typing ? ` data-typing="${it.typing}"` : ''}>${it.html}</div>`).join('\n')
  const builtAt = [3300, 3750, 4200, 4650, 5100]
  const term = `<section class="scene term" data-start="${s1}">
      <header class="bar"><i></i><i></i><i></i><span>biz-ai-agent — AI coding tool</span></header>
      <div class="body">
        <div class="ln"><span class="pr">$</span> claude</div>
        <div class="ln you"><span class="pr">&gt;</span> <span class="type" data-from="${s1 + 500}" data-to="${s1 + 2600}">${esc(ui.prompt)}</span><i class="caret"></i></div>
        <div class="ln dim item" data-at="${s1 + 2900}">● agent-builder</div>
        ${ui.built.map((b, i) => `<div class="ln ok item" data-at="${s1 + builtAt[i]}">✓ ${esc(b)}</div>`).join('\n        ')}
      </div>
    </section>`
  const tree = `<section class="scene tree" data-start="${s2}">
      <header class="bar light"><span class="repo">⎇ main</span><span>${esc(ui.tree.title)}</span></header>
      <div class="body">
        ${ui.tree.files.map(([f, d], i) => `<div class="file item" data-at="${s2 + 300 + i * 260}"><b>${esc(f)}</b><span>${esc(d)}</span></div>`).join('\n        ')}
        <div class="gitline item" data-at="${s2 + 2600}">${esc(ui.tree.sub)}</div>
      </div>
    </section>`
  const deploy = `<section class="scene term" data-start="${s3}">
      <header class="bar"><i></i><i></i><i></i><span>${esc(ui.deploy.title)}</span></header>
      <div class="body">
        <div class="ln item" data-at="${s3 + 300}"><span class="pr">$</span> npm install</div>
        <div class="ln item" data-at="${s3 + 800}"><span class="pr">$</span> NODE_ENV=production node src/server.mjs</div>
        <div class="ln ok item" data-at="${s3 + 1400}">✓ https://loans.example.com</div>
        <div class="ln dim item" data-at="${s3 + 1500}">  ${esc(ui.deploy.web)}</div>
        <div class="ln ok item" data-at="${s3 + 2000}">✓ ${esc(ui.deploy.dsh)}</div>
        <div class="models item" data-at="${s3 + 2500}"><div class="mt">${esc(ui.deploy.models)}</div><div class="chips">${MODELS.map((m) => `<i class="chip">${esc(m)}</i>`).join('')}</div></div>
      </div>
    </section>`
  const chat = `<section class="scene chat" data-start="${s4}">
      <header><div class="av">${esc(ui.chat.who.slice(0, 1))}</div><div><div class="who">${esc(ui.chat.who)}</div><div class="sub">${esc(ui.chat.sub)}</div></div></header>
      <div class="msgs"><div class="track">
        ${items([
          { at: s4 + 500, cls: 'me', html: `<div class="bubble me">${esc(ui.q1)}</div>` },
          { at: s4 + 1300, typing: 900, html: `<div class="bubble bot">${esc(ui.a1)}<div class="src">${esc(ui.src)}</div></div>` },
          { at: s4 + 3900, cls: 'me', html: `<div class="bubble me">${esc(ui.q2)}</div>` },
          { at: s4 + 4700, typing: 800, html: `<div class="bubble bot">${esc(ui.a2)}</div>` },
          { at: s4 + 5900, cls: 'tag', html: `<div class="rights">🔒 ${esc(ui.rights)}</div>` },
        ])}
      </div><div class="typing"><i></i><i></i><i></i></div></div>
    </section>`
  return `<!doctype html>
<html lang="${ui.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(ui.headline.replace('|', ' '))}</title>
<style>
  :root { --ink: #0f1b2d; --muted: #5b6677; --line: #d9dee6; --chat: #eef1f5; --me: #d7f5dc; --ok: #1f8f4e; --accent: #2f6fde; --green: #6fd39a; }
  * { box-sizing: border-box; }
  :root { --ui: "Segoe UI", system-ui, -apple-system, "Yu Gothic UI", "Meiryo UI", "Hiragino Sans", "Microsoft YaHei UI", "PingFang SC", sans-serif; --mono: ui-monospace, "Cascadia Mono", Consolas, "Yu Gothic UI", "Microsoft YaHei UI", monospace; }
  :root:lang(zh-CN) { --ui: "Segoe UI", system-ui, -apple-system, "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif; --mono: ui-monospace, "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace; }
  html, body { margin: 0; background: #ffffff; font-family: var(--ui); color: var(--ink); }
  #stage { position: relative; width: 800px; height: 520px; overflow: hidden; background: #f6f7f9; margin: 0 auto; }
  .left { position: absolute; left: 0; top: 0; bottom: 0; width: 360px; padding: 30px 24px 22px 28px; background: var(--ink); color: #fff; }
  .left h1 { margin: 0 0 18px; font-size: 25px; line-height: 1.25; font-weight: 700; letter-spacing: -0.01em; }
  .step { display: flex; gap: 10px; align-items: flex-start; margin: 0 0 11px; font-size: 13.5px; line-height: 1.35; color: #8d99ad; }
  .step b { flex: none; width: 22px; height: 22px; border-radius: 11px; border: 2px solid #3a4a63; display: grid; place-items: center; font-size: 11.5px; color: #8d99ad; }
  .step.on { color: #fff; } .step.on b { border-color: var(--green); color: var(--ink); background: var(--green); }
  .step.past { color: #c9d2df; } .step.past b { border-color: var(--green); color: var(--green); }
  .cmp { margin-top: 14px; padding-top: 10px; border-top: 1px solid #26354d; font-size: 11.5px; }
  .cmp .r { display: grid; grid-template-columns: 70px 1fr 1.25fr; gap: 6px; padding: 3px 0; color: #6c7a90; }
  .cmp .r.h { color: #8d99ad; font-weight: 700; letter-spacing: 0.02em; }
  .cmp .r.h span:last-child { color: var(--green); }
  .cmp .r.lit { color: #c9d2df; } .cmp .r.lit span:last-child { color: #fff; font-weight: 600; }
  .foot { position: absolute; left: 28px; bottom: 12px; font-size: 10.5px; color: #6c7a90; }
  .panel { position: absolute; left: 392px; top: 18px; width: 380px; height: 484px; border-radius: 16px; overflow: hidden; border: 1px solid var(--line); background: var(--chat); }
  .scene { position: absolute; inset: 0; opacity: 0; }
  .bar { height: 36px; display: flex; align-items: center; gap: 7px; padding: 0 14px; background: #1b2638; color: #8d99ad; font-size: 12px; font-family: var(--mono); }
  .bar i { width: 10px; height: 10px; border-radius: 5px; background: #3a4a63; }
  .bar span { margin-left: 8px; }
  .bar.light { background: #fff; color: var(--muted); border-bottom: 1px solid var(--line); font-family: var(--mono); }
  .bar .repo { margin: 0; padding: 2px 8px; border-radius: 10px; background: #e8eefb; color: var(--accent); font-size: 11.5px; }
  .term { background: #0b1322; }
  .term .body { padding: 14px 16px; font-family: var(--mono); font-size: 12.5px; line-height: 1.5; color: #dbe3ef; }
  .ln { margin: 0 0 6px; white-space: pre-wrap; word-break: break-word; }
  .ln.you { color: #fff; } .ln.dim { color: #7f8ba0; } .ln.ok { color: var(--green); }
  .pr { color: #7f8ba0; }
  .caret { display: inline-block; width: 7px; height: 14px; margin-left: 2px; vertical-align: -2px; background: #dbe3ef; opacity: 0; }
  .models { margin-top: 14px; padding: 10px 12px; border-radius: 10px; background: #121d31; border: 1px solid #26354d; font-family: var(--ui); }
  .mt { font-size: 12px; color: #c9d2df; margin-bottom: 8px; font-weight: 600; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { font-style: normal; font-size: 11.5px; padding: 3px 9px; border-radius: 11px; border: 1px solid #3a4a63; color: #c9d2df; }
  .tree { background: #fff; }
  .tree .body { padding: 10px 14px; }
  .file { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; padding: 8px 6px; border-bottom: 1px solid #eef1f5; font-size: 12.5px; }
  .file b { font-family: var(--mono); font-weight: 600; color: var(--ink); font-size: 12.5px; }
  .file span { color: var(--muted); font-size: 12px; text-align: right; }
  .gitline { margin-top: 12px; padding: 8px 10px; border-radius: 8px; background: #e4f5ea; color: var(--ok); font-weight: 600; font-size: 12.5px; text-align: center; }
  .chat header { height: 58px; display: flex; gap: 10px; align-items: center; padding: 0 16px; background: #fff; border-bottom: 1px solid var(--line); }
  .av { width: 34px; height: 34px; border-radius: 17px; background: #1f8f4e; color: #fff; display: grid; place-items: center; font-weight: 700; font-size: 15px; }
  .who { font-weight: 700; font-size: 15px; } .sub { font-size: 11.5px; color: var(--muted); }
  .msgs { position: absolute; top: 58px; left: 0; right: 0; bottom: 0; overflow: hidden; }
  .track { position: absolute; left: 0; right: 0; top: 0; padding: 12px 12px 14px; }
  .chat .item { display: flex; margin: 0 0 9px; } .chat .item.me { justify-content: flex-end; } .chat .item.tag { justify-content: center; }
  .bubble { max-width: 300px; padding: 8px 11px; border-radius: 14px; font-size: 13px; line-height: 1.45; background: #fff; border: 1px solid var(--line); }
  .bubble.me { background: var(--me); border-color: #bfe8c7; border-bottom-right-radius: 4px; }
  .bubble.bot { border-bottom-left-radius: 4px; }
  .src { margin-top: 6px; font-size: 11.5px; color: var(--accent); }
  .rights { font-size: 11.5px; color: var(--ok); background: #e4f5ea; border-radius: 10px; padding: 3px 10px; }
  .item { opacity: 0; }
  .typing { position: absolute; left: 12px; top: 0; display: flex; gap: 4px; padding: 10px 12px; background: #fff; border: 1px solid var(--line); border-radius: 14px; opacity: 0; }
  .typing i { width: 6px; height: 6px; border-radius: 3px; background: #9aa4b2; }
</style>
</head>
<body>
<div id="stage">
  <div class="left">
    <h1>${esc(ui.headline).replace('|', '<br>')}</h1>
    ${ui.steps.map((s, i) => `<div class="step" data-step="${i}"><b>${i + 1}</b><span>${esc(s)}</span></div>`).join('\n    ')}
    <div class="cmp">
      <div class="r h">${ui.compare.head.map((h) => `<span>${esc(h)}</span>`).join('')}</div>
      ${ui.compare.rows.map((r, i) => `<div class="r" data-row="${i}">${r.map((c) => `<span>${esc(c)}</span>`).join('')}</div>`).join('\n      ')}
    </div>
    <div class="foot">${esc(ui.foot)}</div>
  </div>
  <div class="panel">
    ${term}
    ${tree}
    ${deploy}
    ${chat}
  </div>
</div>
<script>
(() => {
  const S = ${JSON.stringify(T)}
  const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3))
  const scenes = [...document.querySelectorAll('.scene')].map((sc) => ({ sc, start: +sc.dataset.start }))
  const items = [...document.querySelectorAll('.item')].map((el) => ({ el, at: +el.dataset.at, typing: +(el.dataset.typing || 0) }))
  const types = [...document.querySelectorAll('.type')].map((el) => ({ el, text: el.textContent, from: +el.dataset.from, to: +el.dataset.to, caret: el.nextElementSibling }))
  const steps = [...document.querySelectorAll('.step')]
  const rows = [...document.querySelectorAll('.cmp .r[data-row]')]
  const chips = [...document.querySelectorAll('.chip')]
  const chat = document.querySelector('.chat')
  const track = chat.querySelector('.track')
  const view = chat.querySelector('.msgs').clientHeight
  const chatItems = [...chat.querySelectorAll('.item')].map((el) => ({ el, at: +el.dataset.at, typing: +(el.dataset.typing || 0), bottom: el.offsetTop + el.offsetHeight + 14 }))
  const dots = chat.querySelector('.typing')
  const chipAt = S.scenes[2] + 2700
  function render(t) {
    scenes.forEach((L, i) => {
      const next = scenes[i + 1]?.start ?? Infinity
      const vis = t >= L.start && t < next + 350 ? Math.min(ease((t - L.start) / 350), t >= next ? 1 - ease((t - next) / 350) : 1) : 0
      L.sc.style.opacity = vis
      L.sc.style.transform = 'translateX(' + (t < next ? (1 - ease((t - L.start) / 350)) * 24 : -ease((t - next) / 350) * 24) + 'px)'
    })
    for (const it of items) {
      const k = ease((t - it.at - it.typing) / 300)
      it.el.style.opacity = k
      it.el.style.transform = 'translateY(' + (1 - k) * 8 + 'px)'
    }
    for (const ty of types) {
      const n = Math.round(ty.text.length * Math.max(0, Math.min(1, (t - ty.from) / (ty.to - ty.from))))
      ty.el.textContent = ty.text.slice(0, n)
      ty.caret.style.opacity = t >= ty.from - 300 && t < ty.to + 300 && Math.floor(t / 400) % 2 === 0 ? 1 : t >= ty.from && t < ty.to ? 1 : 0
    }
    chips.forEach((c, i) => { const k = ease((t - chipAt - i * 140) / 250); c.style.opacity = 0.2 + 0.8 * k; c.style.borderColor = k > 0.5 ? '#6fd39a' : '#3a4a63' })
    // the chat: the newest message stays in view; typing dots where the answer will appear
    let prev = 0, target = 0, last = 0, typing = null
    for (const it of chatItems) {
      const shown = it.at + it.typing
      if (it.typing && t >= it.at && t < shown) typing = it.el
      if (t >= shown) { prev = target; target = Math.max(target, it.bottom - view); last = shown }
    }
    const scroll = prev + (target - prev) * ease((t - last) / 300)
    track.style.transform = 'translateY(' + -scroll + 'px)'
    dots.style.opacity = typing ? 1 : 0
    if (typing) dots.style.top = Math.min(typing.offsetTop - scroll, view - 44) + 'px'
    steps.forEach((el, i) => {
      el.classList.toggle('on', t >= S.scenes[i] && (i === steps.length - 1 || t < S.scenes[i + 1]))
      el.classList.toggle('past', t >= (S.scenes[i + 1] ?? Infinity))
    })
    rows.forEach((el, i) => el.classList.toggle('lit', t >= S.scenes[i] + 400))
  }
  window.__duration = S.end
  window.__seek = (t) => render(t)
  if (!/[?&]still\\b/.test(location.search)) {
    let t0 = null
    const loop = (now) => { t0 ??= now; render((now - t0) % (S.end + 1500)); requestAnimationFrame(loop) }
    requestAnimationFrame(loop)
  } else render(S.end)
})()
</script>
</body>
</html>
`
}

for (const lang of LANGS) {
  writeFileSync(join(here, `${lang}.html`), page(lang), 'utf8')
  console.log(`docs/demo/open-agent/${lang}.html`)
}
