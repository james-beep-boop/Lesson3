/**
 * `npm run generate:technician-guide` (from `app/`): rewrites `content.generated.ts` from Part 1 of
 * `docs/OPS.md`. Run it after every change to OPS.md Part 1 and commit the result (see `render.ts`).
 *
 * An optional argument names OPS.md elsewhere, as in the deps container, where it is mounted alone:
 * `scripts/in-deps.sh npm run generate:technician-guide -- /repo/docs/OPS.md`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { format, resolveConfig } from 'prettier'

import { opsPart1Fingerprint, renderTechnicianGuide } from './render'

const here = dirname(fileURLToPath(import.meta.url))
const opsPath = process.argv[2] ?? join(here, '..', '..', '..', '..', '..', '..', 'docs', 'OPS.md')
const target = join(here, 'content.generated.ts')

const ops = readFileSync(opsPath, 'utf8')
const source = `// GENERATED from docs/OPS.md Part 1 by \`npm run generate:technician-guide\`. Do not edit.
/** SHA-256 of the Part 1 Markdown this was made from (the freshness test checks it). */
export const TECHNICIAN_GUIDE_SOURCE_SHA256 = ${JSON.stringify(opsPart1Fingerprint(ops))}
export const TECHNICIAN_GUIDE_HTML = ${JSON.stringify(renderTechnicianGuide(ops))}
`
writeFileSync(
  target,
  await format(source, { ...(await resolveConfig(target)), filepath: target }),
  'utf8',
)
console.log(`Wrote ${target}`)
