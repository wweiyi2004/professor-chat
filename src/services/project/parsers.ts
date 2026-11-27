import { strFromU8, unzipSync, unzlibSync } from 'fflate'
import type {
  AssetKind,
  AssetLocator,
  OutlineNode,
  ParsedAssetResult,
  ParsedChunk,
  SheetLocator,
} from './types.js'

const MAX_CHUNK_CHARS = 1600
const MAX_XML_ENTRY_BYTES = 16 * 1024 * 1024
const MAX_PDF_STREAMS = 512

export const estimateTokens = (text: string): number => {
  if (!text) {
    return 0
  }
  let cjkCount = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1
    }
  }
  const otherCount = text.length - cjkCount
  return Math.max(1, Math.ceil(cjkCount * 1.15 + otherCount / 3.6))
}

export const formatLocator = (locator: AssetLocator): string => {
  switch (locator.kind) {
    case 'pdf': {
      const pageLabel =
        locator.pageEnd && locator.pageEnd > locator.page
          ? `p.${locator.page}-${locator.pageEnd}`
          : `p.${locator.page}`
      return locator.section
        ? `${pageLabel}, ${locator.section}`
        : pageLabel
    }
    case 'sheet':
      return `${locator.sheetName} L${locator.rowStart}-${locator.rowEnd}`
    case 'slide':
      return locator.title
        ? `Slide ${locator.slide}: ${locator.title}`
        : `Slide ${locator.slide}`
    case 'text':
      return locator.section
        ? `${locator.section}, L${locator.lineStart}-${locator.lineEnd}`
        : `L${locator.lineStart}-${locator.lineEnd}`
  }
}

export const formatLocatorLabel = (assetName: string, locator: AssetLocator): string =>
  `${assetName} (${formatLocator(locator)})`

export const detectAssetKind = (fileName: string, mimeType: string): AssetKind => {
  const ext = fileName.includes('.') ? (fileName.split('.').pop()?.toLowerCase() ?? '') : ''
  const mime = mimeType.toLowerCase()
  if (ext === 'pdf' || mime === 'application/pdf') {
    return 'pdf'
  }
  if (ext === 'docx') {
    return 'docx'
  }
  if (ext === 'xlsx') {
    return 'xlsx'
  }
  if (ext === 'pptx') {
    return 'pptx'
  }
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') {
    return 'markdown'
  }
  if (
    mime.startsWith('image/') ||
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'].includes(ext)
  ) {
    return 'image'
  }
  if (
    mime.startsWith('text/') ||
    [
      'txt',
      'csv',
      'tsv',
      'json',
      'yaml',
      'yml',
      'toml',
      'xml',
      'html',
      'htm',
      'ts',
      'tsx',
      'js',
      'jsx',
      'py',
      'rs',
      'java',
      'kt',
      'c',
      'cpp',
      'h',
      'css',
      'sql',
      'tex',
      'bib',
      'log',
    ].includes(ext)
  ) {
    return 'text'
  }
  return 'binary'
}

const decodeXmlEntities = (raw: string): string =>
  raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/g, '&')

const buildChunk = (
  assetId: string,
  chunkIndex: number,
  text: string,
  locator: AssetLocator,
  heading?: string
): ParsedChunk => ({
  id: `${assetId}#chunk-${chunkIndex}`,
  assetId,
  chunkIndex,
  heading,
  text: text.trim(),
  tokenEstimate: estimateTokens(text.trim()),
  locator,
})

const splitIntoBoundedBlocks = (text: string, maxChars = MAX_CHUNK_CHARS): string[] => {
  const cleaned = text.trim()
  if (!cleaned) {
    return []
  }
  if (cleaned.length <= maxChars) {
    return [cleaned]
  }
  const parts: string[] = []
  let start = 0
  while (start < cleaned.length) {
    let end = Math.min(cleaned.length, start + maxChars)
    if (end < cleaned.length) {
      const newlineBreak = cleaned.lastIndexOf('\n', end)
      if (newlineBreak > start + Math.floor(maxChars * 0.45)) {
        end = newlineBreak
      }
    }
    parts.push(cleaned.slice(start, end).trim())
    start = end
    while (start < cleaned.length && cleaned[start] === '\n') {
      start += 1
    }
  }
  return parts.filter(Boolean)
}

