import assert from 'node:assert/strict'
import { utils, write } from 'xlsx'

// Execute through the installed candidate's WebView and native vault.
// Helpers come from the general Windows harness, which owns an isolated data root.
export async function checkWindowsConnectionCandidate({
  mock,
  evalUi,
  click,
  until,
  dialogs,
  closeDialog,
  rawInvoke,
  exitApp,
  launch,
  freshChat,
  send,
  terminalReply,
  sleep,
  openSettings,
  capture,
}) {
  const q = JSON.stringify
  const profiles = () =>
    evalUi("JSON.parse(localStorage.getItem('chat-demo:model-services-v1') || '[]')")
  const field = (selector, value) =>
    evalUi('qa.value(document.querySelector(' + q(selector) + '), ' + q(value) + ')')
  const address = 'input[placeholder="https://example.com"]'
  const key = '#connection-key'
  const select = '#connection-model'
  const readField = (css) => evalUi('document.querySelector(' + q(css) + ')?.value')
  const checked = (baseUrl, serviceId) =>
    rawInvoke('model_credential_status', { baseUrl, serviceId })
  await until(dialogs, 'A clean device must show connection setup')
  await until(
    () =>
      evalUi(
        "!!qa.find('Use an API key|我有 API Key') && !!qa.find('Use a subscription|使用订阅账号')"
      ),
    'The clean first launch needs both connection routes'
  )
  await capture('connection-first-run.png')
  const valid = mock.fixture.state.expectedChatKey
  const endpoint = mock.baseUrl
  await field(address, endpoint)
  await field(key, 'invalid-local-fixture')
  await click('Use a subscription|使用订阅账号')
  await until(
    () => evalUi("!!qa.find('Continue with ChatGPT|使用 ChatGPT 登录')"),
    'Missing account sign-in action'
  )
  await click('Use an API key|我有 API Key')
  assert.equal(await readField(address), endpoint)
  assert.equal(await readField(key), 'invalid-local-fixture')
  await click('Connect and select|连接并设为默认')
  await until(
    () => evalUi("document.querySelector('form [role=alert]')?.textContent.includes('401')"),
    'Rejected key did not show credential recovery'
  )
  assert.deepEqual(await profiles(), [])
  await field(key, valid)
  await click('Connect and select|连接并设为默认')
  await until(
    () => evalUi("document.querySelectorAll('#connection-model option').length > 2"),
    'Connect did not load available models'
  )
  assert.deepEqual(await profiles(), [])
  await field(select, 'deepseek-v4-pro')
  await click('Connect and select|连接并设为默认')
  await until(
    () => evalUi("!!qa.find('Chat with this model|使用此模型聊天')"),
    'Successful setup did not offer chat'
  )
  const [saved] = await profiles()
  assert.equal(saved.model, 'deepseek-v4-pro')
  assert.equal(saved.protocol, 'chat-completions')
  assert.ok(saved.baseUrl.startsWith(endpoint))
  assert.equal(await checked(saved.baseUrl, saved.id), true)
  assert.equal(await checked(endpoint), false, 'Builtin credential should remain empty')
  await click('Chat with this model|使用此模型聊天')
  await until(async () => (await dialogs()) === 0, 'Setup did not return to chat')
  await click('Turn instructions|本轮指令')
  const instruction = 'Only return audit rows labelled WQA-INSTRUCTION-FIRST.'
  await field('[role=dialog] textarea', instruction)
  await click('Save|保存', '[role=dialog] button')
  await until(async () => (await dialogs()) === 0, 'First-turn instruction did not close')
  const question = 'WQA custom profile first reply'
  const longFile = 'Audit head\n' + '101,structured recording\n'.repeat(3100) + 'EVIDENCE-END-7351'
  const utf16Text = '值班人员为周明，核准后余额壹仟零伍元。'
  const workbook = utils.book_new()
  utils.book_append_sheet(
    workbook,
    utils.aoa_to_sheet([
      ['原件', '数量'],
      ['BIFF8-WQA-MARK', 39],
    ]),
    'Legacy'
  )
  const files = [
    ['wqa-long.csv', 'text/csv', Buffer.from(longFile)],
    [
      'wqa-utf16.txt',
      'text/plain',
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')]),
    ],
    [
      'wqa-legacy.xls',
      'application/vnd.ms-excel',
      write(workbook, { type: 'buffer', bookType: 'biff8' }),
    ],
    ['wqa-unreadable.zip', 'application/zip', Buffer.from('test fixture')],
  ].map(([name, type, bytes]) => [name, type, bytes.toString('base64')])
  const input = 'footer textarea'
  await field(input, question)
  await evalUi(`(() => {
    const data=new DataTransfer();
    for(const [name,type,encoded] of ${q(files)}) {
      data.items.add(new File([Uint8Array.from(atob(encoded),x=>x.charCodeAt(0))],name,{type}));
    }
    const field=document.querySelector('footer input[type=file]');field.files=data.files;
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`)
  const footerHas = (name) =>
    evalUi('document.querySelector("footer").innerText.includes(' + q(name) + ')')
  await until(
    async () =>
      (await footerHas('wqa-long.csv')) &&
      (await footerHas('wqa-utf16.txt')) &&
      (await footerHas('wqa-legacy.xls')),
    'Valid attachments from a mixed selection did not all enter the draft'
  )
  assert.equal(await footerHas('wqa-unreadable.zip'), false)
  await exitApp()
  await launch()
  await until(
    async () =>
      (await readField(input)) === question &&
      (await footerHas('wqa-long.csv')) &&
      (await footerHas('wqa-utf16.txt')) &&
      (await footerHas('wqa-legacy.xls')),
    'Closed app lost draft text or attachments'
  )
  assert.equal(await dialogs(), 0, 'Configured default should reopen directly into its draft')
  await send(question)
  // The first send in a clean workspace is asynchronous and also revalidates
  // restored attachments. Wait for the first committed session before polling its reply.
  await until(async () => (await rawInvoke('chat_storage_query', {
    workspace: null,
    action: { type: 'summaries' },
  })).length > 0, 'Fresh workspace did not commit its first turn')
  const first = await terminalReply(question)
  assert.equal(first.reply.status, 'done')
  assert.equal(first.reply.model, 'deepseek-v4-pro')
  assert.equal(first.reply.serviceId, saved.id)
  assert.ok(
    first.reply.systemInstruction?.includes('WQA-INSTRUCTION-FIRST'),
    'Draft instruction should survive restart'
  )
  const actual = mock.fixture.state.requests.findLast(
    (r) =>
      r.method === 'POST' &&
      r.path.endsWith('/chat/completions') &&
      JSON.stringify(r.body.messages).includes(question)
  )
  assert.ok(actual, 'Model fixture did not receive first-turn request')
  const system = actual.body.messages.find((m) => m.role === 'system').content
  const user = JSON.stringify(actual.body.messages.findLast((m) => m.role === 'user').content)
  assert.ok(
    system.includes(instruction),
    'First-turn setting was not applied to the actual model request'
  )
  assert.ok(
    user.includes('EVIDENCE-END-7351'),
    'Provider did not receive the end of a >64,000-character attachment'
  )
  assert.ok(user.includes(utf16Text), 'Provider did not receive the correctly decoded UTF-16 file')
  assert.ok(user.includes('BIFF8-WQA-MARK'), 'Provider did not receive legacy Excel cells')
  await exitApp()
  await launch()
  await sleep(600)
  assert.equal(await checked(saved.baseUrl, saved.id), true)
  assert.equal(await checked(endpoint), false)
  assert.equal(
    await dialogs(),
    0,
    'A valid default custom credential must not reopen DeepSeek setup'
  )
  await freshChat()
  const afterRestart = 'WQA cold launch with saved model account'
  await send(afterRestart)
  const reopened = await terminalReply(afterRestart)
  assert.equal(reopened.reply.status, 'done')
  assert.equal(reopened.reply.serviceId, saved.id)
  await openSettings()
  await click('Edit and verify|编辑与凭据')
  await until(
    () => evalUi("document.querySelector('#connection-key')?.placeholder.length > 0"),
    'Editing a configured profile must reuse the stored credential'
  )
  assert.equal(await readField(key), '')
  await click('Load model list|读取模型列表')
  await until(
    () => evalUi("document.querySelectorAll('#connection-model option').length > 2"),
    'Saved credential catalog failed'
  )
  await field(select, 'deepseek-flash')
  await evalUi(
    "(()=>{const el=[...document.querySelectorAll('form label')].find(x=>/default for new chats|新对话的默认模型/.test(x.textContent))?.querySelector('input');if(!el) throw Error('Default preference missing');if(el.checked) el.click()})()"
  )
  await click('Save connection|保存连接')
  await until(
    async () => (await profiles()).length === 2,
    'Adding a second model did not keep the first connection'
  )
  const second = (await profiles()).find((p) => p.id !== saved.id)
  assert.equal(second.model, 'deepseek-flash')
  assert.equal(await checked(second.baseUrl, second.id), true)
  assert.equal(await evalUi("localStorage.getItem('chat-demo:default-model-service')"), saved.id)
  const removeProfile = async (model) => {
    await evalUi(`(() => {
      const action=[...document.querySelectorAll('button')].find(btn=>/^(?:Remove|移除)$/.test(btn.textContent.trim()) &&
        btn.parentElement.parentElement.textContent.includes(${q(model)}));
      if(!action)throw Error('No removal action for '+${q(model)});
      action.click();
    })()`)
    await click('Remove connection|确认移除')
    await until(
      async () => (await profiles()).every((p) => p.model !== model),
      'Removed connection still listed'
    )
  }
  await removeProfile(second.model)
  assert.equal(await checked(second.baseUrl, second.id), false)
  assert.equal(
    await checked(saved.baseUrl, saved.id),
    true,
    'Removing a model removed the other account slot'
  )
  await removeProfile(saved.model)
  assert.equal(await checked(saved.baseUrl, saved.id), false)
  assert.equal(await evalUi("localStorage.getItem('chat-demo:default-model-service')"), null)
  assert.ok(
    (
      await rawInvoke('chat_storage_query', {
        workspace: null,
        action: { type: 'sessionSnapshot', id: reopened.session.id },
      })
    ).session.messages.length >= 2
  )
  await closeDialog()
  return {
    cleanSetup: true,
    credentialRejectedWithAction: true,
    providerDraftRetained: true,
    modelDiscovery: true,
    firstReply: first.reply.status,
    coldStart: reopened.reply.status,
    savedDraftTextAndOriginals: true,
    firstTurnInstructionOnWire: true,
    mixedBatchValidFiles: 3,
    longTailOnWire: true,
    utf16OnWire: true,
    legacyXlsOnWire: true,
    singleDefaultPreserved: true,
    savedKeyReused: true,
    modelCredentialsRemoved: true,
    historyPreserved: true,
  }
}
