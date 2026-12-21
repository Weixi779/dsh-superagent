/** Intercept only Shiori's own subscription calls. An API request cannot itself select the subscription fallback. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { GRANT_MODEL, type ApiStream, type Failure } from '../infra/grant.ts'

export type GrantState = {
  cause?: Failure
  retryAt?: number
  apiCalls: number
  subscriptionCalls: number
}
const holdMs: Record<Failure, number> = { exhausted: 6 * 3600_000, limited: 60_000, credentials: 15 * 60_000, transport: 60_000 }
export const initialGrant = (): GrantState => ({ apiCalls: 0, subscriptionCalls: 0 })
export const grantOff = (dir: string) => existsSync(join(dir, 'shiori-grant.off'))

type Route = {
  eligible: (id: string) => boolean
  disabled: () => boolean
  state: GrantState
  save: (state: GrantState) => void
  api: ApiStream
  now?: () => number
}
const stopped = (cancelled: boolean): StreamChunk => ({ type: 'finish', reason: cancelled
  ? { kind: 'aborted', failure: { code: 'ABORTED', message: 'Request cancelled' } }
  : { kind: 'error', failure: { code: 'STREAM_INTERRUPTED', message: 'API stream interrupted after output. No automatic replay.' } } })

/** One cooldown per installation, including across restarts. Only a real request probes after it expires. */
export function grantRoute({ eligible, disabled, state, save, api, now = Date.now }: Route) {
  let probing = false
  function update(next: GrantState) {
    state = next
    save(state)
  }
  function pause(cause: Failure) {
    const retryAt = now() + holdMs[cause]
    if ((state.retryAt ?? 0) < retryAt) update({ ...state, cause, retryAt })
  }
  return async function* route(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
    if (!options.sessionId || options.provider !== 'openai-codex' || options.model !== GRANT_MODEL
      || options.reasoningEffort !== 'medium' || !eligible(options.sessionId)) {
      yield* next()
      return
    }
    if (options.signal?.aborted) { yield stopped(true); return }
    const probe = state.retryAt !== undefined
    if (!disabled() && (!probe || (state.retryAt! <= now() && !probing))) {
      if (probe) probing = true
      const before = state.retryAt
      let emitted = false
      // Pi may emit a synthetic usage record even for an HTTP refusal. Exposing it would prevent clean fallback.
      let usage: Extract<StreamChunk, { type: 'usage' }> | undefined
      let cause: Failure = 'transport'
      try {
        for await (const chunk of api(options, failure => { cause = failure })) {
          if (options.signal?.aborted || (chunk.type === 'finish' && chunk.reason.kind === 'aborted')) {
            yield stopped(true)
            return
          }
          if (!emitted && chunk.type === 'usage') { usage = chunk; continue }
          if (chunk.type === 'finish') {
            if (chunk.reason.kind === 'error') {
              if (cause === 'transport' && chunk.reason.failure.code === 'QUOTA_EXCEEDED') cause = 'exhausted'
              break
            }
            // A late success from another in-flight request must not lift a later billing refusal.
            const current = state.retryAt === before ? { subscriptionCalls: state.subscriptionCalls } : state
            update({ ...current, apiCalls: state.apiCalls + 1 })
            if (usage) yield usage
            yield chunk
            return
          }
          emitted = true
          if (usage) { yield usage; usage = undefined }
          yield chunk
        }
      } catch {
        // Never log provider errors or request data. A refusal before output can switch transports once.
      } finally {
        if (probe) probing = false
      }
      if (options.signal?.aborted) { yield stopped(true); return }
      pause(cause)
      if (emitted) { yield stopped(false); return }
    }
    update({ ...state, subscriptionCalls: state.subscriptionCalls + 1 })
    // Leave subscription errors and cancellation to DSH. Do not restart the ticket, recreate tools or resubmit input.
    yield* next()
  }
}
