import type { MessageParam, TextBlockParam, InlineImage } from '../api/types.js'
import { parseAssetBytes } from '../project/parsers.js'
import type { FileAttachment, UserMessage } from './types.js'

export const localFileReferences = (message: UserMessage): UserMessage => ({
  ...message,
  files: message.files.map((file) => ({ ...file, serverId: 'local:' + file.id })),
})

export async function embedFiles(
  messages: MessageParam[],
  files: FileAttachment[],
  load: (id: string) => Promise<Blob | undefined>,
  vision: boolean,
  signal: AbortSignal
) {
  const originals = new Map(files.map((f) => ['local:' + f.id, f]))
  const cached = new Map<string, InlineImage | TextBlockParam>()
  let bytes = 0
  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      continue
    }
    for (const [index, part] of message.content.entries()) {
      if (part.type !== 'image' && part.type !== 'document') {
        continue
      }
      signal.throwIfAborted()
      const f = originals.get(part.source.file_id)
      if (!f) {
        throw new Error('Attachment original unavailable')
      }
      let block = cached.get(f.id)
      if (!block) {
        const blob = await load(f.id)
        if (!blob) {
          throw new Error('Missing file: ' + f.name)
        }
        bytes += blob.size
        if (bytes > 32 * 1024 * 1024) {
          throw new Error('Attachments exceed 32 MiB per request')
        }
        const data = new Uint8Array(await blob.arrayBuffer())
        if (f.isImage) {
          if (!vision) {
            throw new Error('此模型未启用图片输入 / Image input is not enabled for this model')
          }
          const mime = blob.type || f.mimeType
          if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) {
            throw new Error('Unsupported image format: ' + f.name)
          }
          let binary = ''
          for (let offset = 0; offset < data.length; offset += 16384) {
            binary += String.fromCharCode(...data.subarray(offset, offset + 16384))
          }
          block = { type: 'inline_image', mime, data: btoa(binary) }
        } else {
          const parsed = parseAssetBytes(f.id, f.name, f.mimeType, data)
          const content = parsed.chunks.map((chunk) => chunk.text).join('\n')
          if (!content) {
            throw new Error(parsed.parseNotice ?? 'No readable text: ' + f.name)
          }
          block = {
            type: 'text',
            text:
              f.name +
              '\n' +
              content.slice(0, 64000) +
              (content.length > 64000 ? '\n[内容已截断 / truncated]' : ''),
          }
        }
        cached.set(f.id, block)
      }
      message.content[index] = block
    }
  }
}
