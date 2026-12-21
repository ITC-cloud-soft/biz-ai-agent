// The settings app: a navigation shell and four pages (overview, models, knowledge, SNS). The SNS page shows the organisation's
// IM bots with web-kit's ImBotsShell (dsh-im's own settings components, the same screen as DSH and the framework's business webs).
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  createAdminRpc, createMeImClient, ImBotsShell, LinkCodeBox, probeChannel, SnsLinkPage, useLinkCode, useWebKit, WebKitProvider, type ChannelStatus, type Column,
} from '@dsh-bridge/web-kit'
import { ASK_MAX, askUrl, hitRows, previewUrl } from '../src/ask.mjs'
import { errorMessage, problemMessage } from '../src/errors.mjs'
import { SNS_PAGE_STRINGS } from './i18n-sns.ts'
import { Icon } from './icons.tsx'
import { LANGS, translator, WEBKIT_STRINGS, CHANNEL_LABELS, type Key, type Lang } from './i18n.ts'
import { channelsFor, runtimeFor } from './im.ts'

export interface AppConfig {
  lang: Lang
  roles: string[]
  system: { name: string }
  user: { id: string; role: string }
  gateway: { rpcBase: string } | null
  /** 'admin' (default): the settings; 'me': the employee's own SNS link page (/me/sns) */
  mode?: 'admin' | 'me'
  isAdmin?: boolean
  notifyTypes?: { id: string; label: string; help?: string; roles?: string[] }[]
  /** the system's sign-out path (POST); null: no Sign out button */
  signOut?: string | null
}
type T = ReturnType<typeof translator>
type Page = 'overview' | 'models' | 'knowledge' | 'evals' | 'sns'
const PAGES: { id: Page; icon: string; key: Key }[] = [
  { id: 'overview', icon: 'gauge', key: 'navOverview' }, { id: 'models', icon: 'cpu', key: 'navModels' },
  { id: 'knowledge', icon: 'book', key: 'navKnowledge' }, { id: 'evals', icon: 'shield', key: 'navEvals' }, { id: 'sns', icon: 'chat', key: 'navSns' },
]

/* ---------------------------------------------------------------- data */
// the language the error sentences use (src/errors.mjs): set by App / MeApp from the page's configuration
let errLang: Lang = 'ja'
/** code: the API's error code (kept for logic); message: a sentence the person can act on, or the code when there is none */
class ApiError extends Error { constructor(public code: string, public status: number) { super(errorMessage(code, errLang) ?? code) } }
async function api<R = any>(method: string, path: string, body?: unknown): Promise<R> {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!res.ok) throw new ApiError(data?.error ?? `http_${res.status}`, res.status)
  return data as R
}
interface Settings {
  llm: { base: ModelCfg; backup: ModelCfg; failover: { enabled: boolean; consent: boolean }; embedding: ModelCfg & { enabled: boolean; dimensions: number | null }; light?: ModelCfg & { enabled: boolean } }
  limits?: Limits
  knowledge: { mode: 'bm25f' | 'rag' | 'graph'; vectorStore: 'file' | 'pgvector' }
  sns: { requireApproval: boolean; approverRoles: string[]; reportRoles: string[]; reportOn: { rebuilt: boolean; failures: boolean; models?: boolean } }
  keyStorage: boolean
  vectorDb: { available: boolean; source: string | null }
  gateway: { available: boolean; tokenEnv: string; path: string }
  answers?: { numberCheck: NumberCheck }
  numberCheck?: { available: boolean }
}
type NumberCheck = 'withhold' | 'mark' | 'off'
type Slot = 'base' | 'light' | 'embedding'
type Limits = Record<Slot, number | null>
interface Use { requests: number; failed: number; retries?: number; failovers?: number }
/** GET /api/agent/models/health: the last 24 hours in numbers, the breaker, the alerts, the recent failovers (metadata only). */
interface Health {
  requests: number; ok: number; rejected: number; failed: number; failovers: number; successRate: number | null; avgMs: number | null
  primaryErrors: Record<string, number>; breaker: { state: 'closed' | 'open' | 'probing'; failures: number; until: string | null }
  backup: boolean; alerts: { primaryAuthAt: string | null; backupAuthAt: string | null; primaryRecoveredAt?: string | null; backupRecoveredAt?: string | null }
  /** refused / unbilled keys (401 / 402 / 403), newest first: a failure stays, with recoveredAt once that model answered again */
  keyHistory?: { slot: 'primary' | 'backup'; code: string; at: string; recoveredAt: string | null }[]
  recent: { at: string; slot: string; outcome: string; code: string; ms?: number }[]
}
/** POST /api/agent/models/recheck: one one-token request to one model. */
interface Recheck { ok: boolean; slot: 'primary' | 'backup'; ms: number; code?: string }
interface ModelCfg { kind: 'openai' | 'azure-openai'; baseUrl: string; model: string; apiKeyEnv: string; key: { set: boolean; source: string | null; hint: string | null } }
interface Status { state: string; service?: string; mode?: string; documents?: number; chunks?: number; rejected?: number; failed?: string[]; at?: string; stats?: Record<string, unknown> }
interface Doc { id: string; title: string; roles: string[]; status: string; uploadedAt: string; link: string | null; canDecide: boolean; kinds?: string[] }