const parsePlainTextOrMarkdown = (
  assetId: string,
  content: string,
  isMarkdown: boolean
): ParsedAssetResult => {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const outline: OutlineNode[] = []
  const chunks: ParsedChunk[] = []
  let currentSection: string | undefined
  let sectionStartLine = 1
  let buffer: string[] = []
  let chunkIndex = 0

  const flush = (endLine: number) => {
    const joined = buffer.join('\n').trim()
    if (!joined) {
      buffer = []
      return
    }
    const parts = splitIntoBoundedBlocks(joined)
    for (const part of parts) {
      chunks.push(
        buildChunk(
          assetId,
          chunkIndex,
          part,
          {
            kind: 'text',
            lineStart: sectionStartLine,
            lineEnd: endLine,
            section: currentSection,
          },
          currentSection
        )
      )
      chunkIndex += 1
    }
    buffer = []
  }

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1
    const line = lines[i]
    const mdHeading = isMarkdown ? line.match(/^(#{1,6})\s+(.+?)\s*$/) : null
    if (mdHeading) {
      if (buffer.length > 0) {
        flush(lineNum - 1)
      }
      currentSection = mdHeading[2].trim()
      sectionStartLine = lineNum
      outline.push({
        id: `${assetId}#outline-${outline.length}`,
        assetId,
        title: currentSection,
        level: mdHeading[1].length,
        locator: {
          kind: 'text',
          lineStart: lineNum,
          lineEnd: lineNum,
          section: currentSection,
        },
        children: [],
      })
      buffer.push(line)
      continue
    }

    buffer.push(line)
    if (buffer.join('\n').length >= MAX_CHUNK_CHARS) {
      flush(lineNum)
      sectionStartLine = lineNum + 1
    }
  }

  flush(Math.max(1, lines.length))

  return {
    kind: isMarkdown ? 'markdown' : 'text',
    parseStatus: chunks.length > 0 ? 'ready' : 'error',
    parseNotice: chunks.length > 0 ? undefined : 'Document is empty.',
    chunks,
    outline,
  }
}

const stripHtmlTags = (html: string): string =>
  decodeXmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<(h[1-6])[^>]*>([\s\S]*?)<\/\1>/gi, (_, tag: string, inner: string) => {
        const level = Number.parseInt(tag.slice(1), 10)
        return `\n${'#'.repeat(Math.min(6, Math.max(1, level)))} ${inner.replace(/<[^>]+>/g, ' ').trim()}\n`
      })
      .replace(/<\/?(p|div|li|tr|br|section|article|header|footer|blockquote)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )

const readZipTextEntry = (
  entries: Record<string, Uint8Array>,
  entryPath: string
): string | null => {
  const data = entries[entryPath]
  if (!data) {
    return null
  }
  if (data.byteLength > MAX_XML_ENTRY_BYTES) {
    throw new Error(`Archive entry ${entryPath} exceeds XML inspection cap`)
  }
  return strFromU8(data)
}

const parseDocx = (assetId: string, bytes: Uint8Array): ParsedAssetResult => {
  const entries = unzipSync(bytes)
  const docXml = readZipTextEntry(entries, 'word/document.xml')
  if (!docXml) {
    return {
      kind: 'docx',
      parseStatus: 'error',
      parseNotice: 'Missing word/document.xml inside DOCX archive.',
      chunks: [],
      outline: [],
    }
  }

  const lines: string[] = []
  const paragraphs = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? []
  for (const para of paragraphs) {
    const styleMatch = para.match(/<w:pStyle\s+w:val="([^"]+)"/)
    const styleVal = styleMatch?.[1] ?? ''
    const runs = [...para.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) =>
      decodeXmlEntities(m[1])
    )
    const text = runs.join('').trim()
    if (!text) {
      continue
    }
    const headingLevelMatch = styleVal.match(/Heading(\d)/i) ?? styleVal.match(/^\s*([1-6])\s*$/)
    if (headingLevelMatch) {
      const level = Math.min(6, Math.max(1, Number.parseInt(headingLevelMatch[1], 10)))
      lines.push(`${'#'.repeat(level)} ${text}`)
    } else {
      lines.push(text)
    }
  }

  if (lines.length === 0) {
    const fallbackRuns = [...docXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) =>
      decodeXmlEntities(m[1]).trim()
    )
    const fallback = fallbackRuns.filter(Boolean).join(' ').trim()
    if (fallback) {
      lines.push(fallback)
    }
  }

  const parsed = parsePlainTextOrMarkdown(assetId, lines.join('\n'), true)
  return {
    ...parsed,
    kind: 'docx',
    parseNotice: parsed.chunks.length > 0 ? undefined : 'DOCX contains no extractable text.',
  }
}

