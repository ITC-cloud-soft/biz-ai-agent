import { captureGroupHistory, groupHistoryEntry } from '../shared/group-history.mjs';
import { extractConnectionEvidence, createConnectionDiagnostics, atConnectionStage } from '../shared/connection-error.mjs';
import { splitMessageText } from '../shared/editable-message-stream.mjs';
import { chunkMarkdownParts } from '../shared/markdown-chunks.mjs';
import { createTextDeliveryBlock } from '../shared/semantic/delivery.mjs';
import { t } from '../shared/i18n.mjs';
import { SlackApi } from './slack-api.mjs';
import { createSlackBridgeStatus, SlackHarnessBridge } from './slack-bridge.mjs';
import { randomBytes } from 'node:crypto';
import { imExtensions, normalizeImSource } from '../shared/im-extensions.mjs';
import { encodeMessageRef, slackCardBlocks, slackCardText } from '../shared/im-card.mjs';

// care fork: Block Kit modal used by openReasonDialog().
export const SLACK_REASON_VIEW_CALLBACK_ID = 'dsh_im_reason';
const SLACK_REASON_BLOCK_ID = 'reason';
const SLACK_REASON_ACTION_ID = 'reason';

const RECONNECT_DELAYS_MS = Object.freeze([1_000, 3_000, 5_000, 10_000, 30_000]);
const SLACK_MESSAGE_LIMIT = 38_000;
const SLACK_STREAM_CHUNK_LIMIT = 11_000;
const IMAGE_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

// care fork: Slack's `markdown` block renders bold, lists, code and links but not GitHub tables, so a model's table
// (`| a | b |` + `|---|---|`) becomes one list item per row: "- **a**: x · **b**: y". Everything else is left as it is.
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const tableCells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
export function slackMarkdownText(text) {
  const lines = String(text ?? '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (TABLE_ROW.test(lines[i]) && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const head = tableCells(lines[i]);
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i])) {
        const cells = tableCells(lines[i]);
        out.push(`- ${cells.map((cell, k) => (head[k] ? `**${head[k]}**: ${cell}` : cell)).join(' · ')}`);
        i += 1;
      }
      i -= 1;
    } else {
      out.push(lines[i]);
    }
  }
  return out.join('\n');
}

function addSocketListener(socket, event, listener) {
  if (typeof socket.addEventListener === 'function') socket.addEventListener(event, listener);
  else if (typeof socket.on === 'function') socket.on(event, listener);
  else throw new TypeError('Slack WebSocket does not support events');
}

function eventData(event) {
  const value = event?.data ?? event;
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (value instanceof ArrayBuffer) return Buffer.from(value).toString('utf8');
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8');
  }
  return null;
}

function socketUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'wss:') throw new Error('Slack returned an insecure Socket Mode URL');
  return url.href;
}

function decodeSlackText(value) {
  return typeof value === 'string' ? value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>') : '';
}

function stripBotMention(value, botUserId) {
  return decodeSlackText(value)
    .split(`<@${botUserId}>`).join('')
    .split(`<@${String(botUserId).toLowerCase()}>`).join('')
    .split(`<@${String(botUserId).toUpperCase()}>`).join('')
    .trim();
}

function slackFileUrl(file) {
  return typeof file?.url_private_download === 'string' && file.url_private_download
    ? file.url_private_download : file?.url_private;
}

function slackReplyAttachment(file) {
  if (!file || typeof file !== 'object') return null;
  const mediaType = typeof file.mimetype === 'string' ? file.mimetype.toLowerCase() : '';
  const kind = mediaType.startsWith('image/') ? 'image'
    : mediaType.startsWith('audio/') ? 'audio'
      : mediaType.startsWith('video/') ? 'video' : 'file';
  const name = typeof file.name === 'string' && file.name
    ? file.name : typeof file.title === 'string' && file.title ? file.title : undefined;
  return { kind, ...(name ? { name } : {}) };
}

function slackReplySnapshot(message, messageTs) {
  if (!message || String(message.ts ?? '') !== messageTs) return null;
  const authorId = typeof message.user === 'string' && message.user
    ? message.user : typeof message.bot_id === 'string' && message.bot_id
      ? message.bot_id : undefined;
  const authorName = typeof message.username === 'string' && message.username
    ? message.username : undefined;
  return {
    messageId: messageTs,
    ...(authorId ? { authorId } : {}),
    ...(authorName ? { authorName } : {}),
    content: decodeSlackText(message.text ?? ''),
    attachments: Array.isArray(message.files)
      ? message.files.map(slackReplyAttachment).filter(Boolean)
      : [],
  };
}

