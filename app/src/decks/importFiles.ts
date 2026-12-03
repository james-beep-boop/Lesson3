import { createHash } from 'node:crypto'
import { basename, extname } from 'node:path'
import sharp from 'sharp'

import { IngestError } from '../ingest/errors'
import { isObject } from '../ingest/resourceLinks'
import {
  MAX_EXPANDED_BYTES,
  MAX_FILE_BYTES,
  openUploadZip,
  readBoundedZipEntry,
} from '../ingest/uploadFiles'
import { canonicalJson } from '../lib/canonicalJson'
import { deckAidsErrors, deckAidsWarnings } from './aids'
import { artIdPattern, deckArtIds, deckSpecErrors } from './spec'

const specName = /^L(\d+)(?:\.spec)?\.json$/i
const aidsName = /^L(\d+)\.aids\.json$/i
const isAids = (name: string) => /\.aids\.json$/i.test(name)
const folderOf = (name: string) => name.slice(0, name.length - basename(name).length)
const lessonOf = (name: string, pattern = specName) => {
  const match = pattern.exec(basename(name))
  return match ? Number(match[1]) : 0
}
const validNumber = (n: number) => Number.isSafeInteger(n) && n > 0

export type DeckImportSpec = {
  lessonNumber: number
  title: string
  raw: Record<string, unknown>
  aids?: Record<string, unknown>
  artIds: Set<string>
}

export function deckImportFingerprint({ raw, aids }: DeckImportSpec): string {
  // Keep existing fingerprints valid for imports without an aids file.
  const content = aids ? { spec: raw, ...aids } : raw
  return createHash('sha256').update(canonicalJson(content)).digest('hex')
}

function parseJson(name: string, text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new IngestError(`${name}: the file must contain valid JSON.`)
  }
}

function parseSpec(name: string, text: string, lessonNumber: number): DeckImportSpec {
  if (!validNumber(lessonNumber)) {
    throw new IngestError(`${name}: choose a lesson number or use a name like L1.spec.json.`)
  }
  const raw = parseJson(name, text)
  const errors = deckSpecErrors(raw)
  if (!isObject(raw) || errors.length) {
    throw new IngestError(`${name}: ${errors.slice(0, 4).join('; ')}`)
  }
  return {
    lessonNumber,
    title: raw.lesson_title_short as string,
    raw,
    artIds: deckArtIds(raw),
  }
}

async function attachAids(
  spec: DeckImportSpec | undefined,
  name: string,
  readText: () => Promise<string>,
  warnings: string[],
) {
  if (!spec) throw new IngestError(`${name}: upload this file with its matching presentation file.`)
  if (spec.aids)
    throw new IngestError(`${name}: choose one aids file for Lesson ${spec.lessonNumber}.`)
  const raw = parseJson(name, await readText())
  const errors = deckAidsErrors(raw)
  if (!isObject(raw) || errors.length) {
    throw new IngestError(`${name}: ${errors.slice(0, 4).join('; ')}`)
  }
  spec.aids = raw
  warnings.push(...deckAidsWarnings(raw, spec.raw).map((warning) => `${name}: ${warning}`))
}

async function readLooseSpecs(files: File[], lessonNumber: number | undefined, warnings: string[]) {
  const specs = files.filter((file) => !isAids(file.name))
  const aids = files.filter((file) => isAids(file.name))
  if (specs.length > 1) throw new IngestError('Choose one presentation file or one ZIP file.')
  const file = specs[0]
  const fileNumber = file ? lessonOf(file.name) : 0
  const orphan = aids.find(
    (aid) => !validNumber(fileNumber) || lessonOf(aid.name, aidsName) !== fileNumber,
  )
  if (orphan) {
    throw new IngestError(`${orphan.name}: upload this file with its matching presentation file.`)
  }
  if (!file || !/\.json$/i.test(file.name)) {
    throw new IngestError('Choose a JSON presentation file or a ZIP file.')
  }
  if (file.size > MAX_FILE_BYTES) throw new IngestError('The presentation file is too large.')
  if (fileNumber && lessonNumber !== undefined && lessonNumber !== fileNumber) {
    throw new IngestError('The lesson number does not match the file name.')
  }
  const spec = parseSpec(file.name, await file.text(), lessonNumber ?? fileNumber)
  for (const aid of aids) {
    await attachAids(
      spec,
      aid.name,
      () => {
        if (aid.size > MAX_FILE_BYTES) throw new IngestError(`${aid.name}: the file is too large.`)
        return aid.text()
      },
      warnings,
    )
  }
  return [spec]
}

