import type { Root, RootContent } from 'mdast'
import { toMdAst } from './parse.js'
import type { Source } from '../chat/view.js'

type Options = { sources: Source[] | undefined; disableLink: boolean }

/** Reuse completed top-level blocks. Keep two blocks open so an incomplete
 * list marker, setext underline, table delimiter or fence can change shape. */
export function createStreamingParser() {
  let source = ''
  let offset = 0
  let stable: RootContent[] = []
  let previousOptions: Options | undefined
  return (input: string, options: Options, loading: boolean): Root => {
    const reset = !input.startsWith(source) || options.sources !== previousOptions?.sources ||
      options.disableLink !== previousOptions?.disableLink
    if (reset) {
      offset = 0
      stable = []
    }
    source = input
    previousOptions = options
    // Definitions can change references earlier in the document. Use the full
    // grammar for these documents and for the authoritative final rendering.
    if (!loading || input.includes(']:') || input.includes('\\[') || input.includes('\\]')) {
      offset = 0
      stable = []
      return toMdAst(input, options)
    }
    const tail = input.slice(offset)
    const parsed = toMdAst(tail, options)
    const children = stable.concat(parsed.children)
    const count = parsed.children.length - 2
    const boundary = count > 0 ? parsed.children[count]?.position?.start.offset : undefined
    if (boundary !== undefined) {
      const lineStart = tail.lastIndexOf('\n', boundary - 1) + 1
      const previousEnd = parsed.children[count - 1]?.position?.end.offset
      if (lineStart > 0 && previousEnd !== undefined && previousEnd <= lineStart &&
          /^\s*$/.test(tail.slice(previousEnd, boundary))) {
        stable = children.slice(0, stable.length + count)
        offset += lineStart
      }
    }
    return { type: 'root', children }
  }
}
