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
type Page = 'overview' | 'models' | 'knowledge' | 'sns'
const PAGES: { id: Page; icon: string; key: Key }[] = [
  { id: 'overview', icon: 'gauge', key: 'navOverview' }, { id: 'models', icon: 'cpu', key: 'navModels' },
  { id: 'knowledge', icon: 'book', key: 'navKnowledge' }, { id: 'sns', icon: 'chat', key: 'navSns' },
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
  llm: { base: ModelCfg; backup: ModelCfg; failover: { enabled: boolean; consent: boolean }; embedding: ModelCfg & { enabled: boolean; dimensions: number | null } }
  knowledge: { mode: 'bm25f' | 'rag' | 'graph'; vectorStore: 'file' | 'pgvector' }
  sns: { requireApproval: boolean; approverRoles: string[]; reportRoles: string[]; reportOn: { rebuilt: boolean; failures: boolean } }
  keyStorage: boolean
  vectorDb: { available: boolean; source: string | null }
  gateway: { available: boolean; tokenEnv: string; path: string }
}
/** GET /api/agent/models/health: the last 24 hours in numbers, the breaker, the alerts, the recent failovers (metadata only). */
interface Health {
  requests: number; ok: number; rejected: number; failed: number; failovers: number; successRate: number | null; avgMs: number | null
  primaryErrors: Record<string, number>; breaker: { state: 'closed' | 'open' | 'probing'; failures: number; until: string | null }
  backup: boolean; alerts: { primaryAuthAt: string | null; backupAuthAt: string | null }; recent: { at: string; slot: string; outcome: string; code: string; ms?: number }[]
}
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

