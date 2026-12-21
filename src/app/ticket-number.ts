/** Stable human references for Shiori. A number identifies a ticket, never the authority to operate it. */
import { threadKey, ticketStage, type Ticket, type Trigger } from '../core/index.ts'

export function ticketNumber(n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('Invalid ticket sequence')
  return 'SH-' + String(n).padStart(4, '0')
}
export function normalizedNumber(input: string): string | undefined {
  const match = /^sh-(\d+)$/i.exec(input.trim())
  if (!match) return
  const n = Number(match[1])
  if (n > 0 && Number.isSafeInteger(n)) return ticketNumber(n)
}
export function references(text: string): string[] {
  const values = text.match(/(?<![a-z0-9_-])SH-\d+(?![a-z0-9_-])/gi) ?? []
  return [...new Set(values.map(value => normalizedNumber(value) ?? value.toUpperCase()))]
}

/** Cross-thread references in owner messages start a new, destination-bound worker. */
export type Access = 'thread' | 'evidence' | 'link'
export function referenceAccess(source: Trigger | undefined, current: Trigger, ticket: Ticket): Access | undefined {
  const owner = ticket.mandate.actor
  if (!source || !current.human || ticket.ended?.by === 'human'
    || owner.source !== current.actor.source || owner.id !== current.actor.id) return
  if (threadKey(source.threads[0]!) === threadKey(current.threads[0]!)) return 'thread'
  if (source.source !== 'feishu' || current.source !== 'feishu' || !current.addressed
    || !ticket.ticketNumber || !references(current.text).includes(ticket.ticketNumber)) return
  if (current.meta.direct === true || (current.meta.chatId && current.meta.chatId === source.meta.chatId)) return 'evidence'
  return 'link'
}

const names = { investigation: '排障', development: '开发', review: '代码审查', question: '咨询' }
const outcomes = { completed: '已完成', merged: '已合并', closed: '已关闭', stopped: '已停止', dropped: '已结束' }
const actions = { delivery: '投递异常', answer: '待确认', review: '待 Review', failed: '执行失败', blocked: '受阻', queued: '排队中' }
/** Capture the status at enqueue time, so retries have identical body and idempotency key. */
export function ticketFooter(ticket: Ticket, parent?: Ticket): string | undefined {
  if (!ticket.ticketNumber) return
  const stage = ticketStage(ticket)
  const status = ticket.ended ? outcomes[ticket.ended.outcome]
    : 'action' in stage && stage.action ? actions[stage.action] : stage.stage === 'idle' ? '待跟进' : '处理中'
  const kind = ticket.taskType ? names[ticket.taskType] : '工单'
  const related = parent?.ticketNumber ? ' · 关联 ' + parent.ticketNumber : ''
  return [ticket.ticketNumber, kind, status].join(' · ') + related
}
