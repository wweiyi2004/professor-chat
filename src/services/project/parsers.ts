import { strFromU8, unzipSync } from 'fflate'
import { ACCEPT_FILE_EXTS } from '../uploadExts.js'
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
export const PARSER_VERSION = 2

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'svgz', 'ico', 'xbm', 'dib', 'pjp', 'tif', 'pjpeg', 'avif', 'apng', 'tiff', 'jfif'])
const binaryExtensions = new Set(['doc', 'ppt', 'epub', 'mobi', 'chm', 'odt', 'ods', 'odp', 'rtf', 'db', 'sqlite', 'sqlite3', 'exe', 'dll', 'ttf', 'woff', 'woff2', 'a', 'lib', 'o', 'so'])
const knownTextExtensions = new Set(ACCEPT_FILE_EXTS.filter((ext) => !imageExtensions.has(ext) && !binaryExtensions.has(ext)))

export function decodeDocumentText(bytes: Uint8Array): string {
  let encoding = 'utf-8'
  if (bytes[0] === 0xff && bytes[1] === 0xfe) { encoding = 'utf-16le' }
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { encoding = 'utf-16be' }
  let text: string
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes) }
  catch { throw Error('无法识别文本编码，请将文件另存为 UTF-8 或带 BOM 的 UTF-16。 / Save this text as UTF-8 or UTF-16 with a byte-order mark.') }
  if (text.includes('\0')) { throw Error('文本含二进制数据或缺少编码标记。 / Binary data or missing text encoding marker.') }
  return text
}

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
  if (ext === 'xlsx' || ext === 'xls') {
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
    imageExtensions.has(ext)
  ) {
    return 'image'
  }
  if (
    mime.startsWith('text/') || knownTextExtensions.has(ext) ||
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
  let bufferedChars = 0
  let chunkIndex = 0

  const flush = (endLine: number) => {
    bufferedChars = 0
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
      bufferedChars = line.length
      continue
    }

    bufferedChars += line.length + (buffer.length ? 1 : 0)
    buffer.push(line)
    if (bufferedChars >= MAX_CHUNK_CHARS) {
      flush(lineNum)
      sectionStartLine = lineNum + 1
    }
  }

  flush(Math.max(1, lines.length))

  return {
    kind: isMarkdown ? 'markdown' : 'text',
    parseStatus: chunks.length > 0 ? 'ready' : 'error',
    parseNotice: chunks.length > 0 ? undefined : '文件没有可读取的文字。 / The file contains no readable text.',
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

export const inlineImageMime = (name: string): string | null => {
  const ext = name.split('.').at(-1)?.toLowerCase()
  switch (ext) {
    case 'png': return 'image/png'
    case 'jpg': case 'jpeg': case 'jfif': return 'image/jpeg'
    case 'gif': return 'image/gif'
    case 'webp': return 'image/webp'
    default: return null
  }
}

function readOfficeEntries(bytes: Uint8Array, accept: (path: string) => boolean) {
  let total = 0
  return unzipSync(bytes, { filter: (entry) => {
    if (!accept(entry.name)) {return false}
    total += entry.originalSize
    if (total > 64 * 1024 * 1024 || (/\.(?:xml|rels)$/i.test(entry.name) && entry.originalSize > MAX_XML_ENTRY_BYTES)) {
      throw Error('解压后的文档过大，请拆分文件。 / Document exceeds the unpacked size limit. Split the file.')
    }
    return true
  } })
}

const parseDocx = (assetId: string, bytes: Uint8Array, includeImages: boolean): ParsedAssetResult => {
  const entries = readOfficeEntries(bytes, (path) => path === 'word/document.xml' || path === 'word/_rels/document.xml.rels')
  const docXml = readZipTextEntry(entries, 'word/document.xml')
  if (!docXml) {
    return {
      kind: 'docx',
      parseStatus: 'error',
      parseNotice: '缺少 Word 主文档，文件可能损坏。 / The main Word document is missing.',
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

  const relationships = readZipTextEntry(entries, 'word/_rels/document.xml.rels') ?? ''
  const paths = new Map<string, string>()
  for (const rel of relationships.matchAll(/<Relationship\b([^>]+)>/g)) {
    const attrs = rel[1]
    if (!/\bType=["'][^"']*\/image["']/.test(attrs) || /\bTargetMode=["']External["']/i.test(attrs)) {continue}
    const id = attrs.match(/\bId=["']([^"']+)["']/)?.[1]
    const target = attrs.match(/\bTarget=["']([^"']+)["']/)?.[1]
    if (!id || !target) {continue}
    const url = new URL(decodeXmlEntities(target), 'https://office.invalid/word/document.xml')
    if (url.origin === 'https://office.invalid' && url.pathname.startsWith('/word/media/')) {
      paths.set(id, decodeURIComponent(url.pathname.slice(1)))
    }
  }
  const referenced = new Set<string>()
  for (const match of docXml.matchAll(/<(?:[\w.-]+:)?(?:blip|imagedata|svgBlip)\b[^>]*?\b(?:r:embed|r:id)=["']([^"']+)["']/g)) {
    const path = paths.get(match[1])
    if (path) {referenced.add(path)}
  }
  const pictureEntries = includeImages && referenced.size
    ? readOfficeEntries(bytes, (path) => referenced.has(path) && !!inlineImageMime(path))
    : {}
  const embeddedImages = [...referenced].map((path) => ({
    name: path.slice(path.lastIndexOf('/') + 1), mime: inlineImageMime(path), bytes: pictureEntries[path],
  }))
  const parsed = parsePlainTextOrMarkdown(assetId, lines.join('\n'), true)
  return {
    ...parsed,
    kind: 'docx',
    embeddedImages,
    parseStatus: parsed.chunks.length ? 'ready' : referenced.size ? 'image-only' : 'error',
    parseNotice: parsed.chunks.length ? undefined : '文档没有可读取文字。 / The document contains no extractable text.',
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

function appendSheetRows(assetId: string, sheet: {name: string; index: number}, rows: {rowNum: number; line: string}[], chunks: ParsedChunk[], outline: OutlineNode[]): void {
  if (rows.length === 0) {
    return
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
        chunks.length,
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

async function parseLegacyWorkbook(assetId: string, bytes: Uint8Array): Promise<ParsedAssetResult> {
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(bytes, { type: 'array', cellHTML: false })
  const chunks: ParsedChunk[] = []
  const outline: OutlineNode[] = []
  for (const [index, name] of workbook.SheetNames.entries()) {
    const cells = new Map<number, string[]>()
    for (const [ref, cell] of Object.entries(workbook.Sheets[name])) {
      if (ref.startsWith('!') || !cell || cell.v === undefined) {continue}
      const { r, c } = XLSX.utils.decode_cell(ref)
      const row = cells.get(r) ?? []
      row[c] = XLSX.utils.format_cell(cell).replace(/\r?\n/g, ' ')
      cells.set(r, row)
    }
    const rows = [...cells].sort(([a], [b]) => a - b).map(([rowIndex, values]) => ({rowNum: rowIndex + 1, line: values.join('\t')}))
    appendSheetRows(assetId, { index, name }, rows, chunks, outline)
  }
  return { kind: 'xlsx', parseStatus: chunks.length ? 'ready' : 'error', chunks, outline,
    parseNotice: chunks.length ? undefined : '工作簿没有可读取单元格。 / This workbook contains no readable cells.' }
}

const parseXlsx = (assetId: string, bytes: Uint8Array): ParsedAssetResult => {
  const entries = readOfficeEntries(bytes, (path) => /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/i.test(path))
  const workbookXml = readZipTextEntry(entries, 'xl/workbook.xml')
  const relsXml = readZipTextEntry(entries, 'xl/_rels/workbook.xml.rels')
  if (!workbookXml) {
    return {
      kind: 'xlsx',
      parseStatus: 'error',
      parseNotice: '缺少工作簿，文件可能损坏。 / The workbook entry is missing.',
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

    appendSheetRows(assetId, sheet, rows, chunks, outline)
  }

  return {
    kind: 'xlsx',
    parseStatus: chunks.length > 0 ? 'ready' : 'error',
    parseNotice: chunks.length > 0 ? undefined : '工作簿没有可读取单元格。 / This workbook contains no readable cells.',
    chunks,
    outline,
  }
}

const parsePptx = (assetId: string, bytes: Uint8Array): ParsedAssetResult => {
  const entries = readOfficeEntries(bytes, (path) => /^ppt\/slides\/slide\d+\.xml$/i.test(path))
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
      parseNotice: '没有找到幻灯片。 / No slides found in the presentation.',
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
    parseNotice: chunks.length > 0 ? undefined : '幻灯片没有可读取文字层。 / Slides contain no extractable text.',
    chunks,
    outline,
  }
}

const parsePdf = async (assetId: string, bytes: Uint8Array): Promise<ParsedAssetResult> => {
  const { readPdfPages } = await import('./pdfText.js')
  const pages = await readPdfPages(bytes)
  const chunks: ParsedChunk[] = []
  const outline: OutlineNode[] = []
  for (const [index, text] of pages.entries()) {
    if (!text) {continue}
    const section = text.split('\n', 1)[0].slice(0, 72)
    const locator: AssetLocator = { kind: 'pdf', page: index + 1, section }
    outline.push({ id: `${assetId}#outline-page-${index + 1}`, assetId, title: section, level: 1, locator, children: [] })
    for (const part of splitIntoBoundedBlocks(text)) {
      chunks.push(buildChunk(assetId, chunks.length, part, locator, section))
    }
  }
  const emptyPages = pages.length - outline.length
  return { kind: 'pdf', parseStatus: chunks.length ? 'ready' : 'image-only', pages: pages.length, chunks, outline,
    parseNotice: emptyPages ? `${emptyPages} 页无可读取文字层。 / ${emptyPages} page(s) have no extractable text.` : undefined }
}

export const parseAssetBytes = async (
  assetId: string,
  fileName: string,
  mimeType: string,
  bytes: Uint8Array,
  forModel = false
): Promise<ParsedAssetResult> => {
  const kind = detectAssetKind(fileName, mimeType)
  try {
    switch (kind) {
      case 'pdf':
        return await parsePdf(assetId, bytes)
      case 'docx':
        return parseDocx(assetId, bytes, forModel)
      case 'xlsx':
        return /\.xls$/i.test(fileName) ? await parseLegacyWorkbook(assetId, bytes) : parseXlsx(assetId, bytes)
      case 'pptx':
        return parsePptx(assetId, bytes)
      case 'markdown':
      case 'text': {
        const lower = fileName.toLowerCase()
        const raw = decodeDocumentText(bytes)
        const normalized =
          lower.endsWith('.html') || lower.endsWith('.htm') ? stripHtmlTags(raw) : raw
        const parsed = parsePlainTextOrMarkdown(assetId, normalized, kind === 'markdown' || lower.endsWith('.html') || lower.endsWith('.htm'))
        if (forModel) {parsed.fullText = normalized}
        return parsed
      }
      case 'image':
        return {
          kind: 'image',
          parseStatus: 'ready',
          parseNotice: '已保存图片原件。 / Original image saved.',
          chunks: [],
          outline: [],
        }
      case 'binary':
        return {
          kind: 'binary',
          parseStatus: 'unsupported',
          parseNotice: '此格式没有本地文字解析器。 / Binary format has no built-in text extractor.',
          chunks: [],
          outline: [],
        }
    }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err)
    const notice = err instanceof Error && err.name === 'PasswordException'
      ? '文档受密码保护，请提供可读取的副本。 / This document is password protected. Provide an unlocked copy.'
      : raw.includes(' / ') ? raw : `文件解析失败，请检查原件。 / Could not read the document: ${raw}`
    return {
      kind,
      parseStatus: 'error',
      parseNotice: notice,
      chunks: [],
      outline: [],
    }
  }
}