function slackThreadReplyReference(event, loadReply) {
  const messageTs = typeof event?.thread_ts === 'string' ? event.thread_ts : '';
  if (!messageTs || messageTs === String(event?.ts ?? '')) return undefined;
  return {
    messageId: messageTs,
    load: async ({ signal } = {}) => {
      try {
        const message = await loadReply({
          channelId: String(event.channel),
          messageTs,
          signal,
        });
        return slackReplySnapshot(message, messageTs);
      } catch (error) {
        if (error?.code === 'slack-missing-scope') {
          return { messageId: messageTs, unavailableReason: 'permission-denied' };
        }
        throw error;
      }
    },
  };
}

function slackImageSource(file, loadFile) {
  const mediaType = typeof file?.mimetype === 'string' ? file.mimetype.toLowerCase() : '';
  const url = slackFileUrl(file);
  if (!IMAGE_MEDIA_TYPES.has(mediaType) || typeof url !== 'string' || !url) return null;
  return {
    name: typeof file.name === 'string' ? file.name : undefined,
    mediaType,
    size: Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : undefined,
    load: (options) => loadFile(url, options),
  };
}

function slackFileSource(file, loadFile, loadFileInfo) {
  const mediaType = typeof file?.mimetype === 'string' && file.mimetype
    ? file.mimetype.toLowerCase() : undefined;
  const url = slackFileUrl(file);
  if (IMAGE_MEDIA_TYPES.has(mediaType)) return null;
  const requiresInfo = file?.file_access === 'check_file_info'
    && typeof file?.id === 'string' && file.id;
  if ((typeof url !== 'string' || !url) && !requiresInfo) return null;
  return {
    name: typeof file?.name === 'string' && file.name
      ? file.name : typeof file?.title === 'string' && file.title
        ? file.title : requiresInfo ? file.id : 'slack-file',
    ...(mediaType ? { mediaType } : {}),
    size: Number.isSafeInteger(file?.size) && file.size >= 0 ? file.size : undefined,
    load: async ({ signal } = {}) => {
      if (!requiresInfo) return loadFile(url, { signal });
      const resolved = await loadFileInfo(file.id, { signal });
      const resolvedUrl = slackFileUrl(resolved);
      if (typeof resolvedUrl !== 'string' || !resolvedUrl) {
        throw new Error('Slack files.info returned no downloadable URL');
      }
      const loaded = await loadFile(resolvedUrl, { signal });
      const name = typeof resolved?.name === 'string' && resolved.name
        ? resolved.name : typeof resolved?.title === 'string' && resolved.title
          ? resolved.title : file.id;
      const resolvedMediaType = typeof resolved?.mimetype === 'string' && resolved.mimetype
        ? resolved.mimetype.toLowerCase() : undefined;
      if (Buffer.isBuffer(loaded) || loaded instanceof Uint8Array) {
        return { data: loaded, name, ...(resolvedMediaType ? { mediaType: resolvedMediaType } : {}) };
      }
      return {
        ...loaded,
        name,
        ...(resolvedMediaType ? { mediaType: resolvedMediaType } : {}),
      };
    },
  };
}

