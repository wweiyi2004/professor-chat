import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from '../src/components/markdown/Markdown.js'

export function renderReading(content: string) {
  return renderToStaticMarkup(
    <Markdown content={content} loading={false} cacheKey="sampling" disableLink />
  )
}
