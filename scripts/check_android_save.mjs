// Run against an isolated tsc --noEmit false --outDir <directory> build.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const chunks = new Map()
const results = []
const cleanup = []
let ticket = 0
let nextOutcome = true
let failAppend = false
const decoder = new TextDecoder()
Object.assign(globalThis, { window: globalThis, isTauri: true })
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'Mozilla/5.0 (Linux; Android 15)' },
  configurable: true,
})
globalThis.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
  if (command === 'android_save_begin') {
    const key = `fixture-${++ticket}`
    chunks.set(key, [])
    return key
  }
  if (command === 'android_save_append') {
    if (failAppend) { throw Error('Fixture staging error') }
    const end = 4 + new DataView(args.buffer, args.byteOffset).getUint32(0, true)
    const header = JSON.parse(decoder.decode(args.subarray(4, end)))
    const bytes = args.subarray(end)
    const existing = chunks.get(header.ticket)
    assert.equal(header.offset, existing.reduce((size, chunk) => size + chunk.length, 0))
    assert.ok(bytes.length <= 256 * 1024)
    existing.push(Buffer.from(bytes))
    return
  }
  if (command === 'android_save_finish') {
    const buffer = Buffer.concat(chunks.get(args.ticket))
    assert.equal(buffer.length, args.size)
    results.push({ args, buffer })
    return nextOutcome
  }
  if (command === 'android_save_cancel') {
    cleanup.push(args.ticket)
    chunks.delete(args.ticket)
    return
  }
  throw Error(`Unexpected native command: ${command}`)
} }

const { saveLocalBlob } = await import(pathToFileURL(resolve(process.argv[2], 'src/utils/saveLocalFile.js')))
const bytes = Buffer.alloc(600_591)
for (let index = 0; index < bytes.length; index++) { bytes[index] = index % 251 }
assert.equal(await saveLocalBlob('workspace.zip', new Blob([bytes], { type: 'application/zip' })), true)
assert.equal(results[0].buffer.compare(bytes), 0)
assert.equal(results[0].args.filename, 'workspace.zip')
assert.equal(results[0].args.mimeType, 'application/zip')

nextOutcome = false
assert.equal(await saveLocalBlob('研究论文.pdf', new Blob(['%PDF'], { type: 'application/pdf' })), false)
assert.deepEqual(cleanup, ['fixture-1', 'fixture-2'])
assert.equal(chunks.size, 0)

failAppend = true
await assert.rejects(() => saveLocalBlob('picture.png', new Blob([bytes], { type: 'image/png' })), /Fixture staging error/)
assert.deepEqual(cleanup, ['fixture-1', 'fixture-2', 'fixture-3'])
assert.equal(chunks.size, 0)
assert.equal(results.length, 2)
failAppend = false
nextOutcome = true
assert.equal(await saveLocalBlob('retry.png', new Blob([bytes], { type: 'image/png' })), true)
assert.equal(results[2].buffer.compare(bytes), 0)
assert.deepEqual(cleanup, ['fixture-1', 'fixture-2', 'fixture-3', 'fixture-4'])
await assert.rejects(() => saveLocalBlob('too-large.zip', { size: 512 * 1024 * 1024 + 1 }), /size limit/)
assert.equal(ticket, 4)
console.log('Android generic file save uses bounded chunks, exact data and MIME, cancellation, and failure cleanup.')
