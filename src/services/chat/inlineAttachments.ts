import type { FileBlockParam, InlineImage, MessageParam, TextBlockParam } from '../api/types.js'
import type { ModelCapabilities } from '../modelServices.js'
import { detectAssetKind, inlineImageMime, parseAssetBytes } from '../project/parsers.js'
import type { ParsedAssetResult } from '../project/types.js'
import type { FileAttachment, UserMessage } from './types.js'

export const localFileReferences = (message: UserMessage): UserMessage => ({
  ...message,
  files: message.files.map((file) => ({ ...file, serverId: 'local:' + file.id })),
})

const MAX_REQUEST_BYTES = 32 * 1024 * 1024
const imageMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const parsedFiles = new WeakMap<Blob, Map<string, Promise<ParsedAssetResult>>>()

export type AttachmentReading = {
  mode: 'original' | 'text' | 'image' | 'unavailable'
  characters: number
  transferBytes: number
  pages: number
  sheets: number
  imagesSent: number
  imagesOmitted: number
  reason?: string
}

type FileCapabilities = Pick<ModelCapabilities, 'attachments' | 'vision' | 'deepSeek'>
const sizeError =
  '本轮附件超过 32 MiB，请拆分或另开对话。 / Attachments exceed 32 MiB for this request. Split the files or start a new chat.'
const result = (mode: AttachmentReading['mode'], reason?: string): AttachmentReading => ({
  mode,
  characters: 0,
  transferBytes: 0,
  pages: 0,
  sheets: 0,
  imagesSent: 0,
  imagesOmitted: 0,
  reason,
})

async function parsedContent(blob: Blob, name: string, mime: string): Promise<ParsedAssetResult> {
  let entries = parsedFiles.get(blob)
  if (!entries) {
    entries = new Map()
    parsedFiles.set(blob, entries)
  }
  const key = JSON.stringify([name, mime])
  let task = entries.get(key)
  if (!task) {
    task = blob
      .arrayBuffer()
      .then((buffer) => parseAssetBytes('attachment', name, mime, new Uint8Array(buffer), true))
    entries.set(key, task)
  }
  return task
}

export async function inspectAttachment(
  blob: Blob,
  name: string,
  mime: string,
  caps: FileCapabilities
): Promise<AttachmentReading> {
  if (!caps.attachments) {
    return result(
      'unavailable',
      '当前模型不接收附件，请切换模型或引用摘录。 / Select a model that accepts attachments or quote an excerpt.'
    )
  }
  if (caps.deepSeek) {
    return result('original')
  }
  if (blob.size > MAX_REQUEST_BYTES) {
    return result('unavailable', sizeError)
  }
  if (detectAssetKind(name, mime) === 'image') {
    if (!caps.vision) {
      return result(
        'unavailable',
        '此模型未启用图片输入，请选择支持看图的模型。 / Select a model with image input enabled.'
      )
    }
    if (!imageMimes.has(mime) && !inlineImageMime(name)) {
      return result(
        'unavailable',
        '请将图片转为 PNG、JPEG、WebP 或 GIF。 / Convert the image to PNG, JPEG, WebP or GIF.'
      )
    }
    return { ...result('image'), imagesSent: 1, transferBytes: blob.size }
  }
  const parsed = await parsedContent(blob, name, mime)
  const media = parsed.embeddedImages ?? []
  const imagesSent = caps.vision
    ? media.filter((image) => image.mime && image.bytes?.length).length
    : 0
  const chars =
    parsed.chunks.length &&
    (parsed.fullText?.length ??
      parsed.chunks.reduce((total, chunk, index) => total + chunk.text.length + (index ? 1 : 0), 0))
  const encoder = new TextEncoder()
  const textBytes =
    parsed.fullText !== undefined
      ? encoder.encode(parsed.fullText).length
      : parsed.chunks.reduce((sum, chunk) => sum + encoder.encode(chunk.text).length + 1, 0)
  const transferBytes =
    textBytes +
    (caps.vision ? media.reduce((sum, image) => sum + (image.bytes?.length ?? 0), 0) : 0)
  if (transferBytes > MAX_REQUEST_BYTES) {
    return result('unavailable', sizeError)
  }
  let reason = parsed.parseNotice
  if (parsed.kind === 'binary') {
    reason =
      '此格式没有本地解析器。请另存为 DOCX、XLSX、PPTX 或纯文本。 / Save this file as DOCX, XLSX, PPTX, or plain text.'
  }
  if (!chars && !imagesSent && media.length) {
    reason =
      '文档只有图片。请选择支持看图的模型或导出图片后上传。 / This document only contains images. Select a vision model or export the pictures.'
  }
  return {
    mode: chars || imagesSent ? 'text' : 'unavailable',
    characters: chars,
    transferBytes,
    imagesSent,
    imagesOmitted: media.length - imagesSent,
    pages: parsed.pages ?? 0,
    sheets: parsed.kind === 'xlsx' ? parsed.outline.length : 0,
    reason,
  }
}

