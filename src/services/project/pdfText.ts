import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'

// PDF.js 5 shares a page-number mapper between documents in the same JS realm.
// Finish and destroy one document before another changes that mapper.
let pendingDocument = Promise.resolve()

export function readPdfPages(bytes: Uint8Array): Promise<string[]> {
  const pages = pendingDocument.then(() => extractPdfPages(bytes))
  pendingDocument = pages.then(
    () => {},
    () => {}
  )
  return pages
}

async function extractPdfPages(bytes: Uint8Array): Promise<string[]> {
  const assetRoot =
    typeof document === 'undefined' ? undefined : new URL('static/pdf/', document.baseURI).href
  if (assetRoot) {
    GlobalWorkerOptions.workerSrc = assetRoot + 'pdf.worker.min.js'
  }
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    cMapUrl: assetRoot && assetRoot + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assetRoot && assetRoot + 'standard_fonts/',
  })
  try {
    const pdf = await task.promise
    const pages: string[] = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      const content = await page.getTextContent()
      const fragments: string[] = []
      for (const item of content.items) {
        if ('str' in item) {
          fragments.push(item.str)
          if (item.hasEOL) {
            fragments.push('\n')
          }
        }
      }
      pages.push(fragments.join('').trim())
      page.cleanup()
    }
    return pages
  } finally {
    await task.destroy()
  }
}