const parseSharedStrings = (xml: string | null): string[] => {
  if (!xml) {
    return []
  }
  const list: string[] = []
  for (const si of xml.matchAll(/<si\b[\s\S]*?<\/si>/g)) {
    const text = [...si[0].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((m) => decodeXmlEntities(m[1]))
      .join('')
    list.push(text)
  }
  return list
}

const columnRefToIndex = (cellRef: string): number => {
  const letters = cellRef.replace(/[^A-Za-z]/g, '').toUpperCase()
  let col = 0
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return Math.max(0, col - 1)
}

const parseXlsx = (assetId: string, bytes: Uint8Array): ParsedAssetResult => {
  const entries = unzipSync(bytes)
  const workbookXml = readZipTextEntry(entries, 'xl/workbook.xml')
  const relsXml = readZipTextEntry(entries, 'xl/_rels/workbook.xml.rels')
  if (!workbookXml) {
    return {
      kind: 'xlsx',
      parseStatus: 'error',
      parseNotice: 'Missing xl/workbook.xml inside XLSX archive.',
      chunks: [],
      outline: [],
    }
  }

  const sharedStrings = parseSharedStrings(readZipTextEntry(entries, 'xl/sharedStrings.xml'))
  const targetByRelId = new Map<string, string>()
  if (relsXml) {
    for (const rel of relsXml.matchAll(/<Relationship\b([^>]+)\/?>/g)) {
      const attrs = rel[1]
      const id = attrs.match(/Id="([^"]+)"/)?.[1]
      const target = attrs.match(/Target="([^"]+)"/)?.[1]
      if (id && target) {
        const normalized = target.startsWith('/')
          ? target.slice(1)
          : target.startsWith('xl/')
            ? target
            : `xl/${target}`
        targetByRelId.set(id, normalized)
      }
    }
  }

  const sheetEntries: { name: string; path: string; index: number }[] = []
  for (const match of workbookXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
    const attrs = match[1]
    const name = decodeXmlEntities(
      attrs.match(/name="([^"]+)"/)?.[1] ?? `Sheet${sheetEntries.length + 1}`
    )
    const rid = attrs.match(/r:id="([^"]+)"/)?.[1]
    const resolved =
      (rid ? targetByRelId.get(rid) : undefined) ??
      `xl/worksheets/sheet${sheetEntries.length + 1}.xml`
    sheetEntries.push({ name, path: resolved, index: sheetEntries.length })
  }

  const chunks: ParsedChunk[] = []
  const outline: OutlineNode[] = []
  let chunkIndex = 0

  for (const sheet of sheetEntries) {
    const xml = readZipTextEntry(entries, sheet.path)
    if (!xml) {
      continue
    }
    const rows: { rowNum: number; line: string }[] = []
    for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rowNumStr = rowMatch[1].match(/r="(\d+)"/)?.[1]
      const rowNum = rowNumStr ? Number.parseInt(rowNumStr, 10) : rows.length + 1
      const cells: string[] = []
      for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const cellAttrs = cellMatch[1]
        const body = cellMatch[2]
        const ref = cellAttrs.match(/r="([^"]+)"/)?.[1] ?? ''
        const cellType = cellAttrs.match(/t="([^"]+)"/)?.[1] ?? ''
        const colIdx = ref ? columnRefToIndex(ref) : cells.length
        while (cells.length < colIdx) {
          cells.push('')
        }
        let value = ''
        if (cellType === 'inlineStr') {
          value = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
            .map((m) => decodeXmlEntities(m[1]))
            .join('')
        } else {
          const rawV = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? ''
          if (cellType === 's') {
            const idx = Number.parseInt(rawV, 10)
            value = Number.isFinite(idx) ? (sharedStrings[idx] ?? '') : ''
          } else if (cellType === 'b') {
            value = rawV === '1' ? 'TRUE' : 'FALSE'
          } else {
            value = decodeXmlEntities(rawV)
          }
        }
        cells[colIdx] = value.replace(/\r?\n/g, ' ').trim()
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push({ rowNum, line: cells.join('\t') })
      }
    }

    if (rows.length === 0) {
      continue
    }

    const firstLocator: SheetLocator = {
      kind: 'sheet',
      sheetName: sheet.name,
      sheetIndex: sheet.index,
      rowStart: rows[0].rowNum,
      rowEnd: rows[rows.length - 1].rowNum,
    }
    outline.push({
      id: `${assetId}#outline-sheet-${sheet.index}`,
      assetId,
      title: sheet.name,
      level: 1,
      locator: firstLocator,
      children: [],
    })

    let batch: { rowNum: number; line: string }[] = []
    let batchChars = 0
    const flushRows = () => {
      if (batch.length === 0) {
        return
      }
      const header = `# ${sheet.name}`
      const text = `${header}\n${batch.map((r) => `R${r.rowNum}: ${r.line}`).join('\n')}`
      chunks.push(
        buildChunk(
          assetId,
          chunkIndex,
          text,
          {
            kind: 'sheet',
            sheetName: sheet.name,
            sheetIndex: sheet.index,
            rowStart: batch[0].rowNum,
            rowEnd: batch[batch.length - 1].rowNum,
          },
          sheet.name
        )
      )
      chunkIndex += 1
      batch = []
      batchChars = 0
    }

    for (const row of rows) {
      batch.push(row)
      batchChars += row.line.length + 8
      if (batchChars >= MAX_CHUNK_CHARS) {
        flushRows()
      }
    }
    flushRows()
  }

  return {
    kind: 'xlsx',
    parseStatus: chunks.length > 0 ? 'ready' : 'error',
    parseNotice: chunks.length > 0 ? undefined : 'Workbook contains no readable worksheet cells.',
    chunks,
    outline,
  }
}