export function normalizeSlackEvent(payload, botUserId, {
  loadFile = async () => { throw new Error('Slack file downloader is unavailable'); },
  loadFileStream = loadFile,
  loadFileInfo = async () => { throw new Error('Slack file metadata loader is unavailable'); },
  loadReply = async () => { throw new Error('Slack reply loader is unavailable'); },
} = {}) {
  const event = payload?.event;
  if (!event || !payload?.event_id || !event.channel || !event.user || !event.ts) return null;
  const direct = event.type === 'message' && event.channel_type === 'im';
  const mentioned = event.type === 'app_mention';
  const group = event.type === 'message' && ['channel', 'group'].includes(event.channel_type);
  if (!direct && !mentioned && !group) return null;
  if ((event.subtype && event.subtype !== 'file_share') || event.bot_id || event.app_id) return null;
  const threadTs = String(event.thread_ts ?? event.ts);
  const replyTo = slackThreadReplyReference(event, loadReply);
  return {
    messageId: String(payload.event_id),
    senderId: String(event.user),
    senderIsBot: String(event.user) === String(botUserId),
    kind: direct ? 'direct' : 'group',
    conversationId: direct ? String(event.channel) : `${event.channel}:${threadTs}`,
    contextSource: () => ({
      chatId: String(event.channel),
      threadId: event.thread_ts ? String(event.thread_ts) : undefined,
    }),
    content: stripBotMention(event.text ?? '', botUserId),
    plainText: !Array.isArray(event.files) || event.files.length === 0,
    images: Array.isArray(event.files)
      ? event.files.map((file) => slackImageSource(file, loadFile)).filter(Boolean)
      : [],
    files: Array.isArray(event.files)
      ? event.files.map((file) => slackFileSource(file, loadFileStream, loadFileInfo)).filter(Boolean)
      : [],
    ...(replyTo ? { replyTo } : {}),
    addressed: direct || mentioned,
    // care fork: trusted source fields for ctx.dshIm (see TextHarnessBridge.imSourceFor).
    imSourceHint: {
      teamId: String(event.user_team ?? payload.team_id ?? '') || undefined,
      conversationId: String(event.channel),
      messageId: String(event.ts),
      ...(event.thread_ts ? { threadId: String(event.thread_ts) } : {}),
    },
    reactionTarget: {
      channelId: String(event.channel),
      messageTs: String(event.ts),
    },
    replyTarget: {
      channelId: String(event.channel),
      // care fork: a direct message at the top level is answered in the conversation itself, not in a thread under it
      // (people missed the "1 reply" link). Channels and threads keep the thread. Without a thread Slack cannot stream
      // (chat.startStream needs thread_ts), so such answers arrive whole (openStream returns null).
      ...(direct && !event.thread_ts ? {} : { threadTs }),
      recipientUserId: String(event.user),
      recipientTeamId: String(event.user_team ?? payload.team_id ?? ''),
    },
    connectionTestTarget: { channelId: String(event.channel) },
  };
}

/**
 * care fork: trusted source of a Slack interactive payload (block_actions).
 * Every field comes from the Socket Mode envelope, never from message text.
 */
export function slackInteractionSource(payload, botId) {
  const action = Array.isArray(payload?.actions) ? payload.actions[0] : null;
  const channelId = payload?.channel?.id ?? payload?.container?.channel_id;
  const messageTs = payload?.message?.ts ?? payload?.container?.message_ts;
  return normalizeImSource({
    platform: 'slack',
    botId,
    teamId: payload?.user?.team_id ?? payload?.team?.id,
    userId: payload?.user?.id,
    userName: payload?.user?.name ?? payload?.user?.username,
    conversationId: channelId,
    conversationKind: typeof channelId === 'string' && channelId.startsWith('D') ? 'direct' : 'group',
    messageId: action?.action_ts ?? messageTs,
    ...(payload?.message?.thread_ts ? { threadId: payload.message.thread_ts } : {}),
  });
}

