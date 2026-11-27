import { rspack } from '@rspack/core'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Compile the project's real Markdown renderer at design time so the standalone
// HTML preview can open offline without shipping its rendering dependencies.
const directory = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(directory)
const output = path.join(root, 'build', 'reading-preview')
const compiler = rspack({
  context: root,
  target: 'node',
  mode: 'production',
  plugins: [new rspack.DefinePlugin({ __API_ORIGIN__: JSON.stringify('') })],
  entry: './preview/reading.tsx',
  output: { path: output, filename: 'render.cjs', library: { type: 'commonjs2' } },
  externals: [({ request }, done) => {
    if (request && !request.startsWith('.') && !path.isAbsolute(request)) {
      return done(null, 'commonjs ' + request)
    }
    return done()
  }],
  resolve: { extensions: ['.tsx', '.ts', '.js'], extensionAlias: { '.js': ['.ts', '.tsx', '.js'] } },
  module: { rules: [
    { test: /\.css$/, type: 'asset/source' },
    { test: /\.tsx?$/, loader: 'builtin:swc-loader', options: {
      jsc: { parser: { syntax: 'typescript', tsx: true }, transform: { react: { runtime: 'automatic' } } }
    } }
  ] }
})
await new Promise((resolve, reject) => compiler.run((error, stats) => {
  compiler.close(() => {
    if (error || stats?.hasErrors()) reject(error ?? new Error(stats.toString('errors-only')))
    else resolve()
  })
}))
// The renderer imports a viewport query for citation popovers. Layout is CSS
// driven in the preview; no DOM effects run during static rendering.
globalThis.window = { matchMedia: () => ({ matches: false }) }
process.env.NODE_ENV = 'production'
const { renderReading } = createRequire(import.meta.url)(path.join(output, 'render.cjs'))
const md = await readFile(path.join(directory, 'sampling.md'), 'utf8')
const rendered = renderReading(md).replace(/([\p{Script=Han}\w.%\u00a0]{1,6})〔([12])〕/gu, (_, ending, n) => {
  const id = n === '1' ? 'log' : 'methods'
  return '<span class="ref-anchor">' + ending + '<button class="cite" data-source="' + id + '" aria-label="打开引用 ' + n + '">' + n + '</button></span>'
})
const document = path.join(root, 'output/prototype/index.html')
const original = await readFile(document, 'utf8')
const slot = /(<template id="sampling-prose">)[\s\S]*?(<\/template>)/
if (!slot.test(original)) throw new Error('Missing sampling-prose template')
await writeFile(document, original.replace(slot, (_, start, end) => start + rendered + end))
