/** Private Responses transport using the DSH host's native Pi message / tool / image converters. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { attributionHeaders, projectFilesToText, projectToolUpdates, resolveImageAttachmentAccess,
  type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'

export const GRANT_MODEL = 'gpt-6.3-astra'
const BASE = 'https://api.openai.com/v1'
const exec = promisify(execFile)
const KEY = /^sk-proj-[A-Za-z0-9_-]{24,500}$/
export type Failure = 'exhausted' | 'limited' | 'credentials' | 'transport'
export type ApiStream = (options: GenerateOptions, refused: (cause: Failure) => void) => AsyncIterable<StreamChunk>

/** No environment, general-purpose API key, user-supplied endpoint or implicit organization override. */
export async function grantKey(stateDir: string, signal?: AbortSignal): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('Login keychain unavailable')
  const account = createHash('sha256').update(resolve(stateDir)).digest('hex').slice(0, 24)
  const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-s', 'dsh.shiori.openai-grant', '-a', account, '-w'],
    { signal, timeout: 8000, maxBuffer: 4096 })
  const key = stdout.trim()
  if (!KEY.test(key)) throw new Error('Expected a project key')
  return key
}

/** The key enters the request only at the final HTTPS boundary. The SDK and its errors see a placeholder. */
export function grantFetch(key: string, refused: (cause: Failure) => void, send: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    if (!KEY.test(key) || request.url !== BASE + '/responses' || request.method !== 'POST') throw new Error('Unexpected grant destination')
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'text/event-stream', ...attributionHeaders() })
    headers.set('Authorization', 'Bearer ' + key)
    const body = await request.json() as Record<string, unknown>
    if (body.model !== GRANT_MODEL || body.stream !== true) throw new Error('Unexpected grant model or response type')
    // Strict generation fills every property, including optional Git path filters and reply alternatives.
    // Keep these optional on the wire. Sessions.registerTool still validates each invocation with Zod.
    if (Array.isArray(body.tools)) for (const tool of body.tools) {
      if (tool?.type !== 'function' || !tool.name?.startsWith('orchestrator_')) continue
      const parameters = tool.parameters
      if (Object.keys(parameters?.properties ?? {}).some(name => !parameters.required?.includes(name))) tool.strict = false
    }
    const result = await send(BASE + '/responses', { method: 'POST', headers, signal: request.signal, redirect: 'error',
      body: JSON.stringify({ ...body, store: false, service_tier: 'default' }) })
    if (!result.ok) {
      let code: unknown
      try { code = (await result.clone().json() as { error?: { code?: string } }).error?.code } catch { /* An upstream proxy may send text. */ }
      if (code === 'credit_balance_exhausted' || code === 'insufficient_quota' || code === 'billing_hard_limit_reached'
        || result.status === 402) refused('exhausted')
      else if (result.status === 401 || result.status === 403) refused('credentials')
      else refused(result.status === 429 ? 'limited' : 'transport')
    }
    return result
  }
}

type WireStream = (model: unknown, context: unknown, options?: Record<string, unknown>) => unknown
type HostPi = {
  PiAiAdapter: new (config: Record<string, unknown>) => { stream(request: GenerateOptions): AsyncIterable<StreamChunk> }
  openAIResponsesApi: () => { streamSimple: WireStream; stream: WireStream }
}
/** Optional services supplied by desktop DSH. Resolve lazily so a host without Pi keeps working on subscription. */
async function hostPi(): Promise<HostPi> {
  const load = (id: string) => import(id)
  const [adapter, api] = await Promise.all([load('@deepseek-ai/dsh-llm-pi-ai'), load('@earendil-works/pi-ai/api/openai-responses.lazy')])
  return { PiAiAdapter: adapter.PiAiAdapter, openAIResponsesApi: api.openAIResponsesApi }
}

export function responses(ctx: Context, stateDir: string): ApiStream {
  return async function* (options, refused) {
    const { PiAiAdapter, openAIResponsesApi } = await hostPi()
    const key = await grantKey(stateDir, options.signal).catch(() => { refused('credentials'); throw new Error('No grant credential') })
    const api = openAIResponsesApi()
    const wire = (method: WireStream): WireStream => (model, context, params) => method(model, context, {
      ...params, fetch: grantFetch(key, refused), maxRetries: 0, transport: 'sse',
    })
    const id = 'openai'
    const displayName = 'OpenAI Responses'
    const descriptor = { id: GRANT_MODEL, name: 'GPT-6.3 Astra', provider: id, baseUrl: BASE, api: 'openai-responses',
      reasoning: true, input: ['text', 'image'], contextWindow: 1050000, maxTokens: 128000,
      cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 } }
    const piProvider = { id, name: displayName, baseUrl: BASE, getModels: () => [descriptor],
      auth: { apiKey: { name: displayName, resolve: async () => ({ auth: {}, source: displayName }) } },
      stream: wire(api.stream), streamSimple: wire(api.streamSimple) }
    const profiles = new Map([[id, { provider: id, displayName, piProvider, modelErrors: new Map(), configuredMaxTokens: new Map(),
      streamIdleTimeoutMs: 120000, maxRequestImageBytes: 20971520, maxRequestImages: 50,
      imageOffloadCountQuantum: 10, requestImagePixelBudget: 4194304, requestImageBudgetCount: 20 }]])
    // This middleware runs before DSH's final adapter projection. Keep file handles, current tools and visible messages.
    // Replay blobs, including encrypted reasoning, must never cross authentication boundaries.
    const fs = ctx.get('fs') as { processPathFromHostPath(path: string): string | undefined } | undefined
    const pathOf = (path: string) => fs?.processPathFromHostPath(path)
    const files = projectFilesToText(options.messages, ref => {
      const path = ctx.get('attachments')?.fileHostPath(ref)
      return path ? pathOf(path) : undefined
    })
    const projected = projectToolUpdates(files, options.tools, undefined, options.toolHistory)
    const messages = projected.messages.map(message => message.role === 'assistant'
      ? { ...message, source: { kind: 'model' as const, provider: message.source.provider, model: message.source.model } } : message)
    const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'sk-shiori-placeholder',
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments: Parameters<typeof resolveImageAttachmentAccess>[0], ref: Parameters<typeof resolveImageAttachmentAccess>[2]) =>
        resolveImageAttachmentAccess(attachments, pathOf, ref) })
    const tools = projected.tools ? [...projected.tools] : undefined
    for await (const chunk of adapter.stream({ ...options, messages, tools, provider: id })) {
      yield chunk.type === 'finish' ? { type: 'finish', reason: chunk.reason } : chunk
    }
  }
}