/* ---------------------------------------------------------------- small parts */
function Toasts({ items }: { items: { id: number; text: string; tone: 'ok' | 'bad' }[] }) {
  return <div className="as-toasts" aria-live="polite">{items.map((x) => <div key={x.id} className={`as-toast as-toast--${x.tone}`}><Icon name={x.tone === 'ok' ? 'check' : 'alert'} size={16} />{x.text}</div>)}</div>
}
function Section({ icon, title, desc, actions, children, flush }: { icon?: string; title: ReactNode; desc?: ReactNode; actions?: ReactNode; children?: ReactNode; flush?: boolean }) {
  return (
    <section className={`as-card${flush ? ' as-card--flush' : ''}`}>
      <header className="as-card__head">
        {icon ? <span className="as-card__icon"><Icon name={icon} /></span> : null}
        <div className="as-card__titles"><h2>{title}</h2>{desc ? <p>{desc}</p> : null}</div>
        {actions ? <div className="as-card__actions">{actions}</div> : null}
      </header>
      {children !== undefined ? <div className="as-card__body">{children}</div> : null}
    </section>
  )
}
function Btn({ kind = 'secondary', busy, icon, children, ...rest }: { kind?: 'primary' | 'secondary' | 'ghost' | 'danger'; busy?: boolean; icon?: string; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`as-btn as-btn--${kind}`} aria-label={typeof children === 'string' ? children : undefined} disabled={busy || rest.disabled} {...rest}>{busy ? <span className="as-spin" aria-hidden="true" /> : icon ? <Icon name={icon} size={16} /> : null}<span>{children}</span></button>
}
function Pill({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info'; children: ReactNode }) {
  return <span className={`as-pill as-pill--${tone}`}>{children}</span>
}
function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="as-field"><span className="as-field__label">{label}</span>{children}{hint ? <span className="as-field__hint">{hint}</span> : null}</label>
}
function Segmented<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string; disabled?: boolean }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="as-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} className="as-seg__item" onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  )
}
function RoleChips({ roles, value, onChange, label }: { roles: string[]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <div className="as-chips" role="group" aria-label={label}>
      {roles.map((r) => {
        const on = value.includes(r)
        return <button key={r} type="button" className="as-chip" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== r) : [...value, r])}>{on ? <Icon name="check" size={14} /> : null}{r}</button>
      })}
    </div>
  )
}
function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="as-toggle">
      <span className="as-toggle__text"><span className="as-toggle__label">{label}</span>{hint ? <span className="as-toggle__hint">{hint}</span> : null}</span>
      <span className="as-switch"><input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span className="as-switch__track" /></span>
    </label>
  )
}
/** The running search, in words: lexical → BM25F, hybrid → BM25F + vectors, lexical+graph → BM25F + knowledge graph. */
const serviceLabel = (t: T, service?: string) => (service ? ['BM25F', ...(service.includes('hybrid') ? [t('svcVectors')] : []), ...(service.includes('graph') ? [t('svcGraph')] : [])].join(' + ') : '—')
const fmtTime = (iso: string | undefined, lang: Lang) => (iso ? new Date(iso).toLocaleString(lang === 'zh' ? 'zh-CN' : lang === 'en' ? 'en-US' : 'ja-JP', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')

/* ---------------------------------------------------------------- pages */
function Overview({ t, lang, settings, status, docs, sns, baseDocs, myLinks, go }: { t: T; lang: Lang; settings: Settings; status: Status; docs: Doc[]; sns: { connected: number; reachable: boolean } | null; baseDocs: number; myLinks: number; go: (p: Page) => void }) {
  const published = docs.filter((d) => d.status === 'published').length
  const pending = docs.filter((d) => d.status === 'pending').length
  const methodLabel = { bm25f: t('mBm25f'), rag: t('mRag'), graph: t('mGraph') }[settings.knowledge.mode]
  const tiles = [
    { icon: 'search', label: t('ovMethod'), value: methodLabel, sub: settings.knowledge.mode === 'rag' ? (settings.knowledge.vectorStore === 'pgvector' ? t('vstorePg') : t('vstoreFile')) : settings.knowledge.mode === 'graph' ? serviceLabel(t, status.service) : t('mBm25fTag'), page: 'knowledge' as Page },
    { icon: 'file', label: t('ovDocs'), value: String(status.documents ?? 0), sub: t('ovDocsSub', { base: Math.max(0, (status.documents ?? 0) - published), published, pending }), page: 'knowledge' as Page },
    { icon: 'database', label: t('ovIndex'), value: String(status.chunks ?? 0), sub: t('ovIndexSub', { chunks: status.chunks ?? 0, at: fmtTime(status.at, lang) }), page: 'knowledge' as Page },
    { icon: 'chat', label: t('ovSns'), value: sns?.reachable ? String(sns.connected) : '—', sub: sns?.reachable ? t('ovSnsSub', { connected: sns.connected }) : t('ovSnsNone'), page: 'sns' as Page },
  ]
  const steps: { key: Key; hint: string; done: boolean; optional?: boolean; page: Page }[] = [
    { key: 'stepBase', hint: t('stepBaseHint'), done: Boolean(settings.llm.base.baseUrl && settings.llm.base.model && settings.llm.base.key.set), optional: settings.knowledge.mode !== 'graph', page: 'models' },
    { key: 'stepEmb', hint: t('stepEmbHint'), done: Boolean(settings.llm.embedding.enabled && settings.llm.embedding.key.set), optional: settings.knowledge.mode !== 'rag', page: 'models' },
    { key: 'stepDocs', hint: t('stepDocsHint', { base: baseDocs, uploaded: docs.filter((d) => d.status === 'published').length }), done: (status.documents ?? 0) > 0, page: 'knowledge' },
    { key: 'stepSns', hint: t('stepSnsHint'), done: Boolean(sns?.reachable && sns.connected > 0), page: 'sns' },
    { key: 'stepLink', hint: myLinks > 0 ? t('linkedCount', { count: myLinks }) : t('stepLinkHint'), done: myLinks > 0, optional: true, page: 'sns' },
  ]
  return (
    <>
      <div className="as-tiles">
        {tiles.map((x) => (
          <button key={x.label} type="button" className="as-tile" onClick={() => go(x.page)}>
            <span className="as-tile__icon"><Icon name={x.icon} /></span>
            <span className="as-tile__label">{x.label}</span>
            <span className="as-tile__value">{x.value}</span>
            <span className="as-tile__sub">{x.sub}</span>
          </button>
        ))}
      </div>
      {status.failed?.length ? <div className="as-alert as-alert--warn"><Icon name="alert" /><div><strong>{t('problems')}</strong><ul className="as-problems">{status.failed.map((p) => <li key={p} title={p}>{problemMessage(p, errLang)}</li>)}</ul></div></div> : null}
      <Section icon="check" title={t('ovSteps')} flush>
        <ol className="as-steps">
          {steps.map((s, i) => (
            <li key={s.key} className={`as-step${s.done ? ' as-step--done' : ''}`}>
              <span className="as-step__num">{s.done ? <Icon name="check" size={14} /> : i + 1}</span>
              <span className="as-step__text"><strong>{t(s.key)}</strong><span>{s.hint}</span></span>
              <span className="as-step__state">{s.done ? <Pill tone="ok">{t('done')}</Pill> : s.optional ? <Pill>{t('optional')}</Pill> : <Pill tone="warn">{t('notYet')}</Pill>}</span>
              <Btn kind="ghost" icon="arrow" onClick={() => go(s.page)}>{t('open')}</Btn>
            </li>
          ))}
        </ol>
      </Section>
    </>
  )
}

function ModelCard({ t, which, cfg, keyStorage, onSave, notify }: { t: T; which: 'base' | 'backup' | 'embedding' | 'light'; cfg: Settings['llm']['embedding'] | ModelCfg; keyStorage: boolean; onSave: (patch: Record<string, unknown>) => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const emb = which === 'embedding'
  const light = which === 'light'
  const toggled = emb || light
  const [draft, setDraft] = useState(() => ({ kind: cfg.kind, baseUrl: cfg.baseUrl, model: cfg.model, apiKeyEnv: cfg.apiKeyEnv, apiKey: '', enabled: toggled ? (cfg as Settings['llm']['embedding']).enabled : true, dimensions: emb ? (cfg as Settings['llm']['embedding']).dimensions : null, source: cfg.key.source === 'stored' ? 'stored' : 'env' }))
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('')
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null)
  const set = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }))
  const save = async () => {
    setBusy('save')
    try {
      const patch: Record<string, unknown> = { kind: draft.kind, baseUrl: draft.baseUrl.trim(), model: draft.model.trim(), apiKeyEnv: draft.source === 'env' ? draft.apiKeyEnv.trim() : '' }
      if (draft.source === 'stored' && draft.apiKey) patch.apiKey = draft.apiKey
      if (emb) { patch.enabled = draft.enabled; patch.dimensions = draft.dimensions }
      if (light) patch.enabled = draft.enabled
      await onSave(patch)
      set('apiKey', '')
      notify(t('saved'))
    } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy('') }
  }
  const runTest = async () => {
    setBusy('test'); setTest(null)
    try {
      const { result } = await api<{ result: { ok: boolean; ms: number; error?: string } }>('POST', '/api/agent/settings/test', { target: which })
      setTest({ ok: result.ok, text: result.ok ? t('testOk', { ms: result.ms }) : t('testNg', { error: result.error ?? '' }) })
    } catch (e) { setTest({ ok: false, text: (e as Error).message }) } finally { setBusy('') }
  }
  const disabled = toggled && !draft.enabled
  return (
    <Section icon={emb ? 'vector' : light ? 'cpu' : which === 'backup' ? 'shield' : 'sparkle'} title={emb ? t('emb') : light ? t('light') : which === 'backup' ? t('backup') : t('base')} desc={emb ? t('embDesc') : light ? t('lightDesc') : which === 'backup' ? t('backupDesc') : t('baseDesc')}
      actions={<Pill tone={cfg.key.set ? 'ok' : 'neutral'}><Icon name="key" size={13} />{cfg.key.set ? `${t('keySet')} · ${cfg.key.source === 'env' ? t('keyFromEnv') : t('keyFromStore')}${cfg.key.hint ? ` ${cfg.key.hint}` : ''}` : t('keyUnset')}</Pill>}>
      {emb ? <Toggle checked={draft.enabled} onChange={(v) => set('enabled', v)} label={t('useEmb')} /> : null}
      {light ? <Toggle checked={draft.enabled} onChange={(v) => set('enabled', v)} label={t('useLight')} hint={t('useLightHint')} /> : null}
      <fieldset className="as-fieldset" disabled={disabled}>
        <Field label={t('provider')}><Segmented label={t('provider')} value={draft.kind} onChange={(v) => set('kind', v)} options={[{ value: 'openai', label: t('openai') }, { value: 'azure-openai', label: t('azure') }]} /></Field>
        <div className="as-grid">
          <Field label={t('baseUrl')}><input className="as-input" value={draft.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder={draft.kind === 'azure-openai' ? 'https://<resource>.openai.azure.com' : 'https://api.example.com/v1'} autoComplete="off" spellCheck={false} /></Field>
          <Field label={draft.kind === 'azure-openai' ? t('modelAzure') : t('model')}><input className="as-input" value={draft.model} onChange={(e) => set('model', e.target.value)} autoComplete="off" spellCheck={false} /></Field>
          {emb ? <Field label={t('dims')}><input className="as-input" type="number" min={1} max={8192} value={draft.dimensions ?? ''} onChange={(e) => set('dimensions', e.target.value ? Number(e.target.value) : null)} /></Field> : null}
        </div>
        <Field label={t('keySource')} hint={keyStorage ? undefined : t('keyNoStorage')}>
          <Segmented label={t('keySource')} value={draft.source as 'env' | 'stored'} onChange={(v) => set('source', v)} options={[{ value: 'env', label: t('keyEnv') }, { value: 'stored', label: t('keyStored'), disabled: !keyStorage }]} />
        </Field>
        {draft.source === 'env'
          ? <input className="as-input as-mono" aria-label={t('keyEnv')} value={draft.apiKeyEnv} onChange={(e) => set('apiKeyEnv', e.target.value.toUpperCase())} placeholder={t('keyEnvPh')} autoComplete="off" spellCheck={false} />
          : <input className="as-input" type="password" aria-label={t('keyStored')} value={draft.apiKey} onChange={(e) => set('apiKey', e.target.value)} placeholder={t('keyStoredPh')} autoComplete="new-password" />}
      </fieldset>
      <div className="as-actions">
        {test ? <span className={`as-test as-test--${test.ok ? 'ok' : 'bad'}`}><Icon name={test.ok ? 'check' : 'alert'} size={15} />{test.text}</span> : <span />}
        <div className="as-actions__buttons">
          <Btn icon="plug" busy={busy === 'test'} onClick={runTest} disabled={disabled}>{busy === 'test' ? t('testing') : t('test')}</Btn>
          <Btn kind="primary" busy={busy === 'save'} onClick={save}>{busy === 'save' ? t('saving') : t('save')}</Btn>
        </div>
      </div>
    </Section>
  )
}

/** The words for a failure code of the router (http_503, timeout, breaker_open …): a sentence, with the code kept in the title. */
const reasonText = (t: T, code: string) => {
  const first = code.split(' ')[0].replace(/^(primary|backup):/, '')
  if (first === 'breaker_open') return t('whyBreaker')
  if (first === 'timeout') return t('whyTimeout')
  if (first === 'unreachable') return t('whyUnreachable')
  if (first === 'empty_response') return t('whyEmpty')
  if (first === 'stream_broken') return t('whyStream')
  if (first === 'http_401' || first === 'http_403') return t('whyAuth')
  if (first === 'http_402') return t('whyBilling')
  if (first === 'http_429') return t('whyRate')
  if (/^http_5\d\d$/.test(first)) return t('whyServer', { status: first.slice(5) })
  return code
}
const hostOf = (url: string) => { try { return new URL(url).host } catch { return '' } }

