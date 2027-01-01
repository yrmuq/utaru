import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

const { outputFiles, metafile } = await build({
  entryPoints: ['terminal/editor.mjs'], bundle: true, minify: true, target: 'es2022',
  format: 'iife', write: false, metafile: true,
})

// The runtime image omits the original package directories. Retain their notices in the bundle.
const licenses = new Map()
const [bundle] = Object.values(metafile.outputs)
for (const file of Object.keys(bundle.inputs)) {
  const match = file.match(/^.*node_modules\/((?:@[^/]+\/)?[^/]+)/)
  if (!match) continue
  const [dir, name] = match
  const notice = readFileSync(dir + '/LICENSE', 'utf8').trim()
  if (!licenses.has(notice)) licenses.set(notice, new Set())
  licenses.get(notice).add(name)
}
process.stdout.write(outputFiles[0].contents)
for (const [notice, names] of licenses) {
  process.stdout.write('\n/*! ' + [...names].sort().join(', ') + '\n' + notice.replaceAll('*/', '* /') + '\n*/\n')
}
