import assert from 'node:assert/strict'
import { strToU8, zipSync, zlibSync } from 'fflate'
import type { Session } from '../chat/types.js'
import {
  MemoryBinaryStorage,
  ProjectAccessError,
  ProjectWorkspaceStore,
  buildAssetCitationRefs,
  buildSessionOutline,
  exportBranchToMarkdown,
  planTurnContextBudget,
  searchWorkspace,
} from './index.js'

const makePdfBytes = (pages: readonly string[]): Uint8Array => {
  const chunks: string[] = ['%PDF-1.4\n']
  const offsets: number[] = [0]
  const pushObj = (id: number, body: string | Uint8Array): void => {
    offsets[id] = chunks.reduce((acc, s) => acc + s.length, 0)
    if (typeof body === 'string') {
      chunks.push(`${id} 0 obj\n${body}\nendobj\n`)
    } else {
      chunks.push(`${id} 0 obj\n<< /Length ${body.byteLength} /Filter /FlateDecode >>\nstream\n`)
      chunks.push(Array.from(body, (b) => String.fromCharCode(b)).join(''))
      chunks.push('\nendstream\nendobj\n')
    }
  }

  // 1 = Catalog, 2 = Pages, then pairs of (PageObj, ContentStream)
  const pageIds: number[] = []
  let nextId = 3
  const builtObjects: { id: number; body: string | Uint8Array }[] = []

  for (const pageText of pages) {
    const pageObjId = nextId
    const contentObjId = nextId + 1
    nextId += 2
    pageIds.push(pageObjId)
    builtObjects.push({
      id: pageObjId,
      body: `<< /Type /Page /Parent 2 0 R /Contents ${contentObjId} 0 R >>`,
    })
    if (pageText) {
      const content = `BT\n/F1 12 Tf\n72 720 Td\n(${pageText.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')}) Tj\nET`
      builtObjects.push({
        id: contentObjId,
        body: zlibSync(strToU8(content)),
      })
    } else {
      builtObjects.push({
        id: contentObjId,
        body: zlibSync(strToU8('q 100 0 0 100 0 0 cm /Im1 Do Q')),
      })
    }
  }

  pushObj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  pushObj(
    2,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`
  )
  for (const item of builtObjects) {
    pushObj(item.id, item.body)
  }

  const trailer = `trailer\n<< /Size ${nextId} /Root 1 0 R >>\n%%EOF\n`
  chunks.push(trailer)
  const full = chunks.join('')
  const bytes = new Uint8Array(full.length)
  for (let i = 0; i < full.length; i += 1) {
    bytes[i] = full.charCodeAt(i) & 0xff
  }
  return bytes
}

const makeDocxBytes = (): Uint8Array =>
  zipSync({
    'word/document.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body>' +
        '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Experimental Setup</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>We evaluate recall@10 across two benchmark splits &lt;v2&gt;.</w:t></w:r></w:p>' +
        '</w:body></w:document>'
    ),
  })

const makeXlsxBytes = (): Uint8Array =>
  zipSync({
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets><sheet name="Ablation" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
    ),
    'xl/sharedStrings.xml': strToU8(
      '<sst><si><t>Model</t></si><si><t>Accuracy</t></si><si><t>DeepSeek-V4</t></si></sst>'
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>0.942</v></c></row>' +
        '</sheetData></worksheet>'
    ),
  })

const makePptxBytes = (): Uint8Array =>
  zipSync({
    'ppt/slides/slide1.xml': strToU8(
      '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Key Takeaways</a:t></a:r></a:p>' +
        '<a:p><a:r><a:t>Latency drops by 38% under quantized KV cache.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
    ),
    'ppt/slides/slide2.xml': strToU8(
      '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Conclusion</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
    ),
  })

const run = async (): Promise<void> => {
  let seq = 0
  const nextId = () => {
    seq += 1
    return `id-${seq}`
  }
  const storage = new MemoryBinaryStorage()
  const store = new ProjectWorkspaceStore(storage, nextId)

  // 1. Project creation, default instructions inheritance & non-retroactive updates
  const projA = store.createProject({
    name: 'Quantum Survey',
    defaultInstruction: 'Cite page numbers from attached PDFs.',
    now: 1000,
  })
  const projB = store.createProject({
    name: 'Private Clinical Notes',
    defaultInstruction: 'Never mix records outside Clinical Notes.',
    now: 1005,
  })

  const metaA1 = store.bindSessionToProject('sess-a1', projA.id, 1010)
  assert.equal(metaA1.instruction, 'Cite page numbers from attached PDFs.')
  assert.equal(metaA1.inheritedProjectInstruction, true)

  store.updateProjectDefaultInstruction(projA.id, 'Use APA citation style with page numbers.', 1020)
  // Existing session keeps original inherited snapshot; newly created session inherits updated default.
  assert.equal(
    store.getSessionMeta('sess-a1')?.instruction,
    'Cite page numbers from attached PDFs.'
  )
  const metaA2 = store.bindSessionToProject('sess-a2', projA.id, 1025)
  assert.equal(metaA2.instruction, 'Use APA citation style with page numbers.')

  // Session can explicitly clear or override its instruction
  const clearedA2 = store.setSessionInstruction('sess-a2', null, 1030)
  assert.equal(clearedA2.instruction, null)

  // 2. Document parsing: PDF (FlateDecode), scanned image-only PDF, DOCX, XLSX, PPTX, Markdown
  const pdfAsset = await store.importAsset({
    projectId: projA.id,
    sessionId: 'sess-a1',
    name: 'paper.pdf',
    mimeType: 'application/pdf',
    bytes: makePdfBytes([
      'Introduction and hypothesis (alpha=0.05)',
      'Ablation shows 94.2% F1 on test split',
    ]),
    now: 1100,
  })
  assert.equal(pdfAsset.parseStatus, 'ready')
  assert.equal(pdfAsset.chunks.length, 2)
  assert.deepEqual(pdfAsset.chunks[1].locator, {
    kind: 'pdf',
    page: 2,
    section: 'Ablation shows 94.2% F1 on test split',
  })
  assert.equal(pdfAsset.outline.length, 2)

  // Duplicate binary within same project reuses same assetId & links new session
  const pdfDup = await store.importAsset({
    projectId: projA.id,
    sessionId: 'sess-a2',
    name: 'paper-copy.pdf',
    mimeType: 'application/pdf',
    bytes: makePdfBytes([
      'Introduction and hypothesis (alpha=0.05)',
      'Ablation shows 94.2% F1 on test split',
    ]),
    now: 1110,
  })
  assert.equal(pdfDup.id, pdfAsset.id)
  assert.deepEqual(pdfDup.sessionRefs, ['sess-a1', 'sess-a2'])

  // Image-only scanned PDF reports parseStatus = 'image-only' without crashing
  const scannedPdf = await store.importAsset({
    projectId: projA.id,
    name: 'scanned.pdf',
    mimeType: 'application/pdf',
    bytes: makePdfBytes(['']),
  })
  assert.equal(scannedPdf.parseStatus, 'image-only')
  assert.equal(scannedPdf.chunks.length, 0)

  const docxAsset = await store.importAsset({
    projectId: projA.id,
    name: 'protocol.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    bytes: makeDocxBytes(),
  })
  assert.equal(docxAsset.parseStatus, 'ready')
  assert.equal(docxAsset.outline[0].title, 'Experimental Setup')
  assert.ok(docxAsset.chunks[0].text.includes('recall@10 across two benchmark splits <v2>'))

  const xlsxAsset = await store.importAsset({
    projectId: projA.id,
    name: 'results.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytes: makeXlsxBytes(),
  })
  assert.equal(xlsxAsset.parseStatus, 'ready')
  assert.equal(xlsxAsset.chunks[0].locator.kind, 'sheet')
  assert.ok(xlsxAsset.chunks[0].text.includes('DeepSeek-V4\t0.942'))

  const pptxAsset = await store.importAsset({
    projectId: projA.id,
    name: 'slides.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    bytes: makePptxBytes(),
  })
  assert.equal(pptxAsset.parseStatus, 'ready')
  assert.equal(pptxAsset.chunks.length, 2)
  assert.deepEqual(pptxAsset.chunks[1].locator, { kind: 'slide', slide: 2, title: 'Conclusion' })

  // 3. Project isolation (cross-project asset read, remote file bindings, derived assets)
  const assetB = await store.importAsset({
    projectId: projB.id,
    sessionId: 'sess-b1',
    name: 'secret-cohort.txt',
    mimeType: 'text/plain',
    bytes: strToU8('Confidential patient identifier cohort-771'),
  })
  await assert.rejects(() => store.readAssetBytes(assetB.id, projA.id), ProjectAccessError)

  store.bindRemoteFile(pdfAsset.id, {
    serviceId: 'svc-openai-1',
    accountKey: 'acct-a',
    remoteFileId: 'file_remote_111',
    purpose: 'rich_layout_recognition',
  })
  assert.equal(store.getRemoteFileId(pdfAsset.id, 'svc-openai-1', 'acct-a'), 'file_remote_111')
  assert.equal(store.getRemoteFileId(pdfAsset.id, 'svc-other', 'acct-a'), null)

  // Image derivation lineage (for M2-I) & cross-project block
  const origImg = await store.importAsset({
    projectId: projA.id,
    name: 'diagram.png',
    mimeType: 'image/png',
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
  })
  const editedImg = await store.importAsset({
    projectId: projA.id,
    name: 'diagram-edited.png',
    mimeType: 'image/png',
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]),
    sourceAssetId: origImg.id,
    derivation: {
      kind: 'edited-image',
      prompt: 'Highlight encoder skip connection in blue',
      serviceId: 'img-svc-1',
      model: 'gpt-image-1',
      size: '1024x1024',
      createdAt: 1200,
    },
  })
  assert.equal(store.listDerivedAssets(origImg.id)[0].id, editedImg.id)
  await assert.rejects(
    () =>
      store.importAsset({
        projectId: projB.id,
        name: 'cross.png',
        mimeType: 'image/png',
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5]),
        sourceAssetId: origImg.id,
      }),
    ProjectAccessError
  )

  // 4. Memories: candidate vs confirmed + scope isolation + Markdown export
  store.proposeMemory({
    scope: 'global',
    projectId: null,
    title: 'Notation preference',
    markdown: 'Prefer SI units.',
    confirmed: false,
  })
  const memGlobalOk = store.proposeMemory({
    scope: 'global',
    projectId: null,
    title: 'Language preference',
    markdown: 'Keep equations in LaTeX.',
    confirmed: true,
  })
  const memProjA = store.proposeMemory({
    scope: 'project',
    projectId: projA.id,
    title: 'Dataset convention',
    markdown: 'Compare against baseline M2.',
    confirmed: false,
  })
  store.confirmMemory(memProjA.id)
  store.proposeMemory({
    scope: 'project',
    projectId: projB.id,
    title: 'Confidential clinical note',
    markdown: 'Cohort-771 exclusion criteria.',
    confirmed: true,
  })

  const activeMemoriesA = store.listMemoriesForProject(projA.id)
  assert.equal(activeMemoriesA.length, 2)
  assert.ok(activeMemoriesA.some((m) => m.id === memGlobalOk.id))
  assert.ok(activeMemoriesA.some((m) => m.id === memProjA.id))
  assert.ok(!activeMemoriesA.some((m) => m.title === 'Confidential clinical note'))
  assert.equal(store.exportConfirmedMemoriesAsMarkdown(projA.id).length, 2)

  // 5. Context budget with temporary compression (original history remains untouched)
  const history = Array.from({ length: 12 }, (_, idx) => ({
    id: `m-${idx}`,
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    text: `Historical turn ${idx}: ` + 'detail '.repeat(35),
  }))
  const historySnapshotBefore = JSON.stringify(history)
  const plan = planTurnContextBudget({
    maxContextTokens: 600,
    reservedOutputTokens: 160,
    effectiveInstruction: metaA1.instruction,
    memories: activeMemoriesA,
    selectedAssets: [pdfAsset],
    preferredAssetQuery: 'Ablation F1',
    historyMessages: history,
    currentUserPrompt: 'Summarize F1 ablation results.',
  })
  assert.equal(plan.availableInputTokens, 440)
  assert.equal(plan.compressed, true)
  assert.ok(plan.droppedHistoryMessages > 0)
  assert.ok(plan.temporarySummary?.startsWith('[Temporary Context Summary]'))
  assert.equal(plan.includedAssetChunks[0]?.locator.kind, 'pdf')
  assert.equal(JSON.stringify(history), historySnapshotBefore)

  // 6. Project-isolated Search, Outlines, Citations, and Active-Branch Markdown Export
  const sessA: Session = {
    id: 'sess-a1',
    title: 'Paper Deep Dive',
    createdAt: 1000,
    updatedAt: 2000,
    rootMessageId: 'u1',
    messages: [
      {
        id: 'u1',
        role: 'user',
        content: 'What does the ablation show?',
        files: [],
        createdAt: 1001,
        parentId: null,
        selectedChildId: 'a1-v2',
      },
      {
        id: 'a1-v1',
        role: 'assistant',
        createdAt: 1002,
        parentId: 'u1',
        model: 'deepseek-flash',
        prefix: false,
        status: 'stopped',
        blocks: [{ type: 'text', text: 'ALTERNATE_HIDDEN_DRAFT' }],
      },
      {
        id: 'a1-v2',
        role: 'assistant',
        createdAt: 1003,
        parentId: 'u1',
        model: 'deepseek-v4-pro',
        prefix: false,
        status: 'done',
        blocks: [
          {
            type: 'text',
            text: `## Findings\nAblation yields 94.2% F1 [cite:${pdfAsset.id}#chunk-1].`,
            citations: [
              {
                type: 'web_search_result_location',
                url: 'https://example.org/ablation',
                title: 'Benchmark Paper',
                cited_text: 'Ablation yields 94.2% F1',
                encrypted_index: '',
              },
            ],
          },
        ],
      },
    ],
  }
  const sessB: Session = {
    id: 'sess-b1',
    title: 'Clinical Check',
    createdAt: 1005,
    updatedAt: 2005,
    messages: [
      {
        id: 'ub1',
        role: 'user',
        content: 'Check cohort-771 baseline.',
        files: [],
        createdAt: 1006,
      },
    ],
  }
  store.bindSessionToProject('sess-b1', projB.id, 1005)

  const hitsA = searchWorkspace(
    'cohort-771',
    {
      sessions: [sessA, sessB],
      sessionMeta: store.listSessionMetaMap(),
      assets: store.listAllAssets(),
      memories: store.listAllMemories(),
    },
    { projectId: projA.id }
  )
  assert.equal(hitsA.length, 0, 'Search in Project A must never return Project B cohort-771 hits')

  const f1HitsA = searchWorkspace(
    'Ablation',
    {
      sessions: [sessA, sessB],
      sessionMeta: store.listSessionMetaMap(),
      assets: store.listAllAssets(),
      memories: store.listAllMemories(),
    },
    { projectId: projA.id }
  )
  assert.ok(
    f1HitsA.some(
      (h) => h.kind === 'asset' && h.assetId === pdfAsset.id && h.locator?.kind === 'pdf'
    )
  )
  assert.ok(f1HitsA.some((h) => h.kind === 'message' && h.messageId === 'a1-v2'))

  const outline = buildSessionOutline(sessA)
  assert.equal(outline.length, 1)
  assert.equal(outline[0].children[0].title, 'Findings')

  const citeRefs = buildAssetCitationRefs(pdfAsset, [1])
  assert.equal(citeRefs[0].label, 'paper.pdf (p.2, Ablation shows 94.2% F1 on test split)')

  const exportedMd = exportBranchToMarkdown(sessA, {
    projectName: projA.name,
    effectiveInstruction: metaA1.instruction,
    assets: [pdfAsset],
  })
  assert.ok(exportedMd.includes('Ablation yields 94.2% F1 [2].'))
  assert.ok(exportedMd.includes('Benchmark Paper (https://example.org/ablation)'))
  assert.ok(exportedMd.includes('- [2] paper.pdf (p.2, Ablation shows 94.2% F1 on test split)'))
  assert.ok(
    !exportedMd.includes('ALTERNATE_HIDDEN_DRAFT'),
    'Branch export must exclude non-selected branch'
  )

  process.stdout.write(
    `M2-D checkProject passed (assets=${store.listAllAssets().length}, pdfPages=${pdfAsset.chunks.length}, outline=${outline.length})\n`
  )
}

run().catch((err) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`)
  process.exit(1)
})