function ModelCard({ t, which, cfg, keyStorage, onSave, notify }: { t: T; which: 'base' | 'backup' | 'embedding'; cfg: Settings['llm']['embedding'] | ModelCfg; keyStorage: boolean; onSave: (patch: Record<string, unknown>) => Promise<void>; notify: (text: string, tone?: 'ok' | 'bad') => void }) {
  const emb = which === 'embedding'
  const [draft, setDraft] = useState(() => ({ kind: cfg.kind, baseUrl: cfg.baseUrl, model: cfg.model, apiKeyEnv: cfg.apiKeyEnv, apiKey: '', enabled: emb ? (cfg as Settings['llm']['embedding']).enabled : true, dimensions: emb ? (cfg as Settings['llm']['embedding']).dimensions : null, source: cfg.key.source === 'stored' ? 'stored' : 'env' }))
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('')
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null)
  const set = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }))
  const save = async () => {
    setBusy('save')
    try {
      const patch: Record<string, unknown> = { kind: draft.kind, baseUrl: draft.baseUrl.trim(), model: draft.model.trim(), apiKeyEnv: draft.source === 'env' ? draft.apiKeyEnv.trim() : '' }
      if (draft.source === 'stored' && draft.apiKey) patch.apiKey = draft.apiKey
      if (emb) { patch.enabled = draft.enabled; patch.dimensions = draft.dimensions }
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
  const disabled = emb && !draft.enabled
  return (
    <Section icon={emb ? 'vector' : which === 'backup' ? 'shield' : 'sparkle'} title={emb ? t('emb') : which === 'backup' ? t('backup') : t('base')} desc={emb ? t('embDesc') : which === 'backup' ? t('backupDesc') : t('baseDesc')}
      actions={<Pill tone={cfg.key.set ? 'ok' : 'neutral'}><Icon name="key" size={13} />{cfg.key.set ? `${t('keySet')} · ${cfg.key.source === 'env' ? t('keyFromEnv') : t('keyFromStore')}${cfg.key.hint ? ` ${cfg.key.hint}` : ''}` : t('keyUnset')}</Pill>}>
      {emb ? <Toggle checked={draft.enabled} onChange={(v) => set('enabled', v)} label={t('useEmb')} /> : null}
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
      {failover.enabled && health?.alerts.primaryAuthAt ? <div className="as-alert as-alert--bad"><Icon name="key" /><div><strong>{t('foAuthAlert')}</strong><div>{t('foAuthAlertHint', { at: fmtTime(health.alerts.primaryAuthAt, lang) })}</div></div></div> : null}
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
        <div className="as-fo-health__head"><strong>{t('foHealth')}</strong><Btn kind="ghost" icon="refresh" onClick={() => void loadHealth()}>{t('foRefresh')}</Btn></div>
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
                    <td>{r.outcome === 'failed' ? <Pill tone="bad">{t('foOutFailed')}</Pill> : r.outcome === 'stream_broken' ? <Pill tone="warn">{t('foOutBroken')}</Pill> : <Pill tone="info">{t('foOutBackup')}</Pill>}</td>
                    <td title={r.code}>{reasonText(t, r.code)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="as-muted">{t('foNoEvents')}</p>}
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
  useEffect(() => { setYaml(null) }, [settings.llm.failover.enabled, settings.llm.base.baseUrl, settings.llm.base.model])
  return (
    <>
      <ModelCard t={t} which="base" cfg={settings.llm.base} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { base: p } })} />
      <ModelCard t={t} which="backup" cfg={settings.llm.backup} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { backup: p } })} />
      <Failover t={t} lang={lang} settings={settings} saveSettings={saveSettings} notify={notify} />
      <ModelCard t={t} which="embedding" cfg={settings.llm.embedding} keyStorage={settings.keyStorage} notify={notify} onSave={(p) => saveSettings({ llm: { embedding: p } })} />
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
    : mode === 'graph' && !(base.baseUrl && base.model && base.key.set) ? 'base_model_required' : null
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
  const [drag, setDrag] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const takeFile = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 200_000) { notify(`${t('failed')}: > 200 KB`, 'bad'); return }
    setText(await f.text()); setFileName(f.name)
    if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''))
  }
  const upload = async () => {
    setBusy('upload')
    try {
      const { document: d } = await api<{ document: Doc }>('POST', '/api/agent/documents', { title: title.trim(), roles: readers, keywords: keywords.split(/[,，、]/).map((s) => s.trim()).filter(Boolean), text })
      notify(d.status === 'personal_data' ? t('uploadedPersonal', { kinds: (d.kinds ?? []).join(', ') }) : d.status === 'published' ? t('uploadedPublished') : t('uploadedPending'), d.status === 'personal_data' ? 'bad' : 'ok')
      if (d.status !== 'personal_data') { setTitle(''); setKeywords(''); setText(''); setFileName('') }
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
          <span className="as-muted">.md · .txt · ≤ 200 KB</span>
          <input ref={fileRef} type="file" hidden accept=".md,.txt,text/markdown,text/plain" onChange={(e) => void takeFile(e.target.files?.[0])} />
        </div>
        <div className="as-grid">
          <Field label={t('docTitle')}><input className="as-input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Field label={t('keywords')}><input className="as-input" value={keywords} placeholder={t('keywordsPh')} onChange={(e) => setKeywords(e.target.value)} /></Field>
        </div>
        <Field label={t('readers')}><RoleChips roles={cfg.roles} value={readers} onChange={setReaders} label={t('readers')} /></Field>
        <details className="as-details" open={Boolean(text) && !fileName}>
          <summary>{t('pasteText')}</summary>
          <textarea className="as-input as-textarea as-mono" value={text} onChange={(e) => { setText(e.target.value); setFileName('') }} rows={8} />
        </details>
        <div className="as-actions"><span />
          <Btn kind="primary" icon="upload" busy={busy === 'upload'} disabled={!title.trim() || !text.trim() || !readers.length} onClick={upload}>{busy === 'upload' ? t('uploading') : t('submit')}</Btn>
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
      const r = await api<{ glossary: GlossaryData }>('PUT', '/api/agent/glossary', { terms })
      take(r.glossary)
      await reload()
      notify(t('saved'))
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
          </div>
        </Field>
        <div className="as-actions"><span /><Btn kind="primary" busy={busy} disabled={!sns.approverRoles.length || !sns.reportRoles.length} onClick={save}>{t('save')}</Btn></div>
      </Section>
      <Section icon="link" title={t('myLink')} desc={t('myLinkDesc')} actions={<a className="as-btn as-btn--ghost" href="/me/sns"><Icon name="arrow" size={16} /><span>{t('allLinks')}</span></a>}><MyLink /></Section>
    </>
  )
}

/* ---------------------------------------------------------------- shell */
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

  const [data, setData] = useState<{ settings: Settings; status: Status; docs: Doc[]; myLinks: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(async () => {
    try {
      const [s, d, me] = await Promise.all([
        api<{ settings: Settings; knowledge: Status }>('GET', '/api/agent/settings'), api<{ documents: Doc[] }>('GET', '/api/agent/documents'),
        api<{ identities?: unknown[] }>('GET', '/bridge/v1/me/identities').catch(() => ({ identities: [] })),
      ])
      setData({ settings: s.settings, status: s.knowledge, docs: d.documents, myLinks: (me.identities ?? []).length }); setError(null)
    } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void reload() }, [reload])
  const saveSettings = useCallback(async (patch: unknown) => {
    const r = await api<{ settings: Settings; knowledge: Status }>('PUT', '/api/agent/settings', patch)
    setData((d) => (d ? { ...d, settings: r.settings, status: r.knowledge } : d))
  }, [])

  const [toasts, setToasts] = useState<{ id: number; text: string; tone: 'ok' | 'bad' }[]>([])
  const notify = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts((x) => [...x, { id, text, tone }])
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 3600)
  }, [])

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
  const headers: Record<Page, [Key, Key]> = { overview: ['ovTitle', 'ovDesc'], models: ['mdTitle', 'mdDesc'], knowledge: ['knTitle', 'knDesc'], sns: ['snTitle', 'snDesc'] }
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
