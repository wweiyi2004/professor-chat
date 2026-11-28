import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const modules = [
  ['ChatInput', 'components/chatInput/ChatInput.tsx'],
  ['DeleteWorkspaceItemButton', 'components/project/DeleteWorkspaceItemButton.tsx'],
  [
    'createWorkspaceProject, importWorkspaceAsset, proposeWorkspaceMemory, projectCore',
    'services/project/workspace.ts',
  ],
  [
    'saveModelService, selectDefaultModelService, rememberVerifiedKey, useSettings',
    'services/settings.ts',
  ],
  ['createStreamingParser', 'services/markdown/streaming.ts'],
  ['toMdAst', 'services/markdown/parse.ts'],
  [
    'getDraft, addDraftFiles, setDraftText, setDraftInstruction, setDraftQuote, clearSentDraft, flushDrafts, initDrafts',
    'services/chat/drafts.ts',
  ],
  ['toRequestMessages', 'services/chat/reply.ts'],
  ['visibleLibraryAssets', 'services/project/assetScope.ts'],
]
const source =
  "import {createRoot} from 'react-dom/client'\n" +
  modules.map(([names, path]) => 'import {' + names + '} from ' + projectImport(path)).join('\n') +
  `
const semantic = ast => JSON.stringify(ast, (key, value) => key === 'position' ? undefined : value)
window.checkMarkdown = (source, step) => {
  const parse = createStreamingParser()
  const options = { disableLink: false, sources: undefined }
  for (let n = 1; n <= source.length; n += step) {
    const prefix = source.slice(0, n)
    if (semantic(parse(prefix, options, true)) !== semantic(toMdAst(prefix, options))) {
      throw Error('Incremental Markdown differs at character ' + n + ' in ' + prefix.slice(-80))
    }
  }
  if (semantic(parse(source, options, false)) !== semantic(toMdAst(source, options))) { throw Error('Final Markdown differs') }
}
window.checkReuse = () => {
  const parse = createStreamingParser()
  const options = {disableLink:false,sources:undefined}
  const text = 'first\\n\\nsecond\\n\\nthird\\n\\nfourth'
  const before = parse(text, options, true)
  const after = parse(text + ' grows', options, true)
  return before.children[0] === after.children[0]
}
window.checkScope = () => {
  const assets = [{id:'a',projectId:null,sessionRefs:['conversation-a']},{id:'b',projectId:'p',sessionRefs:[]},{id:'c',projectId:null,sessionRefs:[]}]
  return visibleLibraryAssets(assets,'conversation-b',null).filter(a=>!a.projectId).map(a=>a.id)
}
const key = 'draft-a'
window.initialize = initDrafts().then(() => {window.ready = true})
window.saveDraft = async () => {
  setDraftText(key,'old edit')
  addDraftFiles(key,[new File(['original'], 'notes.txt', {type:'text/plain'})],null)
  setDraftQuote(key,{sessionId:key,messageId:'reply-1',turn:1,text:'quoted line',blockIndex:0})
  setDraftInstruction(key,'use a table',true)
  setDraftText(key,'last edit')
  setDraftText('other','a separate draft')
  await flushDrafts()
  window.saved=true
}
window.checkDraft = async () => {
  const draft=getDraft(key)
  const question={role:'user', id:'q',content:draft.text, files:[],quote:draft.quote,createdAt:1}
  const body=toRequestMessages([],question)
  window.restored={text:draft.text,other:getDraft('other').text,rule:draft.sessionInstruction,omit:draft.omitInstructions,body:body[0].content,
    fileText:await draft.attachments[0]?.file.text(),fileName:draft.attachments[0]?.file.name,staged:draft.attachments[0]?.staged,block:draft.quote?.blockIndex}
}
window.clearOne = async () => {clearSentDraft(key);await flushDrafts();window.cleared=true}
window.openComposer = () => {
  const service=saveModelService({id:'model-read-test',label:'Local files',baseUrl:'https://test.invalid',model:'reader',protocol:'chat-completions',
    capabilities:{deepSeek:false,attachments:true,vision:false,thinking:false,search:false}})
  rememberVerifiedKey(service.baseUrl,'test-value',service.id)
  selectDefaultModelService(service.id)
  useSettings.setState({locale:'en-US',credentialReady:true})
  setDraftText(null,'Check this file')
  createRoot(document.querySelector('#root')).render(<ChatInput sessionId={null}/>)
}
window.prepareDelete = async () => {
  const project=await createWorkspaceProject({name:'Undo fixture'})
  const original=await importWorkspaceAsset({name:'notes.txt',mimeType:'text/plain',projectId:project.id,bytes:new TextEncoder().encode('protected')})
  await proposeWorkspaceMemory({scope:'project',projectId:project.id,title:'Keep me',markdown:'Once',confirmed:true})
  const el=document.createElement('div');document.querySelector('#root').append(el)
  createRoot(el).render(<DeleteWorkspaceItemButton project={project}/>)
  window.projectExists=()=>Boolean(projectCore.getProject(project.id))
  window.originalExists=()=>Boolean(projectCore.getAsset(original.id))
}
window.selectSlowFile = () => {
  const file=new File(['slow original'], 'slow.txt', {type:'text/plain'})
  const raw=file.arrayBuffer.bind(file)
  file.arrayBuffer=async()=>{await new Promise(resolve=>{window.releaseRead=resolve});return raw()}
  const transfer=new DataTransfer();transfer.items.add(file)
  const input=document.querySelector('footer input[type=file]');input.files=transfer.files
  input.dispatchEvent(new Event('change',{bubbles:true}))
}

`