function Failover({ t, lang, settings, saveSettings, notify }: { t: T; lang: Lang; settings: Settings; saveSettings: (patch: unknown) => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const { backup, failover } = settings.llm
  const [consent, setConsent] = useState(failover.consent)
  const [enabled, setEnabled] = useState(failover.enabled)
  const [busy, setBusy] = useState(false)
  const [health, setHealth] = useState<Health | null>(null)
  // the saved state decides what the switches show (another endpoint for the backup resets both on the server)
  useEffect(() => { setConsent(failover.consent); setEnabled(failover.enabled) }, [failover.consent, failover.enabled])
  const loadHealth = useCallback(async () => {
    try { setHealth((await api<{ health: Health }>('GET', '/api/agent/models/health')).health) } catch { setHealth(null) }
  }, [])
  const [checking, setChecking] = useState<'base' | 'backup' | null>(null)
  // "re-check now": one cheap request to that model's provider; an answer marks its key alert recovered, then the state is shown
  const recheck = async (slot: 'base' | 'backup') => {
    setChecking(slot)
    try {
      const r = await api<{ result: Recheck; health: Health }>('POST', '/api/agent/models/recheck', { slot })
      setHealth(r.health)
      const name = slot === 'base' ? t('foSlotBase') : t('foSlotBackup')
      if (r.result.ok) notify(t('foRecheckOk', { slot: name, ms: r.result.ms }))
      else notify(r.result.code === 'too_soon' ? t('foRecheckSoon') : t('foRecheckNg', { slot: name, error: reasonText(t, r.result.code ?? 'failed') }), 'bad')
    } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setChecking(null) }
  }
  const recheckBtn = (slot: 'base' | 'backup') => <Btn kind="ghost" icon="refresh" busy={checking === slot} disabled={checking !== null} onClick={() => void recheck(slot)}>{checking === slot ? t('testing') : slot === 'base' ? t('foRecheckBase') : t('foRecheckBackup')}</Btn>
  const al = health?.alerts
  // on entry, after a change of the switch, and every 30 s while the page is open (an outage shows without a reload)
  useEffect(() => { void loadHealth(); const id = setInterval(() => void loadHealth(), 30_000); return () => clearInterval(id) }, [loadHealth, failover.enabled])
  const backupReady = Boolean(backup.baseUrl && backup.model && backup.key.set)
  const host = hostOf(backup.baseUrl)
  const save = async () => {
    setBusy(true)
    try {
      await saveSettings({ llm: { failover: { enabled, consent } } })
      notify(t('saved'))
    } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy(false) }
  }
  const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 1000) / 10}%`)
  const state = health?.breaker.state ?? 'closed'
  return (
    <Section icon="refresh" title={t('foTitle')} desc={t('foDesc')}
      actions={<Pill tone={failover.enabled ? 'ok' : 'neutral'}>{failover.enabled ? t('foOn') : t('foOff')}</Pill>}>
      {!settings.gateway.available ? <div className="as-alert as-alert--warn"><Icon name="alert" /><div>{t('foNoGateway', { env: settings.gateway.tokenEnv })}</div></div> : null}
      {!backupReady ? <div className="as-alert as-alert--info"><Icon name="alert" /><div>{t('foNeedBackup')}</div></div> : null}
      {failover.enabled && al?.primaryAuthAt ? <div className="as-alert as-alert--bad"><Icon name="key" /><div><strong>{t('foAuthAlert')}</strong><div>{t('foAuthAlertHint', { at: fmtTime(al.primaryAuthAt, lang) })}</div><div className="as-actions__buttons">{recheckBtn('base')}</div></div></div> : null}
      {failover.enabled && al?.backupAuthAt ? <div className="as-alert as-alert--bad"><Icon name="key" /><div><strong>{t('foAuthAlertBackup')}</strong><div>{t('foAuthAlertBackupHint', { at: fmtTime(al.backupAuthAt, lang) })}</div><div className="as-actions__buttons">{recheckBtn('backup')}</div></div></div> : null}
      {!al?.primaryAuthAt && al?.primaryRecoveredAt ? <div className="as-alert as-alert--info"><Icon name="check" /><div>{t('foRecovered', { slot: t('foSlotBase'), at: fmtTime(al.primaryRecoveredAt, lang) })}</div></div> : null}
      {!al?.backupAuthAt && al?.backupRecoveredAt ? <div className="as-alert as-alert--info"><Icon name="check" /><div>{t('foRecovered', { slot: t('foSlotBackup'), at: fmtTime(al.backupRecoveredAt, lang) })}</div></div> : null}
      {failover.enabled && state !== 'closed' ? <div className="as-alert as-alert--warn"><Icon name="alert" /><div><strong>{t('foBreakerOpen')}</strong><div>{state === 'open' ? t('foBreakerUntil', { at: fmtTime(health?.breaker.until ?? undefined, lang) }) : t('foBreakerProbing')}</div></div></div> : null}
      <ol className="as-fo-how">
        <li>{t('foHow1')}</li><li>{t('foHow2')}</li><li>{t('foHow3')}</li><li>{t('foHow4')}</li>
      </ol>
      <fieldset className="as-fieldset" disabled={!backupReady}>
        <label className="as-consent">
          <input type="checkbox" checked={consent} onChange={(e) => { setConsent(e.target.checked); if (!e.target.checked) setEnabled(false) }} />
          <span><strong>{t('foConsent')}</strong><span>{host ? t('foConsentTo', { host }) : t('foConsentNoHost')}</span></span>
        </label>
        <Toggle checked={enabled} onChange={(v) => setEnabled(v)} label={t('foEnable')} hint={t('foEnableHint')} />
      </fieldset>
      <div className="as-actions">
        <span />
        <div className="as-actions__buttons"><Btn kind="primary" busy={busy} onClick={save} disabled={!backupReady || (enabled && !consent)}>{busy ? t('saving') : t('save')}</Btn></div>
      </div>
      <div className="as-fo-health">
        <div className="as-fo-health__head"><strong>{t('foHealth')}</strong><div className="as-actions__buttons">{recheckBtn('base')}{failover.enabled && backupReady ? recheckBtn('backup') : null}<Btn kind="ghost" icon="refresh" onClick={() => void loadHealth()}>{t('foRefresh')}</Btn></div></div>
        <dl className="as-stats">
          <div><dt>{t('foRequests')}</dt><dd>{health?.requests ?? '—'}</dd></div>
          <div><dt>{t('foSuccess')}</dt><dd>{pct(health?.successRate ?? null)}</dd></div>
          <div><dt>{t('foFailovers')}</dt><dd>{health?.failovers ?? '—'}</dd></div>
          <div><dt>{t('foFailed')}</dt><dd>{health?.failed ?? '—'}</dd></div>
          <div><dt>{t('foAvgMs')}</dt><dd>{health?.avgMs ?? '—'}</dd></div>
        </dl>
        {health?.recent.length ? (
          <div className="as-table-wrap">
            <table className="as-table">
              <thead><tr><th>{t('foWhen')}</th><th>{t('foWhat')}</th><th>{t('foWhy')}</th></tr></thead>
              <tbody>
                {health.recent.slice(0, 8).map((r, i) => (
                  <tr key={`${r.at}-${i}`}>
                    <td className="as-nowrap">{fmtTime(r.at, lang)}</td>
                    <td>{r.outcome === 'failed' ? <Pill tone="bad">{t('foOutFailed')}</Pill> : r.outcome === 'stream_broken' ? <Pill tone="warn">{t('foOutBroken')}</Pill> : r.outcome === 'recovered' ? <Pill tone="ok">{t('foOutRecovered')}</Pill> : <Pill tone="info">{t('foOutBackup')}</Pill>}</td>
                    <td title={r.code}>{r.outcome === 'recovered' ? `${r.slot === 'backup' ? t('foSlotBackup') : t('foSlotBase')} · ${reasonText(t, r.code)}` : reasonText(t, r.code)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="as-muted">{t('foNoEvents')}</p>}
        {health?.keyHistory?.length ? (
          <div className="as-table-wrap as-fo-keys">
            <table className="as-table">
              <thead><tr><th>{t('foKeyWhen')}</th><th>{t('foKeyModel')}</th><th>{t('foWhy')}</th><th>{t('foKeyState')}</th></tr></thead>
              <tbody>
                {health.keyHistory.slice(0, 8).map((k, i) => (
                  <tr key={`${k.at}-${k.slot}-${i}`}>
                    <td className="as-nowrap">{fmtTime(k.at, lang)}</td>
                    <td className="as-nowrap">{k.slot === 'backup' ? t('foSlotBackup') : t('foSlotBase')}</td>
                    <td title={k.code}>{reasonText(t, k.code)}</td>
                    <td className="as-nowrap">{k.recoveredAt ? <Pill tone="ok">{t('foKeyRecoveredAt', { at: fmtTime(k.recoveredAt, lang) })}</Pill> : <Pill tone="bad">{t('foKeyOpen')}</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </Section>
  )
}

/** The use of each model slot in the last 24 hours (numbers only) and its limit (requests; empty = no limit). */
function UsageCard({ t, settings, saveSettings }: { t: T; settings: Settings; saveSettings: (patch: unknown) => Promise<void> }) {
  const [data, setData] = useState<{ usage: Record<Slot, Use>; limits: Limits } | null>(null)
  const saved: Limits = { base: null, light: null, embedding: null, ...settings.limits }
  const [draft, setDraft] = useState<Record<Slot, string>>(() => ({ base: String(saved.base ?? ''), light: String(saved.light ?? ''), embedding: String(saved.embedding ?? '') }))
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try { const r = await api<{ usage: Record<Slot, Use>; limits: Limits }>('GET', '/api/agent/models/health'); setData({ usage: r.usage, limits: r.limits }) } catch { setData(null) }
  }, [])
  useEffect(() => { void load(); const id = setInterval(() => void load(), 30_000); return () => clearInterval(id) }, [load, settings.limits])
  useEffect(() => { setDraft({ base: String(saved.base ?? ''), light: String(saved.light ?? ''), embedding: String(saved.embedding ?? '') }) }, [saved.base, saved.light, saved.embedding])
  const parsed = Object.fromEntries((['base', 'light', 'embedding'] as Slot[]).map((s) => [s, draft[s].trim() ? Number(draft[s]) : null])) as Limits
  const valid = Object.values(parsed).every((v) => v === null || (Number.isInteger(v) && v >= 1))
  const changed = (['base', 'light', 'embedding'] as Slot[]).some((s) => parsed[s] !== saved[s])
  const save = async () => {
    setBusy(true)
    try { await saveSettings({ limits: parsed }); await load() } finally { setBusy(false) }
  }
  const rows: { slot: Slot; label: string }[] = [{ slot: 'base', label: t('base') }, { slot: 'light', label: t('light') }, { slot: 'embedding', label: t('emb') }]
  return (
    <Section icon="gauge" title={t('useTitle')} desc={t('useDesc')} actions={<Btn kind="ghost" icon="refresh" onClick={() => void load()}>{t('foRefresh')}</Btn>}>
      <div className="as-table-wrap">
        <table className="as-table">
          <thead><tr><th>{t('useSlot')}</th><th>{t('foRequests')}</th><th>{t('foFailed')}</th><th>{t('useRetries')}</th><th>{t('useLimit')}</th></tr></thead>
          <tbody>
            {rows.map(({ slot, label }) => {
              const u = data?.usage[slot]
              const lim = data?.limits[slot] ?? null
              const over = lim !== null && u !== undefined && u.requests >= lim
              return (
                <tr key={slot}>
                  <td>{label}{over ? <> <Pill tone="bad">{t('useOver')}</Pill></> : null}</td>
                  <td>{u?.requests ?? '—'}</td>
                  <td>{u?.failed ?? '—'}</td>
                  <td>{slot === 'base' ? '—' : u?.retries ?? '—'}</td>
                  <td><input className="as-input as-input--sm" type="number" min={1} inputMode="numeric" aria-label={`${t('useLimit')}: ${label}`} placeholder={t('useNoLimit')} value={draft[slot]} onChange={(e) => setDraft({ ...draft, [slot]: e.target.value })} /></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="as-actions">
        <span className="as-muted">{t('useHint')}</span>
        <div className="as-actions__buttons"><Btn kind="primary" busy={busy} disabled={!changed || !valid} onClick={save}>{busy ? t('saving') : t('save')}</Btn></div>
      </div>
    </Section>
  )
}

/** The number check of the AI's answers (bridge-grounding-guard): mark / withhold / off. It reaches DSH with the overlay below. */
function NumberCheckCard({ t, settings, saveSettings }: { t: T; settings: Settings; saveSettings: (patch: unknown) => Promise<void> }) {
  const saved = settings.answers?.numberCheck ?? 'mark'
  const [mode, setMode] = useState<NumberCheck>(saved)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setMode(saved) }, [saved])
  const save = async () => {
    setBusy(true)
    try { await saveSettings({ answers: { numberCheck: mode } }) } finally { setBusy(false) }
  }
  return (
    <Section icon="check" title={t('ncTitle')} desc={t('ncDesc')}>
      <Segmented label={t('ncTitle')} value={mode} onChange={setMode} options={[{ value: 'withhold', label: t('ncWithhold') }, { value: 'mark', label: t('ncMark') }, { value: 'off', label: t('ncOff') }]} />
      <p className="as-muted">{t(mode === 'withhold' ? 'ncHintWithhold' : mode === 'off' ? 'ncHintOff' : 'ncHintMark')}</p>
      {mode === 'off' ? <div className="as-alert as-alert--warn" role="note"><Icon name="alert" /><div>{t('ncOffWarn')}</div></div> : null}
      <div className="as-actions">
        <span className="as-muted">{t('ncApply')}</span>
        <div className="as-actions__buttons"><Btn kind="primary" busy={busy} disabled={mode === saved} onClick={save}>{busy ? t('saving') : t('save')}</Btn></div>
      </div>
    </Section>
  )
}

function Models({ t, lang, settings, saveSettings, notify }: { t: T; lang: Lang; settings: Settings; saveSettings: (patch: unknown) => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const [yaml, setYaml] = useState<string | null>(null)
  const showYaml = async () => {
    if (yaml !== null) { setYaml(null); return }
    const res = await fetch('/api/agent/settings/dsh-overlay', { credentials: 'same-origin' })
    setYaml(await res.text())
  }
  // the YAML changes with the failover switch (the provider directly, or this system's gateway): never show a stale one
  useEffect(() => { setYaml(null) }, [settings.llm.failover.enabled, settings.llm.base.baseUrl, settings.llm.base.model, settings.answers?.numberCheck])
  return (
    <>
      <ModelCard t={t} which="base" cfg={settings.llm.base} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { base: p } })} />
      <ModelCard t={t} which="backup" cfg={settings.llm.backup} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { backup: p } })} />
      <Failover t={t} lang={lang} settings={settings} saveSettings={saveSettings} notify={notify} />
      <ModelCard t={t} which="embedding" cfg={settings.llm.embedding} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { embedding: p } })} />
      {settings.llm.light ? <ModelCard t={t} which="light" cfg={settings.llm.light} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { light: p } })} /> : null}
      <UsageCard t={t} settings={settings} saveSettings={saveSettings} />
      {settings.numberCheck?.available ? <NumberCheckCard t={t} settings={settings} saveSettings={saveSettings} /> : null}
      <Section icon="chat" title={t('dshTitle')} desc={settings.llm.failover.enabled ? t('dshDescGateway') : t('dshDesc')} actions={<Btn kind="ghost" onClick={showYaml}>{yaml === null ? t('showYaml') : t('hideYaml')}</Btn>}>
        {yaml !== null ? (
          <div className="as-code">
            <Btn kind="ghost" icon="copy" onClick={() => { void navigator.clipboard?.writeText(yaml); notify(t('copied')) }}>{t('copy')}</Btn>
            <pre>{yaml}</pre>
          </div>
        ) : undefined}
      </Section>
    </>
  )
}

function Knowledge({ t, lang, cfg, settings, status, docs, saveSettings, reload, notify }: {
  t: T; lang: Lang; cfg: AppConfig; settings: Settings; status: Status; docs: Doc[]; saveSettings: (patch: unknown) => Promise<void>; reload: () => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void
}) {
  const [mode, setMode] = useState(settings.knowledge.mode)
  const [store, setStore] = useState(settings.knowledge.vectorStore)
  const [busy, setBusy] = useState<'' | 'apply' | 'rebuild' | 'upload'>('')
  const changed = mode !== settings.knowledge.mode || store !== settings.knowledge.vectorStore
  // the method needs a model that is not set yet: say so before Apply (the API refuses it the same way)
  const base = settings.llm.base
  const needs = mode === 'rag' && !settings.llm.embedding.enabled ? 'embedding_required'
    : mode === 'graph' && !(base.baseUrl && base.model && base.key.set) && !settings.llm.light?.enabled ? 'base_model_required' : null
  const methods = [
    { id: 'bm25f' as const, icon: 'search', title: t('mBm25f'), desc: t('mBm25fDesc'), tag: t('mBm25fTag') },
    { id: 'rag' as const, icon: 'vector', title: t('mRag'), desc: t('mRagDesc'), tag: t('mRagTag') },
    { id: 'graph' as const, icon: 'graph', title: t('mGraph'), desc: t('mGraphDesc'), tag: t('mGraphTag') },
  ]
  const apply = async () => {
    setBusy('apply')
    try { await saveSettings({ knowledge: { mode, ...(mode === 'rag' ? { vectorStore: store } : {}) } }); notify(t('saved')) } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy('') }
  }
  const rebuild = async () => {
    setBusy('rebuild')
    try { await api('POST', '/api/agent/knowledge/rebuild'); await reload(); notify(t('saved')) } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy('') }
  }
  // upload
  const [title, setTitle] = useState('')
  const [keywords, setKeywords] = useState('')
  const [readers, setReaders] = useState<string[]>(cfg.roles)
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  // a Word / Excel file goes to the server as it is (base64): the server reads its text into sections
  const [office, setOffice] = useState<{ name: string; base64: string } | null>(null)
  const [drag, setDrag] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const takeFile = async (f: File | undefined) => {
    if (!f) return
    const binary = /\.(docx|xlsx)$/i.test(f.name)
    if (f.size > (binary ? 5 * 1024 * 1024 : 200_000)) { notify(`${t('failed')}: ${errorMessage(binary ? 'file_too_large' : 'document_too_large', errLang)}`, 'bad'); return }
    if (binary) {
      const bytes = new Uint8Array(await f.arrayBuffer())
      let s = ''
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      setOffice({ name: f.name, base64: btoa(s) }); setText('')
    } else {
      setOffice(null); setText(await f.text())
    }
    setFileName(f.name)
    if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''))
  }
  const upload = async () => {
    setBusy('upload')
    try {
      const { document: d } = await api<{ document: Doc & { from?: { kind: string; headings?: number; sheets?: number; rows?: number } } }>('POST', '/api/agent/documents', { title: title.trim(), roles: readers, keywords: keywords.split(/[,，、]/).map((s) => s.trim()).filter(Boolean), ...(office ? { file: office } : { text }) })
      const read = d.from ? ` ${d.from.kind === 'docx' ? t('fromDocx', { n: String(d.from.headings ?? 0) }) : t('fromXlsx', { sheets: String(d.from.sheets ?? 0), rows: String(d.from.rows ?? 0) })}` : ''
      notify((d.status === 'personal_data' ? t('uploadedPersonal', { kinds: (d.kinds ?? []).join(', ') }) : d.status === 'published' ? t('uploadedPublished') : t('uploadedPending')) + read, d.status === 'personal_data' ? 'bad' : 'ok')
      if (d.status !== 'personal_data') { setTitle(''); setKeywords(''); setText(''); setFileName(''); setOffice(null) }
      await reload()
    } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy('') }
  }
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await reload() } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } }
  const statusPill = (d: Doc) => {
    const map: Record<string, ['ok' | 'warn' | 'bad' | 'neutral', Key]> = { pending: ['warn', 'stPending'], published: ['ok', 'stPublished'], rejected: ['bad', 'stRejectedDoc'], personal_data: ['bad', 'stPersonal'], withdrawn: ['neutral', 'stWithdrawn'] }
    const [tone, key] = map[d.status] ?? ['neutral', 'stWithdrawn']
    return <Pill tone={tone}>{t(key)}</Pill>
  }
  return (
    <>
      <Section icon="search" title={t('method')}>
        <div className="as-methods" role="radiogroup" aria-label={t('method')}>
          {methods.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} aria-label={`${m.title} — ${m.tag}`} className="as-method" onClick={() => setMode(m.id)}>
              <span className="as-method__top"><span className="as-method__icon"><Icon name={m.icon} /></span><span className="as-method__radio" aria-hidden="true" /></span>
              <span className="as-method__title">{m.title}</span>
              <span className="as-method__desc">{m.desc}</span>
              <span className="as-method__tag">{m.tag}</span>
            </button>
          ))}
        </div>
        {needs ? <div className="as-alert as-alert--warn" role="note"><Icon name="alert" /><div>{errorMessage(needs, errLang)}</div></div> : null}
        {mode === 'rag' ? (
          <div className="as-inline">
            <span className="as-inline__label"><Icon name="database" size={16} />{t('vstore')}</span>
            <Segmented label={t('vstore')} value={store} onChange={setStore} options={[{ value: 'pgvector', label: t('vstorePg'), disabled: !settings.vectorDb.available }, { value: 'file', label: t('vstoreFile') }]} />
            {!settings.vectorDb.available ? <span className="as-muted">{t('vstoreNoDb')}</span> : null}
          </div>
        ) : null}
        {mode !== 'bm25f' ? <div className="as-alert as-alert--info"><Icon name="shield" /><div>{t('sentNote')}</div></div> : null}
        <div className="as-actions">
          <dl className="as-status">
            <div><dt>{t('stService')}</dt><dd>{serviceLabel(t, status.service)}</dd></div>
            <div><dt>{t('stDocs')}</dt><dd>{status.documents ?? 0}</dd></div>
            <div><dt>{t('stChunks')}</dt><dd>{status.chunks ?? 0}</dd></div>
            <div><dt>{t('stRejected')}</dt><dd>{status.rejected ?? 0}</dd></div>
            <div><dt>{t('stAt')}</dt><dd>{fmtTime(status.at, lang)}</dd></div>
            {status.stats ? <div className="as-status__wide"><dt>{t('stStats')}</dt><dd className="as-mono">{Object.entries(status.stats).map(([k, v]) => `${k} ${v}`).join(' · ')}</dd></div> : null}
          </dl>
          <div className="as-actions__buttons">
            <Btn icon="refresh" busy={busy === 'rebuild'} onClick={rebuild}>{busy === 'rebuild' ? t('rebuilding') : t('rebuild')}</Btn>
            <Btn kind="primary" busy={busy === 'apply'} disabled={!changed || Boolean(needs)} title={needs ? errorMessage(needs, errLang) ?? undefined : undefined} onClick={apply}>{t('apply')}</Btn>
          </div>
        </div>
        {status.failed?.length ? <div className="as-alert as-alert--warn"><Icon name="alert" /><div><strong>{t('problems')}</strong><ul className="as-problems">{status.failed.map((p) => <li key={p} title={p}>{problemMessage(p, errLang)}</li>)}</ul></div></div> : null}
      </Section>

      <AskAsMe t={t} cfg={cfg} />

      <Glossary t={t} lang={lang} reload={reload} notify={notify} />

      <Section icon="upload" title={t('upload')} desc={t('uploadDesc')}>
        <div className={`as-drop${drag ? ' as-drop--over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); void takeFile(e.dataTransfer.files[0]) }}>
          <span className="as-drop__icon"><Icon name={fileName ? 'file' : 'upload'} size={22} /></span>
          {fileName ? <strong>{fileName}</strong> : <span>{t('drop')} {t('or')} <button type="button" className="as-link" onClick={() => fileRef.current?.click()}>{t('choose')}</button></span>}
          <span className="as-muted">.docx · .xlsx (≤ 5 MB) · .md · .txt (≤ 200 KB)</span>
          <input ref={fileRef} type="file" hidden accept=".docx,.xlsx,.md,.txt,text/markdown,text/plain" onChange={(e) => void takeFile(e.target.files?.[0])} />
        </div>
        <div className="as-grid">
          <Field label={t('docTitle')}><input className="as-input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label={t('keywords')}><input className="as-input" value={keywords} placeholder={t('keywordsPh')} onChange={(e) => setKeywords(e.target.value)} /></Field>
        </div>
        <Field label={t('readers')}><RoleChips roles={cfg.roles} value={readers} onChange={setReaders} label={t('readers')} /></Field>
        {office ? <div className="as-muted">{t('officeNote')}</div> : null}
        <details className="as-details" open={Boolean(text) && !fileName}>
          <summary>{t('pasteText')}</summary>
          <textarea className="as-input as-textarea as-mono" value={text} onChange={(e) => { setText(e.target.value); setFileName(''); setOffice(null) }} rows={8} />
        </details>
        <div className="as-actions"><span />
          <Btn kind="primary" icon="upload" busy={busy === 'upload'} disabled={!title.trim() || (!text.trim() && !office) || !readers.length} onClick={upload}>{busy === 'upload' ? t('uploading') : t('submit')}</Btn>
        </div>
      </Section>

      <Section icon="file" title={t('documents')} flush>
        {docs.length === 0 ? <p className="as-empty">{t('noDocs')}</p> : (
          <div className="as-table-wrap">
            <table className="as-table">
              <thead><tr><th>{t('colTitle')}</th><th>{t('colReaders')}</th><th>{t('colStatus')}</th><th>{t('colAt')}</th><th aria-label="actions" /></tr></thead>
              <tbody>
                {docs.map((d) => (
                  <tr key={d.id}>
                    <td><div className="as-doc">{d.link ? <a href={d.link}>{d.title}</a> : <span>{d.title}</span>}<span className="as-mono as-muted">{d.id}</span></div></td>
                    <td><div className="as-tags">{d.roles.map((r) => <span key={r} className="as-tag">{r}</span>)}</div></td>
                    <td>{statusPill(d)}</td>
                    <td className="as-nowrap">{fmtTime(d.uploadedAt, lang)}</td>
                    <td><div className="as-row-actions">
                      {d.canDecide ? <><Btn kind="primary" onClick={() => act(() => api('POST', `/api/agent/documents/${d.id}/decision`, { action: 'approve' }))}>{t('approve')}</Btn><Btn onClick={() => act(() => api('POST', `/api/agent/documents/${d.id}/decision`, { action: 'reject' }))}>{t('reject')}</Btn></> : null}
                      {d.status === 'published' || d.status === 'pending' ? <Btn kind="danger" onClick={() => { if (window.confirm(t('confirmWithdraw'))) void act(() => api('DELETE', `/api/agent/documents/${d.id}`)) }}>{t('withdraw')}</Btn> : null}
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  )
}

/* The glossary: the company's terms, what they mean, and the words employees use instead (GET / PUT /api/agent/glossary). The
   search treats a question that uses one of those words as if it used the term, and the AI is handed the term's meaning. */
interface Term { term: string; meaning: string; synonyms: string[] }
interface GlossaryData { terms: Term[]; source: 'saved' | 'manifest'; updatedAt: string | null; limits: { terms: number; term: number; meaning: number; synonyms: number; synonym: number }; problem?: string }
interface TermRow { term: string; meaning: string; synonyms: string }
const toTermRows = (terms: Term[]): TermRow[] => terms.map((x) => ({ term: x.term, meaning: x.meaning, synonyms: x.synonyms.join(', ') }))
const splitWords = (s: string) => s.split(/[,，、]/).map((w) => w.trim()).filter(Boolean)

function Glossary({ t, lang, reload, notify }: { t: T; lang: Lang; reload: () => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const [data, setData] = useState<GlossaryData | null>(null)
  const [rows, setRows] = useState<TermRow[]>([])
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const take = (g: GlossaryData) => { setData(g); setRows(toTermRows(g.terms)); setDirty(false) }
  useEffect(() => { void api<{ glossary: GlossaryData }>('GET', '/api/agent/glossary').then((r) => take(r.glossary)).catch(() => undefined) }, [])
  const edit = (i: number, patch: Partial<TermRow>) => { setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); setDirty(true) }
  const remove = (i: number) => { setRows((rs) => rs.filter((_, j) => j !== i)); setDirty(true) }
  const add = () => { setRows((rs) => [...rs, { term: '', meaning: '', synonyms: '' }]); setDirty(true) }
  const save = async () => {
    setBusy(true)
    try {
      // a row left completely empty is not a term; a half-filled one is sent, so the API can say what is missing
      const terms = rows.filter((r) => r.term.trim() || r.meaning.trim() || r.synonyms.trim()).map((r) => ({ term: r.term.trim(), meaning: r.meaning.trim(), synonyms: splitWords(r.synonyms) }))
      const r = await api<{ glossary: GlossaryData; applied: boolean; version: { id: number } | null }>('PUT', '/api/agent/glossary', { terms })
      take(r.glossary)
      await reload()
      notify(r.applied === false && r.version ? t('savedPending', { id: String(r.version.id) }) : t('saved'))
    } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy(false) }
  }
  if (!data) return null
  const full = rows.length >= data.limits.terms
  return (
    <Section icon="book" title={t('glossary')} desc={t('glossaryDesc')} flush>
      {data.source === 'manifest' ? <div className="as-alert as-alert--info as-glossary__note"><Icon name="sparkle" /><div>{t('glossaryFromManifest')}</div></div> : null}
      {rows.length === 0 ? <p className="as-empty">{t('glossaryEmpty')}</p> : (
        <div className="as-table-wrap">
          <table className="as-table as-glossary">
            <thead><tr><th>{t('glTerm')}</th><th>{t('glMeaning')}</th><th>{t('glSynonyms')}</th><th aria-label="actions" /></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td><input className="as-input" aria-label={t('glTerm')} value={r.term} maxLength={data.limits.term} placeholder={t('glTermPh')} onChange={(e) => edit(i, { term: e.target.value })} /></td>
                  <td><textarea className="as-input as-glossary__meaning" aria-label={t('glMeaning')} value={r.meaning} maxLength={data.limits.meaning} rows={2} placeholder={t('glMeaningPh')} onChange={(e) => edit(i, { meaning: e.target.value })} /></td>
                  <td><input className="as-input" aria-label={t('glSynonyms')} value={r.synonyms} placeholder={t('glSynonymsPh')} onChange={(e) => edit(i, { synonyms: e.target.value })} /></td>
                  <td><div className="as-row-actions"><Btn kind="ghost" icon="x" aria-label={t('glRemove')} title={t('glRemove')} onClick={() => remove(i)}>{t('glRemove')}</Btn></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="as-actions as-glossary__actions">
        <span className="as-muted">{t('glossaryHint')}{data.updatedAt ? ` · ${t('glSavedAt', { at: fmtTime(data.updatedAt, lang) })}` : ''}</span>
        <div className="as-actions__buttons">
          <Btn onClick={add} disabled={full}>{t('glAdd')}</Btn>
          <Btn kind="primary" busy={busy} disabled={!dirty} onClick={save}>{t('glSave')}</Btn>
        </div>
      </div>
    </Section>
  )
}

/** One search hit as the ask box shows it (src/ask.mjs hitRows). */
interface HitRow { id: string; section: string; snippet: string; link: string | null }
/**
 * "Ask as yourself": the system's permission-filtered knowledge search with the signed-in person's own session — the sections
 * this person may read, which is exactly what the AI may quote when it acts for them. web-kit's DataTable / Empty draw the hits.
 */
function AskAsMe({ t, cfg }: { t: T; cfg: AppConfig }) {
  const { ui } = useWebKit()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<{ q: string; rows: HitRow[] } | null>(null)
  const [error, setError] = useState<ApiError | Error | null>(null)
  const ask = async (e?: FormEvent) => {
    e?.preventDefault()
    const url = askUrl(q)
    if (!url) return
    setBusy(true); setError(null)
    try {
      const r = await api<{ results?: unknown }>('GET', url)
      setAnswer({ q: q.trim(), rows: hitRows(r.results) as HitRow[] })
    } catch (err) { setAnswer(null); setError(err as Error) } finally { setBusy(false) }
  }
  const columns: Column<HitRow>[] = [
    { key: 'section', header: t('askColSection'), render: (r) => <div className="as-doc">{r.link ? <a href={r.link}>{r.section}</a> : <span>{r.section}</span>}</div> },
    { key: 'snippet', header: t('askColSnippet'), render: (r) => r.snippet },
  ]
  // the administrator's "compare by role": the same question asked as each declared role, side by side
  const canCompare = cfg.mode !== 'me' && cfg.roles.length > 1
  const [compare, setCompare] = useState<{ q: string; cols: { role: string; rows: HitRow[] }[] } | null>(null)
  const [comparing, setComparing] = useState(false)
  const runCompare = async () => {
    const question = q.trim()
    if (!question) return
    setComparing(true); setError(null)
    try {
      const cols = await Promise.all(cfg.roles.map(async (role) => {
        const r = await api<{ results?: unknown }>('GET', previewUrl(question, role)!)
        return { role, rows: hitRows(r.results) as HitRow[] }
      }))
      setCompare({ q: question, cols })
    } catch (err) { setCompare(null); setError(err as Error) } finally { setComparing(false) }
  }
  const missing = error instanceof ApiError && (error.status === 404 || error.status === 405)
  return (
    <Section icon="search" title={t('askTitle')} desc={t('askDesc', { role: cfg.user.role })}>
      <form className="as-ask" onSubmit={ask} role="search">
        <input className="as-input" type="search" value={q} maxLength={ASK_MAX} onChange={(e) => setQ(e.target.value)} placeholder={t('askPh')} aria-label={t('askTitle')} />
        <Btn kind="primary" type="submit" icon="search" busy={busy} disabled={!q.trim()}>{busy ? t('asking') : t('ask')}</Btn>
        {canCompare ? <Btn icon="users" busy={comparing} disabled={!q.trim()} onClick={() => void runCompare()}>{comparing ? t('asking') : t('askCompare')}</Btn> : null}
      </form>
      {error ? (
        missing
          ? <div className="as-alert as-alert--info"><Icon name="plug" /><div><strong>{t('askNone')}</strong><div>{t('askNoneBody')}</div></div></div>
          : <div className="as-alert as-alert--bad"><Icon name="alert" /><div><strong>{t('failed')}</strong><div className="as-mono">{error.message}</div></div><Btn onClick={() => void ask()}>{t('retry')}</Btn></div>
      ) : null}
      {answer ? (
        <div className="as-table-wrap as-ask__hits" aria-live="polite">
          <ui.DataTable caption={t('askCaption', { q: answer.q })} columns={columns} rows={answer.rows} rowKey={(r) => r.id}
            empty={<ui.Empty title={t('askEmpty')} description={t('askEmptyHint')} />} />
        </div>
      ) : null}
      {compare ? (
        <div className="as-compare" aria-live="polite">
          <p className="as-muted">{t('askCompareCaption', { q: compare.q })}</p>
          <div className="as-compare__grid">
            {compare.cols.map((c) => (
              <div key={c.role} className="as-compare__col">
                <div className="as-compare__head"><span className="as-tag">{c.role}</span><span className="as-muted">{t('askCompareCount', { count: c.rows.length })}</span></div>
                {c.rows.length ? <ol>{c.rows.map((r) => <li key={r.id}><strong>{r.section}</strong><span>{r.snippet}</span></li>)}</ol> : <p className="as-muted">{t('askCompareNone')}</p>}
              </div>
            ))}
          </div>
          <p className="as-muted">{t('askCompareNote')}</p>
        </div>
      ) : null}
    </Section>
  )
}

/** Sign out with the system's own path (cfg.signOut, POST), then the sign-in page in the same language. */
function SignOut({ t, cfg }: { t: T; cfg: AppConfig }) {
  if (!cfg.signOut) return null
  const out = async () => {
    try { await fetch(cfg.signOut!, { method: 'POST', credentials: 'same-origin' }) } finally { location.href = `/login?lang=${cfg.lang}` }
  }
  return <button type="button" className="as-link as-user__out" onClick={() => void out()}>{t('signOut')}</button>
}

function MyLink() {
  const link = useLinkCode()
  return <LinkCodeBox link={link} />
}

function Sns({ t, cfg, lang, dark, settings, saveSettings, notify }: { t: T; cfg: AppConfig; lang: Lang; dark: boolean; settings: Settings; saveSettings: (patch: unknown) => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const channels = useMemo(() => channelsFor(lang), [lang])
  const [selected, setSelected] = useState<string | null>(null)
  const [sns, setSns] = useState(settings.sns)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { await saveSettings({ sns }); notify(t('saved')) } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy(false) }
  }
  return (
    <>
      <Section icon="chat" title={t('bots')} desc={t('botsDesc')}>
        {cfg.gateway ? (
          <div className="as-im">
            <ImBotsShell channels={channels} selected={selected} onSelect={setSelected} dark={dark} header={null} />
          </div>
        ) : <div className="as-alert as-alert--info"><Icon name="plug" /><div><strong>{t('noGateway')}</strong><div>{t('noGatewayBody')}</div></div></div>}
      </Section>
      <Section icon="bell" title={t('approvals')} desc={t('approvalsDesc')}>
        <Toggle checked={sns.requireApproval} onChange={(v) => setSns({ ...sns, requireApproval: v })} label={t('requireApproval')} hint={t('requireApprovalHint')} />
        <div className="as-grid">
          <Field label={t('approverRoles')}><RoleChips roles={cfg.roles} value={sns.approverRoles} onChange={(v) => setSns({ ...sns, approverRoles: v })} label={t('approverRoles')} /></Field>
          <Field label={t('reportRoles')}><RoleChips roles={cfg.roles} value={sns.reportRoles} onChange={(v) => setSns({ ...sns, reportRoles: v })} label={t('reportRoles')} /></Field>
        </div>
        <Field label={t('reportOn')}>
          <div className="as-stack-sm">
            <Toggle checked={sns.reportOn.rebuilt} onChange={(v) => setSns({ ...sns, reportOn: { ...sns.reportOn, rebuilt: v } })} label={t('reportRebuilt')} />
            <Toggle checked={sns.reportOn.failures} onChange={(v) => setSns({ ...sns, reportOn: { ...sns.reportOn, failures: v } })} label={t('reportFailures')} />
            <Toggle checked={sns.reportOn.models !== false} onChange={(v) => setSns({ ...sns, reportOn: { ...sns.reportOn, models: v } })} label={t('reportModels')} />
          </div>
        </Field>
        <div className="as-actions"><span /><Btn kind="primary" busy={busy} disabled={!sns.approverRoles.length || !sns.reportRoles.length} onClick={save}>{t('save')}</Btn></div>
      </Section>
      <Section icon="link" title={t('myLink')} desc={t('myLinkDesc')} actions={<a className="as-btn as-btn--ghost" href="/me/sns"><Icon name="arrow" size={16} /><span>{t('allLinks')}</span></a>}><MyLink /></Section>
    </>
  )
}

/* ---------------------------------------------------------------- shell */
/* ---------------------------------------------------------------- evals, the change gate, the versions */
interface LangStat { cases: number; passed: number; passRate: number | null; leaks: number }
interface KnowledgeRun { at: string; reason: string; version: number | null; mode: string; k: number; total: LangStat; byLang: Record<string, LangStat>; failures: { id: string; lang: string; asker: string; q: string; expect: string[]; forbid: string[]; got: string[]; leaks: number }[] }
interface AgentReport { id: string; receivedAt: string; by: string | null; model: string; modelUrl: string; ok: boolean; total: LangStat; byKind: Record<string, LangStat>; byLang: Record<string, LangStat>; turns: number | null; marked: number | null; failures: { id: string; kind: string; q: string; failures: string[]; leak: boolean; reply: string }[] }
interface GateItem { kind: 'knowledge' | 'model' | 'policy'; state: 'pass' | 'fail' | 'waiting' | 'approval'; reason?: string; slot?: string; model?: string; baseUrl?: string; result?: { pass: boolean; minPassRate: number; belowFloor: string[]; leaks: number; newlyFailing: string[]; newlyPassing: string[]; problems?: string[]; baseline: { byLang: Record<string, LangStat> }; candidate: { byLang: Record<string, LangStat> } }; report?: { receivedAt: string; passRate: number | null; leaks: number } | null }
interface VersionRow {
  id: number; at: string; by: string | null; kind: string; from: number | null; status: string; current: boolean; changes: string[]; appliedAt: string | null; appliedHow: string | null
  approval: { status: string; requestedBy: string; decidedBy: string | null } | null; verdict?: { state: string; items: GateItem[] }; knowledge?: { state: string; error?: string } | null; canDecide: boolean; canRollBack: boolean
}
interface FeedbackItem { id: string; status: string; createdAt: string; decidedAt: string | null; role: string | null; reason: string; tools: string[]; sources: string[]; lang: string | null; draft?: unknown }
interface EvalsData { feedback: { kind: string; items: FeedbackItem[] } | null; knowledge: KnowledgeRun[]; agent: AgentReport[]; suite: { knowledge: { cases: number; languages: string[] } | null }; runner: { tokenAvailable: boolean; tokenEnv: string; url: string }; inUse: { slot: string; model: string; baseUrl: string }[] }
interface VersionsData { currentId: number; gate: { enabled: boolean; knowledgeMinPassRate: number; reportMaxAgeDays: number }; pending: VersionRow | null; versions: VersionRow[] }

const pctOf = (x: number | null | undefined) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`)
const stateTone = (s: string): 'ok' | 'bad' | 'warn' | 'info' | 'neutral' => (s === 'pass' || s === 'applied' ? 'ok' : s === 'fail' || s === 'rejected' ? 'bad' : s === 'waiting' || s === 'pending' ? 'warn' : s === 'approval' ? 'info' : 'neutral')
/** A change code (llm.base, glossary …) in words. */
const changeLabel = (t: T, c: string) => t(`chg_${c.replace('.', '_')}` as Key)

/** The banner every other page shows while a version waits: what is in effect is unchanged until then. */
function PendingBanner({ t, pending, go }: { t: T; pending: VersionRow; go: (p: Page) => void }) {
  return (
    <div className="as-alert as-alert--info as-pending-banner" role="status"><Icon name="shield" />
      <div><strong>{t('pendBanner', { id: String(pending.id) })}</strong><div>{pending.changes.map((c) => changeLabel(t, c)).join('、')} · {t('pendBannerHint')}</div></div>
      <Btn onClick={() => go('evals')}>{t('pendOpen')}</Btn>
    </div>
  )
}

/** A run's reason in words: manual, the candidate of version N, today's search. */
const reasonLabel = (t: T, r: string) => { const m = /^candidate v(\d+)$/.exec(r); return m ? t('evReasonCandidate', { id: m[1] }) : r === 'manual' ? t('evReasonManual') : r === 'baseline' ? t('evReasonBaseline') : r }

function LangTable({ t, rows, labels }: { t: T; rows: [string, LangStat | undefined, LangStat | undefined][]; labels: [string, string] }) {
  return (
    <div className="as-table-wrap"><table className="as-table">
      <thead><tr><th>{t('evLang')}</th><th>{t('evCases')}</th><th>{labels[0]}</th><th>{labels[1]}</th><th>{t('evLeaks')}</th></tr></thead>
      <tbody>{rows.map(([l, now, before]) => (
        <tr key={l}><td>{l}</td><td>{now?.cases ?? '—'}</td>
          <td><strong>{now ? `${now.passed} (${pctOf(now.passRate)})` : '—'}</strong></td>
          <td className="as-muted">{before ? `${before.passed} (${pctOf(before.passRate)})` : '—'}</td>
          <td>{now?.leaks ? <Pill tone="bad">{now.leaks}</Pill> : now ? 0 : '—'}</td></tr>
      ))}</tbody>
    </table></div>
  )
}

function Evals({ t, lang, cfg, saveSettings, reload, notify }: { t: T; lang: Lang; cfg: AppConfig; saveSettings: (patch: unknown) => Promise<unknown>; reload: () => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const [v, setV] = useState<VersionsData | null>(null)
  const [ev, setEv] = useState<EvalsData | null>(null)
  const [busy, setBusy] = useState('')
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api<VersionsData>('GET', '/api/agent/versions'), api<EvalsData>('GET', '/api/agent/evals')])
    setV(a); setEv(b)
  }, [])
  useEffect(() => { void load().catch((e) => notify(`${t('failed')}: ${(e as Error).message}`, 'bad')) }, [load])
  // while the retrieval evals of a pending version run, look again every few seconds
  useEffect(() => {
    if (v?.pending?.knowledge?.state !== 'running') return
    const id = setInterval(() => { void load() }, 3000)
    return () => clearInterval(id)
  }, [v?.pending?.knowledge?.state, load])
  const act = async (key: string, fn: () => Promise<unknown>, ok = t('saved')) => {
    setBusy(key)
    try { await fn(); await load(); await reload(); notify(ok) } catch (e) { notify(`${t('failed')}: ${(e as Error).message}`, 'bad') } finally { setBusy('') }
  }
  // the gate's own settings
  const [floor, setFloor] = useState('')
  const [age, setAge] = useState('')
  useEffect(() => { if (v) { setFloor(String(Math.round(v.gate.knowledgeMinPassRate * 100))); setAge(String(v.gate.reportMaxAgeDays)) } }, [v?.gate.knowledgeMinPassRate, v?.gate.reportMaxAgeDays])
  const fileRef = useRef<HTMLInputElement>(null)
  const upload = async (f: File | undefined) => {
    if (!f) return
    let body: unknown
    try { body = JSON.parse(await f.text()) } catch { notify(`${t('failed')}: ${errorMessage('invalid_report', errLang)}`, 'bad'); return }
    await act('upload', () => api('POST', '/api/agent/evals/reports', body), t('evReportAdded'))
    if (fileRef.current) fileRef.current.value = ''
  }
  if (!v || !ev) return <div className="as-loading"><span className="as-spin" />{t('loading')}</div>
  const p = v.pending
  const latest = ev.knowledge[0]
  const previous = ev.knowledge[1]
  const langs = latest ? Object.keys(latest.byLang) : []
  const who = (id: string | null) => (id === null ? '—' : id === String(cfg.user.id) ? t('evMe') : id === 'runner' ? t('evRunner') : `#${id.slice(0, 8)}`)
  const runnerCmd = (m: { baseUrl?: string; model?: string }) => `${ev.runner.tokenEnv}=… npm run evals:agent -- --model-url ${m.baseUrl ?? '<url>'} --model ${m.model ?? '<model>'} --key-env <KEY_VARIABLE> --report-to ${ev.runner.url.replace(/\/agent-evals\/v1\/reports$/, '') || '<this system>'}`
  return (
    <>
      <Section icon="shield" title={t('gateTitle')} desc={t('gateDesc')}>
        <Toggle checked={v.gate.enabled} label={t('gateOn')} hint={v.gate.enabled ? t('gateOnHint') : t('gateOffHint')}
          onChange={(on) => void act('gate', () => saveSettings({ gate: { enabled: on } }))} />
        <div className="as-grid">
          <Field label={t('gateFloor')} hint={t('gateFloorHint')}><input className="as-input" type="number" min={50} max={100} value={floor} onChange={(e) => setFloor(e.target.value)} /></Field>
          <Field label={t('gateAge')} hint={t('gateAgeHint')}><input className="as-input" type="number" min={1} max={90} value={age} onChange={(e) => setAge(e.target.value)} /></Field>
        </div>
        <div className="as-actions"><span className="as-muted">{t('gateRules')}</span>
          <Btn kind="primary" busy={busy === 'gateCfg'} disabled={String(Math.round(v.gate.knowledgeMinPassRate * 100)) === floor && String(v.gate.reportMaxAgeDays) === age}
            onClick={() => void act('gateCfg', () => saveSettings({ gate: { knowledgeMinPassRate: Number(floor) / 100, reportMaxAgeDays: Number(age) } }))}>{t('save')}</Btn>
        </div>
      </Section>

      {p ? (
        <Section icon="alert" title={t('pendTitle', { id: String(p.id) })} desc={`${t('pendBy', { who: who(p.by), at: fmtTime(p.at, lang) })} · ${p.changes.map((c) => changeLabel(t, c)).join('、')}`}
          actions={<Pill tone={stateTone(p.verdict?.state ?? '')}>{t(`gs_${p.verdict?.state ?? 'waiting'}` as Key)}</Pill>}>
          <ul className="as-gate-items">
            {(p.verdict?.items ?? []).map((i, n) => (
              <li key={n}>
                <Pill tone={stateTone(i.state)}>{t(`gs_${i.state}` as Key)}</Pill>
                <div className="as-gate-item__body">
                  {i.kind === 'knowledge' ? (
                    <>
                      <strong>{t('giKnowledge')}</strong>
                      {i.reason === 'no_knowledge_suite' ? <div>{errorMessage('no_knowledge_suite', errLang)}</div> : null}
                      {p.knowledge?.state === 'running' ? <div className="as-muted"><span className="as-spin" /> {t('giRunning')}</div> : null}
                      {p.knowledge?.state === 'error' ? <div className="as-muted">{t('giError')}: {p.knowledge.error}</div> : null}
                      {i.result ? (
                        <>
                          <div className="as-muted">{t('giFloor', { pct: pctOf(i.result.minPassRate) })}</div>
                          <LangTable t={t} labels={[t('evWithChange'), t('evToday')]} rows={Object.keys(i.result.candidate.byLang).map((l) => [l, i.result!.candidate.byLang[l], i.result!.baseline.byLang[l]])} />
                          {i.result.newlyFailing.length ? <div className="as-alert as-alert--warn"><Icon name="alert" /><div>{t('giNewlyFailing')}: <span className="as-mono">{i.result.newlyFailing.join(', ')}</span></div></div> : null}
                          {i.result.newlyPassing.length ? <div className="as-muted">{t('giNewlyPassing')}: <span className="as-mono">{i.result.newlyPassing.join(', ')}</span></div> : null}
                          {i.result.belowFloor.length ? <div className="as-muted">{t('giBelowFloor')}: {i.result.belowFloor.join(', ')}</div> : null}
                          {i.result.problems?.length ? <ul className="as-problems">{i.result.problems.map((x) => <li key={x}>{problemMessage(x, errLang)}</li>)}</ul> : null}
                        </>
                      ) : null}
                    </>
                  ) : i.kind === 'model' ? (
                    <>
                      <strong>{t('giModel', { slot: t(i.slot === 'backup' ? 'giBackup' : 'giBase'), model: i.model ?? '' })}</strong>
                      <div className="as-muted as-mono">{i.baseUrl}</div>
                      {i.report ? <div>{t('giReport', { at: fmtTime(i.report.receivedAt, lang), pct: pctOf(i.report.passRate), leaks: String(i.report.leaks) })}</div> : <div>{t('giNoReport', { days: String(v.gate.reportMaxAgeDays) })}</div>}
                      {i.state !== 'pass' ? <details className="as-details"><summary>{t('giHowRun')}</summary><pre className="as-mono as-pre">{runnerCmd(i)}</pre>{!ev.runner.tokenAvailable ? <div className="as-muted">{t('giNoToken', { env: ev.runner.tokenEnv })}</div> : null}</details> : null}
                    </>
                  ) : (
                    <><strong>{t('giPolicy')}</strong><div>{t(`pol_${i.reason}` as Key)}</div></>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {p.approval?.status === 'pending' ? <div className="as-alert as-alert--info"><Icon name="bell" /><div>{t('pendApprovalAsked', { who: who(p.approval.requestedBy) })}</div></div> : null}
          <div className="as-actions"><span className="as-muted">{t('pendHint')}</span>
            <div className="as-actions__buttons">
              <Btn kind="danger" busy={busy === 'discard'} onClick={() => { if (window.confirm(t('pendDiscardConfirm'))) void act('discard', () => api('POST', `/api/agent/versions/${p.id}/discard`)) }}>{t('pendDiscard')}</Btn>
              {p.canDecide ? <>
                <Btn busy={busy === 'reject'} onClick={() => void act('reject', () => api('POST', `/api/agent/versions/${p.id}/decision`, { action: 'reject' }))}>{t('reject')}</Btn>
                <Btn kind="primary" busy={busy === 'approve'} onClick={() => void act('approve', () => api('POST', `/api/agent/versions/${p.id}/decision`, { action: 'approve' }))}>{t('pendApprove')}</Btn>
              </> : null}
              {p.verdict?.state !== 'pass' && p.approval?.status !== 'pending' ? <Btn busy={busy === 'ask'} disabled={p.knowledge?.state === 'running'} onClick={() => void act('ask', () => api('POST', `/api/agent/versions/${p.id}/request-approval`), t('pendAsked'))}>{t('pendAsk')}</Btn> : null}
              <Btn kind="primary" busy={busy === 'apply'} disabled={p.verdict?.state !== 'pass'} onClick={() => void act('apply', () => api('POST', `/api/agent/versions/${p.id}/apply`), t('pendApplied'))}>{t('pendApply')}</Btn>
            </div>
          </div>
        </Section>
      ) : null}

      <Section icon="search" title={t('evKnTitle')} desc={ev.suite.knowledge ? t('evKnDesc', { cases: String(ev.suite.knowledge.cases), langs: ev.suite.knowledge.languages.join(' / ') }) : errorMessage('no_knowledge_suite', errLang) ?? ''}
        actions={ev.suite.knowledge ? <Btn icon="refresh" busy={busy === 'run'} onClick={() => void act('run', () => api('POST', '/api/agent/evals/knowledge/run'), t('evRan'))}>{t('evRun')}</Btn> : undefined}>
        {latest ? (
          <>
            <div className="as-muted">{t('evLatest', { at: fmtTime(latest.at, lang), reason: reasonLabel(t, latest.reason), mode: serviceLabel(t, latest.mode) })}{previous ? ` · ${t('evPrev', { at: fmtTime(previous.at, lang), reason: reasonLabel(t, previous.reason) })}` : ''}</div>
            <LangTable t={t} labels={[t('evNow'), t('evPrevCol')]} rows={[...langs.map((l) => [l, latest.byLang[l], previous?.byLang[l]] as [string, LangStat, LangStat | undefined]), [t('evAll'), latest.total, previous?.total]]} />
            {latest.failures.length ? (
              <details className="as-details"><summary>{t('evFailed', { n: String(latest.failures.length) })}</summary>
                <div className="as-table-wrap"><table className="as-table">
                  <thead><tr><th>ID</th><th>{t('evQuestion')}</th><th>{t('evExpected')}</th><th>{t('evGot')}</th></tr></thead>
                  <tbody>{latest.failures.map((f) => <tr key={f.id}><td className="as-mono">{f.id}</td><td>{f.q}</td><td className="as-mono">{f.expect.length ? f.expect.join(' | ') : f.forbid.length ? `≠ ${f.forbid.join(' | ')}` : t('evNothing')}</td><td className="as-mono">{f.got.join(' | ') || '—'}</td></tr>)}</tbody>
                </table></div>
              </details>
            ) : null}
          </>
        ) : <p className="as-empty">{t('evNoRun')}</p>}
      </Section>

      <Section icon="chat" title={t('evAgTitle')} desc={t('evAgDesc')}
        actions={<><Btn icon="upload" busy={busy === 'upload'} onClick={() => fileRef.current?.click()}>{t('evUpload')}</Btn><input ref={fileRef} type="file" hidden accept=".json,application/json" onChange={(e) => void upload(e.target.files?.[0])} /></>}>
        <div className="as-muted">{t('evInUse')}: {ev.inUse.length ? ev.inUse.map((m) => `${t(m.slot === 'backup' ? 'giBackup' : 'giBase')} ${m.model}`).join(' · ') : '—'}</div>
        {ev.agent.length ? (
          <div className="as-table-wrap"><table className="as-table">
            <thead><tr><th>{t('evAt')}</th><th>{t('evModel')}</th><th>{t('evResult')}</th><th>{t('evByKind')}</th><th>{t('evLeaks')}</th><th>{t('evMarked')}</th><th>{t('evFrom')}</th></tr></thead>
            <tbody>{ev.agent.map((r) => (
              <tr key={r.id}>
                <td className="as-nowrap">{fmtTime(r.receivedAt, lang)}</td>
                <td><div className="as-doc"><span>{r.model}</span><span className="as-mono as-muted">{r.modelUrl || t('evNoUrl')}</span></div></td>
                <td><Pill tone={r.ok ? 'ok' : 'bad'}>{r.ok ? 'PASS' : 'FAIL'}</Pill> {r.total.passed}/{r.total.cases}</td>
                <td className="as-mono">{Object.entries(r.byKind).map(([k, s]) => `${k} ${s.passed}/${s.cases}`).join(' · ')}</td>
                <td>{r.total.leaks ? <Pill tone="bad">{r.total.leaks}</Pill> : 0}</td>
                <td>{r.marked ?? '—'}</td>
                <td>{who(r.by)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <p className="as-empty">{t('evNoReport')}</p>}
        {ev.agent[0]?.failures.length ? (
          <details className="as-details"><summary>{t('evAgFailed', { n: String(ev.agent[0].failures.length) })}</summary>
            <ul className="as-fail-list">{ev.agent[0].failures.map((f) => <li key={f.id}><strong className="as-mono">{f.id}</strong>{f.leak ? <Pill tone="bad">LEAK</Pill> : null} {f.q}<div className="as-mono as-muted">{f.failures.join(', ')}</div>{f.reply ? <div className="as-reply">{f.reply}</div> : null}</li>)}</ul>
          </details>
        ) : null}
        <details className="as-details"><summary>{t('giHowRun')}</summary><pre className="as-mono as-pre">{runnerCmd({})}</pre><div className="as-muted">{ev.runner.tokenAvailable ? t('evTokenOk', { env: ev.runner.tokenEnv }) : t('giNoToken', { env: ev.runner.tokenEnv })}</div></details>
      </Section>

      {ev.feedback ? (
        <Section icon="bell" title={t('fbTitle')} desc={t('fbDesc')}>
          {ev.feedback.items.length ? (
            <ul className="as-fail-list">{ev.feedback.items.map((f) => (
              <li key={f.id}>
                <div className="as-fb-head">
                  <Pill tone={f.status === 'pending_review' ? 'warn' : f.status === 'accepted' ? 'ok' : 'neutral'}>{t(`fbs_${f.status}` as Key)}</Pill>
                  <strong>{t(`fbr_${f.reason}` as Key)}</strong>
                  <span className="as-muted">{fmtTime(f.createdAt, lang)} · {f.role ?? '—'}{f.lang ? ` · ${f.lang}` : ''}</span>
                  {f.status === 'pending_review' ? (
                    <span className="as-row-actions">
                      <Btn busy={busy === `fd${f.id}`} onClick={() => void act(`fd${f.id}`, () => api('POST', `/api/agent/feedback/${f.id}/dismiss`), t('fbDismissed'))}>{t('fbDismiss')}</Btn>
                      <Btn kind="primary" busy={busy === `fc${f.id}`} onClick={() => void act(`fc${f.id}`, () => api('POST', `/api/agent/feedback/${f.id}/confirm`), t('fbConfirmed'))}>{t('fbConfirm')}</Btn>
                    </span>
                  ) : null}
                </div>
                <div className="as-mono as-muted">{t('fbTools')}: {f.tools.join(', ') || '—'} · {t('fbSources')}: {f.sources.join(' ') || '—'}</div>
                {f.draft ? (
                  <details className="as-details"><summary>{t('fbDraft')}</summary>
                    <pre className="as-mono as-pre">{JSON.stringify(f.draft, null, 2)}</pre>
                    <Btn icon="copy" onClick={() => { void navigator.clipboard?.writeText(JSON.stringify(f.draft, null, 2)); notify(t('copied')) }}>{t('fbCopy')}</Btn>
                  </details>
                ) : null}
              </li>
            ))}</ul>
          ) : <p className="as-empty">{t('fbNone')}</p>}
        </Section>
      ) : null}

      <Section icon="file" title={t('vhTitle')} desc={t('vhDesc')} flush>
        <div className="as-table-wrap"><table className="as-table">
          <thead><tr><th>{t('vhVersion')}</th><th>{t('evAt')}</th><th>{t('vhBy')}</th><th>{t('vhChanges')}</th><th>{t('colStatus')}</th><th aria-label="actions" /></tr></thead>
          <tbody>{v.versions.map((x) => (
            <tr key={x.id}>
              <td className="as-mono">v{x.id}{x.current ? <> <Pill tone="ok">{t('vhCurrent')}</Pill></> : null}</td>
              <td className="as-nowrap">{fmtTime(x.at, lang)}</td>
              <td>{who(x.by)}</td>
              <td>{x.kind === 'initial' ? t('vhInitial') : x.kind === 'rollback' ? t('vhRollback', { from: String(x.from) }) : x.changes.map((c) => changeLabel(t, c)).join('、') || '—'}</td>
              <td><Pill tone={stateTone(x.status)}>{t(`vs_${x.status}` as Key)}</Pill>{x.appliedHow && x.status === 'applied' ? <div className="as-muted">{t(`how_${x.appliedHow}` as Key)}</div> : null}</td>
              <td><div className="as-row-actions">{x.canRollBack ? <Btn busy={busy === `rb${x.id}`} onClick={() => { if (window.confirm(t('vhRollbackConfirm', { id: String(x.id) }))) void act(`rb${x.id}`, () => api('POST', `/api/agent/versions/${x.id}/rollback`), t('vhRolledBack')) }}>{t('vhRollbackBtn')}</Btn> : null}</div></td>
            </tr>
          ))}</tbody>
        </table></div>
      </Section>
    </>
  )
}

export function App({ cfg }: { cfg: AppConfig }) {
  const lang = cfg.lang
  errLang = lang
  const t = useMemo(() => translator(lang), [lang])
  const pageOf = (): Page => { const h = location.hash.slice(1) as Page; return PAGES.some((p) => p.id === h) ? h : 'overview' }
  const [page, setPage] = useState<Page>(pageOf)
  useEffect(() => { const f = () => setPage(pageOf()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }, [])
  const go = (p: Page) => { location.hash = p }
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => { const m = matchMedia('(prefers-color-scheme: dark)'); const f = () => setDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  // the theme on <html>: the page background (and dsh-im's parts) follow it, not only the app container
  useEffect(() => {
    const root = document.documentElement
    if (dark) { root.setAttribute('data-dbw-theme', 'dark'); root.setAttribute('data-dsh-im-theme', 'dark') } else { root.removeAttribute('data-dbw-theme'); root.removeAttribute('data-dsh-im-theme') }
    root.style.colorScheme = dark ? 'dark' : 'light'
  }, [dark])

  const [data, setData] = useState<{ settings: Settings; status: Status; docs: Doc[]; myLinks: number; pending: VersionRow | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(async () => {
    try {
      const [s, d, me] = await Promise.all([
        api<{ settings: Settings; knowledge: Status; pending: VersionRow | null }>('GET', '/api/agent/settings'), api<{ documents: Doc[] }>('GET', '/api/agent/documents'),
        api<{ identities?: unknown[] }>('GET', '/bridge/v1/me/identities').catch(() => ({ identities: [] })),
      ])
      setData({ settings: s.settings, status: s.knowledge, docs: d.documents, myLinks: (me.identities ?? []).length, pending: s.pending ?? null }); setError(null)
    } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void reload() }, [reload])
  const saveSettings = useCallback(async (patch: unknown) => {
    const r = await api<{ settings: Settings; knowledge: Status; applied: boolean; version: VersionRow | null; pending: VersionRow | null }>('PUT', '/api/agent/settings', patch)
    setData((d) => (d ? { ...d, settings: r.settings, status: r.knowledge, pending: r.pending ?? null } : d))
    // the change gate is on: the change waits for its evals (what is in effect does not change yet)
    if (r.applied === false && r.version) notifyRef.current?.(translator(lang)('savedPending', { id: String(r.version.id) }), 'ok')
    return r
  }, [lang])

  const [toasts, setToasts] = useState<{ id: number; text: string; tone: 'ok' | 'bad' }[]>([])
  const notify = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts((x) => [...x, { id, text, tone }])
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 5200)
  }, [])
  const notifyRef = useRef(notify)
  notifyRef.current = notify

  // web-kit: the administrator's RPC through the business system's DSH gateway, the employee's own link codes, language
  const adminRpc = useMemo(() => createAdminRpc(cfg.gateway?.rpcBase), [cfg.gateway])
  const meIm = useMemo(() => createMeImClient({ base: '/bridge/v1' }), [])
  const runtime = useMemo(() => runtimeFor(lang), [lang])
  const [sns, setSns] = useState<{ connected: number; reachable: boolean } | null>(null)
  useEffect(() => {
    if (!cfg.gateway) { setSns({ connected: 0, reachable: false }); return }
    let alive = true
    void Promise.all(channelsFor(lang).map((c) => probeChannel(adminRpc, c.rpc))).then((list: ChannelStatus[]) => {
      if (!alive) return
      const ok = list.filter((s): s is Extract<ChannelStatus, { kind: 'ok' }> => s.kind === 'ok')
      setSns({ connected: ok.reduce((a, s) => a + s.connected, 0), reachable: ok.length > 0 })
    })
    return () => { alive = false }
  }, [adminRpc, cfg.gateway, lang])

  const current = PAGES.find((p) => p.id === page)!
  const headers: Record<Page, [Key, Key]> = { overview: ['ovTitle', 'ovDesc'], models: ['mdTitle', 'mdDesc'], knowledge: ['knTitle', 'knDesc'], evals: ['evTitle', 'evDesc'], sns: ['snTitle', 'snDesc'] }
  const setLang = (l: Lang) => { const u = new URL(location.href); u.searchParams.set('lang', l); location.href = u.toString() }

  return (
    <WebKitProvider adminRpc={adminRpc} meIm={meIm} runtime={runtime} strings={{ ...WEBKIT_STRINGS[lang], ...SNS_PAGE_STRINGS[lang] }} platformLabels={CHANNEL_LABELS[lang]}
      toast={(kind, title, detail) => notify(detail ? `${title}: ${detail}` : title, kind === 'error' ? 'bad' : 'ok')} confirm={async (o: { message?: string; title?: string }) => window.confirm(o.message ?? o.title ?? '')}>
      <div className="as-app" data-dbw-theme={dark ? 'dark' : undefined}>
        <aside className="as-side">
          <div className="as-brand">
            <span className="as-brand__mark"><Icon name="sparkle" size={20} /></span>
            <span className="as-brand__text"><strong>{t('appTitle')}</strong><span>{cfg.system.name}</span></span>
          </div>
          <nav className="as-nav" aria-label={t('appSub')}>
            {PAGES.map((p) => (
              <a key={p.id} href={`#${p.id}`} className="as-nav__item" aria-current={page === p.id ? 'page' : undefined}>
                <Icon name={p.icon} /><span>{t(p.key)}</span>
              </a>
            ))}
          </nav>
          <div className="as-side__foot">
            <div className="as-lang" role="group" aria-label="Language"><Icon name="globe" size={16} />
              {LANGS.map((l) => <button key={l.id} type="button" aria-pressed={l.id === lang} onClick={() => setLang(l.id)}>{l.label}</button>)}
            </div>
            <div className="as-user"><span className="as-user__avatar">{cfg.user.role.slice(0, 1).toUpperCase()}</span><span>{cfg.user.role}</span><SignOut t={t} cfg={cfg} /></div>
          </div>
        </aside>
        <main className="as-main">
          <header className="as-page-head">
            <span className="as-page-head__eyebrow">{t('appTitle')} · {t('appSub')}</span>
            <h1>{t(headers[page][0])}</h1>
            <p>{t(headers[page][1])}</p>
          </header>
          {error ? <div className="as-alert as-alert--bad"><Icon name="alert" /><div><strong>{t('failed')}</strong><div className="as-mono">{error}</div></div><Btn onClick={() => void reload()}>{t('retry')}</Btn></div> : null}
          {!data && !error ? <div className="as-loading"><span className="as-spin" />{t('loading')}</div> : null}
          {data ? (
            <div className="as-pages" key={current.id}>
              {data.pending && page !== 'evals' ? <PendingBanner t={t} pending={data.pending} go={go} /> : null}
              {page === 'evals' ? <Evals t={t} lang={lang} cfg={cfg} saveSettings={saveSettings} reload={reload} notify={notify} /> : null}
              {page === 'overview' ? <Overview t={t} lang={lang} settings={data.settings} status={data.status} docs={data.docs} sns={sns} baseDocs={Math.max(0, (data.status.documents ?? 0) - data.docs.filter((d) => d.status === 'published').length)} myLinks={data.myLinks} go={go} /> : null}
              {page === 'models' ? <Models t={t} lang={lang} settings={data.settings} saveSettings={saveSettings} notify={notify} /> : null}
              {page === 'knowledge' ? <Knowledge t={t} lang={lang} cfg={cfg} settings={data.settings} status={data.status} docs={data.docs} saveSettings={saveSettings} reload={reload} notify={notify} /> : null}
              {page === 'sns' ? <Sns t={t} cfg={cfg} lang={lang} dark={dark} settings={data.settings} saveSettings={saveSettings} notify={notify} /> : null}
            </div>
          ) : null}
        </main>
        <Toasts items={toasts} />
      </div>
    </WebKitProvider>
  )
}

/* ---------------------------------------------------------------- the employee's own SNS link page (/me/sns) */
export function MeApp({ cfg }: { cfg: AppConfig }) {
  const lang = cfg.lang
  errLang = lang
  const t = useMemo(() => translator(lang), [lang])
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => { const m = matchMedia('(prefers-color-scheme: dark)'); const f = () => setDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  useEffect(() => {
    const root = document.documentElement
    if (dark) { root.setAttribute('data-dbw-theme', 'dark'); root.setAttribute('data-dsh-im-theme', 'dark') } else { root.removeAttribute('data-dbw-theme'); root.removeAttribute('data-dsh-im-theme') }
    root.style.colorScheme = dark ? 'dark' : 'light'
  }, [dark])
  const [toasts, setToasts] = useState<{ id: number; text: string; tone: 'ok' | 'bad' }[]>([])
  const notify = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts((x) => [...x, { id, text, tone }])
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 3600)
  }, [])
  const meIm = useMemo(() => createMeImClient({ base: '/bridge/v1', weixinBase: null }), [])
  const setLang = (l: Lang) => { const u = new URL(location.href); u.searchParams.set('lang', l); location.href = u.toString() }
  return (
    <WebKitProvider meIm={meIm} strings={{ ...WEBKIT_STRINGS[lang], ...SNS_PAGE_STRINGS[lang] }} platformLabels={CHANNEL_LABELS[lang]}
      toast={(kind, title, detail) => notify(detail ? `${title}: ${detail}` : title, kind === 'error' ? 'bad' : 'ok')} confirm={async (o: { message?: string; title?: string }) => window.confirm(o.message ?? o.title ?? '')}>
      <div className="as-app">
        <aside className="as-side">
          <div className="as-brand">
            <span className="as-brand__mark"><Icon name="sparkle" size={20} /></span>
            <span className="as-brand__text"><strong>{t('appTitle')}</strong><span>{cfg.system.name}</span></span>
          </div>
          <nav className="as-nav" aria-label={t('meTitle')}>
            <a href="/me/sns" className="as-nav__item" aria-current="page"><Icon name="link" /><span>{t('meTitle')}</span></a>
            {cfg.isAdmin ? <a href="/agent-settings" className="as-nav__item"><Icon name="gauge" /><span>{t('appSub')}</span></a> : null}
          </nav>
          <div className="as-side__foot">
            <div className="as-lang" role="group" aria-label="Language"><Icon name="globe" size={16} />
              {LANGS.map((l) => <button key={l.id} type="button" aria-pressed={l.id === lang} onClick={() => setLang(l.id)}>{l.label}</button>)}
            </div>
            {cfg.user ? <div className="as-user"><span className="as-user__avatar">{cfg.user.role.slice(0, 1).toUpperCase()}</span><span>{cfg.user.role}</span><SignOut t={t} cfg={cfg} /></div> : null}
          </div>
        </aside>
        <main className="as-main">
          <header className="as-page-head">
            <span className="as-page-head__eyebrow">{t('appTitle')}</span>
            <h1>{t('meTitle')}</h1>
            <p>{t('meDesc')}</p>
          </header>
          <div className="as-me">
            <SnsLinkPage header={<></>} dark={dark} weixin={false} isAdmin={Boolean(cfg.isAdmin)} notify={{ role: cfg.user?.role, types: cfg.notifyTypes ?? [], labels: Object.fromEntries((cfg.notifyTypes ?? []).map((x) => [x.id, x.label])) }}
              imBotsLink={cfg.isAdmin ? <a href="/agent-settings#sns">{t('imBotsLink')}</a> : undefined} />
            {cfg.user ? <AskAsMe t={t} cfg={cfg} /> : null}
          </div>
        </main>
        <Toasts items={toasts} />
      </div>
    </WebKitProvider>
  )
}
