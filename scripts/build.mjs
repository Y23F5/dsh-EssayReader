import { build } from 'esbuild'
import { cp, copyFile, readFile } from 'node:fs/promises'

const { name } = JSON.parse(await readFile('package.json', 'utf8'))
await build({
  entryPoints: ['src/client.tsx'],
  outfile: 'dist/client.js',
  platform: 'browser',
  target: 'es2022',
  format: 'cjs',
  bundle: true,
  minify: true,
  loader: { '.css': 'text' },
  define: { 'import.meta.url': 'document.baseURI' },
  external: ['react', 'react-dom', '@deepseek-ai/*'],
  banner: {
    js:
      'window.__ModuleLoader__.load({id:' +
      JSON.stringify(name) +
      ',factory:require=>{const module={exports:{}};const exports=module.exports;',
  },
  footer: { js: 'return module.exports}});' },
})
await build({
  entryPoints: ['src/host.ts'],
  outfile: 'dist/host.js',
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  minify: true,
  external: ['@deepseek-ai/cordis'],
})
const pdf = 'node_modules/pdfjs-dist/'
await copyFile(pdf + 'build/pdf.worker.min.mjs', 'dist/worker.mjs')
await copyFile(pdf + 'LICENSE', 'dist/PDFJS-LICENSE')
await copyFile('node_modules/zod/LICENSE', 'dist/ZOD-LICENSE')
await copyFile('node_modules/@deepseek-ai/dsh-home-paths/LICENSE', 'dist/DSH-HOME-PATHS-LICENSE')
for (const dir of ['standard_fonts', 'cmaps', 'wasm']) {
  await cp(pdf + dir, 'dist/' + dir, { recursive: true })
}
