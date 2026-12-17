import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { PayloadRequest } from 'payload'

import { isSystemJunkFile } from '../../lib/systemJunkFile'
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
  isQuizDocument,
  matchSupportingFileName,
  parseSupportingFileName,
  type SupportingFileTarget,
} from '../supportingFileNames'
import { MAX_FILE_BYTES } from '../uploadFiles'
import { checkAresUpload } from './check'
import { staleUpload } from './commit'
import {
  aidReferences,
  deckDestinations,
  deckFileKey,
  deckTitles,
  fileLesson,
  matchingAidSpec,
} from './deckMatching'
import { fileStem, inspectJson, isBuildLogFile, readAresFile, safePath } from './inputs'
import { JSON_MEMORY_FACTOR, MAX_ARES_UNIT_BYTES } from './limits'
import { loadOfficialPlans, planDestination } from './plans'
import { indexQuizStems, officialQuizFilePrefix, parseQuizList, type QuizList } from './quizLists'
import { knownUploadKind, recogniseFile } from './registry'
import type { PlanDestination, UploadChoices, UploadInput, UploadRow } from './types'

type IndexedFile = Omit<UploadInput, 'bytes' | 'json'> & {
  hash: string
  kind?: string
  plan?: PlanDestination
  quizList?: QuizList
  deck?: {
    match: Record<string, unknown>
    titles?: ReturnType<typeof deckTitles>
    art: Set<string>
  }
  aid?: { references: string[]; ids: Record<string, unknown> }
}

type IndexedUnit = { label: string; files: IndexedFile[] }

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

function legacyKey(plan: PlanDestination) {
  return JSON.stringify([plan.subject.trim(), plan.grade, plan.substrandId])
}

function nameKey(plan: PlanDestination) {
  return JSON.stringify([plan.subject.trim(), plan.grade, plan.title.trim()])
}

function unitLabel(plan: PlanDestination) {
  return plan.unitId ? `${plan.unitId} (${plan.title})` : plan.title
}

/** The files of one upload: a server folder or a ZIP on disk. */
export type AresFileSource = {
  set: string
  names: string[]
  read: (name: string, max: number) => Promise<Buffer>
  /** The name shown in the report. */
  display?: (name: string) => string
}

export async function indexAresFolder(req: PayloadRequest, directory: string) {
  const root = path.resolve(directory)
  const stat = await lstat(root)
  if (stat.isSymbolicLink())
    throw new IngestError('Symbolic links are not supported as import folders.')
  if (!stat.isDirectory()) throw new IngestError('Import path must be a directory.')
  return indexAresFiles(req, {
    set: root,
    names: await listFiles(root),
    read: (name, max) => readFile(path.join(root, name), max),
  })
}

/**
 * Indexes every file without keeping its bytes, then groups the files by unit so that each unit
 * can be checked and imported on its own. The web upload also lists files of unknown kinds.
 */
