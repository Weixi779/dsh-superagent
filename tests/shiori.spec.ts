import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyShioriSettings } from '../src/app/shiori-setup.ts'
import { startRuntime, MEMBER } from './fixtures/host.ts'
import { Commands } from '../src/infra/commands.ts'
import { readShiori } from '../src/shiori.ts'
import { feishuRef, feishuTrigger } from '../src/sources/feishu-trigger.ts'
import { feishuRead, feishuThreadContext } from '../src/sources/feishu-read.ts'
import { acknowledgeMention, sendFeishu } from '../src/sources/feishu-channel.ts'
import { testDeployment } from './fixtures/deployment.ts'

const personal = { ownerId: 'ou_owner', botId: 'ou_bot', appId: 'cli_bot', userCli: '/bin/false', repositories: [] }
const mentions = [{ id: personal.botId }]
const event = { chat_id: 'oc_team', message_id: 'om_request', sender_type: 'user', sender_id: personal.ownerId,
  content: '@bot', chat_type: 'group', mentions, create_time: '1700000000000', root_id: 'om_root', reply_to: 'om_parent', thread_id: 'omt_topic' }
const trigger = (overrides = {}) => feishuTrigger({ ...event, ...overrides }, personal.botId, personal.appId, personal)
const initial = trigger()!
const ref = feishuRef(initial)!
const root = { chat_id: event.chat_id, message_id: event.root_id, thread_id: event.thread_id, msg_type: 'text',
  create_time: event.create_time, sender: { sender_type: 'user', id: 'ou_guest' }, content: 'The original question' }
const anchor = { ...event, parent_id: event.reply_to, sender: { id: personal.ownerId, sender_type: 'user' } }
afterEach(() => vi.restoreAllMocks())

function fixture(source: Partial<typeof anchor> = anchor, messages = [{ ...root, message_id: event.message_id }]) {
  const deployment = testDeployment({ shiori: personal })
  const commands = new Commands(() => deployment, {}, new AbortController().signal)
  const run = vi.spyOn(Commands.prototype, 'run').mockImplementation(async (program, args) => {
    expect(program).toBe(personal.userCli)
    expect(args.slice(-4)).toEqual(['--as', 'user', '--format', 'json'])
    const ok = (data: unknown) => JSON.stringify({ ok: true, data })
    if (args[1] === 'GET') {
      expect(args.slice(0, 5)).toEqual(['api', 'GET', '/open-apis/im/v1/messages/mget', '--params', JSON.stringify({ message_ids: [event.message_id] })])
      return ok({ items: [source] })
    }
    if (args[1] === '+messages-mget') {
      expect([event.message_id, event.root_id, event.reply_to]).toContain(args[3])
      return ok({ messages: [{ ...root, message_id: args[3] }] })
    }
    expect(args.slice(0, 4)).toEqual(['im', '+threads-messages-list', '--thread', event.thread_id])
    return ok({ thread_id: event.thread_id, messages, has_more: false })
  })
  const read = (part: string) => feishuRead(commands, ref, 'feishu/' + ref.triggerId + '/' + part, 20)
  return { commands, run, read }
}

it('refuses policy sync and applies personal settings idempotently without changing GitHub or the operator pause', async () => {
  const { runtime, stop } = await startRuntime()
  try {
    const { store, prompts } = runtime
    const config = { ...personal, ownerId: MEMBER, repositories: ['/work/client', '/work/server'] }
    const original = store.settings()
    await expect(applyShioriSettings(runtime, config)).rejects.toThrow('only the owner')
    const feishu = original.sources.feishu!
    store.saveSettings({ ...original, paused: true, policy: { ...original.policy, sources: {
      ...original.policy.sources, feishu: { ...original.policy.sources.feishu!, syncChat: '' },
    } }, sources: { ...original.sources, feishu: { ...feishu, config: { ...feishu.config, chats: [] } } } })
    await applyShioriSettings(runtime, config)
    const revision = prompts.current().revision
    await applyShioriSettings(runtime, config)
    expect(prompts.current().revision).toBe(revision)
    expect(prompts.current().config.scope).toContain('/work/server')
    expect(store.settings()).toMatchObject({ paused: true, eval: { timeoutSeconds: 300 }, sources: {
      github: original.sources.github, feishu: { config: { directMessages: true, otherChats: 'mentions' } },
    } })
  } finally { await stop() }
})

