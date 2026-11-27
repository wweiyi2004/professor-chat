import type { ApiProtocol, ChatModel, MessageStreamEvent, ReasoningEffort } from '../api/types.js'
import { appendBranch, getVisibleMessages, normalizeSession } from '../chat/branches.js'
import { applyEvent, settleReply } from '../chat/reply.js'
import type { AssistantMessage, Message, Session, UserMessage } from '../chat/types.js'

/** 调用方提供的不透明 ID。同一次成功命令只取它需要的新 ID，重复投递不再取。 */
export type IdSource = () => string

export type SendTurn = {
  type: 'send'
  commandId: string
  /** null 表示这次命令创建会话 */
  sessionId: string | null
  parentId: string | null
  /** 创建新会话时由项目提供。已有会话使用自己的设置。 */
  defaultInstruction?: string
  content: string
  now: number
  model: ChatModel
  protocol: ApiProtocol
  baseUrl: string
  reasoningEffort: ReasoningEffort
  thinking: boolean
  search: boolean
}

export type StopTurn = {
  type: 'stop'
  commandId: string
  sessionId: string
  taskId: string
  now: number
}

/** 在原问题下新增一条回答，记录这次选择的模型快照。 */
export type RerunTurn = {
  type: 'rerun'
  commandId: string
  sessionId: string
  questionId: string
  /** 跨模型重答时传源回答 ID，以复用原指令快照。 */
  sourceReplyId?: string
  now: number
  model: ChatModel
  protocol: ApiProtocol
  baseUrl: string
  reasoningEffort: ReasoningEffort
  thinking: boolean
  search: boolean
}

export type TurnCommand = SendTurn | StopTurn | RerunTurn

export type CommandResult = {
  commandId: string
  sessionId: string
  questionId: string
  replyId: string
  taskId: string
  /** 这条命令提交时的会话修订号，不是之后流式更新的修订号 */
  revision: number
  duplicate: boolean
}

export type CoreError =
  | 'unknown-session'
  | 'unknown-task'
  | 'not-generating'
  | 'busy'
  | 'unknown-question'

type TaskStatus = 'generating' | 'settled'

type TaskRecord = {
  sessionId: string
  replyId: string
  status: TaskStatus
  blockIndexes: Record<string, number>
}

export type CoreState = {
  sessions: Record<string, Session>
  revisions: Record<string, number>
  commands: Record<string, CommandResult>
  tasks: Record<string, TaskRecord>
}

export type CoreOutcome =
  | { ok: true; state: CoreState; result: CommandResult }
  | { ok: false; state: CoreState; error: CoreError }

export type SessionSnapshot = {
  sessionId: string
  revision: number
  session: Session
}

export type SessionNotice = {
  sessionId: string
  revision: number
  replyId: string | null
}

export const emptyCore = (): CoreState => ({
  sessions: {},
  revisions: {},
  commands: {},
  tasks: {},
})

const duplicate = (state: CoreState, commandId: string): CoreOutcome | null => {
  const stored = state.commands[commandId]
  return stored ? { ok: true, state, result: { ...stored, duplicate: true } } : null
}

const sessionIsBusy = (state: CoreState, sessionId: string) =>
  Object.values(state.tasks).some(
    (task) => task.sessionId === sessionId && task.status === 'generating'
  )

const commitSession = (state: CoreState, session: Session): CoreState => ({
  ...state,
  sessions: { ...state.sessions, [session.id]: session },
  revisions: { ...state.revisions, [session.id]: (state.revisions[session.id] ?? 0) + 1 },
})

const remember = (state: CoreState, result: CommandResult): CoreState => ({
  ...state,
  commands: { ...state.commands, [result.commandId]: result },
})

const userMessage = (id: string, content: string, now: number): UserMessage => ({
  id,
  role: 'user',
  content,
  files: [],
  createdAt: now,
})

const assistantMessage = (
  id: string,
  now: number,
  snapshot: Pick<
    SendTurn,
    'model' | 'protocol' | 'baseUrl' | 'reasoningEffort' | 'thinking' | 'search'
  >,
  systemInstruction?: string
): AssistantMessage => ({
  id,
  role: 'assistant',
  createdAt: now,
  model: snapshot.model,
  protocol: snapshot.protocol,
  baseUrl: snapshot.baseUrl,
  reasoningEffort: snapshot.reasoningEffort,
  thinking: snapshot.thinking,
  search: snapshot.search,
  systemInstruction,
  prefix: true,
  status: 'pending',
  blocks: [],
})

const replyOf = (session: Session, replyId: string): AssistantMessage | null => {
  const message = session.messages.find((item) => item.id === replyId)
  return message?.role === 'assistant' ? message : null
}

const replaceReply = (session: Session, reply: AssistantMessage, now: number): Session => ({
  ...session,
  updatedAt: now,
  messages: session.messages.map((message) => (message.id === reply.id ? reply : message)),
})

