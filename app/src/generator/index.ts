/**
 * Lesson3 ⇄ ARES generator integration.
 *
 * The generator under `vendor/` is CommonJS and byte-pristine (see vendor/PROVENANCE.md).
 * We import its builders via createRequire (the app is ESM / "type":"module") and wrap
 * them to return in-memory Buffers — no disk writes, no Python, no edits to vendored code.
 */
import { createRequire } from 'node:module'

import JSZip from 'jszip'

import './attributionEnvironment'
import { withoutBrokenCharacters } from '../lib/brokenCharacters'
import { buildCompactTeacherGuide, buildStudentSummaryTable } from './companionDocuments'
import type { DeliverableTag } from './deliverables'
import { withParenthesizedProseLinks } from './proseLinks'

const require = createRequire(import.meta.url)
const { buildSoW, buildFinalExplanation, buildSummaryTable } =
  require('./vendor/lib/build_docs.js') as {
    buildSoW: (META: unknown, UNIT: unknown, LESSONS: unknown[]) => Promise<unknown>
    buildFinalExplanation: (
      META: unknown,
      FE: unknown,
      mode?: FinalExplanationMode,
    ) => Promise<unknown>
    buildSummaryTable: (META: unknown, ST: unknown) => Promise<unknown>
  }
const { Packer } = require('docx') as { Packer: { toBuffer: (doc: unknown) => Promise<Buffer> } }
const { normaliseOfficeZip } = require('./vendor/lib/normalise.js') as {
  normaliseOfficeZip: (buf: Buffer) => Promise<Buffer>
}
// Upstream's list of file names, without extension, whose table rows may run on to the next page.
const ROWS_MAY_BREAK = (require('./config/tight_pages.json') as { rows_may_break: string[] })
  .rows_may_break

/**
 * Pack a built document exactly as upstream's `build_docs.js` writes it (`writeOffice`, coordination
 * #30): hyperlink ids renamed `rIdH1…` in order, and 2026-01-01T00:00:00Z in core.xml and on every
 * ZIP entry. The same data then gives the same bytes.
 */
const packDocx = async (doc: unknown): Promise<Buffer> =>
  normaliseOfficeZip(await Packer.toBuffer(doc))

/** The other half of `writeOffice`: LibreOffice leaves "do not split" rows of these files out of the PDF. */
async function withBreakableRows(docx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx)
  const xml = await zip.file('word/document.xml')!.async('string')
  // As bytes: JSZip encodes a long string in pieces and can cut an emoji in two.
  zip.file('word/document.xml', Buffer.from(xml.replaceAll('<w:cantSplit/>', ''), 'utf8'))
  return zip.generateAsync({ type: 'nodebuffer' })
}

/**
 * Upstream renders the Final Explanation twice from the same data: `student` (prompts, blank answer
 * space, rubric — what learners write on) and `teacher` (prompts beside the exemplar answers — the
 * marking key). Only the teacher mode prints exemplars.
 */
type FinalExplanationMode = 'student' | 'teacher'

/** The ARES sub-strand data object the generator consumes. */
export interface AresDataObject {
  META: unknown
  UNIT: unknown
  LESSONS: unknown[]
  FINAL_EXPLANATION?: unknown
  SUMMARY_TABLE?: unknown
}

/**
 * The data for one document kind, without the broken characters that upstream refuses to write.
 * Contract 1.3.0 requires only the Lesson Sequence's ID, and upstream's builders refuse a kind that
 * has none, so such a document is built without IDs.
 */
function dataFor(kind: string, source: AresDataObject): AresDataObject {
  const data = withoutBrokenCharacters(source)
  const META = data.META as { documents?: Record<string, string> } | null | undefined
  if (!META?.documents || META.documents[kind]) return data
  return { ...data, META: { ...META, documents: undefined } }
}

type AlwaysGenerated = 'lessonSequence' | 'compactTeacherGuide' | 'studentSummaryTable'

/**
 * The deliverable DOCX as Buffers. The final explanation and teacher key both come from
 * `FINAL_EXPLANATION`. Those two and the filled summary table are null when absent from the bundle.
 */