/** care fork: the text of the reason input in a submitted reason modal. */
export function slackReasonValue(view) {
  const value = view?.state?.values?.[SLACK_REASON_BLOCK_ID]?.[SLACK_REASON_ACTION_ID]?.value;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function isSlackToolProgress(text) {
  if (typeof text !== 'string') return false;
  const marker = '__DSH_IM_TOOL_NAME__';
  const template = t('正在使用{name}…', { name: marker });
  const markerIndex = template.indexOf(marker);
  if (markerIndex < 0) return false;
  const prefix = template.slice(0, markerIndex);
  const suffix = template.slice(markerIndex + marker.length);
  const source = text.trim();
  return source.startsWith(prefix)
    && source.endsWith(suffix)
    && source.length > prefix.length + suffix.length;
}

async function appendInChunks(api, target, ts, text, signal) {
  if (!text) return;
  for (let offset = 0; offset < text.length; offset += SLACK_STREAM_CHUNK_LIMIT) {
    await api.appendStream({
      channelId: target.channelId,
      ts,
      markdownText: text.slice(offset, offset + SLACK_STREAM_CHUNK_LIMIT),
      signal,
    });
  }
}

async function createSlackMessageStream({ api, target, signal, logger }) {
  const started = await api.startStream({
    channelId: target.channelId,
    threadTs: target.threadTs,
    recipientTeamId: target.recipientTeamId || undefined,
    recipientUserId: target.recipientUserId || undefined,
    signal,
  });
  const ts = typeof started?.ts === 'string' ? started.ts : null;
  if (!ts) throw new Error('Slack did not return a streaming message timestamp');

  let appended = '';
  let pending = '';
  let timer = null;
  let inFlight = null;
  let broken = false;
  let closed = false;
  const providerMessageIds = [ts];

  const appendLatest = async (text) => {
    const next = splitMessageText(text, SLACK_MESSAGE_LIMIT)[0] ?? '';
    if (!next || !next.startsWith(appended)) return;
    const delta = next.slice(appended.length);
    if (!delta) return;
    await appendInChunks(api, target, ts, delta, signal);
    appended = next;
  };

  const schedule = () => {
    if (closed || broken || timer !== null || inFlight || !pending) return;
    timer = setTimeout(() => {
      timer = null;
      const text = pending;
      pending = '';
      inFlight = appendLatest(text)
        .catch((error) => {
          broken = true;
          logger.warn?.('[dsh-im:slack] streaming append failed:', error);
        })
        .finally(() => {
          inFlight = null;
          schedule();
        });
    }, 350);
    timer?.unref?.();
  };

  return {
    messageId: ts,
    get providerMessageIds() {
      return [...providerMessageIds];
    },
    update(text) {
      if (closed || broken || typeof text !== 'string' || !text.trim()
        || isSlackToolProgress(text)) return;
      pending = text;
      schedule();
    },
    async finish(text) {
      if (closed) throw new Error('Slack message stream is already closed');
      closed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = '';
      await inFlight?.catch(() => undefined);

      const chunks = splitMessageText(text, SLACK_MESSAGE_LIMIT);
      const first = chunks[0] ?? t('处理完成。');
      if (!broken && first.startsWith(appended)) {
        await appendInChunks(api, target, ts, first.slice(appended.length), signal);
        await api.stopStream({ channelId: target.channelId, ts, signal });
      } else {
        await api.stopStream({ channelId: target.channelId, ts, signal }).catch(() => undefined);
        // care fork: as a markdown block (plain chat.update text is mrkdwn, where **bold** and tables show raw)
        await api.updateMessage({
          channelId: target.channelId, ts, text: first, signal,
          blocks: [{ type: 'markdown', text: slackMarkdownText(first) }],
        });
      }
      for (const chunk of chunks.slice(1)) {
        const result = await api.postMessage({
          channelId: target.channelId,
          threadTs: target.threadTs,
          text: slackMarkdownText(chunk),
          format: 'markdown',
          signal,
        });
        if (typeof result?.ts === 'string' && result.ts) providerMessageIds.push(result.ts);
      }
    },
    cancel() {
      closed = true;
      pending = '';
      if (timer !== null) clearTimeout(timer);
      timer = null;
      void api.stopStream({ channelId: target.channelId, ts, signal }).catch(() => undefined);
    },
  };
}

export class SlackBotClient {
  #api;
  #signal;
  #logger;

  constructor({ api, signal, logger }) {
    this.#api = api;
    this.#signal = signal;
    this.#logger = logger;
  }

  async sendText(target, text) {
    const chunks = splitMessageText(text, SLACK_MESSAGE_LIMIT);
    const providerMessageIds = [];
    for (const chunk of chunks) {
      const result = await this.#api.postMessage({
        channelId: target.channelId,
        threadTs: target.threadTs,
        text: chunk,
        signal: this.#signal,
      });
      if (typeof result?.ts === 'string' && result.ts) providerMessageIds.push(result.ts);
    }
    return { providerMessageIds };
  }

  async sendDelivery(target, value) {
    const block = createTextDeliveryBlock(value);
    if (block.format === 'plain') return this.sendText(target, block.text);
    const providerMessageIds = [];
    // Standard Markdown blocks have a 12,000-character payload limit.
    for (const chunk of chunkMarkdownParts(slackMarkdownText(block.text), SLACK_STREAM_CHUNK_LIMIT)) {
      this.#signal?.throwIfAborted();
      try {
        const result = await this.#api.postMessage({
          channelId: target.channelId, threadTs: target.threadTs,
          text: chunk.markdown, format: 'markdown', signal: this.#signal,
        });
        if (typeof result?.ts === 'string' && result.ts) providerMessageIds.push(result.ts);
      } catch (error) {
        // Retry only a definite formatting rejection, never an ambiguous send.
        if (this.#signal?.aborted || Number(error?.status) >= 500
          || !['invalid_blocks', 'invalid_blocks_format', 'invalid_markdown']
            .includes(error?.providerCode)) throw error;
        this.#logger?.warn?.('[dsh-im:slack] Markdown rejected; sending this chunk as text');
        if (chunk.plain) {
          const result = await this.sendText(target, chunk.plain);
          providerMessageIds.push(...result.providerMessageIds);
        }
      }
    }
    return { providerMessageIds };
  }

  async addReaction(target, emoji, { signal } = {}) {
    const reactionKey = String(emoji ?? '').trim();
    await this.#api.addReaction({
      channelId: target.channelId,
      messageTs: target.messageTs,
      emojiName: reactionKey,
      signal: signal ?? this.#signal,
    });
    return reactionKey;
  }

  removeReaction(target, reactionKey, { signal } = {}) {
    return this.#api.removeReaction({
      channelId: target.channelId,
      messageTs: target.messageTs,
      emojiName: reactionKey,
      signal: signal ?? this.#signal,
    });
  }

  openStream(target) {
    // care fork: Slack streams only into a thread; a top-level direct message gets the final answer at once
    if (!target?.threadTs) return null;
    return createSlackMessageStream({
      api: this.#api,
      target,
      signal: this.#signal,
      logger: this.#logger,
    });
  }

  sendFile(target, file) {
    return this.#api.uploadFile({
      channelId: target.channelId,
      threadTs: target.threadTs,
      file,
      signal: this.#signal,
    });
  }
}