export function describeAttachmentReading(info: AttachmentReading, zh: boolean): string {
  if (info.mode === 'original') {
    return zh ? '发送原件，由服务解析' : 'Original file sent to the service'
  }
  if (info.mode === 'image') {
    return zh ? '发送图片原件' : 'Original image input'
  }
  const parts: string[] = []
  if (info.characters) {
    parts.push(
      zh ? `完整正文 ${info.characters} 字符` : `Full text · ${info.characters} characters`
    )
  }
  if (info.sheets) {
    parts.push(zh ? `${info.sheets} 张有内容的工作表` : `${info.sheets} populated sheets`)
  }
  if (info.pages) {
    parts.push(zh ? `${info.pages} 页` : `${info.pages} pages`)
  }
  if (info.imagesSent) {
    parts.push(
      zh ? `发送 ${info.imagesSent} 张内嵌图片` : `${info.imagesSent} embedded images included`
    )
  }
  if (info.imagesOmitted) {
    parts.push(
      zh
        ? `${info.imagesOmitted} 张内嵌图片未发送`
        : `${info.imagesOmitted} embedded images omitted`
    )
  }
  if (info.reason) {
    const [cn, en] = info.reason.split(' / ')
    parts.push(zh ? cn : (en ?? cn))
  }
  return parts.join(' · ') || (zh ? '没有可读取的内容' : 'No readable content')
}

/** Validate each file individually and inspect it with the selected model's actual input path. */
export async function prepareAttachmentSelection(
  files: readonly File[],
  currentCount: number,
  capabilities: FileCapabilities,
  zh: boolean,
  currentBytes = 0
) {
  const { validateFiles, resolveMimeType } = await import('../attachments.js')
  const accepted: File[] = []
  const problems: string[] = []
  let bytes = currentBytes
  for (const file of files) {
    const invalid = validateFiles([file], currentCount + accepted.length)
    let issue: string | undefined
    let fileBytes = file.size
    if (invalid?.key === 'uploadUnsupportedFormat') {
      issue = zh ? '不支持此文件格式' : 'Unsupported file format'
    }
    if (invalid?.key === 'uploadMaxFiles') {
      issue = zh ? '本轮附件数量已达上限' : 'Attachment count limit reached'
    }
    if (invalid?.key === 'uploadMaxMBSize') {
      issue = zh
        ? `单文件上限 ${invalid.params?.size} MiB`
        : `File limit: ${invalid.params?.size} MiB`
    }
    if (!capabilities.deepSeek && bytes + file.size > MAX_REQUEST_BYTES) {
      issue = zh ? sizeError.split(' / ')[0] : sizeError.split(' / ')[1]
    }
    if (!issue) {
      try {
        const info = await inspectAttachment(file, file.name, resolveMimeType(file), capabilities)
        fileBytes = Math.max(file.size, info.transferBytes)
        if (info.mode === 'unavailable') {
          issue = describeAttachmentReading(info, zh)
        } else if (!capabilities.deepSeek && bytes + fileBytes > MAX_REQUEST_BYTES) {
          issue = describeAttachmentReading(result('unavailable', sizeError), zh)
        }
      } catch (error) {
        issue = error instanceof Error ? error.message : String(error)
      }
    }
    if (issue) {
      problems.push(`${file.name} · ${issue}`)
    } else {
      accepted.push(file)
      bytes += fileBytes
    }
  }
  return { files: accepted, problems }
}

