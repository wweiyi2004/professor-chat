import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rspack } from '@rspack/core'
import { createConfig } from '../rspack.config.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
export const projectImport = (path) => JSON.stringify(join(root, 'src', path).replaceAll('\\', '/'))

export const runBrowserFixture = async (source, check, browserArgs = []) => {
  const sandbox = await mkdtemp(join(tmpdir(), 'professor-chat-ui-'))
  const dist = join(sandbox, 'dist')
  const entry = join(sandbox, 'entry.tsx')
  await writeFile(entry, source)

  const base = createConfig()
  const compiler = rspack({
    ...base,
    context: root,
    entry,
    output: { ...base.output, path: dist, clean: false },
    resolve: { ...base.resolve, modules: [join(root, 'node_modules'), 'node_modules'] },
  })
  let server
  let child
  let socket
  try {
    await new Promise((resolve, reject) => {
      compiler.run((error, stats) => {
        if (error || stats?.hasErrors()) {
          reject(error ?? Error(stats.toString({ all: false, errors: true })))
        } else {
          resolve()
        }
      })
    })
    server = createServer(async (request, response) => {
      const name = new URL(request.url, 'http://127.0.0.1').pathname
      const testFile = join(dist, name === '/' ? 'index.html' : name)
      try {
        response.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' :
          name.endsWith('.css') ? 'text/css' : 'text/html')
        response.end(await readFile(testFile))
      } catch {
        response.writeHead(404).end()
      }
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const browser = process.env.REFERENCE_BROWSER ??
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    const profile = join(sandbox, 'profile')
    const testUrl = `http://127.0.0.1:${server.address().port}/`
    child = spawn(browser, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', ...browserArgs,
      `--user-data-dir=${profile}`, testUrl,
    ], { windowsHide: true, stdio: 'ignore' })
    const waitFor = async (probe) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const result = await probe()
        if (result) {return result}
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw Error('Browser did not finish the UI fixture within 15 seconds')
    }
    const target = await waitFor(async () => {
      try {
        const [debugPort] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')
        const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()
        return targets.find((target) => target.url === testUrl)
      } catch {
        return undefined
      }
    })
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    let id = 0
    let scriptError
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.method === 'Runtime.exceptionThrown') {
        scriptError = message.params.exceptionDetails.exception?.description
      }
    })
    socket.send(JSON.stringify({ id: ++id, method: 'Runtime.enable' }))
    const send = (method, params) => new Promise((resolve) => {
      const queryId = ++id
      const handle = (event) => {
        const message = JSON.parse(event.data)
        if (message.id === queryId) {
          socket.removeEventListener('message', handle)
          resolve(message.result)
        }
      }
      socket.addEventListener('message', handle)
      socket.send(JSON.stringify({ id: queryId, method, params }))
    })
    const evaluate = async (expression) => {
      if (scriptError) {throw Error(scriptError)}
      const result = await send('Runtime.evaluate', { expression, returnByValue: true })
      if (result?.exceptionDetails) {
        throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      }
      return result?.result?.value
    }
    await check({ evaluate, send, waitFor })
  } finally {
    socket?.close()
    if (child?.pid) {
      await new Promise((resolve) => {
        child.once('close', resolve)
        child.kill()
      })
    }
    server?.close()
    await new Promise((resolve) => compiler.close(resolve))
    await rm(sandbox, { recursive: true, force: true, maxRetries: 10 })
  }
}