const parsePptx = (assetId: string, bytes: Uint8Array): ParsedAssetResult => {
  const entries = unzipSync(bytes)
  const slidePaths = Object.keys(entries)
    .map((key) => {
      const m = key.match(/^ppt\/slides\/slide(\d+)\.xml$/i)
      return m ? { path: key, slide: Number.parseInt(m[1], 10) } : null
    })
    .filter((x): x is { path: string; slide: number } => x !== null)
    .sort((a, b) => a.slide - b.slide)

  if (slidePaths.length === 0) {
    return {
      kind: 'pptx',
      parseStatus: 'error',
      parseNotice: 'No slide XML entries found in PPTX archive.',
      chunks: [],
      outline: [],
    }
  }

  const chunks: ParsedChunk[] = []
  const outline: OutlineNode[] = []
  let chunkIndex = 0

  for (const item of slidePaths) {
    const xml = readZipTextEntry(entries, item.path)
    if (!xml) {
      continue
    }
    const paragraphs: string[] = []
    for (const para of xml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)) {
      const text = [...para[0].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
        .map((m) => decodeXmlEntities(m[1]))
        .join('')
        .trim()
      if (text) {
        paragraphs.push(text)
      }
    }
    if (paragraphs.length === 0) {
      continue
    }
    const title = paragraphs[0].slice(0, 80)
    const locator: AssetLocator = {
      kind: 'slide',
      slide: item.slide,
      title,
    }
    outline.push({
      id: `${assetId}#outline-slide-${item.slide}`,
      assetId,
      title: `Slide ${item.slide}: ${title}`,
      level: 1,
      locator,
      children: [],
    })
    for (const part of splitIntoBoundedBlocks(paragraphs.join('\n'))) {
      chunks.push(buildChunk(assetId, chunkIndex, part, locator, title))
      chunkIndex += 1
    }
  }

  return {
    kind: 'pptx',
    parseStatus: chunks.length > 0 ? 'ready' : 'error',
    parseNotice: chunks.length > 0 ? undefined : 'Slides contain no extractable text.',
    chunks,
    outline,
  }
}

