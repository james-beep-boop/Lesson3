import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { PayloadRequest } from 'payload'

import { deckArtIds } from '../../decks/spec'
import type { LessonBundleVersion } from '../../payload-types'
import { IngestError } from '../errors'
import {
  MANIFEST_NAME,
  MISSING_FROM_SET,
  missingFromManifest,
  parseLessonManifest,
  sha256,
  type LessonManifest,
} from '../lessonManifest'
import { isObject } from '../resourceLinks'
import {
  matchSupportingFileName,
  parseSupportingFileName,
  type SupportingFileTarget,
} from '../supportingFileNames'
import { MAX_FILE_BYTES } from '../uploadFiles'
import { staleUpload } from './commit'
import {
  aidReferences,
  deckDestinations,
  deckTitles,
  fileLesson,
  matchingAidSpec,
} from './deckMatching'
import { fileStem, inspectJson, readAresFile, safePath } from './inputs'
import { loadOfficialPlans, planDestination } from './plans'
import { knownUploadKind, recogniseFile } from './registry'
import type { PlanDestination, UploadInput } from './types'

type IndexedFile = Omit<UploadInput, 'bytes' | 'json'> & {
  hash: string
  kind?: string
  plan?: PlanDestination
  deck?: {
    match: Record<string, unknown>
    titles?: ReturnType<typeof deckTitles>
    art: Set<string>
  }
  aid?: string[]
}