export function createSlackRuntimeStatus() {
  return {
    startedAt: null,
    ready: false,
    connectionState: 'idle',
    harnessReachable: false,
    lastCheckedAt: null,
    lastConnectedAt: null,
    lastError: null,
    ...createSlackBridgeStatus(),
  };
}

export class SlackRuntime {
  #config;
  #botToken;
  #appToken;
  #harness;
  #state;
  #contextEnhancement;
  #groupHistory;
  #accessPolicy;
  #logger;
  #diagnostics;
  #replyTimeoutMs;
  #connectTimeoutMs;
  #createApi;
  #createWebSocket;
  #status = createSlackRuntimeStatus();
  #api = null;
  #bridge = null;
  #abortController = null;
  #socket = null;
  #appId = null;
  #reconnectTimer = null;
  #reconnectAttempt = 0;
  #generation = 0;
  #stopped = true;
  #starting = null;
  // care fork: card driver registration and reason-modal owners.
  #disposeCardDriver = null;
  #dialogOwners = new Map();

  constructor({
    config,
    botToken,
    appToken,
    harness,
    state,
    contextEnhancement,
    groupHistory,
    accessPolicy,
    logger = console,
    replyTimeoutMs = 600_000,
    connectTimeoutMs = 20_000,
    createApi = (options) => new SlackApi(options),
    createWebSocket = (url) => new WebSocket(url),
  }) {
    if (!config || !botToken || !appToken || !harness || !state) {
      throw new TypeError('SlackRuntime requires config, both tokens, Harness, and state');
    }
    if (typeof createWebSocket !== 'function') throw new TypeError('SlackRuntime requires WebSocket');
    this.#config = config;
    this.#botToken = botToken;
    this.#appToken = appToken;
    this.#harness = harness;
    this.#state = state;
    this.#contextEnhancement = contextEnhancement;
    this.#groupHistory = groupHistory;
    this.#accessPolicy = accessPolicy;
    this.#logger = logger; this.#diagnostics = createConnectionDiagnostics({ channel: 'slack', logger });
    this.#replyTimeoutMs = replyTimeoutMs;
    this.#connectTimeoutMs = connectTimeoutMs;
    this.#createApi = createApi;
    this.#createWebSocket = createWebSocket;
  }

  get status() {
    return structuredClone(this.#status);
  }

  async sendConnectionTest(text) {
    if (!this.#status.ready || !this.#bridge) {
      const error = new Error('Slack bot is not connected');
      error.code = 'test-target-unavailable';
      throw error;
    }
    return this.#bridge.sendConnectionTest(text);
  }

  async presentSessionSyncApproval(target, interaction, options = {}) {
    if (!this.#status.ready || !this.#bridge) return false;
    const channelId = target?.route?.channelId;
    const channel = await this.#api.conversationInfo({ channelId, signal: options.signal });
    const actor = channel?.is_im === true && typeof channel.user === 'string' ? channel.user : '';
    if (!actor) return false;
    return this.#bridge.presentSessionSyncApproval(interaction, {
      key: options.key, actor, validate: options.validate,
      send: (text) => this.sendProactiveText(target, text),
    }, options);
  }

