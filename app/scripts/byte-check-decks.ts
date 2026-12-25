/**
 * Rebuild Mark's presentations and compare their PowerPoint bytes.
 *
 *   npx tsx scripts/byte-check-decks.ts <package folder> <lesson-data folder> [--out <folder>]
 *
 * Run from app/. The package may have JSON under _json_for_lesson_editor/<Subject>/<SS>/ and
 * presentations under <Subject>/<SS>/, or separate Drive folders such as <Subject>_JSON/<SS>/ and
 * <Subject>/<SS>/. Aids files are optional. Give the upstream data/outputs/v2 folder (or a subset
 * of it) as the second argument. --out saves each successful build under the JSON tree path and
 * refuses to overwrite an existing file.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { parseArgs } from 'node:util'

import { buildDeckWithReport } from '../src/decks'
import { compareDecks } from '../src/decks/compareDecks'
import { deckSidecarKind, readDeckUpload } from '../src/decks/importFiles'
import { deckBuildData } from '../src/decks/renderVersion'
import { readDeckSpec, storeDeckSpec } from '../src/decks/storage'
import { isObject } from '../src/ingest/resourceLinks'
import { rawToBundle } from '../src/ingest/toBundle'
import type { LessonBundleVersion } from '../src/payload-types'

async function findFiles(folder: string, matches: (name: string) => boolean) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && matches(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
}

async function readPlans(folder: string) {
  const plans = new Map<string, Record<string, unknown>>()
  for (const path of await findFiles(folder, (name) => name.endsWith('_data.json'))) {
    const plan: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!isObject(plan) || !isObject(plan.META) || typeof plan.META.unitId !== 'string') continue
    if (plans.has(plan.META.unitId))
      throw new Error(`More than one plan for ${plan.META.unitId} (${path})`)
    plans.set(plan.META.unitId, plan)
  }
  return plans
}

async function uploadFile(path: string) {
  return new File([await readFile(path)], basename(path))
}

async function optionalUploadFile(path: string) {
  try {
    return await uploadFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function jsonInputDir(packageDir: string) {
  const nested = join(packageDir, '_json_for_lesson_editor')
  try {
    if ((await stat(nested)).isDirectory()) return nested
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return packageDir
}

function presentationStrand(strand: string) {
  const [subject, ...rest] = strand.split(sep)
  return subject?.endsWith('_JSON') ? join(subject.slice(0, -'_JSON'.length), ...rest) : strand
}

async function readPicture(folder: string, artId: string) {
  for (const extension of ['png', 'jpg', 'jpeg']) {
    try {
      return await readFile(join(folder, `${artId}.${extension}`))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw new Error(`The picture "${artId}" is missing from ${folder}`)
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const oneLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s*\r?\n\s*/g, ' ')

async function compareBuild(pptx: Buffer, presentations: string, deck: string) {
  const originals = await findFiles(presentations, (name) => name === deck)
  if (originals.length !== 1) {
    throw new Error(`Expected one copy of ${deck} in ${presentations}, found ${originals.length}`)
  }
  const original = await readFile(originals[0]!)
  if (sha256(pptx) === sha256(original)) return ''
  const { same, differences } = await compareDecks(pptx, original)
  if (same) return 'bytes only'
  return differences
    .map(({ part, slide, kind }) => `${part}${slide ? ` (slide ${slide})` : ''} ${kind}`)
    .join(', ')
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' } },
  })
  const [packageDir, dataDir] = positionals
  if (positionals.length !== 2 || !packageDir || !dataDir) {
    throw new Error(
      'Usage: npx tsx scripts/byte-check-decks.ts <package folder> <lesson-data folder> [--out <folder>]',
    )
  }

  const inputDir = await jsonInputDir(packageDir)
  const sidecars = await findFiles(inputDir, (name) => deckSidecarKind(name) === 'presentation-ids')
  if (!sidecars.length) throw new Error(`No Lnn.ids.json files in ${inputDir}`)
  const plans = await readPlans(dataDir)
  const counts = { same: 0, different: 0, failed: 0 }

  for (const sidecar of sidecars) {
    const folder = dirname(sidecar)
    const strand = relative(inputDir, folder)
    let name = relative(inputDir, sidecar)
    let pptx: Buffer
    try {
      const idsFile = await uploadFile(sidecar)
      const ids: unknown = JSON.parse(await idsFile.text())
      if (
        !isObject(ids) ||
        typeof ids.unitId !== 'string' ||
        typeof ids.lesson !== 'number' ||
        !Number.isSafeInteger(ids.lesson) ||
        ids.lesson < 1 ||
        typeof ids.deck !== 'string' ||
        basename(ids.deck) !== ids.deck ||
        !ids.deck.endsWith('.pptx')
      ) {
        throw new Error('The IDs file needs a unitId, a lesson number and a .pptx file name')
      }
      name = ids.deck
      const rawPlan = plans.get(ids.unitId)
      if (!rawPlan) throw new Error(`No lesson plan with META.unitId ${ids.unitId}`)
      if (!Array.isArray(rawPlan.LESSONS)) throw new Error(`No LESSONS list in plan ${ids.unitId}`)

      const stem = sidecar.replace(/\.ids\.json$/i, '')
      const [specFile, aidsFile] = await Promise.all([
        uploadFile(`${stem}.spec.json`),
        optionalUploadFile(`${stem}.aids.json`),
      ])
      // The app validates and pairs the three files on import. Aids go to their own fields, so the
      // PowerPoint builder gets the spec read back from storage and the separate aids builder gets
      // the aids.
      const { specs } = await readDeckUpload(
        [specFile, aidsFile, idsFile].filter((file): file is File => file !== undefined),
      )
      const input = specs[0]!
      const spec = readDeckSpec(storeDeckSpec(input.raw))
      if (!isObject(spec)) throw new Error('The imported presentation spec could not be read')
      const art = new Map<string, Buffer>()
      for (const id of input.artIds) {
        if (id) art.set(id, await readPicture(join(folder, 'art'), id))
      }
      const data = deckBuildData(rawToBundle(rawPlan) as unknown as LessonBundleVersion)
      const build = await buildDeckWithReport(spec, data, ids.lesson, art)
      if (!build.pptx || build.report.errors.length) {
        throw new Error(build.report.errors[0] ?? 'The builder wrote no PowerPoint file')
      }
      pptx = build.pptx
      if (values.out) {
        const output = join(values.out, strand)
        await mkdir(output, { recursive: true })
        await writeFile(join(output, name), pptx, { flag: 'wx' })
      }
    } catch (error) {
      counts.failed++
      console.log(`${name}: could not build (${oneLine(error)})`)
      continue
    }

    const difference = await compareBuild(
      pptx,
      join(packageDir, presentationStrand(strand), 'Presentations'),
      name,
    ).catch((error: unknown) => `could not compare: ${oneLine(error)}`)
    if (difference) {
      counts.different++
      console.log(`${name}: different (${difference})`)
    } else {
      counts.same++
      console.log(`${name}: same`)
    }
  }

  console.log(
    `${counts.same} same, ${counts.different} different, ${counts.failed} could not build`,
  )
  return counts.same === sidecars.length ? 0 : 1
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(`byte-check-decks: ${oneLine(error)}`)
  return 2
})