export type GeneratedDocx = Record<AlwaysGenerated, Buffer> &
  Record<Exclude<DeliverableTag, AlwaysGenerated>, Buffer | null>

/**
 * Generate the lesson plan in the pinned ARES layout. Stored resourceLinks render beneath
 * each phase label through the bridge in vendor/aresResources.js.
 */
export async function generateLessonSequenceDocx(data: AresDataObject): Promise<Buffer> {
  const { META, UNIT, LESSONS } = withParenthesizedProseLinks(dataFor('LessonSequence', data))
  const docx = await Packer.toBuffer(await buildSoW(META, UNIT, LESSONS))
  const { filePrefix } = META as { filePrefix?: string }
  return normaliseOfficeZip(
    ROWS_MAY_BREAK.includes(`${filePrefix}_CBE_LessonSequence`)
      ? await withBreakableRows(docx)
      : docx,
  )
}

async function generateFinalExplanation(
  data: AresDataObject,
  mode: FinalExplanationMode,
): Promise<Buffer | null> {
  const kind = mode === 'teacher' ? 'FinalExplanationTeacherKey' : 'FinalExplanation'
  const { META, FINAL_EXPLANATION } = withParenthesizedProseLinks(dataFor(kind, data), mode)
  return FINAL_EXPLANATION
    ? packDocx(await buildFinalExplanation(META, FINAL_EXPLANATION, mode))
    : null
}

/** The STUDENT final explanation: no exemplar answers, blank answer space. */
export const generateFinalExplanationDocx = (data: AresDataObject): Promise<Buffer | null> =>
  generateFinalExplanation(data, 'student')

/** The TEACHER key: prompts beside the exemplar answers. Never give this to students. */
export const generateTeacherKeyDocx = (data: AresDataObject): Promise<Buffer | null> =>
  generateFinalExplanation(data, 'teacher')

export async function generateSummaryTableDocx(data: AresDataObject): Promise<Buffer | null> {
  const { META, SUMMARY_TABLE } = withParenthesizedProseLinks(dataFor('SummaryTable', data))
  return SUMMARY_TABLE ? packDocx(await buildSummaryTable(META, SUMMARY_TABLE)) : null
}

const generateCompactTeacherGuideDocx = (data: AresDataObject): Promise<Buffer> =>
  packDocx(buildCompactTeacherGuide(dataFor('CompactTeacherGuide', data)))

const generateStudentSummaryTableDocx = (data: AresDataObject): Promise<Buffer> =>
  packDocx(buildStudentSummaryTable(dataFor('StudentSummaryTable', data)))

export async function generateBundleDocx(data: AresDataObject): Promise<GeneratedDocx> {
  return {
    lessonSequence: await generateLessonSequenceDocx(data),
    finalExplanation: await generateFinalExplanationDocx(data),
    teacherKey: await generateTeacherKeyDocx(data),
    summaryTable: await generateSummaryTableDocx(data),
    compactTeacherGuide: await generateCompactTeacherGuideDocx(data),
    studentSummaryTable: await generateStudentSummaryTableDocx(data),
  }
}

/**
 * The per-deliverable builder for each `GeneratedDocx` key. Typing it `Record<keyof GeneratedDocx, …>`
 * makes it COMPILE-TIME exhaustive: adding a deliverable to `GeneratedDocx` fails to type-check until a
 * builder is registered here — no runtime `default`/`throw` scaffolding needed.
 */
const DELIVERABLE_BUILDERS: Record<
  keyof GeneratedDocx,
  (data: AresDataObject) => Promise<Buffer | null>
> = {
  lessonSequence: generateLessonSequenceDocx,
  finalExplanation: generateFinalExplanationDocx,
  teacherKey: generateTeacherKeyDocx,
  summaryTable: generateSummaryTableDocx,
  compactTeacherGuide: generateCompactTeacherGuideDocx,
  studentSummaryTable: generateStudentSummaryTableDocx,
}

/**
 * Generate one DOCX for the "View as PDF" preview. An absent optional document returns null.
 */
export function generateDeliverableDocx(
  data: AresDataObject,
  tag: keyof GeneratedDocx,
): Promise<Buffer | null> {
  return DELIVERABLE_BUILDERS[tag](data)
}