  async sendProactiveText(target, text, options = {}) {
    if (!this.#status.ready || !this.#bridge) {
      const error = new Error('Slack bot is not connected');
      error.code = 'bot-not-connected';
      throw error;
    }
    const channelId = typeof target?.route?.channelId === 'string'
      ? target.route.channelId.trim() : '';
    const threadTs = typeof target?.route?.threadTs === 'string'
      ? target.route.threadTs.trim() : '';
    if (!channelId
      || (target?.kind !== 'conversation' && target?.kind !== 'thread')
      || (target.kind === 'thread' && !threadTs)
      || (target.kind === 'conversation' && threadTs)) {
      const error = new TypeError('Invalid Slack proactive delivery target');
      error.code = 'invalid-target';
      throw error;
    }
    return this.#bridge.sendProactiveText({
      channelId,
      ...(threadTs ? { threadTs } : {}),
    }, text, options);
  }

  async start() {
    if (this.#status.ready && this.#socket) return this.status;
    if (this.#starting) return this.#starting;
    this.#starting = this.#start().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #start() {
    await this.stop();
    this.#stopped = false;
    this.#reconnectAttempt = 0;
    this.#status.startedAt = new Date().toISOString();
    this.#status.connectionState = 'connecting';
    this.#status.lastError = null; this.#status.error = null; this.#diagnostics.clear();
    await atConnectionStage('harness.check', () => this.#harness.ensureRunning());
    this.#status.harnessReachable = true;
    const controller = new AbortController();
    this.#abortController = controller;
    const api = this.#createApi({ botToken: this.#botToken, appToken: this.#appToken });
    this.#api = api;
    try {
      const identity = await api.authTest({ signal: controller.signal });
      if (`${identity?.team_id}:${identity?.user_id}` !== this.#config.platformId) {
        throw new Error('Slack Bot Token identity does not match the saved bot');
      }
      const client = new SlackBotClient({ api, signal: controller.signal, logger: this.#logger });
      this.#bridge = new SlackHarnessBridge({
        bot: client,
        harness: this.#harness,
        state: this.#state,
        contextEnhancement: this.#contextEnhancement,
        accessPolicy: this.#accessPolicy,
        status: this.#status,
        logger: this.#logger,
        replyTimeoutMs: this.#replyTimeoutMs,
        signal: controller.signal,
        botId: this.#config.botId,
      });
      let timer;
      try {
        await Promise.race([
          this.#connect(),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(Object.assign(new Error('Slack Socket Mode did not become ready in time'), { code: 'ETIMEDOUT', timeoutMs: this.#connectTimeoutMs })),
              this.#connectTimeoutMs,
            );
            timer?.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      this.#registerCardDriver(api, controller.signal);
      return this.status;
    } catch (error) {
      this.#status.ready = false;
      this.#status.connectionState = 'failed';
      this.#status.error = this.#diagnostics.report(error, { operation: 'connection.restore', reuse: true, botId: this.#config?.botId, automatic: true }).publicError;
      this.#status.lastError = this.#status.error.message;
      await this.stop();
      throw error;
    }
  }

  async #connect() {
    if (this.#stopped) throw new Error('Slack runtime is stopped');
    const connection = await this.#api.openConnection({ signal: this.#abortController?.signal });
    return this.#openSocket(connection?.url);
  }

  #openSocket(value) {
    if (this.#stopped) return Promise.reject(new Error('Slack runtime is stopped'));
    const generation = ++this.#generation;
    const socket = this.#createWebSocket(socketUrl(value));
    this.#socket = socket;
    let settled = false;
    return new Promise((resolve, reject) => {
      const markReady = (packet) => {
        if (settled || generation !== this.#generation) return;
        settled = true;
        this.#appId = packet?.connection_info?.app_id ?? null;
        this.#reconnectAttempt = 0;
        const now = Date.now();
        this.#status.ready = true;
        this.#status.connectionState = 'connected';
        this.#status.lastCheckedAt = now;
        this.#status.lastConnectedAt = now;
        this.#status.lastError = null; this.#status.error = null; this.#diagnostics.clear();
        resolve();
      };

      addSocketListener(socket, 'message', (event) => {
        if (generation !== this.#generation || this.#stopped) return;
        const raw = eventData(event);
        if (!raw) return;
        let packet;
        try {
          packet = JSON.parse(raw);
        } catch {
          this.#logger.warn?.('[dsh-im:slack] ignored malformed Socket Mode JSON');
          return;
        }
        if (packet.type === 'hello') {
          markReady(packet);
          return;
        }
        if (packet.envelope_id && socket.readyState === 1) {
          socket.send(JSON.stringify({ envelope_id: packet.envelope_id }));
          this.#status.lastCheckedAt = Date.now();
        }
        if (packet.type === 'disconnect') {
          socket.close(4000, 'Slack requested reconnect');
          return;
        }
        // care fork: buttons and modals (Slack interactivity over Socket Mode).
        // The envelope was acknowledged above, which also closes a submitted modal.
        if (packet.type === 'interactive') {
          void this.handleInteractive(packet.payload).catch((error) => {
            if (generation !== this.#generation || this.#stopped) return;
            this.#logger.warn?.(`[dsh-im:slack] bot ${this.#config.botId} interaction handling failed:`, error?.message ?? error);
          });
          return;
        }
        if (packet.type !== 'events_api' || packet.payload?.type !== 'event_callback') return;
        if (this.#appId && packet.payload.api_app_id
          && packet.payload.api_app_id !== this.#appId) return;
        const message = normalizeSlackEvent(packet.payload, this.#config.platformId.split(':')[1], {
          loadFile: (url, options) => this.#api.downloadFile({ url, ...options }),
          loadFileStream: (url, options) => this.#api.downloadFileStream({ url, ...options }),
          loadFileInfo: (fileId, options) => this.#api.fileInfo({ fileId, ...options }),
          loadReply: (options) => this.#api.getMessage(options),
        });
        const bridge = this.#bridge;
        if (message && bridge) {
          void captureGroupHistory(this.#groupHistory, message, groupHistoryEntry('slack', packet.payload, message, {
            scope: this.#config.platformId.split(':')[0],
          }), { logger: this.#logger })
            .then(() => bridge.accept(message)).catch((error) => {
            if (generation !== this.#generation || this.#stopped) return;
            this.#logger.error?.(
              `[dsh-im:slack] bot ${this.#config.botId} message handling failed:`,
              extractConnectionEvidence(error).details,
            );
          });
        }
      });

      addSocketListener(socket, 'close', (event = {}) => {
        if (generation !== this.#generation) return;
        if (this.#socket === socket) this.#socket = null;
        if (this.#stopped) {
          if (!settled) reject(new DOMException('Stopped', 'AbortError'));
          return;
        }
        const code = Number(event.code) || 0;
        const error = new Error(`Slack Socket Mode closed (${code || 'unknown'})`);
        this.#status.ready = false;
        this.#status.connectionState = 'connecting';
        this.#status.error = this.#diagnostics.report(error, { operation: 'connection.monitor', botId: this.#config?.botId, automatic: true }).publicError;
        this.#status.lastError = this.#status.error.message;
        if (!settled) {
          settled = true;
          reject(error);
        }
        this.#scheduleReconnect();
      });

      addSocketListener(socket, 'error', (event) => {
        const error = event?.error ?? new Error('WebSocket error');
        if (generation !== this.#generation || this.#stopped) return;
        this.#status.error = this.#diagnostics.report(error, { operation: 'connection.monitor', botId: this.#config?.botId, automatic: true }).publicError;
        this.#status.lastError = this.#status.error.message;
      });
    });
  }

  #scheduleReconnect() {
    if (this.#stopped || this.#reconnectTimer !== null) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.#reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    this.#reconnectAttempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      void this.#connect().catch((error) => {
        if (this.#stopped) return;
        this.#logger.warn?.('[dsh-im:slack] Socket Mode reconnect failed:', extractConnectionEvidence(error).details);
        this.#scheduleReconnect();
      });
    }, delay);
    this.#reconnectTimer?.unref?.();
  }

  /**
   * care fork: route one Socket Mode `interactive` payload. block_actions go to
   * ctx.dshIm.onAction() handlers; view_submission / view_closed of a reason
   * modal resolve the pending openReasonDialog() promise. Nothing here reaches
   * an agent Session.
   */
  async handleInteractive(payload) {
    if (!payload || typeof payload !== 'object' || this.#stopped) return;
    if (this.#appId && payload.api_app_id && payload.api_app_id !== this.#appId) return;
    const botId = this.#config.botId;
    if (payload.type === 'view_submission' || payload.type === 'view_closed') {
      const view = payload.view;
      if (view?.callback_id !== SLACK_REASON_VIEW_CALLBACK_ID) return;
      const nonce = typeof view.private_metadata === 'string' ? view.private_metadata : '';
      const owner = this.#dialogOwners.get(nonce);
      if (!owner || owner !== payload.user?.id) return;
      this.#dialogOwners.delete(nonce);
      imExtensions.resolveDialog(nonce, payload.type === 'view_submission' ? slackReasonValue(view) : null);
      return;
    }
    if (payload.type !== 'block_actions' || !Array.isArray(payload.actions)) return;
    const api = this.#api;
    const signal = this.#abortController?.signal;
    for (const action of payload.actions) {
      const actionId = typeof action?.action_id === 'string' ? action.action_id : '';
      if (!actionId || !imExtensions.hasActionHandler(actionId)) continue;
      const source = slackInteractionSource({ ...payload, actions: [action] }, botId);
      if (!source) continue;
      const channelId = source.conversationId;
      const messageTs = payload.message?.ts ?? payload.container?.message_ts;
      const threadTs = payload.message?.thread_ts ?? messageTs;
      const triggerId = typeof payload.trigger_id === 'string' ? payload.trigger_id : '';
      await imExtensions.dispatchAction({
        actionId,
        value: typeof action.value === 'string' ? action.value : '',
        source,
        messageRef: messageTs
          ? encodeMessageRef({ platform: 'slack', botId, conversationId: channelId, messageId: String(messageTs) })
          : '',
        respond: async (text) => {
          if (!api) return;
          await api.postMessage({ channelId, ...(threadTs ? { threadTs } : {}), text, signal });
        },
        ...(triggerId && api ? {
          openReasonDialog: (options) => this.#openReasonDialog(api, triggerId, source.userId, options, signal),
        } : {}),
      });
    }
  }

  async #openReasonDialog(api, triggerId, userId, { title, label, submitLabel, cancelLabel } = {}, signal) {
    const nonce = randomBytes(12).toString('base64url');
    const waiting = imExtensions.waitForDialog(nonce);
    this.#dialogOwners.set(nonce, userId);
    const plain = (value, fallback, max) => ({
      type: 'plain_text',
      text: (typeof value === 'string' && value.trim() ? value.trim() : fallback).slice(0, max),
    });
    try {
      await api.openView({
        triggerId,
        signal,
        view: {
          type: 'modal',
          callback_id: SLACK_REASON_VIEW_CALLBACK_ID,
          private_metadata: nonce,
          notify_on_close: true,
          title: plain(title, 'Reason', 24),
          submit: plain(submitLabel, 'OK', 24),
          close: plain(cancelLabel, 'Cancel', 24),
          blocks: [{
            type: 'input',
            block_id: SLACK_REASON_BLOCK_ID,
            label: plain(label, 'Reason', 2000),
            element: { type: 'plain_text_input', action_id: SLACK_REASON_ACTION_ID, multiline: true, max_length: 2000 },
          }],
        },
      });
    } catch (error) {
      this.#dialogOwners.delete(nonce);
      imExtensions.resolveDialog(nonce, null);
      this.#logger.warn?.('[dsh-im:slack] could not open the reason dialog:', error?.code ?? error?.message ?? error);
      return null;
    }
    const value = await waiting;
    this.#dialogOwners.delete(nonce);
    return value;
  }

  /** care fork: let ctx.dshIm.sendCard()/updateCard() reach this bot. */
  #registerCardDriver(api, signal) {
    this.#disposeCardDriver?.();
    const botId = this.#config.botId;
    this.#disposeCardDriver = imExtensions.registerDriver(botId, {
      platform: 'slack',
      sendCard: async (to, card) => {
        const channelId = to.conversationId ?? await api.openDirectConversation({ userId: to.userId, signal });
        const result = await api.postMessage({ channelId, text: slackCardText(card), blocks: slackCardBlocks(card), signal });
        const ts = typeof result?.ts === 'string' ? result.ts : null;
        if (!ts) throw Object.assign(new Error('Slack did not return a message timestamp'), { code: 'send-result-unknown' });
        return {
          messageRef: encodeMessageRef({ platform: 'slack', botId, conversationId: String(result.channel ?? channelId), messageId: ts }),
        };
      },
      updateCard: async (ref, card) => {
        await api.updateMessage({
          channelId: ref.conversationId, ts: ref.messageId, text: slackCardText(card), blocks: slackCardBlocks(card), signal,
        });
      },
    });
  }

  async stop() {
    this.#disposeCardDriver?.();
    this.#disposeCardDriver = null;
    this.#stopped = true;
    this.#generation += 1;
    this.#abortController?.abort();
    this.#abortController = null;
    if (this.#reconnectTimer !== null) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    const socket = this.#socket;
    const bridge = this.#bridge;
    this.#socket = null;
    this.#bridge = null;
    this.#api = null;
    this.#appId = null;
    try {
      if (socket && socket.readyState < 2) socket.close(1000, 'Plugin stopped');
    } catch (error) {
      this.#logger.warn?.(`[dsh-im:slack] bot ${this.#config.botId} failed to close Socket Mode:`, extractConnectionEvidence(error).details);
    }
    await Promise.race([
      bridge?.waitForIdle() ?? Promise.resolve(),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
    this.#status.ready = false;
    this.#status.connectionState = 'idle';
    return this.status;
  }
}
