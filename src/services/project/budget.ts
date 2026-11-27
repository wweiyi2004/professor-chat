import { estimateTokens } from './parsers.js'
import type {
  BudgetMessage,
  ContextBudgetInput,
  MemoryEntry,
  ParsedChunk,
  TurnContextPlan,
} from './types.js'

const scoreTerms = (text: string, queryTerms: readonly string[]): number => {
  if (queryTerms.length === 0) {
    return 0
  }
  const lower = text.toLowerCase()
  let score = 0
  for (const term of queryTerms) {
    if (lower.includes(term)) {
      score += 1
    }
  }
  return score
}

export const tokenizeQuery = (query: string): string[] => {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) {
    return []
  }
  const tokens = new Set<string>()
  for (const part of trimmed.split(/[\s,.;:!?/\\()[\]{}"']+/).filter(Boolean)) {
    tokens.add(part)
    if (part.length >= 2 && /[\u4e00-\u9fff]/.test(part)) {
      for (let i = 0; i < part.length - 1; i += 1) {
        tokens.add(part.slice(i, i + 2))
      }
    }
  }
  return [...tokens]
}

const summarizeDroppedHistory = (
  dropped: readonly BudgetMessage[],
  budgetTokens: number
): string | null => {
  if (dropped.length === 0 || budgetTokens <= 16) {
    return null
  }
  const maxChars = Math.max(80, Math.floor(budgetTokens * 2.8))
  const lines: string[] = ['[Temporary Context Summary]']
  for (const msg of dropped) {
    const label = msg.role === 'user' ? 'User' : 'Assistant'
    const compact = msg.text.replace(/\s+/g, ' ').trim().slice(0, 140)
    if (compact) {
      lines.push(`- ${label}: ${compact}`)
    }
  }
  const joined = lines.join('\n')
  return joined.length <= maxChars ? joined : `${joined.slice(0, Math.max(24, maxChars - 3))}...`
}

/**
 * Allocates turn tokens inside `maxContextTokens - reservedOutputTokens`.
 *
 * Priority order:
 * 1. Effective session/project instruction
 * 2. Confirmed memories (strictly scoped by caller to global + active project)
 * 3. Current user prompt
 * 4. Explicitly selected chunks, then other asset chunks ranked by relevance
 * 5. Visible conversation branch from most recent backwards; overflow is temporarily
 *    summarized for this turn only without mutating persisted messages.
 */
export const planTurnContextBudget = (input: ContextBudgetInput): TurnContextPlan => {
  const totalBudget = Math.max(256, Math.floor(input.maxContextTokens))
  const reservedOutputTokens = Math.min(
    Math.floor(totalBudget * 0.5),
    Math.max(64, Math.floor(input.reservedOutputTokens))
  )
  const availableInputTokens = Math.max(128, totalBudget - reservedOutputTokens)
  let remaining = availableInputTokens

  const includedInstruction = input.effectiveInstruction?.trim() || null
  const instructionTokens = includedInstruction ? estimateTokens(includedInstruction) : 0
  remaining = Math.max(0, remaining - instructionTokens)

  const confirmedMemories = input.memories.filter((m) => m.status === 'confirmed')
  const includedMemories: MemoryEntry[] = []
  let memoryTokens = 0
  for (const mem of confirmedMemories) {
    const cost = estimateTokens(`${mem.title}\n${mem.markdown}`)
    if (cost <= remaining) {
      includedMemories.push(mem)
      memoryTokens += cost
      remaining -= cost
    }
  }

  const userTokens = estimateTokens(input.currentUserPrompt)
  remaining = Math.max(0, remaining - userTokens)

  // Reserve room for history when adding relevant chunks. Explicit selections may use that space.
  const queryTerms = tokenizeQuery(input.preferredAssetQuery ?? input.currentUserPrompt)
  const chunkOrder = new Map((input.priorityAssetChunkIds ?? []).map((id, index) => [id, index]))
  const allChunks: ParsedChunk[] = []
  for (const asset of input.selectedAssets) {
    for (const chunk of asset.chunks) {
      allChunks.push(chunk)
    }
  }

  const rankedChunks = allChunks
    .map((chunk, idx) => ({
      chunk,
      idx,
      priority: chunkOrder.get(chunk.id) ?? Number.POSITIVE_INFINITY,
      relevance: scoreTerms(`${chunk.heading ?? ''}\n${chunk.text}`, queryTerms),
    }))
    .sort((a, b) => a.priority - b.priority || b.relevance - a.relevance || a.idx - b.idx)

  const historyReserve = input.historyMessages.length > 0 ? Math.floor(remaining * 0.4) : 0
  let assetBudget = Math.max(0, remaining - historyReserve)
  const includedAssetChunks: ParsedChunk[] = []
  let assetTokens = 0
  for (const item of rankedChunks) {
    const explicitlySelected = chunkOrder.has(item.chunk.id)
    if (item.chunk.tokenEstimate <= (explicitlySelected ? remaining : assetBudget)) {
      includedAssetChunks.push(item.chunk)
      assetTokens += item.chunk.tokenEstimate
      assetBudget = Math.max(0, assetBudget - item.chunk.tokenEstimate)
      remaining -= item.chunk.tokenEstimate
    }
  }

  // Recent-first selection from visible branch history, reserving summary space on overflow
  const totalHistoryTokens = input.historyMessages.reduce(
    (sum, msg) => sum + estimateTokens(msg.text),
    0
  )
  const needsCompression = totalHistoryTokens > remaining
  const summaryAllowance =
    needsCompression && remaining >= 64
      ? Math.min(180, Math.max(36, Math.floor(remaining * 0.25)))
      : 0
  let historyRemaining = Math.max(0, remaining - summaryAllowance)

  const keptReversed: BudgetMessage[] = []
  const dropped: BudgetMessage[] = []
  let historyTokens = 0
  let overflowed = false

  for (let i = input.historyMessages.length - 1; i >= 0; i -= 1) {
    const msg = input.historyMessages[i]
    if (overflowed) {
      dropped.unshift(msg)
      continue
    }
    const cost = estimateTokens(msg.text)
    if (cost <= historyRemaining) {
      keptReversed.push(msg)
      historyTokens += cost
      historyRemaining -= cost
    } else {
      overflowed = true
      dropped.unshift(msg)
    }
  }

  const includedHistory = keptReversed.reverse()
  let temporarySummary: string | null = null
  let compressed = false
  if (dropped.length > 0) {
    compressed = true
    temporarySummary = summarizeDroppedHistory(dropped, summaryAllowance + historyRemaining)
    if (temporarySummary) {
      historyTokens += estimateTokens(temporarySummary)
    }
  }

  return {
    totalBudget,
    reservedOutputTokens,
    availableInputTokens,
    instructionTokens,
    memoryTokens,
    assetTokens,
    historyTokens,
    userTokens,
    compressed,
    droppedHistoryMessages: dropped.length,
    includedInstruction,
    includedMemories,
    includedAssetChunks,
    includedHistory,
    temporarySummary,
    currentUserPrompt: input.currentUserPrompt,
  }
}
