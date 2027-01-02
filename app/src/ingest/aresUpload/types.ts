import type { PayloadRequest } from 'payload'
import { isSiteAdmin, isSubjectAdminFor, staffUser } from '@/access'
import type { VersionSeries } from '../../lib/versionSeries'
import type { DeckArtKey } from '../../decks/art'
import type { DeckArtFile } from '../../decks/importFiles'
import type {
  CreatedTaxonomy,
  CreatedTaxonomyRecord,
  IngestResult,
  RestampedVersion,
} from '../types'
import type { AresRelease } from '../lessonManifest'
import type { PlanUpdate } from '../releaseDecision'
import type { MissingTaxonomy, TaxonomyKey } from '../taxonomy'
import type { MaterialMatch } from '../schoolSetup/plan'
import type { DocumentIdentity } from '../documentIdentity'
import type { FileOnDisk } from '../supportingFileInputs'

export type ReplacedDocument = { id: number; title: string }

export type CleanupWarning = { message: string; documents?: ReplacedDocument[] }

export type UploadChoices = {
  taxonomy?: TaxonomyKey[]
  destinations: Record<string, { plan: number; lesson: number }>
  /**
   * The one answer for every changed lesson plan, presentation or picture that is not ticked on
   * its own: true imports them (as `planUpdate` says), false keeps the copies already here and
   * skips them and the files that go with them. Undefined is no answer yet, and an import that
   * needs one is refused.
   */
  replaceAll?: boolean
  replace: string[]
  planUpdate?: PlanUpdate
}

export type UploadRow = {
  id: string
  file: string
  kind?: string
  format?: string
  sentence: string
  status:
    'new' | 'unchanged' | 'replace' | 'check' | 'unrecognised' | 'refused' | 'waiting' | 'info'
  detail?: string
  planUpdate?: { nextVersion: string; details: Record<PlanUpdate, string> }
  warnings?: string[]
  individual?: boolean
  retirement?: true
  picker?: boolean
  denied?: boolean
  requires?: string[]
  olderRelease?: true
  /** Matched by its titles alone, so the report keeps it open for the reader to confirm. */
  review?: true
  /** What placed it: an ID, or one of the fallbacks that ARES's files still need (issue 1215). */
  placedBy?: 'id' | 'file name' | 'quiz list' | 'title'
  /** The stored copies of a supporting document that move to Recently deleted when it comes in. */
  moves?: string[]
  /**
   * A file left out because of a document ID conflict, or a supporting document left out because
   * a copy with an ID is already here. It never holds back the other files.
   */
  heldById?: true
  /** A document with an ARES ID of a kind that is not stored here (issue 1215). */
  notKept?: true
  /** An ID file, and whether a presentation in the upload went with it. */
  idFile?: 'used' | 'unused'
  /** Only goes with the presentation row with this ID, so the review counts it with that row. */
  follows?: string
  /** A presentation whose lesson plan isn't here yet: its sub-strand, named from its folder. */
  waitingForPlan?: string
  /** A presentation that couldn't be read: its subject, sub-strand and lesson. */
  unreadable?: string
  /** Links an unreadable spec and an unpaired handout by upload set, folder and lesson. */
  companionKey?: string
  /** A picture with no presentation in this upload or in the app. */
  orphan?: true
  /** A file ARES makes that Lesson3 never keeps, such as a build log. */
  skipped?: 'build-log'
}

// Wording and grouping hints stay out of the confirmation data.
type DisplayFields =
  | 'detail'
  | 'olderRelease'
  | 'review'
  | 'placedBy'
  | 'moves'
  | 'heldById'
  | 'notKept'
  | 'idFile'
  | 'follows'
  | 'waitingForPlan'
  | 'unreadable'
  | 'companionKey'
  | 'orphan'
  | 'skipped'

type CheckedRow = Omit<UploadRow, 'kind' | 'format' | Exclude<DisplayFields, 'detail'>> & {
  display?: Pick<UploadRow, DisplayFields>
}