export async function indexAresFiles(
  req: PayloadRequest,
  source: AresFileSource,
  options: {
    listUnknown?: true
    progress?: (done: number, total: number) => void
    /** JSON is counted by content, as the upload checked in one request counts it. */
    maxJsonFiles?: number
  } = {},
) {
  const names = source.names.filter((name) => !isSystemJunkFile(name)).sort()
  const systemJunkSkipped = source.names.length - names.length
  const display = source.display ?? ((name: string) => name)
  let manifest: LessonManifest | undefined
  let manifestHash: string | undefined
  if (names.includes(MANIFEST_NAME)) {
    const bytes = await source.read(MANIFEST_NAME, MAX_FILE_BYTES)
    manifest = parseLessonManifest(bytes.toString('utf8'))
    manifestHash = sha256(bytes)
  }
  let jsonFiles = 0
  const countJson = () => {
    if (options.maxJsonFiles !== undefined && ++jsonFiles > options.maxJsonFiles)
      throw new IngestError(`Choose up to ${options.maxJsonFiles} JSON files at a time.`)
  }

  async function load(name: string, id: string, indexing = false): Promise<UploadInput> {
    const fields = safePath(name)
      ? await readAresFile(
          name,
          name,
          (max) => source.read(name, max),
          manifest,
          indexing ? countJson : undefined,
        )
      : { error: 'This file has an invalid path.' }
    const file = {
      id,
      set: source.set,
      file: display(name),
      path: name,
      warnings: [],
      bytes: Buffer.alloc(0),
      ...fields,
    }
    if (!file.error && (!file.declared || knownUploadKind(file.declared))) inspectJson(file)
    return file
  }

  async function index(name: string, id: string): Promise<IndexedFile> {
    const file = await load(name, id, true)
    const buildLog = isBuildLogFile(name)
    const result = file.error || buildLog ? undefined : await recogniseFile(file)
    const { bytes, json, picture, ...rest } = file
    const hash = sha256(bytes)
    const kind = result?.match?.kind
    const entry: IndexedFile = { ...rest, kind, hash }
    const readAgain = (size: number) => async () => {
      const data = await source.read(name, size)
      if (sha256(data) !== hash) throw new IngestError(staleUpload)
      return data
    }
    // Pictures and documents are read again only when they are written, so a unit's check does
    // not hold them in memory.
    if (picture && 'data' in picture) {
      const { name: pictureName, mimetype, size } = picture
      entry.picture = { name: pictureName, mimetype, size, hash, read: readAgain(size) }
    } else if (kind === 'supporting-file') {
      entry.document = { size: bytes.length, hash, read: readAgain(bytes.length) }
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
      )
    }
    if (kind === 'quick-check-list') entry.quizList = parseQuizList(id, json)
    if (
      json &&
      typeof json.lesson_title_short === 'string' &&
      Array.isArray(json.unit_map_titles) &&
      json.unit_map_titles.every((title) => typeof title === 'string')
    ) {
      const { lesson_title_short, unit_map_titles, lessonId, unitId } = json
      const valid = kind === 'lesson-deck' || kind === 'deck-spec'
      entry.deck = {
        match: { lesson_title_short, unit_map_titles, lessonId, unitId },
        titles: valid ? deckTitles(json) : undefined,
        art: valid ? deckArtIds(json) : new Set(),
      }
    }
    if (json && kind === 'teacher-aids') {
      const { lessonId, unitId } = json
      entry.aid = { references: aidReferences(json), ids: { lessonId, unitId } }
    }
    if (
      !kind &&
      !buildLog &&
      !result?.waiting &&
      (entry.plan || entry.deck || /\.json$/i.test(name))
    )
      entry.error ??= result?.reason ?? 'This file does not match a known kind of ARES file.'
    return entry
  }

  const files: IndexedFile[] = []
  for (const name of names) {
    if (name === MANIFEST_NAME) continue
    files.push(await index(name, String(files.length + 1)))
    options.progress?.(files.length, names.length)
  }

  const incoming = files.flatMap(({ plan }) => (plan ? [plan] : []))

  const official = await loadOfficialPlans(req)
  const plans = [...incoming, ...official]
  const officialByLegacy = new Map(official.map((plan) => [legacyKey(plan), plan]))
  const boundIds = new Set(official.map((plan) => plan.boundUnitId ?? plan.unitId))
  const unbound = official.filter((plan) => !plan.boundUnitId && !plan.unitId)
  const named = new Map<string, PlanDestination[]>()
  const numbered = new Map<string, PlanDestination[]>()
  for (const saved of unbound) {
    const name = nameKey(saved)
    const number = legacyKey(saved)
    named.set(name, [...(named.get(name) ?? []), saved])
    if (saved.substrandId) numbered.set(number, [...(numbered.get(number) ?? []), saved])
  }
  const claimants = new Map<number, string[]>()
  const touching = new Map<number, string[]>()
  const incomingNumbers = new Map<string, string[]>()
  for (const file of files) {
    const plan = file.plan
    if (file.kind !== 'lesson-plan' || file.error || !plan?.unitId || boundIds.has(plan.unitId))
      continue
    const number = legacyKey(plan)
    if (plan.substrandId)
      incomingNumbers.set(number, [...(incomingNumbers.get(number) ?? []), plan.unitId])
    const matches = named.get(nameKey(plan)) ?? []
    const candidates = matches.length ? matches : (numbered.get(number) ?? [])
    for (const saved of candidates) {
      touching.set(saved.id, [...(touching.get(saved.id) ?? []), plan.unitId])
      if (matches.length === 1)
        claimants.set(saved.id, [...(claimants.get(saved.id) ?? []), plan.unitId])
    }
  }
  function keyOf(plan: PlanDestination) {
    const unitId = plan.boundUnitId || plan.unitId
    if (unitId) return unitId
    const claims = claimants.get(plan.id)
    if (claims?.length === 1) return claims[0]
    if (!plan.substrandId) return `plan ${plan.id}`
    const legacy = legacyKey(plan)
    const counterpart = plan.id > 0 ? undefined : officialByLegacy.get(legacy)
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

  const units = new Map<string, IndexedUnit>()
  function add(file: IndexedFile, key = nearby(file.path) ?? file.path) {
    const unit = units.get(key) ?? { label: labels.get(key) ?? key, files: [] }
    unit.files.push(file)
    units.set(key, unit)
  }

  // Index the whole folder's destinations so splitting it cannot hide an ambiguous title or prefix.
  const quizStems = indexQuizStems(files.flatMap(({ quizList }) => (quizList ? [quizList] : [])))
  const quizUnits = new Map<string, Set<string>>()
  const targets = new Map<string, SupportingFileTarget[]>()
  for (const plan of plans) {
    for (const prefix of new Set([plan.prefix, officialQuizFilePrefix(plan)])) {
      if (!prefix) continue
      const units = quizUnits.get(prefix) ?? new Set<string>()
      units.add(keyOf(plan))
      quizUnits.set(prefix, units)
    }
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
  const decksByFile = new Map<string, Set<string>>()
  const decksByLesson = new Map<string, IndexedFile>()
  const decks: {
    file: IndexedFile
    unit: string
    titles: ReturnType<typeof deckTitles>
    lesson: number | null
    lessonId?: unknown
    unitId?: unknown
  }[] = []
  for (const file of files) {
    if (file.plan) {
      add(file, keyOf(file.plan))
    } else if (file.deck) {
      const { lessonId, unitId } = file.deck.match
      const matches = deckDestinations(file.deck.match, plans)
      const keys = new Set(matches.map(({ plan }) => keyOf(plan)))
      const key = keys.size === 1 ? [...keys][0] : (nearby(file.path) ?? file.path)
      if (keys.size > 1) file.error = 'This presentation matches more than one unit.'
      add(file, key)
      if (file.deck.titles) {
        const fileKey = deckFileKey(file)
        if (fileKey !== undefined) {
          const units = decksByFile.get(fileKey) ?? new Set()
          units.add(key)
          decksByFile.set(fileKey, units)
        }
        if (typeof lessonId === 'string') {
          const previous = decksByLesson.get(lessonId)
          if (previous) file.duplicateDeckLessonId = previous.duplicateDeckLessonId = true
          decksByLesson.set(lessonId, file)
        }
        decks.push({
          file,
          unit: key,
          titles: file.deck.titles,
          lesson: fileLesson(file.path) ?? matches[0]?.lesson ?? null,
          lessonId,
          unitId,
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
    } else if (file.quizList) {
      add(file, file.quizList.unitId)
    } else if (kind === 'presentation-ids') {
      const fileKey = deckFileKey(file)
      const units = fileKey && decksByFile.get(fileKey)
      if (units && units.size) for (const unit of units) add(file, unit)
      else add(file)
    } else if (supporting && (kind === 'supporting-file' || !file.declared)) {
      if (isQuizDocument(supporting.kind) && supporting.lessonNumber !== null) {
        const quiz = quizStems.get(supporting.stem)
        const keys = quizUnits.get(supporting.prefix)
        if (quiz === null) file.error ??= 'More than one quiz-list entry matches this file name.'
        if (quiz === undefined) {
          if (supporting.literalPrefix && quizUnits.has(supporting.literalPrefix))
            file.error ??= 'The name also matches a whole sub-strand.'
          else if (keys && keys.size > 1)
            file.error ??= 'More than one sub-strand has this file prefix.'
        }
        if (!kind) file.error ??= 'Use a matching Word or PDF file.'
        add(file, quiz?.list.unitId ?? (keys?.size === 1 ? [...keys][0] : undefined))
        continue
      }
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
      const match = matchingAidSpec(aid.references, fileLesson(name), folder, aid.ids)
      add(file, match?.unit)
    } else if (file.error || kind || file.declared || options.listUnknown) {
      add(file)
    }
  }

  function unitsFor(destinations: UploadChoices['destinations']) {
    const parents = new Map<string, string>()
    function group(key: string) {
      while (parents.has(key)) key = parents.get(key)!
      return key
    }
    function join(fromKey: string, toKey: string) {
      const from = group(fromKey)
      const to = group(toKey)
      if (from !== to) parents.set(from, to)
    }
    // Check and save a reused number with the upload that claims its previous plan by name.
    // Keep other units independent so a large ZIP still fits in memory.
    for (const keys of [...touching.values(), ...incomingNumbers.values()]) {
      for (const key of keys.slice(1)) join(key, keys[0])
    }
    for (const [key, unit] of units) {
      for (const file of unit.files) {
        const choice = file.deck && destinations[file.id]
        const plan = choice && byId.get(choice.plan)
        if (!plan) continue
        join(key, keyOf(plan))
      }
    }
    if (!parents.size) return [...units.values()]
    // Keep related plans and their chosen presentations in the same check and transaction.
    const grouped = new Map<string, IndexedUnit>()
    for (const [key, unit] of units) {
      const target = group(key)
      const combined = grouped.get(target)
      if (!combined)
        grouped.set(target, { label: labels.get(target) ?? unit.label, files: [...unit.files] })
      else {
        const present = new Set(combined.files)
        combined.files.push(...unit.files.filter((file) => !present.has(file)))
      }
    }
    return [...grouped.values()]
  }

  return {
    officialPlans: official,
    units: unitsFor({}),
    unitsFor,
    ...(systemJunkSkipped ? { systemJunkSkipped } : {}),
    manifest: manifest && display(MANIFEST_NAME),
    warnings: missingFromManifest(manifest, new Set(names)).map(
      (name) => `${name}. ${MISSING_FROM_SET}`,
    ),
    async readUnit(unit: { label?: string; files: IndexedFile[] }) {
      if (manifestHash && sha256(await source.read(MANIFEST_NAME, MAX_FILE_BYTES)) !== manifestHash)
        throw new IngestError(staleUpload)
      const inputs: UploadInput[] = []
      let held = 0
      for (const file of unit.files) {
        if (file.error || file.picture) {
          inputs.push({ ...file, bytes: Buffer.alloc(0) })
          continue
        }
        const input = await load(file.path, file.id)
        if (input.error || sha256(input.bytes) !== file.hash) throw new IngestError(staleUpload)
        input.duplicateDeckLessonId = file.duplicateDeckLessonId
        if (file.document) {
          // Checked against the copy indexed, then left on disk until it is written.
          inputs.push({ ...input, bytes: Buffer.alloc(0), document: file.document })
          continue
        }
        // Parsed JSON takes more memory than its text: up to about 21 times for `[{},{},…]`.
        held += input.json ? input.bytes.length * JSON_MEMORY_FACTOR : input.bytes.length
        if (held > MAX_ARES_UNIT_BYTES)
          throw new IngestError(
            `The files for ${unit.label ?? 'one unit'} are too large to check together. Upload fewer files at a time, without files that aren't ARES files.`,
          )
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

/** Check for a saved release conflict anywhere in a manifested set before writing any unit. */
export async function indexedReleaseRefusal(
  req: PayloadRequest,
  index: Awaited<ReturnType<typeof indexAresFiles>>,
  folder?: true,
) {
  if (!index.manifest) return
  for (const unit of index.units) {
    const plans = unit.files.filter(({ kind }) => kind === 'lesson-plan')
    if (!plans.length) continue
    const { inputs, digest } = await index.readUnit({ files: plans })
    const { ctx, report } = await checkAresUpload(
      req,
      inputs,
      digest,
      { destinations: {}, replace: [], replaceAll: false },
      folder ? { folder } : { background: true },
    )
    if (ctx.refusedSets.size) return releaseRefusalMessage(report.rows, ctx.refusedSets)
  }
}

export function releaseRefusalMessage(rows: UploadRow[], refusals: ReadonlyMap<string, string>) {
  const reasons = new Set(refusals.values())
  return (
    rows.find((row) => row.detail && reasons.has(row.detail))?.detail ??
    'This ARES release conflicts with a release already here. Nothing from this set was imported.'
  )
}
