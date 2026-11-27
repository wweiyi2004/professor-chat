import assert from 'node:assert/strict'
import { getReplyText } from '../chat/reply.js'
import type { AssistantMessage } from '../chat/types.js'
import {
  applyCommand,
  applyReplyEvent,
  emptyCore,
  nextRevisionAction,
  readSnapshot,
  recoverGenerating,
  revisionNotices,
  visibleMessages,
  type CoreState,
  type IdSource,
} from './commands.js'
import {
  partialEvents,
  partialText,
  rerunResult,
  rerunTurn,
  revisionAfterPartial,
  sampleIds,
  sendResult,
  sendTurn,
  stopResult,
  stopTurn,
} from './sample.js'

const idsFrom = (values: readonly string[]): IdSource => {
  let index = 0
  return () => {
    const id = values[index]
    index += 1
    if (id === undefined) {
      throw new Error('sample id source exhausted')
    }
    return id
  }
}

const assistant = (state: CoreState, sessionId: string, replyId: string): AssistantMessage => {
  const message = state.sessions[sessionId]?.messages.find((item) => item.id === replyId)
  if (!message || message.role !== 'assistant') {
    throw new Error(`missing reply ${replyId}`)
  }
  return message
}

const delivered = () => {
  const ids = idsFrom(sampleIds)
  const sent = applyCommand(emptyCore(), sendTurn, ids)
  if (!sent.ok) {
    throw new Error(sent.error)
  }
  assert.deepEqual(sent.result, sendResult)
  assert.deepEqual(revisionNotices(emptyCore(), sent.state), [
    { sessionId: sendResult.sessionId, revision: 1, replyId: sendResult.replyId },
  ])
  const repeated = applyCommand(sent.state, sendTurn, ids)
  if (!repeated.ok) {
    throw new Error(repeated.error)
  }
  assert.deepEqual(repeated.result, { ...sendResult, duplicate: true })
  assert.equal(repeated.state, sent.state)
  let streaming = sent.state
  for (const event of partialEvents) {
    streaming = applyReplyEvent(streaming, sendResult.taskId, event, sendTurn.now)
  }
  assert.equal(streaming.revisions[sendResult.sessionId], revisionAfterPartial)
  assert.equal(
    getReplyText(assistant(streaming, sendResult.sessionId, sendResult.replyId)),
    partialText
  )
  return { ids, streaming }
}

const run = () => {
  const { ids, streaming } = delivered()
  const stopped = applyCommand(streaming, stopTurn, ids)
  assert.equal(stopped.ok, true)
  if (!stopped.ok) {
    return
  }
  assert.deepEqual(stopped.result, stopResult)
  const stoppedReply = assistant(stopped.state, sendResult.sessionId, sendResult.replyId)
  assert.equal(stoppedReply.status, 'stopped')
  assert.equal(getReplyText(stoppedReply), partialText)
  const stoppedAgain = applyCommand(stopped.state, stopTurn, ids)
  assert.equal(stoppedAgain.ok, true)
  if (!stoppedAgain.ok) {
    return
  }
  assert.equal(stoppedAgain.state, stopped.state)
  assert.equal(stoppedAgain.result.duplicate, true)
  assert.equal(
    applyReplyEvent(stopped.state, sendResult.taskId, partialEvents[2], sendTurn.now),
    stopped.state
  )

  const rerun = applyCommand(stopped.state, rerunTurn, ids)
  assert.equal(rerun.ok, true)
  if (!rerun.ok) {
    return
  }
  assert.deepEqual(rerun.result, rerunResult)
  const session = rerun.state.sessions[sendResult.sessionId]
  assert.ok(session)
  assert.deepEqual(
    visibleMessages(session).map((message) => message.id),
    [sendResult.questionId, rerunResult.replyId]
  )
  const original = assistant(rerun.state, sendResult.sessionId, sendResult.replyId)
  const nextReply = assistant(rerun.state, sendResult.sessionId, rerunResult.replyId)
  assert.equal(original.status, 'stopped')
  assert.equal(getReplyText(original), partialText)
  assert.equal(original.model, 'deepseek-flash')
  assert.equal(nextReply.model, 'deepseek-v4-pro')
  assert.equal(nextReply.status, 'pending')
  const rerunAgain = applyCommand(rerun.state, rerunTurn, ids)
  assert.equal(rerunAgain.ok, true)
  if (!rerunAgain.ok) {
    return
  }
  assert.equal(rerunAgain.state, rerun.state)
  assert.equal(rerunAgain.state.sessions[sendResult.sessionId]?.messages.length, 3)

  const recovered = recoverGenerating(streaming, sendTurn.now)
  const recoveredReply = assistant(recovered, sendResult.sessionId, sendResult.replyId)
  assert.equal(recoveredReply.status, 'error')
  assert.equal(recoveredReply.error?.kind, 'interrupted')
  assert.equal(getReplyText(recoveredReply), partialText)
  assert.equal(recovered.revisions[sendResult.sessionId], revisionAfterPartial + 1)
  assert.equal(recovered.tasks[sendResult.taskId]?.status, 'settled')
  assert.equal(recoverGenerating(recovered, sendTurn.now), recovered)

  const snapshot = readSnapshot(stopped.state, sendResult.sessionId)
  assert.deepEqual(snapshot && { sessionId: snapshot.sessionId, revision: snapshot.revision }, {
    sessionId: sendResult.sessionId,
    revision: stopResult.revision,
  })
  assert.equal(nextRevisionAction(4, 4, 4), 'ignore')
  assert.equal(nextRevisionAction(4, 4, 5), 'apply')
  assert.equal(nextRevisionAction(4, 5, 6), 'apply')
  assert.equal(nextRevisionAction(4, 5, 7), 'resync')
  assert.equal(nextRevisionAction(4, 6, 6), 'ignore')
}

run()
