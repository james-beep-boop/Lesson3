import { deckArtIds } from '../../decks/spec'
import type { LessonBundleVersion } from '../../payload-types'
import { claimedDocumentIds, planDocumentIds } from '../documentIdentity'
import { IngestError } from '../errors'
import { sha256 } from '../lessonManifest'
import { isObject } from '../resourceLinks'
import { staleUpload } from './commit'
import { aidReferences, deckTitles } from './deckMatching'
import { inspectJson, isBuildLogFile, retainAresMedia, type readAresSet } from './inputs'
import { planDestination } from './plans'
import { parseQuizList, type QuizList } from './quizLists'
import { knownUploadKind, recogniseFile } from './registry'
import type { PlanDestination, UploadInput } from './types'

export type IndexedFile = Omit<UploadInput, 'bytes' | 'json'> & {
  hash: string
  kind?: string
  plan?: PlanDestination
  quizList?: QuizList
  /** The document IDs a lesson plan, presentation or handouts file gives its documents. */
  claimedIds?: string[]
  planDocuments?: ReturnType<typeof planDocumentIds>
  deck?: {
    match: Record<string, unknown>
    titles?: ReturnType<typeof deckTitles>
    art: Set<string>
  }
  aid?: { references: string[]; ids: Record<string, unknown> }
}

type Reader = Awaited<ReturnType<typeof readAresSet>>
type SourceEntry = Parameters<Reader['readFile']>[0]

export async function loadIndexedInput(
  reader: Reader,
  entry: SourceEntry,
  id: string,
  indexing = false,
) {
  const file = await reader.readFile(entry, id, indexing)
  if (!file.error && (!file.declared || knownUploadKind(file.declared))) inspectJson(file)
  return file
}

export async function indexFile(
  reader: Reader,
  sourceFile: SourceEntry,
  id: string,
): Promise<IndexedFile> {
  const name = sourceFile.path
  const file = await loadIndexedInput(reader, sourceFile, id, true)
  const buildLog = isBuildLogFile(name)
  const result = file.error || buildLog ? undefined : await recogniseFile(file)
  const hash = sha256(file.bytes)
  const kind = result?.match?.kind
  const readAgain = async (size: number) => {
    const data = await sourceFile.read(size)
    if (sha256(data) !== hash) throw new IngestError(staleUpload)
    return data
  }
  // Pictures and documents are read again only when they are written, so a unit's check does
  // not hold them in memory.
  retainAresMedia(file, kind, readAgain, hash)
  const { bytes: _bytes, json, ...rest } = file
  const entry: IndexedFile = { ...rest, kind, hash }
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
  const claimedIds = claimedDocumentIds(json)
  if (claimedIds.length) entry.claimedIds = claimedIds
  if (kind === 'lesson-plan') entry.planDocuments = planDocumentIds(json)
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
  if (!kind && !buildLog && !result?.waiting && (entry.plan || entry.deck || /\.json$/i.test(name)))
    entry.error ??= result?.reason ?? 'This file does not match a known kind of ARES file.'
  return entry
}