it('opts in through validated local bindings and refuses malformed configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shiori-'))
  try {
    expect(readShiori(dir)).toBeUndefined()
    const file = join(dir, 'shiori.json')
    writeFileSync(file, JSON.stringify(personal))
    expect(readShiori(dir)).toEqual(personal)
    writeFileSync(file, JSON.stringify({ ...personal, userCli: 'relative' }))
    expect(() => readShiori(dir)).toThrow('Invalid shiori.json')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('requires an owner mention for every group event, even in an existing thread', () => {
  expect(initial.meta.parentId).toBe('om_parent')
  expect(trigger({ mentions: [{ id: personal.appId }] })).toBeDefined()
  for (const input of [{ sender_id: 'ou_guest' }, { sender_type: 'bot' }, { mentions: [] }, { mentions: [{ id: 'ou_else' }] },
    { chat_type: 'p2p', sender_id: 'ou_guest' }]) expect(trigger(input)).toBeUndefined()
  expect(trigger({ chat_type: 'p2p', mentions: [] })?.addressed).toBe('direct')
  expect(feishuTrigger(event, 'ou_other', personal.appId, personal)).toBeUndefined()
})

it.each([{ deleted: true }, { chat_id: 'oc_else' }, { sender: { id: 'ou_guest', sender_type: 'user' } }, { mentions: [] }])(
  'revalidates the source before reading any related message (%j)', async changed => {
    const { run, read } = fixture({ ...anchor, ...changed })
    await expect(read('thread')).rejects.toThrow()
    expect(run).toHaveBeenCalledOnce()
  })

it('includes the root once, resolves parents, and does not query adjacent group messages', async () => {
  const { run, read } = fixture()
  expect(await read('around')).toMatchObject({ messages: [] })
  expect(run).not.toHaveBeenCalled()
  expect(await read('thread')).toMatchObject({ messages: [{ id: event.root_id }, { id: event.message_id }] })
  expect(await read('parent')).toMatchObject({ message: { id: event.reply_to } })
  expect(await read('thread/page2')).toMatchObject({ messages: [{ id: event.message_id }] })
  expect(run.mock.calls.at(-1)?.[1]).toContain('page2')
})

it('never falls back to group history for a standalone message', async () => {
  const { commands, run } = fixture({ ...anchor, root_id: undefined, thread_id: undefined })
  const result = await feishuThreadContext.read(commands, initial, 'thread', undefined, { readPageSize: 20 })
  expect(result.messages.map(m => m.id)).toEqual([event.message_id])
  expect(run).toHaveBeenCalledTimes(2)
})

it('refuses cross-topic responses', async () => {
  const { read } = fixture(anchor, [{ ...root, thread_id: 'omt_other' }])
  await expect(read('thread')).rejects.toThrow('outside the source thread')
})

it('shares a single receipt and keeps the final reply on the triggering message', async () => {
  const { commands, run } = fixture()
  const calls = vi.spyOn(Commands.prototype, 'lark').mockResolvedValue({})
  const message = { id: 'ack', channel: initial.channel!, text: 'Received', kind: 'acknowledgement' as const }
  await Promise.all([acknowledgeMention(commands, event.message_id), sendFeishu({ commands }, message)])
  await sendFeishu({ commands }, { ...message, id: 'final', kind: 'reply' })
  expect(calls).toHaveBeenCalledTimes(2)
  expect(calls.mock.calls[0]![0]).toEqual(['im', 'reactions', 'create', '--params', JSON.stringify({ message_id: event.message_id }),
    '--data', JSON.stringify({ reaction_type: { emoji_type: 'OK' } })])
  expect(calls.mock.calls[1]![0]).toEqual(['im', '+messages-reply', '--message-id', event.message_id, '--markdown',
    'Received', '--reply-in-thread', '--idempotency-key', 'final'])
  expect(run).not.toHaveBeenCalled()
})
it('uses the existing text acknowledgement if adding a reaction fails', async () => {
  const { commands } = fixture()
  const calls = vi.spyOn(Commands.prototype, 'lark').mockResolvedValue({}).mockRejectedValueOnce(new Error('reaction denied'))
  await sendFeishu({ commands }, { id: 'ack', kind: 'acknowledgement', channel: initial.channel!, text: 'Received' })
  expect(calls.mock.calls.at(-1)?.[0][1]).toBe('+messages-reply')
})