/** The last two folders and the file name, for a report row: `…/Chemistry/SS2.1/L08.spec.json`. */
export function shortFileName(path: string) {
  const parts = path.split('/')
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : path
}

export function versionOutcomeDetails({
  next,
  previous,
  saved,
  series,
}: {
  next: string
  previous: string | null | undefined
  saved: number
  series: VersionSeries
}) {
  const stay =
    saved === 0
      ? ''
      : ` ${saved} saved ${saved === 1 ? 'version stays' : 'versions stay'}, marked '${series.olderLabel}'.`
  return {
    updates: {
      replace: `Replaces the Official (version ${previous}) with a new version 1.0.0.${stay}`,
      'add-version': `This becomes the new Official version (${next}). Earlier versions are kept.`,
    },
    waiting: previous
      ? `A teacher's version is Official, so this comes in as version ${next} for the subject-grade administrator.`
      : `Saved as version ${next}. It becomes Official when the subject-grade administrator chooses.`,
  }
}

export type UploadInput = {
  id: string
  file: string
  path: string
  set: string
  bytes: Buffer
  document?: FileOnDisk
  /** The ARES details read from inside the file: null when it has none, undefined before reading. */
  identity?: DocumentIdentity | null
  /** Why its document ID clashes with another file of the whole upload. */
  documentConflict?: string
  json?: Record<string, unknown>
  picture?:
    DeckArtFile | (Omit<DeckArtFile, 'data'> & { hash: string; read: () => Promise<Buffer> })
  duplicateDeckLessonId?: true
  declared?: string
  release?: AresRelease
  warnings: string[]
  error?: string
  manifest?: boolean
  fileDate?: string
  setupFileDate?: string
  /** The list of files (LESSONS.json) that was refused, which this file came with. */
  refusedSet?: string
}

export type PlanDestination = {
  id: number
  official: number | null
  from?: string
  unitId?: string
  /** Binding on the saved plan, which can predate IDs on its current Official version. */
  boundUnitId?: string
  /** For source comparison only. Legacy plans can share the unique ID of their newer copy. */
  setupUnitId?: string
  lessonIds?: (string | null | undefined)[]
  /** Match companions to the previous Official lesson by ID during a retirement. */
  previousNumbers?: Record<number, number>
  subjectGrade: number | null
  subject: string
  grade: number
  title: string
  substrandId: string
  prefix: string
  outputDir: string
  lessons: readonly Readonly<{ number: number; title: string }>[]
}

export function planLabel(plan: PlanDestination) {
  return `${plan.subject} Grade ${plan.grade} · ${[plan.substrandId, plan.title].filter(Boolean).join(' ')}`
}

export function lessonLabel(plan: PlanDestination, number?: number | null) {
  if (number == null) return planLabel(plan)
  const title = plan.lessons.find((lesson) => lesson.number === number)?.title
  return `${planLabel(plan)} · Lesson ${number}${title ? `, ${title}` : ''}`
}

export type UploadReport = {
  rows: UploadRow[]
  plans: { id: number; label: string; lessons: PlanDestination['lessons'] }[]
  missing: MissingTaxonomy[]
  taxonomyDecided: boolean
  checkToken: string
  uploadId?: string
  planUpdateCheckTokens?: Record<PlanUpdate, string>
  confirmToken?: string
  imported?: string[]
  messageWarnings?: string[]
  cleanupWarnings?: CleanupWarning[]
  systemJunkSkipped?: number
  created?: CreatedTaxonomy[]
  error?: string
  /** Checked and imported by a background job (a ZIP sent in parts). */
  background?: true
}