async function listFiles(root: string, directory = ''): Promise<string[]> {
  const names: string[] = []
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const name = directory ? `${directory}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) throw new IngestError(`Symbolic links are not supported: ${name}`)
    if (entry.isDirectory()) names.push(...(await listFiles(root, name)))
    else if (entry.isFile()) names.push(name)
    else throw new IngestError(`Only regular files can be imported: ${name}`)
  }
  return names
}

async function readFile(filename: string, max: number) {
  const handle = await open(
    filename,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new IngestError('Only regular files can be imported.')
    const { size } = stat
    if (size > max) throw new IngestError('This file is too large.')
    const bytes = Buffer.alloc(size)
    // Read the known length, even if another process extends the file while it is open.
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset)
      if (!bytesRead) throw new IngestError(staleUpload)
      offset += bytesRead
    }
    if ((await handle.stat()).size !== size) throw new IngestError(staleUpload)
    return bytes
  } finally {
    await handle.close()
  }
}

function readLessonId(file: UploadInput) {
  inspectJson(file)
  const raw = file.json
  if (
    !raw ||
    !Object.hasOwn(raw, 'lessonId') ||
    !(
      file.declared === 'lesson-deck' ||
      file.declared === 'deck-spec' ||
      'lesson_title_short' in raw
    )
  )
    return
  if (typeof raw.lessonId !== 'string' || !raw.lessonId.trim()) {
    file.error = 'The presentation has an invalid lesson ID.'
    return
  }
  file.lessonId = raw.lessonId
  delete raw.lessonId
}

function legacyKey(plan: PlanDestination) {
  return JSON.stringify([plan.subject.trim(), plan.grade, plan.substrandId])
}

function unitLabel(plan: PlanDestination) {
  return plan.unitId ? `${plan.unitId} (${plan.title})` : plan.title
}

export async function indexAresFolder(req: PayloadRequest, directory: string) {
  const root = path.resolve(directory)
  const stat = await lstat(root)
  if (stat.isSymbolicLink())
    throw new IngestError('Symbolic links are not supported as import folders.')
  if (!stat.isDirectory()) throw new IngestError('Import path must be a directory.')
  const names = (await listFiles(root)).sort()
  let manifest: LessonManifest | undefined
  let manifestHash: string | undefined
  if (names.includes(MANIFEST_NAME)) {
    const bytes = await readFile(path.join(root, MANIFEST_NAME), MAX_FILE_BYTES)
    manifest = parseLessonManifest(bytes.toString('utf8'))
    manifestHash = sha256(bytes)
  }

  async function load(name: string, id: string): Promise<UploadInput> {
    const fields = safePath(name)
      ? await readAresFile(name, name, (max) => readFile(path.join(root, name), max), manifest)
      : { error: 'This file has an invalid path.' }
    const file = {
      id,
      set: root,
      file: name,
      path: name,
      warnings: [],
      bytes: Buffer.alloc(0),
      ...fields,
    }
    if (!file.error && (!file.declared || knownUploadKind(file.declared))) readLessonId(file)
    return file
  }

  async function index(name: string, id: string): Promise<IndexedFile> {
    const file = await load(name, id)
    const result = file.error ? undefined : await recogniseFile(file)
    const { bytes, json, picture, ...rest } = file
    const hash = sha256(bytes)
    const kind = result?.match?.kind
    const entry: IndexedFile = { ...rest, kind, hash }
    if (picture && 'data' in picture) {
      const { name: pictureName, mimetype, size } = picture
      entry.picture = {
        name: pictureName,
        mimetype,
        size,
        hash,
        read: async () => {
          const data = await readFile(path.join(root, name), size)
          if (sha256(data) !== hash) throw new IngestError(staleUpload)
          return data
        },
      }
    }
    // A malformed spec can still carry enough information to find the affected unit.
    if (
      json &&
      isObject(json.META) &&
      (kind === 'lesson-plan' || 'LESSONS' in json || 'unitId' in json.META)
    ) {
      const raw = json.META
      const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
      const meta: LessonBundleVersion['meta'] = {
        subject: text(raw.subject),
        grade: typeof raw.grade === 'number' ? raw.grade : undefined,
        substrand_id: text(raw.substrand_id),
        substrand_name: text(raw.substrand_name),
        outputDir: text(raw.outputDir),
        filePrefix: text(raw.filePrefix),
        unitId: text(raw.unitId),
      }
      const lessons = (Array.isArray(json.LESSONS) ? json.LESSONS : []).map((lesson: unknown) =>
        isObject(lesson) ? { title: text(lesson.title), lessonId: text(lesson.lessonId) } : {},
      )
      entry.plan = planDestination(
        { meta, lessons },
        { id: -Number(id), official: null, subjectGrade: null, title: name },
        true,
      )
    }
    if (
      json &&
      (file.lessonId ||
        (typeof json.lesson_title_short === 'string' &&
          Array.isArray(json.unit_map_titles) &&
          json.unit_map_titles.every((title) => typeof title === 'string')))
    ) {
      const { lesson_title_short, unit_map_titles } = json
      const valid = kind === 'lesson-deck' || kind === 'deck-spec'
      entry.deck = {
        match: { lesson_title_short, unit_map_titles },
        titles: valid ? deckTitles(json) : undefined,
        art: valid ? deckArtIds(json) : new Set(),
      }
    }
    if (json && kind === 'teacher-aids') entry.aid = aidReferences(json)
    if (!kind && !result?.waiting && (entry.plan || entry.deck || /\.json$/i.test(name)))
      entry.error ??= result?.reason ?? 'This file does not match a known kind of ARES file.'
    return entry
  }

  const files: IndexedFile[] = []
  for (const name of names) {
    if (name === MANIFEST_NAME) continue
    files.push(await index(name, String(files.length + 1)))
  }

  const incoming = files.flatMap(({ plan }) => (plan ? [plan] : []))

  const official = await loadOfficialPlans(req, true)
  const plans = [...incoming, ...official]
  const incomingByLegacy = new Map(incoming.map((plan) => [legacyKey(plan), plan]))
  const officialByLegacy = new Map(official.map((plan) => [legacyKey(plan), plan]))
  function keyOf(plan: PlanDestination) {
    if (plan.unitId) return plan.unitId
    if (!plan.substrandId) return `plan ${plan.id}`
    const legacy = legacyKey(plan)
    const counterpart = (plan.id > 0 ? incomingByLegacy : officialByLegacy).get(legacy)
    return counterpart?.unitId || legacy
  }
  const incomingKeys = new Set(incoming.map(keyOf))
  const byId = new Map(plans.map((plan) => [plan.id, plan]))
  const byFolder = new Map<string, Set<string>>()
  const labels = new Map([...official, ...incoming].map((plan) => [keyOf(plan), unitLabel(plan)]))
  function rememberFolder(folder: string, key: string) {
    if (folder === '.') return
    const keys = byFolder.get(folder) ?? new Set()
    keys.add(key)
    byFolder.set(folder, keys)
  }
  for (const { plan, path: name } of files) {
    if (plan) rememberFolder(path.posix.dirname(name), keyOf(plan))
  }
  for (const plan of plans) {
    if (typeof plan.outputDir === 'string' && plan.outputDir)
      rememberFolder(plan.outputDir.replaceAll('\\', '/').replace(/\/$/, ''), keyOf(plan))
  }

  function nearby(name: string) {
    let folder = path.posix.dirname(name)
    while (folder !== '.') {
      const keys = byFolder.get(folder)
      if (keys?.size) return keys.size === 1 ? [...keys][0] : undefined
      folder = path.posix.dirname(folder)
    }
    return incomingKeys.size === 1 ? [...incomingKeys][0] : undefined
  }

  const plansByLesson = new Map<string, IndexedFile>()
  for (const file of files) {
    if (file.kind !== 'lesson-plan' || !file.plan) continue
    for (const lessonId of file.plan.lessonIds ?? []) {
      if (!lessonId) continue
      const previous = plansByLesson.get(lessonId)
      if (previous?.plan && keyOf(previous.plan) !== keyOf(file.plan)) {
        file.error = previous.error = `More than one unit gives lesson ID ${lessonId}.`
      }
      plansByLesson.set(lessonId, file)
    }
  }

  const units = new Map<string, { label: string; files: IndexedFile[] }>()
  function add(file: IndexedFile, key = nearby(file.path) ?? file.path) {
    const unit = units.get(key) ?? { label: labels.get(key) ?? key, files: [] }
    unit.files.push(file)
    units.set(key, unit)
  }

  // Index the whole folder's destinations so splitting it cannot hide an ambiguous title or prefix.
  const targets = new Map<string, SupportingFileTarget[]>()
  for (const plan of plans) {
    if (!plan.prefix) continue
    const target = {
      id: plan.id,
      title: plan.title,
      lessons: new Set(plan.lessons.map(({ number }) => number)),
    }
    const entries = targets.get(plan.prefix) ?? []
    const sameUnit = entries.find((entry) => keyOf(byId.get(entry.id)!) === keyOf(plan))
    if (sameUnit)
      entries[entries.indexOf(sameUnit)] = {
        ...target,
        lessons: new Set([...sameUnit.lessons, ...target.lessons]),
      }
    else entries.push(target)
    targets.set(plan.prefix, entries)
  }
  const art = new Map<string, Set<string>>()
  const decks: {
    file: IndexedFile
    unit: string
    titles: ReturnType<typeof deckTitles>
    lesson: number | null
  }[] = []
  for (const file of files) {
    if (file.plan) {
      add(file, keyOf(file.plan))
    } else if (file.deck) {
      const matches = deckDestinations(file.deck.match, plans, file.lessonId)
      const keys = new Set(matches.map(({ plan }) => keyOf(plan)))
      const key = keys.size === 1 ? [...keys][0] : (nearby(file.path) ?? file.path)
      if (keys.size > 1) file.error = 'This presentation matches more than one unit.'
      add(file, key)
      if (file.deck.titles) {
        decks.push({
          file,
          unit: key,
          titles: file.deck.titles,
          lesson: fileLesson(file.path) ?? matches[0]?.lesson ?? null,
        })
        for (const id of file.deck.art) {
          const keys = art.get(id) ?? new Set()
          keys.add(key)
          art.set(id, keys)
        }
      }
    }
  }
  for (const file of files) {
    if (file.plan || file.deck) continue
    const { kind, path: name, aid } = file
    const pictureUnits =
      !file.declared || knownUploadKind(file.declared) ? art.get(fileStem(name)) : undefined
    const supporting = parseSupportingFileName(name)
    if (kind === 'deck-art' || (pictureUnits && !kind)) {
      if (!kind) file.error ??= 'The presentation picture could not be read.'
      if (pictureUnits?.size) for (const key of pictureUnits) add(file, key)
      else add(file)
    } else if (supporting && (kind === 'supporting-file' || !file.declared)) {
      const match = matchSupportingFileName(supporting, targets)
      if (!kind) file.error ??= 'Use a matching Word or PDF file.'
      if ('target' in match) add(file, keyOf(byId.get(match.target.id)!))
      else {
        file.error ??= match.reason
        add(file)
      }
    } else if (aid) {
      const folder = decks.filter(
        (deck) => path.posix.dirname(deck.file.path) === path.posix.dirname(name),
      )
      const match = matchingAidSpec(aid, fileLesson(name), folder)
      add(file, match?.unit)
    } else if (file.error || kind || file.declared) {
      add(file)
    }
  }

  return {
    units: [...units.values()],
    warnings: missingFromManifest(manifest, new Set(names)).map(
      (name) => `${name}. ${MISSING_FROM_SET}`,
    ),
    async readUnit(unit: { files: IndexedFile[] }) {
      if (
        manifestHash &&
        sha256(await readFile(path.join(root, MANIFEST_NAME), MAX_FILE_BYTES)) !== manifestHash
      )
        throw new IngestError(staleUpload)
      const inputs: UploadInput[] = []
      for (const file of unit.files) {
        if (file.error || file.picture) {
          inputs.push({ ...file, bytes: Buffer.alloc(0) })
          continue
        }
        const input = await load(file.path, file.id)
        if (input.error || sha256(input.bytes) !== file.hash) throw new IngestError(staleUpload)
        input.bytes = input.json ? Buffer.alloc(0) : input.bytes
        inputs.push(input)
      }
      return {
        inputs,
        digest: sha256(JSON.stringify(unit.files.map(({ path, hash }) => [path, hash]))),
      }
    },
  }
}
