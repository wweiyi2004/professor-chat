import assert from 'node:assert/strict'
import { readWebPage, runWebSearch, type WebToolTransport } from './web.js'

const response = (body: string, contentType = 'application/json'): Response =>
  new Response(body, { status: 200, headers: { 'content-type': contentType } })

const checkWebTools = async (): Promise<void> => {
  let readUrl = ''
  const transport: WebToolTransport = {
    async search(input, signal) {
      signal.throwIfAborted()
      assert.deepEqual(input.queries, ['attention'])
      return response(
        JSON.stringify({
          results: [
            {
              title: 'Paper',
              url: 'https://example.edu/paper',
              snippet: 'Attention works.',
              published_at: '2026-01-02T00:00:00Z',
            },
            {
              title: 'Duplicate',
              url: 'https://example.edu/paper',
              snippet: 'ignored',
            },
          ],
        })
      )
    },
    async read(url, signal) {
      signal.throwIfAborted()
      readUrl = url
      return response(
        '<html><head><title>A &amp; B</title><style>hidden</style></head><body><script>bad()</script><h1>Result</h1><p>Evidence &lt;shown&gt;.</p></body></html>',
        'text/html'
      )
    },
  }

  const search = await runWebSearch(
    transport,
    { id: 'search-1', queries: ['attention'] },
    new AbortController().signal
  )
  assert.equal(search.use.type, 'server_tool_use')
  assert.equal(search.use.name, 'deepseek_web_search')
  assert.deepEqual(search.use.input, { action: 'search', queries: ['attention'] })
  assert.equal(search.result.type, 'web_search_tool_result')
  assert.deepEqual(search.result.content, [
    {
      type: 'web_search_result',
      title: 'Paper',
      url: 'https://example.edu/paper',
      snippet: 'Attention works.',
      site_icon: null,
      site_name: 'example.edu',
      encrypted_content: '',
      page_age: '2026-01-02T00:00:00Z',
    },
  ])

  const page = await readWebPage(
    transport,
    { id: 'read-1', url: 'https://example.edu/paper' },
    new AbortController().signal
  )
  assert.equal(readUrl, 'https://example.edu/paper')
  assert.equal(page.result.type, 'web_fetch_tool_result')
  assert.equal(page.result.content.type, 'web_fetch_result')
  if (page.result.content.type === 'web_fetch_result') {
    assert.equal(page.result.content.content.title, 'A & B')
    assert.equal(page.result.content.content.source.data, 'Result\nEvidence <shown>.')
  }
  await assert.rejects(
    readWebPage(transport, { id: 'bad', url: 'file:///etc/passwd' }, new AbortController().signal),
    /HTTP or HTTPS/
  )
}

await checkWebTools()
