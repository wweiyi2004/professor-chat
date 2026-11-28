import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import * as XLSX from 'xlsx'

const originalText = '实验结果甲乙'
function makePdf(onePage = false) {
  const chars = [...originalText]
  const hex = (v) => v.toString(16).padStart(4, '0')
  const code = (index) => (65 + index).toString(16)
  const encoded = chars.map((_, i) => code(i)).join('')
  const cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def\n/CMapName /Test def\n/CMapType 2 def\n' +
    '1 begincodespacerange\n<00> <FF>\nendcodespacerange\n' +
    chars.length +
    ' beginbfchar\n' +
    chars.map((c, i) => '<' + code(i) + '> <' + hex(c.codePointAt(0)) + '>').join('\n') +
    '\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend end'
  const stream = (text) => '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream'
  const page = (font, content) =>
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ' +
    font +
    ' 0 R >> >> /Contents ' +
    content +
    ' 0 R >>'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    onePage
      ? '<< /Type /Pages /Kids [5 0 R] /Count 1 >>'
      : '<< /Type /Pages /Kids [5 0 R 3 0 R] /Count 2 >>',
    page(7, 4),
    stream('BT /F1 12 Tf 40 700 Td (second visible page) Tj ET'),
    page(8, 6),
    stream('BT /F1 12 Tf 40 700 Td <' + encoded + '> Tj ET'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 9 0 R >>',
    stream(cmap),
  ]
  let source = '%PDF-1.7\n'
  const offsets = []
  for (const [index, body] of objects.entries()) {
    offsets.push(source.length)
    source += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
  }
  const start = source.length
  source += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n'
  for (const offset of offsets) {
    source += String(offset).padStart(10, '0') + ' 00000 n \n'
  }
  return strToU8(
    source +
      'trailer\n<< /Size ' +
      (objects.length + 1) +
      ' /Root 1 0 R >>\nstartxref\n' +
      start +
      '\n%%EOF'
  )
}
const picture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)
const word = zipSync({
  'word/document.xml': strToU8(
    '<w:document><w:body><w:p><w:r><w:t>Embedded evidence</w:t><a:blip r:embed="r1"/></w:r></w:p></w:body></w:document>'
  ),
  'word/_rels/document.xml.rels': strToU8(
    '<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png" /></Relationships>'
  ),
  'word/media/chart.png': picture,
  'word/media/unused.png': picture,
})
const book = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(
  book,
  XLSX.utils.aoa_to_sheet([
    ['编号', '数量'],
    ['真实旧表', 37],
  ]),
  '订单'
)
const oldExcel = XLSX.write(book, { type: 'buffer', bookType: 'biff8' })
const utf16 = Buffer.from('\ufeff测试当前订单的余额。', 'utf16le')
const longText = '表头\n' + '12,COFFEE,23\r\n'.repeat(7000) + 'FINAL_BALANCE=8621\n'
const fixtures = {
  pdf: makePdf(),
  singlePdf: makePdf(true),
  xls: oldExcel,
  docx: word,
  utf: utf16,
  png: picture,
  long: strToU8(longText),
}
const checks = async (modules, bytes) => {
  const {
    parseAssetBytes,
    inspectAttachment,
    embedFiles,
    prepareAttachmentSelection,
    ProjectWorkspaceStore,
    MemoryBinaryStorage,
  } = modules
  const caps = { attachments: true, deepSeek: false, vision: true }
  const file = (id, name, mime, data, image = false) => ({
    id,
    name,
    mimeType: mime,
    size: data.length,
    isImage: image,
    serverId: null,
  })
  const pdf = await parseAssetBytes('pdf', 'mixed.pdf', 'application/pdf', bytes.pdf)
  assert.equal(pdf.parseStatus, 'ready', pdf.parseNotice)
  assert.deepEqual(
    pdf.chunks.map((c) => [c.locator.page, c.text]),
    [
      [1, originalText],
      [2, 'second visible page'],
    ]
  )
  for (let round = 0; round < 3; round++) {
    const [two, one] = await Promise.all([
      parseAssetBytes('two', 'two.pdf', 'application/pdf', bytes.pdf),
      parseAssetBytes('one', 'one.pdf', 'application/pdf', bytes.singlePdf),
    ])
    assert.deepEqual(
      two.chunks.map((c) => c.text),
      [originalText, 'second visible page'],
      two.parseNotice
    )
    assert.deepEqual(
      one.chunks.map((c) => c.text),
      [originalText],
      one.parseNotice
    )
  }
  const xls = await parseAssetBytes('sheet', 'orders.xls', 'application/vnd.ms-excel', bytes.xls)
  assert.match(xls.chunks[0].text, /真实旧表\t37/)
  assert.equal(xls.chunks[0].locator.sheetName, '订单')
  assert.equal(
    (await parseAssetBytes('utf', '记录.txt', 'text/plain', bytes.utf)).chunks[0].text,
    '测试当前订单的余额。'
  )
  const blobMap = new Map(Object.entries(bytes).map(([id, data]) => [id, new Blob([data])]))
  const wordInfo = await inspectAttachment(blobMap.get('docx'), 'report.docx', '', caps)
  assert.equal(wordInfo.imagesSent, 1)
  const textModel = { ...caps, vision: false }
  assert.equal(
    (await inspectAttachment(blobMap.get('docx'), 'report.docx', '', textModel)).imagesOmitted,
    1
  )
  const files = [
    file('docx', 'report.docx', '', bytes.docx),
    file('long', 'long.csv', 'text/csv', bytes.long),
    file('png', 'test.png', 'image/png', bytes.png, true),
  ]
  const ref = (f) => ({
    type: f.isImage ? 'image' : 'document',
    source: { type: 'file', file_id: 'local:' + f.id },
  })
  const messages = [{ role: 'user', content: files.map(ref) }]
  await embedFiles(
    messages,
    files,
    async (id) => blobMap.get(id),
    true,
    new AbortController().signal
  )
  assert.equal(messages[0].content.filter((b) => b.type === 'inline_image').length, 2)
  assert.equal(
    messages[0].content.find((b) => b.text?.startsWith('long.csv\n')).text.slice(9),
    longText
  )
  const history = [
    { role: 'user', content: [ref(files[2])] },
    { role: 'assistant', content: [] },
    { role: 'user', content: 'Continue' },
  ]
  await embedFiles(
    history,
    files,
    async (id) => blobMap.get(id),
    false,
    new AbortController().signal
  )
  assert.match(history[0].content[0].text, /test.png/)
  const selected = await prepareAttachmentSelection(
    [
      new File([bytes.png], 'no-vision.png', { type: 'image/png' }),
      new File([bytes.utf], 'valid.txt'),
      new File(['z'], 'bundle.zip'),
    ],
    0,
    textModel,
    true
  )
  assert.deepEqual(
    selected.files.map((f) => f.name),
    ['valid.txt']
  )
  assert.equal(selected.problems.length, 2)
  const storage = new MemoryBinaryStorage()
  const store = new ProjectWorkspaceStore(storage, () => 'local-pdf')
  const asset = await store.importAsset({
    projectId: null,
    name: 'pages.pdf',
    mimeType: 'application/pdf',
    bytes: bytes.pdf,
  })
  const state = store.exportSnapshot()
  delete state.assets[0].parserVersion
  state.assets[0].chunks[0].text = 'incorrect legacy decode'
  store.hydrateSnapshot(state)
  assert.ok(await store.refreshFileIndexes())
  const refreshed = store.getAsset(asset.id)
  assert.equal(refreshed.chunks[0].text, originalText)
  assert.notEqual(refreshed.chunks[0].id, asset.chunks[0].id)
  assert.equal(await store.refreshFileIndexes(), false)
}
if (process.argv[2] === '--browser') {
  const { projectImport, runBrowserFixture } = await import('./browser_ui_fixture.mjs')
  const encoded = Object.fromEntries(
    Object.entries(fixtures).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')])
  )
  const source = `
    import {parseAssetBytes} from ${projectImport('services/project/parsers.ts')};
    import {inspectAttachment, embedFiles, prepareAttachmentSelection} from ${projectImport('services/chat/inlineAttachments.ts')};
    async function check() {
      const data = Object.fromEntries(Object.entries(${JSON.stringify(encoded)}).map(([key, value]) => [key, Uint8Array.from(atob(value), c => c.charCodeAt(0))]));
      const caps = { deepSeek: false, vision: true, attachments: true };
      const [pdf, single] = await Promise.all([parseAssetBytes('x','sample.pdf','application/pdf',data.pdf),parseAssetBytes('y','single.pdf','application/pdf',data.singlePdf)]);
      if (single.chunks.length !== 1) throw Error(single.parseNotice || 'Missing concurrent one-page result');
      const xls = await parseAssetBytes('xls','sample.xls','application/vnd.ms-excel',data.xls);
      const word = new File([data.docx],'sample.docx');
      const inline = await inspectAttachment(word, word.name, '', caps);
      const selected = await prepareAttachmentSelection([word, new File(['zip'],'bad.zip')],0,caps,true);
      const messages = [{role:'user',content:[{type:'document',source:{type:'file',file_id:'local:long'}}]}];
      await embedFiles(messages,[{id:'long',name:'long.csv',isImage:false,mimeType:'text/csv'}],async ()=>new Blob([data.long]),false,new AbortController().signal);
      return {pdf,xlsText:xls.chunks[0]?.text, images:inline.imagesSent,accepted:selected.files.map(f=>f.name),rejected:selected.problems,tail:messages[0].content[0].text.slice(-20)};
    }
    check().then(x => {window.fileAudit=x}).catch(e => {window.fileAudit={error:String(e)}});
  `
  await runBrowserFixture(source, async ({ evaluate, waitFor }) => {
    await waitFor(() => evaluate('Boolean(window.fileAudit)'))
    const r = await evaluate('window.fileAudit')
    assert.equal(r.error, undefined)
    assert.equal(r.pdf.parseStatus, 'ready', r.pdf.parseNotice)
    assert.deepEqual(
      r.pdf.chunks.map((c) => c.text),
      [originalText, 'second visible page']
    )
    assert.match(r.xlsText, /真实旧表\t37/)
    assert.equal(r.images, 1)
    assert.deepEqual(r.accepted, ['sample.docx'])
    assert.match(r.rejected[0], /bad.zip/)
    assert.match(r.tail, /FINAL_BALANCE=8621/)
  })
  console.log(
    'Bundled PDF worker, page order, Chinese Unicode, XLS, Word images, mixed selection, and complete CSV passed in Edge'
  )
} else {
  globalThis.__API_ORIGIN__ = 'https://example.test'
  globalThis.window = { addEventListener() {}, removeEventListener() {} }
  globalThis.localStorage = {
    getItem() {
      return null
    },
    setItem() {},
    removeItem() {},
  }
  const load = (path) => import(pathToFileURL(resolve(process.argv[2], 'src/services', path)))
  const modules = {
    ...(await load('project/parsers.js')),
    ...(await load('chat/inlineAttachments.js')),
    ...(await load('project/store.js')),
  }
  await checks(modules, fixtures)
  if (process.argv[3] && process.argv[4]) {
    const read = (dir, name) => readFile(resolve(dir, name))
    const p = await modules.parseAssetBytes(
      'real',
      'chinese.pdf',
      'application/pdf',
      await read(process.argv[3], 'chinese.pdf')
    )
    assert.equal(p.chunks[0].text, '实验组准确率提高百分之四十七')
    const sorted = await modules.parseAssetBytes(
      'real2',
      'reordered.pdf',
      'application/pdf',
      await read(process.argv[3], 'reordered.pdf')
    )
    assert.match(sorted.chunks[0].text, /47 percent/)
    const x = await modules.parseAssetBytes(
      'legacy',
      'orders.xls',
      'application/vnd.ms-excel',
      await read(process.argv[4], '旧版订单.xls')
    )
    assert.match(x.chunks[0].text, /LEGACY_XLS_MARK/)
    const d = new Blob([await read(process.argv[4], '带截图的说明.docx')])
    assert.equal(
      (
        await modules.inspectAttachment(d, '说明.docx', '', {
          deepSeek: false,
          attachments: true,
          vision: true,
        })
      ).imagesSent,
      1
    )
  }
  console.log(
    'PDF, XLS, DOCX images, text encoding, full CSV, mixed input, historical media and reindex passed'
  )
}
