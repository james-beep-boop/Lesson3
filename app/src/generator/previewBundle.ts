/**
 * CONTENT PREVIEW for a lesson-plan version — the generated DOCX rendered to HTML
 * (SPEC §5 preview tier). Used by the admin editor preview so an editor can see what
 * their edits produce, and by the teacher content view.
 *
 * This is deliberately separate from the export/`generateForVersion` path:
 *   - It renders whatever snapshot it is given (including an editor's in-progress working copy).
 *     The caller is responsible for authorization (the preview endpoint enforces the caller's
 *     READ access first, exactly like the export endpoint).
 *   - HTML ONLY — it never returns DOCX bytes, so it can never be an export bypass. The
 *     output is mammoth's content+table HTML (styling/colour dropped); our prose fields are
 *     plain strings with no inline markup, so mammoth escapes all text into text nodes and
 *     the result carries no executable markup (same basis as the teacher content view).
 *
 * It takes an already-loaded version (the endpoint loads it access-gated) — no reload here.
 */
import mammoth from 'mammoth'
import JSZip from 'jszip'

import { bundleToAresData } from './adapter'
import { generateBundleDocx, type GeneratedDocx } from './index'
import {
  FINAL_EXPLANATION_LABEL,
  LESSON_SEQUENCE_LABEL,
  SUMMARY_TABLE_LABEL,
} from '../lib/lessonAnchors'
import { sanitizePreviewHtml } from '../lib/sanitizeHtml'
import type { LessonBundleVersion } from '../payload-types'

export interface PreviewSection {
  label: string
  html: string
}

// The exact top-bar, single-digit formula emitted by vendor/lib/notation.js. Mammoth skips OMML.
const barDigit =
  /<m:oMath xmlns:m="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/math"><m:bar><m:barPr><m:pos m:val="top"\/><\/m:barPr><m:e><m:r><m:rPr><m:nor\/><\/m:rPr>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?<m:t>([0-9])<\/m:t><\/m:r><\/m:e><\/m:bar><\/m:oMath>/g

async function docxForMammoth(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer)
  const document = zip.file('word/document.xml')
  if (!document) return buffer
  const xml = await document.async('string')
  const converted = xml.replace(
    barDigit,
    (_formula, properties: string | undefined, digit: string) =>
      `<w:r>${properties ?? ''}<w:t>${digit}\u0304</w:t></w:r>`,
  )
  if (xml === converted) return buffer
  zip.file('word/document.xml', converted)
  return zip.generateAsync({ type: 'nodebuffer' })
}

/**
 * Convert a generated bundle's present documents to content-HTML sections — the
 * LessonSequence always, FinalExplanation (rendered from the teacher key — see below) /
 * SummaryTable only when the bundle produced them. Shared by the admin editor preview (`renderBundlePreview`) and the teacher
 * content view, so the "which documents, in what order, mammoth-converted" rule lives
 * in one place.
 */
export async function docxToSections(docx: GeneratedDocx): Promise<PreviewSection[]> {
  const docs: { label: string; buffer: Buffer | null }[] = [
    { label: LESSON_SEQUENCE_LABEL, buffer: docx.lessonSequence },
    // ⚑ The on-page / compare "Final Explanation" section is built from the TEACHER document, not the
    // student one. This view is what an editor edits — prompts beside exemplar answers — and the
    // compare grouping (`compareGroups.ts`) classifies the document by table SHAPE. The student
    // document carries no exemplars at all. It remains an export-only deliverable (and its own
    // "View as PDF" preview).
    { label: FINAL_EXPLANATION_LABEL, buffer: docx.teacherKey },
    { label: SUMMARY_TABLE_LABEL, buffer: docx.summaryTable },
  ]
  return Promise.all(
    docs
      .filter((d): d is { label: string; buffer: Buffer } => d.buffer !== null)
      .map(async ({ label, buffer }) => ({
        label,
        // Sanitize at this single seam so both the endpoint and teacher route render safe HTML.
        html: sanitizePreviewHtml(
          (await mammoth.convertToHtml({ buffer: await docxForMammoth(buffer) })).value,
        ),
      })),
  )
}

/**
 * Render a (possibly draft) bundle's documents to content HTML. May throw if the
 * snapshot is too incomplete for the generator (an editor previewing a partial draft) —
 * callers should surface that as a "not ready to preview yet" message, not a 500.
 */
export async function renderBundlePreview(bundle: LessonBundleVersion): Promise<PreviewSection[]> {
  return docxToSections(await generateBundleDocx(bundleToAresData(bundle)))
}