export type UploadTransaction = {
  req: PayloadRequest
  ids: Map<number, { plan: number; subjectGrade: number }>
  written: string[]
  pictures: (DeckArtKey & { replaceIds: number[] })[]
  created: CreatedTaxonomy[]
  createdTaxonomy: CreatedTaxonomyRecord[]
  messages: { bundles: IngestResult[] }
  /** Official lesson-plan versions to prepare after a folder unit commits. */
  planVersions: number[]
  /** Saved lesson plan versions given document IDs: their cached files are replaced after the commit. */
  restamped: RestampedVersion[]
  /** Deck versions written as Official, prewarmed after the commit. */
  deckVersions: number[]
  /** New presentation pictures: Official decks that use them are prewarmed after the commit. */
  deckPictureChanges: DeckArtKey[]
  documents?: { kept: number; replaced: ReplacedDocument[] }[]
}

export type PictureUse = { plan: PlanDestination; lesson: number; waiting: boolean }

export type SetupUploadCheck = {
  matches: (id: string, match: MaterialMatch) => void
  plans?: PlanDestination[]
  // A picture-only ZIP can supply art for a presentation from a different source.
  pictureUses?: Map<string, PictureUse[]>
  ambiguousPicture?: (artId: string) => boolean
  keepPicture?: (id: string, match: MaterialMatch) => boolean
  deckUses?: (
    id: string,
    plan: PlanDestination,
    lesson: number,
    artIds: Set<string>,
    waiting: boolean,
  ) => void
  replaceDocuments?: Map<string, ReplacedDocument[]>
}

export type UploadContext = {
  setup?: SetupUploadCheck
  req: PayloadRequest
  folder?: true
  background?: true
  createdHere?: ReadonlyMap<string, CreatedTaxonomyRecord>
  choices: UploadChoices
  rows: Map<string, CheckedRow>
  plans: PlanDestination[]
  missing: MissingTaxonomy[]
  refusedSets: Map<string, string>
  signatures: unknown[]
  /** The document IDs that this upload's lesson plans and presentations give their documents. */
  claimedIds: Set<string>
  locks: { grades: number[]; plans: number[]; decks: number[] }
  missingDestination: boolean
  write: ((tx: UploadTransaction, selected: ReadonlySet<string>) => Promise<void>)[]
}

type UploadAccess = Pick<UploadContext, 'folder'> & { req: Pick<PayloadRequest, 'user'> }

// The upload entry points authenticate staff or run a trusted import. Check role scope here.
export function siteUpload(ctx: UploadAccess) {
  return ctx.folder === true || isSiteAdmin(staffUser(ctx.req.user))
}

export function mayUploadTo(
  ctx: UploadAccess,
  subjectGrade: number | null | undefined,
  { allowFolder = true } = {},
) {
  return (
    (allowFolder && ctx.folder === true) ||
    isSubjectAdminFor(staffUser(ctx.req.user), subjectGrade ?? undefined)
  )
}

export function addRow(
  ctx: UploadContext,
  file: UploadInput,
  row: Omit<CheckedRow, 'id' | 'file'>,
) {
  ctx.rows.set(file.id, {
    ...row,
    id: file.id,
    file: file.file,
    warnings: [...file.warnings, ...(row.warnings ?? [])],
  })
}

export function trackPlan(ctx: UploadContext, plan: PlanDestination) {
  if (plan.id > 0) ctx.locks.plans.push(plan.id)
  if (plan.subjectGrade != null) ctx.locks.grades.push(plan.subjectGrade)
}

export function resolvedPlan(tx: UploadTransaction, plan: PlanDestination) {
  const target = tx.ids.get(plan.id)
  if (target) return target
  if (plan.id > 0 && plan.subjectGrade != null) {
    return { plan: plan.id, subjectGrade: plan.subjectGrade }
  }
  throw new Error('A plan selected for this upload was not created.')
}

// A candidate error is useful even without a manifest because the file resembles this kind.
type RecognitionResult = null | string | { candidateError: string }
export type Recognition = (file: UploadInput) => RecognitionResult | Promise<RecognitionResult>
export type UploadKind = {
  checks: Record<string, Recognition>
  preflight: (ctx: UploadContext, files: { file: UploadInput; kind: string }[]) => Promise<void>
}
