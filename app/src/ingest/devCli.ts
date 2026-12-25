import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Payload } from 'payload'

import { IngestError } from './errors'
import { extractAresData, extractAresJson } from './extract'
import type { LessonSetRefused } from './lessonManifest'
import { retirementMessage } from './lessonRetirements'
import { prepareItems } from './prepare'
import { checkNumberClaims, releasePreview } from './releasePreview'
import type { IngestItem, IngestRejection, IngestResult } from './types'
import { writePrepared } from './write'

/** A recognised ARES data file: a `.js` module or a `.json` export. */
const isDataFile = (f: string): boolean => f.endsWith('.js') || f.endsWith('.json')

/** Flat list of `.js`/`.json` data files for the given file/dir inputs (sorted, de-duped). */
function gatherDataFiles(inputPaths: string[]): string[] {
  const out = new Set<string>()
  for (const input of inputPaths) {
    const resolved = path.resolve(input)
    const st = statSync(resolved)
    if (st.isDirectory()) {
      for (const entry of readdirSync(resolved).sort()) {
        if (isDataFile(entry)) out.add(path.join(resolved, entry))
      }
    } else if (isDataFile(resolved)) {
      out.add(resolved)
    } else {
      throw new IngestError(`Not a .js/.json file or directory: ${input}`)
    }
  }
  return [...out]
}

/** Extract a data file's raw bundle: `.json` via JSON.parse, `.js` via the safe AST parse. */
const extractDataFile = (file: string, source: string): Record<string, unknown> =>
  file.endsWith('.json') ? extractAresJson(source) : extractAresData(source)

const refusalOf = (e: LessonSetRefused): IngestRejection => ({
  file: e.setId ?? 'Lesson set',
  error: e.message,
})

/** Atomic CLI entry: any pre-flight failure prevents all writes. Trusted callers only. */
export async function ingestItems(payload: Payload, items: IngestItem[]): Promise<IngestResult[]> {
  if (items.length === 0) throw new IngestError('No bundles to ingest.')
  const { prepared, rejected } = await prepareItems(payload, items, false)
  const identityPreview = await releasePreview(
    payload,
    prepared.filter((p) => p.identity),
    { payload },
  )
  rejected.push(
    ...identityPreview.rejected.map(({ item, error }) => ({ file: item.name, error })),
    ...identityPreview.refused.map(refusalOf),
    ...checkNumberClaims(prepared, identityPreview.preview).map(({ item, error }) => ({
      file: item.name,
      error,
    })),
    ...identityPreview.preview.flatMap(({ file, retirement }) =>
      retirement
        ? [
            {
              file,
              error: `${retirement.retirements.map(retirementMessage).join(' ')} Confirm this release in Manage → Upload lesson plans, presentations and documents.`,
            },
          ]
        : [],
    ),
  )
  if (rejected.length > 0) {
    throw new IngestError(
      `Pre-flight failed (${rejected.length}/${items.length} file(s)); nothing was written:\n  - ` +
        rejected.map((r) => `${r.file}: ${r.error}`).join('\n  - '),
    )
  }
  return (await writePrepared(payload, prepared)).bundles
}

/**
 * Ingest every `.js`/`.json` data file under the given file/dir paths (CLI entry point).
 * Thin wrapper over `ingestItems`: gathers files and hands each as an extract-thunk so a
 * parse error is aggregated in pre-flight like any other problem.
 */
export async function ingestPaths(payload: Payload, inputPaths: string[]): Promise<IngestResult[]> {
  const files = gatherDataFiles(inputPaths)
  if (files.length === 0) {
    throw new IngestError(`No .js/.json files found at: ${inputPaths.join(', ')}`)
  }
  return ingestItems(
    payload,
    files.map((file) => ({
      name: path.basename(file),
      extract: () => extractDataFile(file, readFileSync(file, 'utf8')),
    })),
  )
}