function imageBlock(mime: string, bytes: Uint8Array): InlineImage {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
  }
  return { type: 'inline_image', mime, data: btoa(binary) }
}

type InlinePart = InlineImage | TextBlockParam

/** Expand file references for providers that accept text and image blocks. */
export async function embedFiles(
  messages: MessageParam[],
  files: FileAttachment[],
  load: (id: string) => Promise<Blob | undefined>,
  vision: boolean,
  signal: AbortSignal
) {
  const originals = new Map(files.map((file) => ['local:' + file.id, file]))
  const lastUser = messages.findLast((message) => message.role === 'user')
  const cache = new Map<string, InlinePart[]>()
  const encoder = new TextEncoder()
  let inputBytes = 0
  let expandedBytes = 0
  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      continue
    }
    const expanded: (FileBlockParam | InlinePart)[] = []
    for (const part of message.content) {
      if (part.type !== 'image' && part.type !== 'document') {
        expanded.push(part)
        continue
      }
      signal.throwIfAborted()
      const file = originals.get(part.source.file_id)
      if (!file) {
        throw Error('附件原件不可用 / Attachment original unavailable')
      }
      if (
        (file.isImage || detectAssetKind(file.name, file.mimeType) === 'image') &&
        !vision &&
        message !== lastUser
      ) {
        expanded.push({
          type: 'text',
          text: `[${file.name} · 历史图片未发送，当前模型未启用图片输入 / Earlier image omitted: this model has no image input]`,
        })
        continue
      }
      let blocks = cache.get(file.id)
      if (!blocks) {
        const blob = await load(file.id)
        if (!blob) {
          if (message === lastUser) {
            throw Error('附件原件缺失 / Missing original: ' + file.name)
          }
          expanded.push({
            type: 'text',
            text: `[${file.name} · 本机缺少历史原件 / Earlier attachment original unavailable]`,
          })
          continue
        }
        inputBytes += blob.size
        if (inputBytes > MAX_REQUEST_BYTES) {
          throw Error(sizeError)
        }
        const mime = blob.type || file.mimeType
        const reading = await inspectAttachment(blob, file.name, mime, {
          attachments: true,
          deepSeek: false,
          vision,
        })
        if (reading.mode === 'unavailable') {
          if (message === lastUser) {
            throw Error(file.name + ' · ' + reading.reason)
          }
          expanded.push({ type: 'text', text: `[${file.name} · ${reading.reason}]` })
          continue
        }
        if (expandedBytes + reading.transferBytes > MAX_REQUEST_BYTES) {
          throw Error(sizeError)
        }
        if (reading.mode === 'image') {
          const imageMime = imageMimes.has(mime) ? mime : inlineImageMime(file.name)
          if (!imageMime) {
            throw Error('Unsupported image format: ' + file.name)
          }
          blocks = [imageBlock(imageMime, new Uint8Array(await blob.arrayBuffer()))]
        } else {
          const parsed = await parsedContent(blob, file.name, mime)
          const content = parsed.fullText ?? parsed.chunks.map((chunk) => chunk.text).join('\n')
          const note = reading.imagesOmitted
            ? `\n[${reading.imagesOmitted} embedded images omitted; only the text and supported images are available.]`
            : ''
          blocks = [{ type: 'text', text: file.name + '\n' + content + note }]
          if (vision) {
            for (const picture of parsed.embeddedImages ?? []) {
              if (picture.mime && picture.bytes?.length) {
                blocks.push(
                  { type: 'text', text: `[${file.name} · ${picture.name}]` },
                  imageBlock(picture.mime, picture.bytes)
                )
              }
            }
          }
        }
        cache.set(file.id, blocks)
      }
      for (const block of blocks) {
        expandedBytes +=
          block.type === 'text' ? encoder.encode(block.text).length : block.data.length * 0.75
        if (expandedBytes > MAX_REQUEST_BYTES) {
          throw Error(sizeError)
        }
        expanded.push(block)
      }
    }
    message.content = expanded
  }
}
