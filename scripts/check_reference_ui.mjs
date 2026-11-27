import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const fixture = [
  '%PDF-1.4',
  '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
  '2 0 obj\n<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>\nendobj',
  '3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj',
  '4 0 obj\n<< >>\nstream\nBT /F1 12 Tf (First page sentinel) Tj ET\nendstream\nendobj',
  '5 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>\nendobj',
  '6 0 obj\n<< >>\nstream\nBT /F1 12 Tf (Second page evidence: result 47 percent) Tj ET\nendstream\nendobj',
  'trailer\n<< /Root 1 0 R /Size 7 >>\n%%EOF',
].join('\n')

const source = `
import { createRoot } from 'react-dom/client'
import { Markdown } from ${projectImport('components/markdown/Markdown.tsx')}
import { SourceInspector } from ${projectImport('components/search/SourceInspector.tsx')}
import { buildReplyView } from ${projectImport('services/chat/view.ts')}
import { useSettings } from ${projectImport('services/settings.ts')}
import { getDraft, getDraftKey, setDraftText } from ${projectImport('services/chat/drafts.ts')}
import { formatAssistantSourceReferences } from ${projectImport('services/project/export.ts')}
import { openProjectPage } from ${projectImport('components/modals/workspaceModalsState.ts')}
import { ProjectPage } from ${projectImport('components/project/ProjectPage.tsx')}
import {
  createWorkspaceProject, importWorkspaceAsset, planProjectTurnContext, removeWorkspaceAsset,
} from ${projectImport('services/project/workspace.ts')}

async function check() {
  const assert = (ok, message) => { if (!ok) throw Error(message) }
  const wait = () => new Promise((resolve) => setTimeout(resolve, 25))
  const button = (label) => [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === label)
  const excerpt = () => document.querySelector('aside [class*="excerptPaper"]')?.textContent
  useSettings.setState({ locale: 'en-US' })
  const first = await createWorkspaceProject({ name: 'Fixture A' })
  const second = await createWorkspaceProject({ name: 'Fixture B' })
  const pdf = await importWorkspaceAsset({
    projectId: second.id,
    name: 'fixture.pdf',
    mimeType: 'application/pdf',
    bytes: new TextEncoder().encode(${JSON.stringify(fixture)}),
  })
  assert(pdf.chunks.length === 2, 'Fixture did not parse as two PDF pages')
  const pageTwo = pdf.chunks[1]
  const reply = {
    blocks: [{ type: 'text', text: 'A result [P1]. Unknown [P2]. Inline \`[P1]\`.' }],
    turnContext: { systemSuffix: '', historyIds: [], sources: [{
      assetId: pdf.id, chunkId: pageTwo.id, name: pdf.name, locator: pageTwo.locator, text: pageTwo.text,
    }] },
  }
  const view = buildReplyView(reply, false)
  const root = createRoot(document.querySelector('#root'))
  root.render(<><Markdown content={view.answer.markdown} sources={view.sources} /><SourceInspector /></>)
  await wait()
  assert(document.querySelectorAll('[role="link"]').length === 1, 'Unknown or code marker became a link')
  document.querySelector('[role="link"]').click()
  await wait()
  assert(document.querySelector('aside h3').textContent === pdf.name, 'Wrong citation file')
  assert(excerpt()?.includes('Second page evidence: result 47 percent'), 'Citation did not open page two')
  button('Read page text').click()
  await wait()
  assert(excerpt()?.includes('Second page evidence: result 47 percent'), 'Page reader missing page two text')
  assert(!excerpt()?.includes('First page sentinel'), 'Page reader showed foreign page text')
  const nativeClick = HTMLAnchorElement.prototype.click
  let original
  HTMLAnchorElement.prototype.click = function () {
    original = fetch(this.href).then(async (response) => ({ name: this.download, bytes: await response.text() }))
  }
  button('Export original').click()
  for (let attempt = 0; !original && attempt < 80; attempt++) { await wait() }
  HTMLAnchorElement.prototype.click = nativeClick
  const saved = await original
  assert(saved?.name === pdf.name && saved.bytes === ${JSON.stringify(fixture)}, 'Original export changed the PDF')
  const select = document.querySelector('aside select')
  select.value = pdf.chunks[0].id
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await wait()
  assert(excerpt()?.includes('First page sentinel'), 'Page selector did not land on page one')
  select.value = pageTwo.id
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await wait()
  assert(excerpt()?.includes('Second page evidence: result 47 percent'), 'Page selector did not land on page two')
  button('Quote in draft').click()
  await wait()
  const draft = getDraft(getDraftKey(null, second.id))
  assert(!draft.referencedAssetIds?.length && draft.referencedChunks?.length === 1 &&
    draft.referencedChunks[0].chunkId === pageTwo.id, 'Quote extended beyond the selected chunk')
  assert(getDraft(getDraftKey(null, first.id)).text === '' && getDraft(null).text === '', 'Quote crossed project scopes')
  setDraftText(getDraftKey(null, first.id), 'A private draft')
  assert(!getDraft(getDraftKey(null, second.id)).text.includes('A private draft'), 'Project draft crossed scope')
  const session = { id: 'fixture', projectId: second.id, messages: [] }
  const plan = planProjectTurnContext({ session, currentUserPrompt: draft.text, selectedChunks: draft.referencedChunks })
  assert(plan.includedAssetChunks.length === 1 && plan.includedAssetChunks[0].id === pageTwo.id, 'Planner included an unselected page')
  const foreign = planProjectTurnContext({ session: { ...session, projectId: first.id }, currentUserPrompt: draft.text, selectedChunks: draft.referencedChunks })
  assert(foreign.includedAssetChunks.length === 0, 'Planner allowed cross-project reference')
  await removeWorkspaceAsset(pdf.id)
  document.querySelector('[role="link"]').click()
  await wait()
  assert(excerpt()?.includes('Second page evidence: result 47 percent'), 'Historical citation lost frozen excerpt')
  const share = formatAssistantSourceReferences('Text [P1], unknown [P2], inline \`[P1]\`', reply)
  assert(share.startsWith('Text [fixture.pdf (p.2') && share.endsWith('], unknown [P2], inline \`[P1]\`'),
    'Message share corrupted citation or code')
  root.render(<ProjectPage />)
  openProjectPage(first.id)
  await wait()
  button('Add memory').click()
  await wait()
  const firstMemory = document.querySelector('input[placeholder="Memory title…"]')
  assert(firstMemory, 'Project memory form did not open')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(firstMemory, 'Private project A draft')
  firstMemory.dispatchEvent(new Event('input', { bubbles: true }))
  await wait()
  openProjectPage(second.id)
  await wait()
  assert(!document.querySelector('input[placeholder="Memory title…"]'), 'Project memory form crossed project scope')
  button('Add memory').click()
  await wait()
  assert(document.querySelector('input[placeholder="Memory title…"]').value === '', 'Project memory title crossed project scope')
}

check().then(() => { document.body.dataset.check = 'passed' }).catch((error) => {
  document.body.dataset.check = 'failed'
  document.body.append(document.createTextNode(error.stack ?? String(error)))
})
`

await runBrowserFixture(source, async ({ evaluate, waitFor }) => {
  const result = await waitFor(() => evaluate('document.body?.dataset.check'))
  assert.equal(result, 'passed', await evaluate('document.body.innerText'))
})
console.log('PDF page two citation, page navigation, frozen excerpt, exact selection, and project scope passed.')