await runBrowserFixture(source, async ({ evaluate, waitFor, send }) => {
  await waitFor(() => evaluate('window.ready'))
  const fence = String.fromCharCode(96).repeat(3)
  const fixtures = [
    '</div>\n\n[id]\n\n  \n1. item\n\n> [id]: /b\n\\[a\\]\n\n## Heading',
    '---\n  \n| row | row |\n\n* item\n\\[a\\]\n* item\n$',
    'Title\n=====\n\n- a\n  - nested\n\n- b\n\n> quoted\n> more\n\nend',
    '# Table\n\n|a|b|\n|-|-|\n|1|2|\n\n' +
      fence +
      'js\nconst a=1\n\n# inside code\n' +
      fence +
      '\n\n$$x^2$$\n\nlast',
    'A reference [topic].\n\nAnother paragraph.\n\n[topic]: https://example.org\n\nLast paragraph.',
    'a\r\n\r\nb\r\n\r\nc with ~~strike~~\r\n\r\n<div>\r\n\r\nend',
    '1. aaa\n\n   extra text\n\n2. bbb\n\n----------------\n\n**a**\nend',
    '### Pending\n\n[file](https://example.test)\n\n$$\nf(x)=x\n$$\n\nfinal',
  ]
  for (const input of fixtures) {
    await evaluate('checkMarkdown(' + JSON.stringify(input) + ', 1)')
  }
  assert.ok(await evaluate('checkReuse()'))
  assert.deepEqual(await evaluate('checkScope()'), ['c'])
  await evaluate('void saveDraft()')
  await waitFor(() => evaluate('window.saved'))
  await send('Page.reload', {})
  await waitFor(() => evaluate('window.ready && !window.saved'))
  await evaluate('void checkDraft()')
  await waitFor(() => evaluate('window.restored'))
  assert.deepEqual(await evaluate('window.restored'), {
    text: 'last edit',
    other: 'a separate draft',
    rule: 'use a table',
    omit: true,
    body: '> quoted line\n\nlast edit',
    fileText: 'original',
    fileName: 'notes.txt',
    staged: true,
    block: 0,
  })
  await evaluate('void clearOne()')
  await waitFor(() => evaluate('window.cleared'))
  await send('Page.reload', {})
  await waitFor(() => evaluate('window.ready && !window.cleared'))
  await evaluate('void checkDraft()')
  await waitFor(() => evaluate('window.restored'))
  assert.equal(await evaluate('window.restored.text'), '')
  assert.equal(await evaluate('window.restored.other'), 'a separate draft')
  await evaluate('openComposer()')
  const sendButton = 'document.querySelector(\'footer button[aria-label="Send"]\')'
  await waitFor(() => evaluate(sendButton + '?.disabled === false'))
  await evaluate('selectSlowFile()')
  await waitFor(() => evaluate('typeof releaseRead === "function"'))
  assert.equal(await evaluate(sendButton + '.disabled'), true)
  assert.equal(
    await evaluate('document.querySelector("footer").innerText.includes("Reading attachments")'),
    true
  )
  await evaluate('releaseRead()')
  await waitFor(() =>
    evaluate(
      sendButton +
        '?.disabled === false && document.querySelector("footer").innerText.includes("slow.txt")'
    )
  )
  await evaluate('void prepareDelete()')
  const clickDialog = async (label) => {
    const query =
      'Array.from(document.querySelectorAll(\'[role="dialog"] button\')).find(b=>b.textContent.trim()===' +
      JSON.stringify(label) +
      ')'
    await waitFor(() => evaluate('Boolean(' + query + ')'))
    await evaluate(query + '.click()')
  }
  const trigger = 'document.querySelector(\'button[aria-label="Delete project"]\')'
  await waitFor(() => evaluate('Boolean(' + trigger + ')'))
  await evaluate(trigger + '.click()')
  await waitFor(() =>
    evaluate(
      'document.querySelector(\'[role="dialog"]\')?.innerText.includes("1 original files and 1 project memories")'
    )
  )
  await clickDialog('Confirm deletion')
  await clickDialog('Undo deletion')
  assert.ok(await evaluate('projectExists() && originalExists()'))
  await evaluate(trigger + '.click()')
  await clickDialog('Confirm deletion')
  await clickDialog('Delete now')
  await waitFor(() => evaluate('!projectExists() && !originalExists()'))
  console.log(
    'Markdown prefixes, stable blocks, scoped counts, persisted drafts, delayed attachments and reversible deletion passed.'
  )
})