const decodePdfLiteralString = (input: string): string => {
  let out = ''
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    i += 1
    if (i >= input.length) {
      break
    }
    const next = input[i]
    if (next === 'n') {
      out += '\n'
    } else if (next === 'r') {
      out += '\r'
    } else if (next === 't') {
      out += '\t'
    } else if (next === 'b' || next === 'f') {
      out += ' '
    } else if (next >= '0' && next <= '7') {
      let oct = next
      for (
        let k = 0;
        k < 2 && i + 1 < input.length && input[i + 1] >= '0' && input[i + 1] <= '7';
        k += 1
      ) {
        i += 1
        oct += input[i]
      }
      out += String.fromCharCode(Number.parseInt(oct, 8))
    } else {
      out += next
    }
  }
  return out
}

const decodePdfHexString = (hexRaw: string): string => {
  const hex = hexRaw.replace(/\s+/g, '')
  if (hex.length < 2) {
    return ''
  }
  const padded = hex.length % 2 === 0 ? hex : `${hex}0`
  if (
    padded.startsWith('FEFF') ||
    (padded.length >= 4 && padded.length % 4 === 0 && padded.slice(0, 2) === '00')
  ) {
    let utf16 = ''
    for (let i = padded.startsWith('FEFF') ? 4 : 0; i + 3 < padded.length; i += 4) {
      const code = Number.parseInt(padded.slice(i, i + 4), 16)
      if (code >= 0x20 || code === 0x0a) {
        utf16 += String.fromCharCode(code)
      }
    }
    return utf16
  }
  let ascii = ''
  for (let i = 0; i + 1 < padded.length; i += 2) {
    const byte = Number.parseInt(padded.slice(i, i + 2), 16)
    if (byte >= 0x20 && byte <= 0x7e) {
      ascii += String.fromCharCode(byte)
    } else if (byte === 0x0a || byte === 0x0d) {
      ascii += '\n'
    }
  }
  return ascii
}

const extractTextFromPdfStream = (streamText: string): string => {
  const pieces: string[] = []
  let i = 0
  while (i < streamText.length) {
    const ch = streamText[i]
    if (ch === '(') {
      let depth = 1
      let raw = ''
      i += 1
      while (i < streamText.length && depth > 0) {
        const cur = streamText[i]
        if (cur === '\\' && i + 1 < streamText.length) {
          raw += cur + streamText[i + 1]
          i += 2
          continue
        }
        if (cur === '(') {
          depth += 1
        } else if (cur === ')') {
          depth -= 1
          if (depth === 0) {
            i += 1
            break
          }
        }
        raw += cur
        i += 1
      }
      const after = streamText.slice(i, i + 16)
      if (/^\s*(?:\]|Tj|'|")/i.test(after) || pieces.length > 0) {
        const decoded = decodePdfLiteralString(raw).trim()
        if (decoded) {
          pieces.push(decoded)
        }
      }
      continue
    }
    if (ch === '<' && streamText[i + 1] !== '<') {
      const close = streamText.indexOf('>', i + 1)
      if (close > i) {
        const hex = streamText.slice(i + 1, close)
        if (/^[0-9a-fA-F\s]+$/.test(hex)) {
          const after = streamText.slice(close + 1, close + 16)
          if (/^\s*(?:\]|Tj|'|")/i.test(after)) {
            const decoded = decodePdfHexString(hex).trim()
            if (decoded) {
              pieces.push(decoded)
            }
          }
        }
        i = close + 1
        continue
      }
    }
    i += 1
  }
  return pieces.join(' ').replace(/\s+/g, ' ').trim()
}

