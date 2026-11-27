import type { MessageStreamEvent } from '../api/types.js'
import type { CommandResult, SendTurn, StopTurn, RerunTurn } from './commands.js'

export const SAMPLE_NOW = 1_700_000_000_000

export const sampleIds = [
  'session-paper',
  'msg-question',
  'msg-reply-a',
  'task-reply-a',
  'msg-reply-b',
  'task-reply-b',
]

const snapshot = {
  model: 'deepseek-flash' as const,
  protocol: 'messages' as const,
  baseUrl: 'https://api.deepseek.com',
  reasoningEffort: 'high' as const,
  thinking: true,
  search: false,
}

export const sendTurn: SendTurn = {
  type: 'send',
  commandId: 'cmd-paper-send',
  sessionId: null,
  parentId: null,
  content: '这篇论文的主要结论是什么？',
  now: SAMPLE_NOW,
  ...snapshot,
}

export const sendResult: CommandResult = {
  commandId: 'cmd-paper-send',
  sessionId: 'session-paper',
  questionId: 'msg-question',
  replyId: 'msg-reply-a',
  taskId: 'task-reply-a',
  revision: 1,
  duplicate: false,
}

export const partialEvents: MessageStreamEvent[] = [
  { type: 'message_start', message: { id: 'svc-paper-1', model: 'deepseek-flash' } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '论文结论是' } },
  { type: 'ping' },
]

export const partialText = '论文结论是'
export const revisionAfterPartial = 4

export const stopTurn: StopTurn = {
  type: 'stop',
  commandId: 'cmd-paper-stop',
  sessionId: 'session-paper',
  taskId: 'task-reply-a',
  now: SAMPLE_NOW,
}

export const stopResult: CommandResult = {
  commandId: 'cmd-paper-stop',
  sessionId: 'session-paper',
  questionId: 'msg-question',
  replyId: 'msg-reply-a',
  taskId: 'task-reply-a',
  revision: 5,
  duplicate: false,
}

export const rerunTurn: RerunTurn = {
  type: 'rerun',
  commandId: 'cmd-paper-rerun',
  sessionId: 'session-paper',
  questionId: 'msg-question',
  now: SAMPLE_NOW,
  ...snapshot,
  model: 'deepseek-v4-pro',
}

export const rerunResult: CommandResult = {
  commandId: 'cmd-paper-rerun',
  sessionId: 'session-paper',
  questionId: 'msg-question',
  replyId: 'msg-reply-b',
  taskId: 'task-reply-b',
  revision: 6,
  duplicate: false,
}
