import { questionText } from '../chat/types.js'
import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { getVisibleMessages } from '../chat/branches.js'
import type { AssistantMessage, Session } from '../chat/types.js'
import { formatLocatorLabel } from './parsers.js'
import type { AssetCitationRef, BranchExportOptions, ProjectAsset } from './types.js'

const resolveSourceMarkers = (
  markdown: string,
  resolve: (marker: string, sourceNumber?: string, assetId?: string, chunkIndex?: string) => string
) => {
  const replacements: { offset: number; length: number; result: string }[] = []
  const visit = (node: Nodes) => {
    if (node.type === 'text' && node.position) {
      const { start, end } = node.position
      if (start.offset === undefined) {
        return
      }
      const offset = start.offset
      const raw = markdown.slice(offset, end.offset)
      for (const match of raw.matchAll(/(?<!\\)\[(?:P(\d+)|cite:([A-Za-z0-9._:-]+)(?:#chunk-(\d+))?)\]/g)) {
        const [marker, sourceNumber, assetId, chunkIndex] = match
        const result = resolve(marker, sourceNumber, assetId, chunkIndex)
        if (result !== marker) {
          replacements.push({ offset: offset + match.index, length: marker.length, result })
        }
      }
    } else if ('children' in node && node.type !== 'linkReference') {
      node.children.forEach(visit)
    }
  }
  visit(fromMarkdown(markdown))
  let result = markdown
  for (const { offset, length, result: replacement } of replacements.reverse()) {
    result = result.slice(0, offset) + replacement + result.slice(offset + length)
  }
  return result
}

const sourceLabels = (reply: AssistantMessage, assets: readonly ProjectAsset[]) => {
  const byAssetId = new Map(assets.map((asset) => [asset.id, asset]))
  return (sourceNumber?: string, assetId?: string, chunkIndex?: string) => {
    const source = reply.turnContext?.sources[Number(sourceNumber) - 1]
    if (source) {
      return formatLocatorLabel(source.name, source.locator)
    }
    const asset = assetId && byAssetId.get(assetId)
    if (!asset) {
      return null
    }
    const chunk = asset.chunks.find((item) => item.chunkIndex === Number(chunkIndex ?? '0')) ?? asset.chunks[0]
    return chunk ? formatLocatorLabel(asset.name, chunk.locator) : asset.name
  }
}

export const formatAssistantSourceReferences = (
  markdown: string,
  reply: AssistantMessage,
  assets: readonly ProjectAsset[] = []
): string => {
  const getLabel = sourceLabels(reply, assets)
  return resolveSourceMarkers(markdown, (marker, sourceNumber, assetId, chunkIndex) => {
    const label = getLabel(sourceNumber, assetId, chunkIndex)
    return label ? `[${label}]` : marker
  })
}

const collectAssistantCitations = (
  reply: AssistantMessage,
  assets: readonly ProjectAsset[],
  firstCitationNumber: number
): { body: string; footnotes: string[] } => {
  const footnotes: string[] = []
  const textParts: string[] = []
  const getLabel = sourceLabels(reply, assets)
  let citationCounter = firstCitationNumber

  for (const block of reply.blocks) {
    if (block.type !== 'text' || block.isTemplate) {
      continue
    }
    textParts.push(block.text)
    if (block.citations) {
      for (const cite of block.citations) {
        citationCounter += 1
        const matchedAsset = cite.title ? assets.find((a) => a.name === cite.title) : undefined
        const resolvedTitle = matchedAsset?.name ?? cite.title ?? cite.url
        const citedText = cite.cited_text.trim()
        const quote = citedText ? ` — "${citedText.slice(0, 140)}"` : ''
        footnotes.push(`[${citationCounter}] ${resolvedTitle} (${cite.url})${quote}`)
      }
    }
  }

  const rawBody = textParts.join('\n\n')
  const renderedBody = resolveSourceMarkers(
    rawBody,
    (full, sourceNumber, assetId, chunkIndex) => {
      const label = getLabel(sourceNumber, assetId, chunkIndex)
      if (!label) {
        return full
      }
      citationCounter += 1
      footnotes.push(`[${citationCounter}] ${label}`)
      return `[${citationCounter}]`
    }
  )

  return { body: renderedBody, footnotes }
}

/**
 * Exports ONLY the active visible branch (`getVisibleMessages`) as clean Markdown.
 * Alternate branches and secrets/credentials are never exported.
 */
export const exportBranchToMarkdown = (
  session: Session,
  options: BranchExportOptions = {}
): string => {
  const visible = getVisibleMessages(session)
  const assets = options.assets ?? []
  const lines: string[] = [`# ${session.title || 'Professor Chat Conversation'}`]

  if (options.includeMetadata !== false) {
    if (options.projectName) {
      lines.push(`- Project: ${options.projectName}`)
    }
    if (options.effectiveInstruction?.trim()) {
      lines.push(`- Effective instruction: ${options.effectiveInstruction.trim()}`)
    }
    lines.push(`- Exported branch messages: ${visible.length}`)
  }

  const allFootnotes: string[] = []

  for (const msg of visible) {
    lines.push('')
    if (msg.role === 'user') {
      lines.push('## User')
      lines.push('')
      const question = questionText(msg).trim()
      if (question) {
        lines.push(question)
      }
      if (msg.files.length > 0) {
        lines.push('')
        lines.push(`Attachments: ${msg.files.map((f) => `\`${f.name}\``).join(', ')}`)
      }
      continue
    }

    const modelLabel = msg.model ? ` (${msg.model})` : ''
    lines.push(`## Assistant${modelLabel}`)
    lines.push('')
    const { body, footnotes } = collectAssistantCitations(msg, assets, allFootnotes.length)
    if (body.trim()) {
      lines.push(body.trim())
    } else if (msg.status === 'error') {
      lines.push(`> Interrupted/Error: ${msg.error?.message ?? 'unknown error'}`)
    }
    if (footnotes.length > 0) {
      allFootnotes.push(...footnotes)
    }
  }

  if (allFootnotes.length > 0) {
    lines.push('', '---', '### Sources', '')
    for (const note of allFootnotes) {
      lines.push(`- ${note}`)
    }
  }

  return lines.join('\n')
}

export const buildAssetCitationRefs = (
  asset: ProjectAsset,
  chunkIndexes?: readonly number[]
): AssetCitationRef[] => {
  const targetChunks =
    chunkIndexes && chunkIndexes.length > 0
      ? asset.chunks.filter((c) => chunkIndexes.includes(c.chunkIndex))
      : asset.chunks.slice(0, 1)

  return targetChunks.map((chunk, idx) => ({
    index: idx + 1,
    assetId: asset.id,
    assetName: asset.name,
    locator: chunk.locator,
    label: formatLocatorLabel(asset.name, chunk.locator),
    excerpt: chunk.text.slice(0, 220),
  }))
}
