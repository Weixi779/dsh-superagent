/** Feishu outbound channel: posts threaded bot replies and constructs chat deep links. */
import type { OutboundMessage } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { checkedImText } from '../infra/text.ts'
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'
import { feishuTriggerId } from './feishu-trigger.ts'

/** Feishu or Lark AppLink that opens a chat; used when the message's own link was not delivered with the event. */
export const feishuChatLink = (brand: 'feishu' | 'lark', chatId: string): string =>
  `https://applink.${brand === 'lark' ? 'larksuite.com' : 'feishu.cn'}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`
/**
 * True when Feishu permanently rejects a reply because the target message was recalled, withdrawn, or not found.
 * Only a Feishu response carrying one of these error codes means the target message is gone; timeouts or crashes do not.
 */
const gone = (error: unknown): boolean => error instanceof CliError && error.code !== undefined && (error.code === 230011
  || /withdrawn/i.test(error.message) || (Math.floor(error.code / 100) === 2300 && /not found/i.test(error.message)))
// Share the fast receipt with the durable acknowledgement. Failed reactions keep the text fallback.
const receipts = new WeakMap<object, Map<string, Promise<boolean>>>()
export function acknowledgeMention(commands: SourceContext['commands'], messageId: string): Promise<boolean> {
  const deployment = commands.deployment
  let cache = receipts.get(deployment)
  if (!cache) receipts.set(deployment, cache = new Map())
  const existing = cache.get(messageId)
  if (existing) return existing
  const pending = Promise.resolve().then(() => commands.withSignal(AbortSignal.timeout(7000)).lark([
    'im', 'reactions', 'create', '--params', JSON.stringify({ message_id: messageId }),
    '--data', JSON.stringify({ reaction_type: { emoji_type: 'OK' } }),
  ])).then(() => true, () => false)
  cache.set(messageId, pending)
  if (cache.size > 2048) cache.delete(cache.keys().next().value!)
  return pending
}

/** Replies in the topic of the target message; Feishu keeps at most one reply per idempotency key (the outgoing message's `message.id`). */
export async function sendFeishu(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const messageId = message.channel.address.messageId
  if (!messageId) throw new Error('Missing Feishu reply target')
  if (message.kind === 'acknowledgement' && message.channel.address.direct !== 'true'
    && host.commands.deployment?.shiori && await acknowledgeMention(host.commands, messageId)) return 'sent'
  const body = message.kind === 'reply' && message.purpose === 'result' && message.investigationResult ? message.text : checkedImText(message.text)
  const text = body + (message.footer ? '\n\n' + message.footer : '')
  const reply = ['im', '+messages-reply', '--message-id', messageId, '--markdown', text, '--reply-in-thread', '--idempotency-key', message.id]
  try { await host.commands.lark(reply) }
  catch (error) {
    if (gone(error)) return 'gone'
    throw error
  }
  return 'sent'
}
/** Fallback chat link on the bot's brand; the message's own deep link on its Trigger is preferred when available. */
export const feishuLink = (address: Record<string, string>, links: ChannelLinks): ChannelLink => ({
  url: feishuChatLink(links.feishu?.brand ?? 'feishu', address.chatId ?? ''), label: { zh: '飞书消息', en: 'Feishu message' },
  ...address.messageId ? { triggerId: feishuTriggerId(address.messageId) } : {},
})
