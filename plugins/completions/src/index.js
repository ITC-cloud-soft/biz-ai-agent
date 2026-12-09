import { cfg, fallbackRegistry, loadSchemastery, makeLogger, onDispose, watchRegistry } from '@dsh-bridge/dsh-core'
import { COMPLETION_DEFAULTS, CompletionError, createCompletionService } from './service.js'

/**
 * bridge-completions — 業務システムが頼む 1 回のモデルの呼び出し（docs/LLM_COMPLETIONS.md）。
 *
 * - 業務システムの GET /bridge/v1/llm-completions（サービストークン）から呼び出し（system・prompt・maxTokens・fallback）を受け取り、
 *   1 回ずつ ctx.llm に渡して、答えを POST /bridge/v1/llm-completions/{id}/result で返す（src/service.js）。会話（session）は作らない。
 * - モデル：DSH の新しい会話の既定のモデル（Harness の session.modelCatalog、主）。主が失敗し、呼び出しに fallback（副モデル）があれば
 *   副でもう 1 回（AI agent の failover と同じ考え）。
 * - 中身（prompt・答え）はログに出さない。業務の判断（答えをどう使うか・人の確認）は業務システムがする。
 */

export const name = 'bridge-completions'
// llm：stream。connection / typertGateway：既定のモデル（session.modelCatalog）を聞く。
export const inject = ['llm', 'connection', 'typertGateway']

const z = await loadSchemastery()
export const Config = z
  ? z.object({
      enabled: z.boolean().default(true).description('業務システムが置いたモデルの呼び出しに答える'),
      intervalSeconds: z.natural().default(COMPLETION_DEFAULTS.intervalSeconds).description('業務システムに呼び出しを聞きに行く間隔（秒）'),
      claimLimit: z.natural().default(COMPLETION_DEFAULTS.claimLimit).description('1 回に受け取る呼び出しの数（1〜4）'),
      concurrency: z.natural().default(COMPLETION_DEFAULTS.concurrency).description('同時にモデルに頼む数（1〜8）'),
      apiUrl: z.string().description('業務 API の URL（bridge-apps のレジストリが無いときだけ使う。Bridge v1 の経路）'),
      serviceToken: z.string().role('secret').description('業務 API のサービストークン（レジストリが無いとき）'),
    })
  : undefined

/** The model of new conversations (Harness session.modelCatalog), or null. */
async function defaultModel(ctx) {
  const gw = ctx?.typertGateway
  if (!gw || typeof gw.invoke !== 'function') return null
  const connection = ctx?.connection
  const peer = typeof connection?.createPeer === 'function' ? connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' }) : undefined
  try {
    const catalog = await gw.invoke({ namespace: 'session', method: 'modelCatalog', args: {}, ...(peer ? { peer } : {}) })
    const d = catalog?.default
    return typeof d?.provider === 'string' && typeof d?.model === 'string' ? { provider: d.provider, model: d.model } : null
  } finally {
    try { peer?.dispose?.() } catch { /* noop */ }
  }
}

/** One model request (text in, text out). Exported for tests (llm is injected). */
// temperature は渡さない：DSH の DeepSeek（Messages）は推論（thinking）が既定で有効で、そのとき temperature は 1 以外を受け付けない。
// 推論の強さは DSH の設定（AI モデル設定）のまま。失敗の理由はログに出す（code・status・文の先頭 200 字。prompt・答えは出さない）。
export function createGenerate(llm, logger = console) {
  return async function generate(call, route) {
    if (typeof llm?.stream !== 'function') throw new CompletionError('model_failed', 'DSH llm is not available')
    let text = ''
    try {
      for await (const chunk of llm.stream({
        provider: route.provider, model: route.model, system: call.system || undefined, maxTokens: call.maxTokens,
        purpose: 'bridge-completions', messages: [{ role: 'user', content: [{ type: 'text', text: call.prompt }] }],
      })) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      }
    } catch (error) {
      const m = String(error?.message ?? '')
      logger.warn?.('bridge-completions: %s/%s failed: %s %s %s', route.provider, route.model, error?.code ?? error?.name ?? 'error', error?.status ?? '', m.replace(/\s+/g, ' ').slice(0, 200))
      throw new CompletionError(/context|too long|maximum.*token/i.test(m) ? 'too_long' : /timeout|timed out/i.test(m) ? 'timeout' : 'model_failed', 'the model call failed')
    }
    return text
  }
}

export function apply(ctx, config = {}) {
  const logger = makeLogger(ctx, name)
  const registry = watchRegistry(ctx, fallbackRegistry({ logger, apiUrl: () => cfg(config, 'apiUrl', ''), serviceToken: () => cfg(config, 'serviceToken', '') }))
  const svc = (key) => { try { return ctx?.[key] ?? null } catch { return null } }
  const service = createCompletionService({
    registry,
    generate: createGenerate({ stream: (o) => svc('llm').stream(o) }, logger),
    defaultModel: () => defaultModel(ctx).catch(() => null),
    enabled: () => cfg(config, 'enabled', true) !== false,
    logger,
    limits: {
      claimLimit: Math.min(4, Math.max(1, Number(cfg(config, 'claimLimit', COMPLETION_DEFAULTS.claimLimit)) || COMPLETION_DEFAULTS.claimLimit)),
      concurrency: Math.min(8, Math.max(1, Number(cfg(config, 'concurrency', COMPLETION_DEFAULTS.concurrency)) || COMPLETION_DEFAULTS.concurrency)),
    },
  })
  const every = Math.max(3, Number(cfg(config, 'intervalSeconds', COMPLETION_DEFAULTS.intervalSeconds)) || COMPLETION_DEFAULTS.intervalSeconds) * 1000
  const first = setTimeout(() => { service.tick() }, Math.min(10_000, every))
  const timer = setInterval(() => { service.tick() }, every)
  first.unref?.()
  timer.unref?.()
  const publicService = Object.freeze({ version: 1, tick: service.tick, stats: service.stats })
  if (typeof ctx.provide === 'function') ctx.provide('bridgeCompletions', publicService)
  else ctx.bridgeCompletions = publicService
  onDispose(ctx, () => { clearTimeout(first); clearInterval(timer) })
  return { service, publicService }
}