const applySend = (state: CoreState, command: SendTurn, ids: IdSource): CoreOutcome => {
  if (command.sessionId !== null && !state.sessions[command.sessionId]) {
    return { ok: false, state, error: 'unknown-session' }
  }
  if (command.sessionId !== null && sessionIsBusy(state, command.sessionId)) {
    return { ok: false, state, error: 'busy' }
  }
  const existing = command.sessionId === null ? undefined : state.sessions[command.sessionId]
  if (existing && command.parentId === null && existing.messages.length > 0) {
    return { ok: false, state, error: 'unknown-question' }
  }
  if (
    command.parentId !== null &&
    !existing?.messages.some((message) => message.id === command.parentId)
  ) {
    return { ok: false, state, error: 'unknown-question' }
  }
  const sessionId = command.sessionId ?? ids()
  const base: Session = existing ?? {
    id: sessionId,
    title: '',
    createdAt: command.now,
    updatedAt: command.now,
    messages: [],
    rootMessageId: null,
    systemInstruction: command.defaultInstruction?.trim() || undefined,
  }
  const question = userMessage(ids(), command.content, command.now)
  const reply = assistantMessage(ids(), command.now, command, base.systemInstruction)
  const taskId = ids()
  const session = {
    ...appendBranch(base, command.parentId, [question, reply]),
    updatedAt: command.now,
  }
  const committed = commitSession(state, session)
  const result: CommandResult = {
    commandId: command.commandId,
    sessionId,
    questionId: question.id,
    replyId: reply.id,
    taskId,
    revision: committed.revisions[sessionId] ?? 0,
    duplicate: false,
  }
  return {
    ok: true,
    result,
    state: remember(
      {
        ...committed,
        tasks: {
          ...committed.tasks,
          [taskId]: { sessionId, replyId: reply.id, status: 'generating', blockIndexes: {} },
        },
      },
      result
    ),
  }
}

const applyStop = (state: CoreState, command: StopTurn): CoreOutcome => {
  const task = state.tasks[command.taskId]
  if (!task || task.sessionId !== command.sessionId) {
    return { ok: false, state, error: 'unknown-task' }
  }
  if (task.status !== 'generating') {
    return { ok: false, state, error: 'not-generating' }
  }
  const session = state.sessions[task.sessionId]
  const reply = session ? replyOf(session, task.replyId) : null
  if (!session || !reply) {
    return { ok: false, state, error: 'unknown-task' }
  }
  const settled = settleReply(reply, 'stopped', command.now)
  const committed = commitSession(state, replaceReply(session, settled, command.now))
  const result: CommandResult = {
    commandId: command.commandId,
    sessionId: task.sessionId,
    questionId: reply.parentId ?? '',
    replyId: reply.id,
    taskId: command.taskId,
    revision: committed.revisions[task.sessionId] ?? 0,
    duplicate: false,
  }
  return {
    ok: true,
    result,
    state: remember(
      {
        ...committed,
        tasks: { ...committed.tasks, [command.taskId]: { ...task, status: 'settled' } },
      },
      result
    ),
  }
}

const applyRerun = (state: CoreState, command: RerunTurn, ids: IdSource): CoreOutcome => {
  const stored = state.sessions[command.sessionId]
  if (!stored) {
    return { ok: false, state, error: 'unknown-session' }
  }
  if (sessionIsBusy(state, command.sessionId)) {
    return { ok: false, state, error: 'busy' }
  }
  const session = normalizeSession(stored)
  const question = session.messages.find((message) => message.id === command.questionId)
  if (question?.role !== 'user') {
    return { ok: false, state, error: 'unknown-question' }
  }
  const source = command.sourceReplyId ? replyOf(session, command.sourceReplyId) : null
  if (command.sourceReplyId && source?.parentId !== question.id) {
    return { ok: false, state, error: 'unknown-question' }
  }
  const instruction = source ? source.systemInstruction : session.systemInstruction
  const reply = assistantMessage(ids(), command.now, command, instruction)
  const taskId = ids()
  const next = {
    ...appendBranch(session, question.id, [reply]),
    updatedAt: command.now,
  }
  const committed = commitSession(state, next)
  const result: CommandResult = {
    commandId: command.commandId,
    sessionId: command.sessionId,
    questionId: question.id,
    replyId: reply.id,
    taskId,
    revision: committed.revisions[command.sessionId] ?? 0,
    duplicate: false,
  }
  return {
    ok: true,
    result,
    state: remember(
      {
        ...committed,
        tasks: {
          ...committed.tasks,
          [taskId]: {
            sessionId: command.sessionId,
            replyId: reply.id,
            status: 'generating',
            blockIndexes: {},
          },
        },
      },
      result
    ),
  }
}

