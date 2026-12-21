/** Personal Feishu bindings live alongside the deployment, outside the plugin and its settings API. */
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'

const openId = z.string().regex(/^ou_[A-Za-z0-9]+$/)
const absolutePath = z.string().refine(isAbsolute)
const schema = z.object({
  ownerId: openId,
  botId: openId,
  appId: z.string().regex(/^cli_[A-Za-z0-9]+$/),
  userCli: absolutePath,
  grantOnlyApi: z.boolean().optional(),
  repositories: z.array(absolutePath).default([]),
  model: z.object({
    provider: z.string().min(1), model: z.string().min(1), reasoningEffort: z.string().min(1).optional(),
  }).strict().optional(),
}).strict().refine(value => value.ownerId !== value.botId)

export type Shiori = z.infer<typeof schema>

export function readShiori(stateDir: string): Shiori | undefined {
  let raw: string
  try { raw = readFileSync(join(stateDir, 'shiori.json'), 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try { return schema.parse(JSON.parse(raw)) }
  catch { throw new Error('Invalid shiori.json. Check identity bindings and absolute paths before restarting.') }
}
