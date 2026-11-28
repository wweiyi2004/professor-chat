import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Compiler, type Configuration } from '@rspack/core'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

function emitThirdPartyLicenses(compiler: Compiler) {
  const plugin = 'ThirdPartyLicenses'
  compiler.hooks.thisCompilation.tap(plugin, (compilation) => {
    const packages = new Set([
      path.resolve(root, 'node_modules/pdfjs-dist'),
      path.resolve(root, 'node_modules/xlsx'),
    ])
    compilation.hooks.finishModules.tap(plugin, (modules) => {
      for (const module of modules) {
        const resource = module.nameForCondition()
        if (!resource) {
          continue
        }
        const segments = resource.split(/[\\/]/)
        const dependency = segments.lastIndexOf('node_modules') + 1
        if (dependency === 0 || !segments[dependency]) {
          continue
        }
        const packageEnd = dependency + (segments[dependency].startsWith('@') ? 2 : 1)
        packages.add(segments.slice(0, packageEnd).join(path.sep))
      }
    })
    compilation.hooks.processAssets.tap(
      { name: plugin, stage: rspack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
      () => {
        const licenses = new Set<string>()
        const missing: string[] = []
        const manifests = [...packages].map((directory) => {
          const metadata = JSON.parse(
            readFileSync(path.join(directory, 'package.json'), 'utf8')
          ) as { name: string; version: string; license?: string; repository?: unknown }
          return { directory, ...metadata }
        })
        const micromark = manifests.find(({ name }) => name === 'micromark')
        for (const { directory, name, version, license, repository } of manifests) {
          const notices = readdirSync(directory, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /^(licen[cs]e|notice|copying)([._-].*)?$/i.test(entry.name))
            .map((entry) => path.join(directory, entry.name))
            .sort()
          // Some micromark monorepo packages omit the shared MIT license from their tarballs.
          if (
            !notices.length &&
            micromark &&
            license === 'MIT' &&
            repository === `https://github.com/micromark/micromark/tree/main/packages/${name}`
          ) {
            notices.push(path.join(micromark.directory, 'license'))
          }
          if (!notices.length) {
            missing.push(`${name}@${version}`)
          }
          for (const notice of notices) {
            licenses.add(`${name}@${version}\n\n${readFileSync(notice, 'utf8').trim()}`)
          }
        }
        if (missing.length) {
          throw new Error(`Missing third-party licenses for ${missing.sort().join(', ')}`)
        }
        for (const [name, notice] of [
          ['IBM Plex Mono', 'IBM-Plex-OFL.txt'],
          ['KaTeX fonts', 'KaTeX-OFL.txt'],
          ['Source Han Serif', 'Source-Han-Serif-OFL.txt'],
        ]) {
          licenses.add(`${name}\n\n${readFileSync(path.resolve(root, 'src/assets/fonts', notice), 'utf8').trim()}`)
        }
        compilation.emitAsset(
          'THIRD-PARTY-LICENSES.txt',
          new rspack.sources.RawSource(`${[...licenses].sort().join('\n\n---\n\n')}\n`)
        )
      }
    )
  })
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: './src/main.tsx',
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      { test: /\.css$/, exclude: /\.module\.css$/, type: 'css', use: [cssLoader] },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf|png)$/, type: 'asset/resource' },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({ __API_ORIGIN__: JSON.stringify(apiOrigin) }),
    ...(!dev ? [{ apply: emitThirdPartyLicenses }] : []),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        { from: path.resolve(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'), to: 'static/pdf/pdf.worker.min.js' },
        { from: path.resolve(root, 'node_modules/pdfjs-dist/cmaps'), to: 'static/pdf/cmaps' },
        { from: path.resolve(root, 'node_modules/pdfjs-dist/standard_fonts'), to: 'static/pdf/standard_fonts' },
        { from: path.resolve(root, 'node_modules/pdfjs-dist/LICENSE'), to: 'static/pdf/LICENSE' },
        { from: path.resolve(root, 'node_modules/xlsx/LICENSE'), to: 'static/sheetjs/LICENSE' },
      ],
    }),
  ],
  performance: { hints: false },
  devServer: { port: 8090, ...devServer },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(createConfig())