/** 同一个 commandId 再次提交时返回第一次的会话、问题和回答 ID，不新增节点，也不提高修订号。 */
export const applyCommand = (
  state: CoreState,
  command: TurnCommand,
  ids: IdSource
): CoreOutcome => {
  const repeated = duplicate(state, command.commandId)
  if (repeated) {
    return repeated
  }
  switch (command.type) {
    case 'send':
      return applySend(state, command, ids)
    case 'stop':
      return applyStop(state, command)
    case 'rerun':
      return applyRerun(state, command, ids)
  }
}

const copyIndexes = (indexes: Record<string, number>) =>
  new Map(Object.entries(indexes).map(([key, value]) => [Number(key), value]))

/**
 * 把一条统一协议事件写入仍在生成的任务。已停止或已结束的任务忽略后续事件。
 * 内容没有变化时不提高修订号。message_stop 把回答标为 done。
 */
export const applyReplyEvent = (
  state: CoreState,
  taskId: string,
  event: MessageStreamEvent,
  now: number
): CoreState => {
  const task = state.tasks[taskId]
  if (!task || task.status !== 'generating') {
    return state
  }
  const session = state.sessions[task.sessionId]
  const reply = session ? replyOf(session, task.replyId) : null
  if (!session || !reply) {
    return state
  }
  if (event.type === 'message_stop') {
    const settled = settleReply(reply, 'done', now)
    const committed = commitSession(state, replaceReply(session, settled, now))
    return {
      ...committed,
      tasks: { ...committed.tasks, [taskId]: { ...task, status: 'settled' } },
    }
  }
  const indexes = copyIndexes(task.blockIndexes)
  const updated = applyEvent(reply, event, now, indexes)
  if (updated === reply) {
    return state
  }
  const committed = commitSession(state, replaceReply(session, updated, now))
  return {
    ...committed,
    tasks: {
      ...committed.tasks,
      [taskId]: { ...task, blockIndexes: Object.fromEntries(indexes) },
    },
  }
}

/** 进程重启：仍在生成的任务标为中断，保留已提交正文，每个受影响会话只提高一次修订号。 */
export const recoverGenerating = (state: CoreState, now: number): CoreState => {
  const generating = Object.entries(state.tasks).filter(([, task]) => task.status === 'generating')
  if (generating.length === 0) {
    return state
  }
  const sessions = { ...state.sessions }
  const tasks = { ...state.tasks }
  const touched = new Set<string>()
  for (const [taskId, task] of generating) {
    const session = sessions[task.sessionId]
    const reply = session ? replyOf(session, task.replyId) : null
    if (session && reply) {
      sessions[task.sessionId] = replaceReply(
        session,
        settleReply(reply, 'error', now, { kind: 'interrupted', message: '' }),
        now
      )
      touched.add(task.sessionId)
    }
    tasks[taskId] = { ...task, status: 'settled' }
  }
  const revisions = { ...state.revisions }
  for (const sessionId of touched) {
    revisions[sessionId] = (revisions[sessionId] ?? 0) + 1
  }
  return { ...state, sessions, tasks, revisions }
}

export const readSnapshot = (state: CoreState, sessionId: string): SessionSnapshot | null => {
  const session = state.sessions[sessionId]
  if (!session) {
    return null
  }
  return { sessionId, revision: state.revisions[sessionId] ?? 0, session }
}

export const revisionNotices = (before: CoreState, after: CoreState): SessionNotice[] => {
  const sessionIds = new Set([...Object.keys(before.sessions), ...Object.keys(after.sessions)])
  const notices: SessionNotice[] = []
  for (const sessionId of sessionIds) {
    const previousRevision = before.revisions[sessionId] ?? 0
    const revision = after.revisions[sessionId] ?? 0
    if (revision === previousRevision) {
      continue
    }
    const previous = new Map(
      (before.sessions[sessionId]?.messages ?? []).map((message) => [message.id, message])
    )
    const changed = (after.sessions[sessionId]?.messages ?? []).filter(
      (message): message is AssistantMessage =>
        message.role === 'assistant' && message !== previous.get(message.id)
    )
    notices.push({
      sessionId,
      revision,
      replyId: changed.length === 1 ? changed[0].id : null,
    })
  }
  return notices
}

/**
 * 订阅者先记住快照修订号，再处理之后的通知。
 * 快照已包含的修订号忽略；比已应用修订号正好加一则应用；出现缺口则重新读取快照。
 */
export const nextRevisionAction = (
  snapshotRevision: number,
  appliedRevision: number,
  eventRevision: number
): 'ignore' | 'apply' | 'resync' => {
  const cursor = Math.max(snapshotRevision, appliedRevision)
  if (eventRevision <= cursor) {
    return 'ignore'
  }
  return eventRevision === cursor + 1 ? 'apply' : 'resync'
}

export const visibleMessages = (session: Session): Message[] => getVisibleMessages(session)
