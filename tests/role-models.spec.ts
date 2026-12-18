import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { AgentModel, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { initializeRoleModel, roleCatalog } from '../src/app/role-models.ts'

const selection = { provider: 'adapter', model: 'chosen', reasoningEffort: ReasoningEffortId('medium') }

function fixture(lastUsed: ModelSelection | null = null, pending: ModelSelection | null = null) {
  const resolve = vi.fn(async value => value)
  const flush = vi.fn(async () => {})
  const ctx = { llm: { resolveCallConfig: resolve }, sessionPersistence: { flush } } as unknown as Context
  const append = vi.fn((type: string, value: ModelSelection) => {
    if (type === 'model/selection') pending = value
  })
  const model = new AgentModel(() => ({ lastUsed, pending }), { append } as never, { provider: 'host', model: 'default' } as never)
  return { ctx, agent: { model } as unknown as Agent, resolve, flush, append }
}

describe('session-local role selection', () => {
  it.each(['new', 'header', 'selection'])('applies the configured route exactly once for a %s session', async kind => {
    const old = { provider: 'legacy', model: 'old' }
    const { ctx, agent, append, resolve, flush } = fixture(kind === 'header' ? old : null, kind === 'selection' ? old : null)
    await initializeRoleModel(ctx, agent, selection)
    await initializeRoleModel(ctx, agent, selection)
    expect(agent.model.current()).toEqual(selection)
    expect(append).toHaveBeenCalledWith('model/selection', selection)
    expect(append).toHaveBeenCalledOnce()
    expect(resolve).toHaveBeenCalledOnce()
    expect(flush).toHaveBeenCalledOnce()
  })
  it('updates just the effort and leaves an unset role alone', async () => {
    const { ctx, agent, append } = fixture({ ...selection, reasoningEffort: ReasoningEffortId('high') })
    await initializeRoleModel(ctx, agent, selection)
    await initializeRoleModel(ctx, agent, null)
    expect(agent.model.current()).toEqual(selection)
    expect(append).toHaveBeenCalledOnce()
  })
  it('preserves the current route when provider resolution fails', async () => {
    const { ctx, agent, resolve, append } = fixture()
    resolve.mockRejectedValueOnce(new Error('provider unavailable'))
    await expect(initializeRoleModel(ctx, agent, selection)).rejects.toThrow('provider unavailable')
    expect(agent.model.current()).toEqual({ provider: 'host', model: 'default' })
    expect(append).not.toHaveBeenCalled()
  })
})

it('keeps working providers and resolves effort suggestions only for selected routes', async () => {
  const reasoning = { efforts: [{ id: 'medium', name: 'Medium' }] }
  const llm = {
    listProviders: () => [{ id: 'adapter', name: 'A' }, { id: 'offline', name: 'B' }],
    listModels: async (provider: string) => {
      if (provider === 'offline') throw new Error('unavailable')
      return [{ id: 'chosen', name: 'Selected' }, { id: 'other', name: 'Other' }]
    },
    resolveModelInfo: vi.fn(async () => ({ reasoning })),
  }
  const result = await roleCatalog({ llm, get: () => undefined } as unknown as Context, [selection, null])
  expect(result.groups[0]?.models[0]?.reasoning).toEqual(reasoning)
  expect(result.failures[0]?.id).toBe('offline')
  expect(llm.resolveModelInfo).toHaveBeenCalledOnce()
})