const indexOfAscii = (buf: Uint8Array, needle: string, fromIndex: number): number => {
  const first = needle.charCodeAt(0)
  outer: for (let i = fromIndex; i <= buf.length - needle.length; i += 1) {
    if (buf[i] !== first) {
      continue
    }
    for (let j = 1; j < needle.length; j += 1) {
      if (buf[i + j] !== needle.charCodeAt(j)) {
        continue outer
      }
    }
    return i
  }
  return -1
}

const bytesToByteString = (bytes: Uint8Array): string => {
  const parts: string[] = []
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)))
  }
  return parts.join('')
}

const parsePdfObjects = (
  bytes: Uint8Array
): Map<number, { dict: string; streamBytes: Uint8Array | null }> => {
  const latin1 = bytesToByteString(bytes)
  const objects = new Map<number, { dict: string; streamBytes: Uint8Array | null }>()
  const objHeaderRegex = /(\d+)\s+\d+\s+obj\b/g
  for (const match of latin1.matchAll(objHeaderRegex)) {
    const objId = Number.parseInt(match[1], 10)
    const startIdx = (match.index ?? 0) + match[0].length
    const endObjIdx = latin1.indexOf('endobj', startIdx)
    if (endObjIdx < 0) {
      continue
    }
    const rawSlice = latin1.slice(startIdx, endObjIdx)
    const streamRel = rawSlice.indexOf('stream')
    if (streamRel >= 0 && rawSlice.indexOf('<<') < streamRel) {
      const dict = rawSlice.slice(0, streamRel)
      let streamStart = startIdx + streamRel + 6
      if (bytes[streamStart] === 0x0d && bytes[streamStart + 1] === 0x0a) {
        streamStart += 2
      } else if (bytes[streamStart] === 0x0a || bytes[streamStart] === 0x0d) {
        streamStart += 1
      }
      const endStreamPos = indexOfAscii(bytes, 'endstream', streamStart)
      if (endStreamPos >= streamStart && endStreamPos <= startIdx + (endObjIdx - startIdx)) {
        let streamEnd = endStreamPos
        while (
          streamEnd > streamStart &&
          (bytes[streamEnd - 1] === 0x0a || bytes[streamEnd - 1] === 0x0d)
        ) {
          streamEnd -= 1
        }
        objects.set(objId, {
          dict,
          streamBytes: bytes.subarray(streamStart, streamEnd),
        })
        continue
      }
    }
    objects.set(objId, { dict: rawSlice, streamBytes: null })
  }
  return objects
}

