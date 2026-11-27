import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rspack } from '@rspack/core'

const root = fileURLToPath(new URL('../../', import.meta.url))
const output = path.resolve(root, 'output/host-benchmark')
const ui = path.join(output, 'ui')
process.env.NODE_ENV = 'production'
const { createConfig } = await import('../../rspack.config.ts')
const config = createConfig()
const compiler = rspack({
  ...config,
  context: root,
  entry: './preview/host-benchmark/main.tsx',
  output: { ...config.output, path: ui },
})

await new Promise((resolve, reject) => {
  compiler.run((error, stats) => {
    compiler.close((closeError) => {
      if (error || closeError || stats?.hasErrors()) {
        reject(error ?? closeError ?? new Error(stats.toString('errors-only')))
      } else {
        resolve()
      }
    })
  })
})

const files = []
for (const name of await readdir(ui, { recursive: true, withFileTypes: true })) {
  if (!name.isFile()) {
    continue
  }
  const file = path.join(name.parentPath, name.name)
  const bytes = await readFile(file)
  files.push({
    path: path.relative(ui, file).split(path.sep).join('/'),
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })
}
files.sort((left, right) => left.path.localeCompare(right.path, 'en'))
const manifest = JSON.stringify(files, null, 2) + '\n'
await writeFile(path.join(output, 'ui-manifest.json'), manifest)
process.stdout.write(
  `UI: ${files.length} files, ${files.reduce((size, file) => size + file.bytes, 0)} bytes\n`
)
process.stdout.write(`Manifest SHA-256: ${createHash('sha256').update(manifest).digest('hex')}\n`)