const imageTypes = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' } as const
export type DeckArtFile = { data: Buffer; mimetype: string; name: string; size: number }

export async function readImportPicture(artId: string, data: Buffer): Promise<DeckArtFile | null> {
  const metadata = await sharp(data)
    .metadata()
    .catch(() => null)
  const format = metadata?.format as keyof typeof imageTypes | undefined
  if (!format || !Object.hasOwn(imageTypes, format)) return null
  return { data, mimetype: imageTypes[format], name: `${artId}.${format}`, size: data.length }
}

export async function readDeckUpload(
  files: File[],
  lessonNumber?: number,
): Promise<{ specs: DeckImportSpec[]; art: Map<string, DeckArtFile>; warnings: string[] }> {
  const art = new Map<string, DeckArtFile>()
  const warnings: string[] = []
  const file = files[0]
  if (files.length !== 1 || !file || !/\.zip$/i.test(file.name)) {
    return { specs: await readLooseSpecs(files, lessonNumber, warnings), art, warnings }
  }
  if (lessonNumber !== undefined) {
    throw new IngestError('Leave the lesson number blank when uploading a ZIP file.')
  }

  const zip = await openUploadZip(file)
  const entries = Object.values(zip.files).filter((entry) => {
    const name = entry.unsafeOriginalName ?? entry.name
    return !entry.dir && !name.startsWith('__MACOSX/') && !basename(name).startsWith('._')
  })
  const budget = { limit: MAX_EXPANDED_BYTES, remaining: MAX_EXPANDED_BYTES }
  const lessons = new Map<number, { name: string; spec: DeckImportSpec }>()
  for (const entry of entries) {
    const name = entry.unsafeOriginalName ?? entry.name
    if (!/\.spec\.json$/i.test(name) && !lessonOf(name)) continue
    const number = lessonOf(name)
    if (lessons.has(number)) {
      throw new IngestError(`The ZIP has more than one spec for Lesson ${number}.`)
    }
    const text = (await readBoundedZipEntry(entry, budget)).toString('utf8')
    lessons.set(number, { name, spec: parseSpec(name, text, number) })
  }
  for (const entry of entries) {
    const name = entry.unsafeOriginalName ?? entry.name
    if (!isAids(name)) continue
    const lesson = lessons.get(lessonOf(name, aidsName))
    const spec = lesson && folderOf(lesson.name) === folderOf(name) ? lesson.spec : undefined
    await attachAids(
      spec,
      name,
      async () => (await readBoundedZipEntry(entry, budget)).toString('utf8'),
      warnings,
    )
  }
  const specs = [...lessons.values()].map(({ spec }) => spec)
  if (!specs.length) throw new IngestError('The ZIP has no specs named like L1.spec.json.')

  const needed = new Set(specs.flatMap((spec) => [...spec.artIds]))
  for (const entry of entries) {
    const fileName = basename(entry.unsafeOriginalName ?? entry.name)
    const artId = basename(fileName, extname(fileName))
    if (!/\.(png|jpe?g|webp)$/i.test(fileName) || !artIdPattern.test(artId) || !needed.has(artId)) {
      continue
    }
    if (art.has(artId)) throw new IngestError(`The ZIP has more than one picture named ${artId}.`)
    const data = await readBoundedZipEntry(entry, budget, 10 * 1024 * 1024, 'picture')
    const picture = await readImportPicture(artId, data)
    if (!picture) throw new IngestError(`${fileName}: choose a PNG, JPEG, or WebP picture.`)
    art.set(artId, picture)
  }

  return { specs, art, warnings }
}
