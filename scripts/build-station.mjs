// Builds the station: one file a machine runs with Node and nothing installed
// beside it. CI attaches it to the rolling "payload" release. docs/machines.md
// says how a machine runs it.
import { chmodSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'dist', 'station.mjs')

await build({
  entryPoints: [path.join(root, 'src/station/main.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: '#!/usr/bin/env node' },
})

chmodSync(outfile, 0o755)
console.log('station → dist/station.mjs')