const parsePdf = (assetId: string, bytes: Uint8Array): ParsedAssetResult => {
  const header = strFromU8(bytes.subarray(0, Math.min(bytes.length, 16)))
  if (!header.startsWith('%PDF-')) {
    return {
      kind: 'pdf',
      parseStatus: 'error',
      parseNotice: 'File does not start with a %PDF- header.',
      chunks: [],
      outline: [],
    }
  }

  const objects = parsePdfObjects(bytes)
  const pageEntries: { pageNumber: number; contentIds: number[] }[] = []

  for (const [, obj] of objects) {
    if (/\/Type\s*\/Page\b(?!s)/.test(obj.dict)) {
      const contentIds: number[] = []
      const arrMatch = obj.dict.match(/\/Contents\s*\[([^\]]+)\]/)
      if (arrMatch) {
        for (const ref of arrMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
          contentIds.push(Number.parseInt(ref[1], 10))
        }
      } else {
        const singleMatch = obj.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/)
        if (singleMatch) {
          contentIds.push(Number.parseInt(singleMatch[1], 10))
        }
      }
      pageEntries.push({ pageNumber: pageEntries.length + 1, contentIds })
    }
  }

  const chunks: ParsedChunk[] = []
  const outline: OutlineNode[] = []
  let chunkIndex = 0
  let streamsScanned = 0

  const decodeContentStream = (objId: number): string => {
    const streamObj = objects.get(objId)
    if (!streamObj?.streamBytes || streamsScanned >= MAX_PDF_STREAMS) {
      return ''
    }
    streamsScanned += 1
    let rawStream = streamObj.streamBytes
    if (
      /\/Filter\s*\/FlateDecode\b/.test(streamObj.dict) ||
      /\/FlateDecode\b/.test(streamObj.dict)
    ) {
      try {
        rawStream = unzlibSync(rawStream)
      } catch {
        return ''
      }
    }
    const decoded = bytesToByteString(rawStream)
    return extractTextFromPdfStream(decoded)
  }

  if (pageEntries.length > 0) {
    for (const page of pageEntries) {
      const text = page.contentIds.map(decodeContentStream).filter(Boolean).join('\n').trim()
      if (!text) {
        continue
      }
      const firstLine = text.split('\n')[0]?.slice(0, 72)
      const locator: AssetLocator = {
        kind: 'pdf',
        page: page.pageNumber,
        section: firstLine,
      }
      outline.push({
        id: `${assetId}#outline-page-${page.pageNumber}`,
        assetId,
        title: `Page ${page.pageNumber}${firstLine ? `: ${firstLine}` : ''}`,
        level: 1,
        locator,
        children: [],
      })
      for (const part of splitIntoBoundedBlocks(text)) {
        chunks.push(buildChunk(assetId, chunkIndex, part, locator, firstLine))
        chunkIndex += 1
      }
    }
  } else {
    let syntheticPage = 1
    for (const [objId, obj] of objects) {
      if (!obj.streamBytes) {
        continue
      }
      const text = decodeContentStream(objId)
      if (!text) {
        continue
      }
      const locator: AssetLocator = { kind: 'pdf', page: syntheticPage }
      for (const part of splitIntoBoundedBlocks(text)) {
        chunks.push(buildChunk(assetId, chunkIndex, part, locator))
        chunkIndex += 1
      }
      syntheticPage += 1
    }
  }

  if (chunks.length === 0) {
    return {
      kind: 'pdf',
      parseStatus: pageEntries.length > 0 ? 'image-only' : 'error',
      parseNotice:
        pageEntries.length > 0
          ? 'PDF pages contain no searchable text layer (scanned or image-only PDF).'
          : 'Unable to extract readable text streams from PDF.',
      chunks: [],
      outline: [],
    }
  }

  return {
    kind: 'pdf',
    parseStatus: 'ready',
    chunks,
    outline,
  }
}

export const parseAssetBytes = (
  assetId: string,
  fileName: string,
  mimeType: string,
  bytes: Uint8Array
): ParsedAssetResult => {
  const kind = detectAssetKind(fileName, mimeType)
  try {
    switch (kind) {
      case 'pdf':
        return parsePdf(assetId, bytes)
      case 'docx':
        return parseDocx(assetId, bytes)
      case 'xlsx':
        return parseXlsx(assetId, bytes)
      case 'pptx':
        return parsePptx(assetId, bytes)
      case 'markdown':
        return parsePlainTextOrMarkdown(assetId, strFromU8(bytes), true)
      case 'text': {
        const lower = fileName.toLowerCase()
        const raw = strFromU8(bytes)
        const normalized =
          lower.endsWith('.html') || lower.endsWith('.htm') ? stripHtmlTags(raw) : raw
        return parsePlainTextOrMarkdown(
          assetId,
          normalized,
          lower.endsWith('.html') || lower.endsWith('.htm')
        )
      }
      case 'image':
        return {
          kind: 'image',
          parseStatus: 'ready',
          parseNotice: 'Image asset stored as original binary.',
          chunks: [],
          outline: [],
        }
      case 'binary':
        return {
          kind: 'binary',
          parseStatus: 'unsupported',
          parseNotice: 'Binary format has no built-in text extractor.',
          chunks: [],
          outline: [],
        }
    }
  } catch (err) {
    return {
      kind,
      parseStatus: 'error',
      parseNotice: err instanceof Error ? err.message : String(err),
      chunks: [],
      outline: [],
    }
  }
}
