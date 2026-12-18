/** Resolves and applies per-role models to new and resumed sessions without mutating the global DSH default. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { RoleModel } from '../policy.ts'

/** Resolve a configured route through the live provider; catalog membership is not a restriction. */
export async function resolveRoleModel(ctx: Context, model: RoleModel): Promise<ModelSelection> {
  const value = await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model,
    ...(model.reasoningEffort ? { reasoningEffort: ReasoningEffortId(model.reasoningEffort) } : {}) })
  return { provider: value.provider, model: value.model, ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}) }
}

/** DSH 0.3 projects a durable selection onto the next step, including resumed sessions. */
export async function initializeRoleModel(ctx: Context, agent: Agent, model: RoleModel | null): Promise<void> {
  if (!model) return
  const current = agent.model.current()
  if (current?.provider === model.provider && current.model === model.model && current.reasoningEffort === model.reasoningEffort) return
  agent.model.select(await resolveRoleModel(ctx, model))
  await ctx.sessionPersistence.flush()
}

type CatalogItem = { id: string; name: string; reasoning?: { efforts: readonly { id: string; name: string }[] } }
export interface ModelCatalog {
  default?: RoleModel
  groups: { id: string; name: string; models: CatalogItem[] }[]
  failures: { id: string; name: string; error: string }[]
}

/** Keep healthy providers visible if a separate adapter cannot load its catalog. */
export async function roleCatalog(ctx: Context, roles: readonly (RoleModel | null)[]): Promise<ModelCatalog> {
  const defaults = ctx.get('agentDefaultModel') as { currentSelection(): RoleModel } | undefined
  const result: ModelCatalog = { default: defaults?.currentSelection(), groups: [], failures: [] }
  const providers = ctx.llm.listProviders()
  const catalogs = await Promise.allSettled(providers.map(async provider => {
    const models = await ctx.llm.listModels(provider.id)
    // Only query detailed capabilities for configured routes, which may need a network round trip.
    const items = await Promise.all(models.map(async model => {
      if (!roles.some(role => role?.provider === provider.id && role.model === model.id)) return model
      const info = await ctx.llm.resolveModelInfo(provider.id, model.id).catch(() => undefined)
      return info?.reasoning ? { ...model, reasoning: info.reasoning } : model
    }))
    return { ...provider, models: items }
  }))
  catalogs.forEach((entry, i) => {
    if (entry.status === 'fulfilled') result.groups.push(entry.value)
    else result.failures.push({ ...providers[i]!, error: 'Provider catalog unavailable' })
  })
  return result
}
