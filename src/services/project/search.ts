import { getVisibleMessages } from '../chat/branches.js'
import type { Session } from '../chat/types.js'
import { tokenizeQuery } from './budget.js'
import { formatLocatorLabel } from './parsers.js'
import type {
  MemoryEntry,
  OutlineNode,
  ProjectAsset,
  ProjectSessionMeta,
  SearchHit,
} from './types.js'

const getMessagePlainText = (message: Session['messages'][number]): string => {
  if (message.role === 'user') {
    return message.content
  }
  return message.blocks
    .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text' && !b.isTemplate)
    .map((b) => b.text)
    .join('\n')
}

const extractSnippet = (
  text: string,
  query: string,
  terms: readonly string[],
  radius = 90
): string => {
  const lower = text.toLowerCase()
  const lowerQuery = query.trim().toLowerCase()
  let pos = lowerQuery ? lower.indexOf(lowerQuery) : -1
  if (pos < 0) {
    for (const term of terms) {
      pos = lower.indexOf(term)
      if (pos >= 0) {
        break
      }
    }
  }
  if (pos < 0) {
    return text.trim().slice(0, radius * 2)
  }
  const start = Math.max(0, pos - Math.floor(radius * 0.6))
  const end = Math.min(text.length, pos + Math.max(lowerQuery.length, 20) + radius)
  const prefix = start > 0 ? '...' : ''
  const suffix = end < text.length ? '...' : ''
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`
}

const scoreText = (haystack: string, phrase: string, terms: readonly string[]): number => {
  const lower = haystack.toLowerCase()
  let score = 0
  if (phrase && lower.includes(phrase)) {
    score += 12
  }
  for (const term of terms) {
    if (lower.includes(term)) {
      score += 3
    }
  }
  return score
}

export type WorkspaceSearchScope = {
  /** undefined/'all' searches everything; specific string restricts strictly to that projectId; null restricts to standalone sessions/assets. */
  projectId?: string | null | 'all'
  limit?: number
}

/**
 * Full-text search across sessions, parsed asset chunks, and confirmed memories.
 * Enforces strict project isolation when `scope.projectId` is a concrete projectId or null.
 */
export const searchWorkspace = (
  query: string,
  data: {
    sessions: readonly Session[]
    sessionMeta: ReadonlyMap<string, ProjectSessionMeta>
    assets: readonly ProjectAsset[]
    memories: readonly MemoryEntry[]
  },
  scope: WorkspaceSearchScope = {}
): SearchHit[] => {
  const phrase = query.trim().toLowerCase()
  const terms = tokenizeQuery(query)
  if (!phrase && terms.length === 0) {
    return []
  }

  const projectMatches = (ownerProjectId: string | null): boolean => {
    if (scope.projectId === undefined || scope.projectId === 'all') {
      return true
    }
    return ownerProjectId === scope.projectId
  }

  const hits: SearchHit[] = []

  for (const session of data.sessions) {
    const meta = data.sessionMeta.get(session.id)
    const ownerProjectId = meta?.projectId ?? null
    if (!projectMatches(ownerProjectId)) {
      continue
    }
    const visibleIds = new Set(getVisibleMessages(session).map((m) => m.id))
    for (const msg of session.messages) {
      const body = getMessagePlainText(msg)
      const score = scoreText(`${session.title}\n${body}`, phrase, terms)
      if (score <= 0) {
        continue
      }
      const isVisible = visibleIds.has(msg.id)
      hits.push({
        id: `hit:msg:${session.id}:${msg.id}`,
        kind: 'message',
        score: score + (isVisible ? 1 : 0),
        projectId: ownerProjectId,
        sessionId: session.id,
        messageId: msg.id,
        branchState: isVisible ? 'visible' : 'alternate',
        title: session.title || 'Untitled session',
        snippet: extractSnippet(body || session.title, phrase, terms),
      })
    }
  }

  for (const asset of data.assets) {
    if (!projectMatches(asset.projectId)) {
      continue
    }
    if (asset.chunks.length === 0) {
      const metaScore = scoreText(asset.name, phrase, terms)
      if (metaScore > 0) {
        hits.push({
          id: `hit:asset:${asset.id}:meta`,
          kind: 'asset',
          score: metaScore,
          projectId: asset.projectId,
          assetId: asset.id,
          assetName: asset.name,
          title: asset.name,
          snippet: asset.parseNotice ?? asset.name,
        })
      }
      continue
    }
    for (const chunk of asset.chunks) {
      const score = scoreText(`${asset.name}\n${chunk.heading ?? ''}\n${chunk.text}`, phrase, terms)
      if (score <= 0) {
        continue
      }
      hits.push({
        id: `hit:chunk:${chunk.id}`,
        kind: 'asset',
        score,
        projectId: asset.projectId,
        assetId: asset.id,
        assetName: asset.name,
        locator: chunk.locator,
        title: formatLocatorLabel(asset.name, chunk.locator),
        snippet: extractSnippet(chunk.text, phrase, terms),
      })
    }
  }

  for (const memory of data.memories) {
    if (memory.status !== 'confirmed') {
      continue
    }
    const visibleToProject =
      scope.projectId === undefined ||
      scope.projectId === 'all' ||
      memory.scope === 'global' ||
      memory.projectId === scope.projectId
    if (!visibleToProject) {
      continue
    }
    const score = scoreText(`${memory.title}\n${memory.markdown}`, phrase, terms)
    if (score <= 0) {
      continue
    }
    hits.push({
      id: `hit:mem:${memory.id}`,
      kind: 'memory',
      score,
      projectId: memory.projectId,
      memoryId: memory.id,
      title: memory.title,
      snippet: extractSnippet(memory.markdown, phrase, terms),
    })
  }

  const limit = Math.max(1, scope.limit ?? 40)
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}

/** Builds a hierarchical/flat navigable outline of headings across the visible branch of a session. */
export const buildSessionOutline = (session: Session): OutlineNode[] => {
  const visible = getVisibleMessages(session)
  const nodes: OutlineNode[] = []
  let turnIndex = 0

  for (const msg of visible) {
    if (msg.role === 'user') {
      turnIndex += 1
      const title = msg.content.replace(/\s+/g, ' ').trim().slice(0, 72) || `Turn ${turnIndex}`
      nodes.push({
        id: `${session.id}#q-${msg.id}`,
        messageId: msg.id,
        title: `Q${turnIndex}: ${title}`,
        level: 1,
        children: [],
      })
      continue
    }

    const parent = nodes[nodes.length - 1]
    const text = getMessagePlainText(msg)
    for (const line of text.split('\n')) {
      const heading = line.match(/^(#{1,4})\s+(.+?)\s*$/)
      if (!heading) {
        continue
      }
      const child: OutlineNode = {
        id: `${session.id}#h-${msg.id}-${parent ? parent.children.length : nodes.length}`,
        messageId: msg.id,
        title: heading[2].trim(),
        level: heading[1].length + (parent ? 1 : 0),
        children: [],
      }
      if (parent) {
        parent.children.push(child)
      } else {
        nodes.push(child)
      }
    }
  }

  return nodes
}
