import { describe, expect, it, vi } from 'vitest'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { grantRoute, initialGrant, type GrantState } from '../src/app/grant-route.ts'
import { grantFetch, GRANT_MODEL, type ApiStream } from '../src/infra/grant.ts'

const request = { sessionId: 'master', messages: [], provider: 'openai-codex', model: GRANT_MODEL, reasoningEffort: 'medium' } as unknown as GenerateOptions
const stop: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
const refused: StreamChunk = { type: 'finish', reason: { kind: 'error', failure: { code: 'ERROR', message: 'private diagnostic' } } }
const sub = () => vi.fn(async function* () { yield stop })
const collect = async (stream: AsyncIterable<StreamChunk>) => {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}
function fixture(api: ApiStream, previous = initialGrant()) {
  const clock = { time: 1000, off: false }
  let current: GrantState = previous
  const route = grantRoute({ api, eligible: id => id === 'master', disabled: () => clock.off, now: () => clock.time,
    state: current, save: state => { current = state } })
  const next = sub()
  return { clock, next, get state() { return current }, run: (options = request) => collect(route(options, next)) }
}

describe('Shiori API selection', () => {
  it('keeps other sessions, providers and model settings out of the grant route', async () => {
    const api = vi.fn(async function* () { yield stop })
    const s = fixture(api)
    for (const override of [{ sessionId: 'other' }, { provider: 'other' }, { model: 'other' }, { reasoningEffort: 'high' }]) {
      await s.run({ ...request, ...override } as GenerateOptions)
    }
    expect(api).not.toHaveBeenCalled()
    expect(s.next).toHaveBeenCalledTimes(4)
    await s.run()
    expect(s.state).toEqual({ apiCalls: 1, subscriptionCalls: 0 })
    s.clock.off = true
    await s.run()
    expect(api).toHaveBeenCalledTimes(1)
    expect(s.next).toHaveBeenCalledTimes(5)
  })

  it('immediately falls back once, remembers exhaustion across restarts, and retries on real traffic only', async () => {
    const first = fixture(async function* (_, failure) {
      failure('exhausted')
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      yield refused
    })
    expect(await first.run()).toEqual([stop])
    expect(first.state).toMatchObject({ cause: 'exhausted', apiCalls: 0, subscriptionCalls: 1 })
    expect(JSON.stringify(first.state)).not.toContain('private')
    const restored = fixture(async function* () { yield stop }, first.state)
    await restored.run()
    expect(restored.next).toHaveBeenCalledTimes(1)
    restored.clock.time = first.state.retryAt!
    await restored.run()
    expect(restored.state).toEqual({ apiCalls: 1, subscriptionCalls: 2 })
  })

  it('does not restart after output, including when the stream throws in the middle of a tool call', async () => {
    const s = fixture(async function* () { yield { type: 'block-start', index: 0, blockType: 'tool-call' }; throw new Error('private') })
    const result = await s.run()
    expect(result.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    expect(JSON.stringify(result)).not.toContain('private')
    expect(s.next).not.toHaveBeenCalled()
  })

  it('does not treat cancellation as a new request or consume subscription credit', async () => {
    const control = new AbortController()
    const s = fixture(async function* () { control.abort(); yield refused })
    expect(await s.run({ ...request, signal: control.signal })).toMatchObject([{ reason: { kind: 'aborted' } }])
    expect(s.next).not.toHaveBeenCalled()
    expect(s.state.retryAt).toBeUndefined()
  })

  it('permits one probe on a busy installation and keeps a concurrent refusal stronger than a late success', async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    let calls = 0
    const s = fixture(async function* (_, failure) {
      if (++calls === 1) { await promise; yield stop }
      else { failure('exhausted'); yield refused }
    })
    const early = s.run()
    await s.run()
    resolve()
    await early
    expect(s.state.cause).toBe('exhausted')
    const probe = fixture(async function* () { yield stop }, s.state)
    probe.clock.time = s.state.retryAt!
    await Promise.all([probe.run(), probe.run(), probe.run()])
    expect(probe.next).toHaveBeenCalledTimes(2)
    expect(probe.state.retryAt).toBeUndefined()
  })
  it('keeps subscription failures out of the API retry path', async () => {
    const s = fixture(async function* () { throw new Error('API unavailable') })
    s.next.mockImplementation(async function* () { throw new Error('Subscription unavailable') })
    await expect(s.run()).rejects.toThrow('Subscription unavailable')
    expect(s.next).toHaveBeenCalledTimes(1)
  })
})

const url = 'https://api.openai.com/v1/responses'
const key = 'sk-proj-' + 'sample'.repeat(6)
const body = JSON.stringify({ model: GRANT_MODEL, stream: true })
describe('API credential boundary', () => {
  it.each([[429, 'credit_balance_exhausted', 'exhausted'], [429, 'insufficient_quota', 'exhausted'],
    [429, 'rate_limit_exceeded', 'limited'], [401, 'invalid_api_key', 'credentials'], [500, 'server_error', 'transport']] as const)(
    'interprets HTTP %d with %s', async (status, code, expected) => {
      const failure = vi.fn()
      const call = grantFetch(key, failure, async () => Response.json({ error: { code } }, { status }))
      const res = await call(url, { method: 'POST', body })
      expect(await res.json()).toEqual({ error: { code } })
      expect(failure).toHaveBeenCalledWith(expected)
    })
  it('keeps optional Shiori arguments optional without changing required fields or unrelated tools', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response('ok'))
    const call = grantFetch(key, vi.fn(), send)
    const optional = { type: 'function', name: 'orchestrator_git', strict: true, parameters: {
      type: 'object', properties: { op: { type: 'string' }, path: { type: 'string' } }, required: ['op'] } }
    const required = { ...optional, parameters: { ...optional.parameters, required: ['op', 'path'] } }
    const other = { ...optional, name: 'other' }
    const tools = [optional, required, other, { type: 'file_search' }]
    await call(url, { method: 'POST', body: JSON.stringify({ model: GRANT_MODEL, stream: true, tools }) })
    const sent = JSON.parse(String(send.mock.calls[0]![1]?.body))
    expect(sent.tools).toEqual([{ ...optional, strict: false }, required, other, { type: 'file_search' }])
  })
  it('limits the destination, excludes ambient organization headers and turns off server-side storage', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response('ok'))
    const call = grantFetch(key, vi.fn(), send)
    for (const target of ['https://other.example/v1/responses', url + '?test', url + '/other', 'http://api.openai.com/v1/responses']) {
      await expect(call(target, { method: 'POST', body })).rejects.toThrow()
    }
    await expect(call(url, { method: 'POST', body: '{"model":"other","stream":true}' })).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    await call(url, { method: 'POST', body, headers: { 'OpenAI-Organization': 'paid', 'OpenAI-Project': 'paid', Authorization: 'other' } })
    const [target, init] = send.mock.calls[0]!
    expect(target).toBe(url)
    expect(init?.redirect).toBe('error')
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: GRANT_MODEL, store: false, service_tier: 'default' })
    const headers = new Headers(init?.headers)
    expect(headers.get('User-Agent')).toBeTruthy()
    expect(headers.get('Authorization')).toBe('Bearer ' + key)
    expect(headers.has('OpenAI-Organization') || headers.has('OpenAI-Project')).toBe(false)
  })
})
