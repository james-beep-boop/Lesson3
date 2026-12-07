/**
 * `emailVersionArtifact` task (SPEC §10 email-a-doc) — generate a version's export zip (or reuse
 * the artifact cache) and send it as an email attachment via the configured nodemailer adapter.
 *
 * Rides the same seams as `generateVersionArtifact`: the artifact cache is content-addressed by the
 * immutable version scope, so an emailed document and a downloaded one are byte-identical, and a
 * warm cache makes the email nearly free. The endpoint validated the recipient and enforced the
 * daily per-user email cap at ENQUEUE time; like the export task, this runs as a trusted system
 * path (overrideAccess) — authorization (caller READ access) was the endpoint's job.
 *
 * Failure model: `retries: 0` — a failed send stays failed (logged with context + retained on the
 * payload-jobs row for Site-Admin visibility). The 202 contract is "queued", not "delivered";
 * SMTP-level bounces after a successful handoff are out of scope (SPEC §10/§11).
 *
 * PRESENTATIONS (issue 654). The same task sends one presentation (`deckVersionId`) or every
 * presentation of a plan version as one ZIP (`deckVersionIds`), rendered through the same cached
 * render path as their downloads (`decks/renderVersion.ts`, `endpoints/downloadPlanDecks.ts`).
 * `versionId` is then the lesson plan version the slides are shown with. Slides can be large, so a
 * file of `EMAIL_ATTACHMENT_LIMIT_BYTES` or more is not attached: the email says it was too large and
 * carries a sign-in link to the presentation instead. A lesson plan email is unchanged.
 */
import type { PayloadRequest, TaskConfig } from 'payload'

import {
  assertExportKind,
  loadCachedExportZip,
  produceArtifacts,
  safePrefix,
  versionScope,
  type ArtifactSpec,
  type ExportKind,
} from '../generator/exportArtifacts'
import { generateFromVersionSnapshot } from '../generator/generateForVersion'
import { docxToPdf } from '../generator/docxToPdf'
import { EMAIL_ATTACHMENT_LIMIT_BYTES, sanitizeEmailHeaderText } from '../lib/emailAddress'
import { captureException } from '../lib/errorTracking'
import { deckVersionRenderer } from '../decks/renderVersion'
import { openArtifact } from '../generator/artifactCache'
import { planDeckZipFor, writePlanDeckZip } from '../endpoints/downloadPlanDecks'
import { emailLinkBase } from '../lib/emailLinkBase'
import { presentationHref } from '../lib/lessonReference'
import { findReferenceTarget } from '../lib/referenceTarget'
import { relId } from '../lib/relId'
import type { LessonBundleVersion } from '../payload-types'

export interface EmailVersionArtifactInput {
  /** The lesson plan version: the one emailed, or the one a presentation is shown with. */
  versionId: number
  /** docx | pdf for a lesson plan; pptx | pdf for presentations. */
  kind: ExportKind | 'pptx'
  /** Validated recipient address (parseRecipientEmail ran at enqueue). */
  to: string
  /** Requesting user's id — the durable audit anchor for this data-egress path (Codex audit
   *  2026-07-02): retained on the payload-jobs row and carried in both outcome logs. */
  requestedByUserId: number
  /** Display name of the requesting user, captured at enqueue for the attribution line. */
  requestedByName: string
  /** One presentation version to send instead of the lesson plan (issue 654). */
  deckVersionId?: number | null
  /** Every presentation version to send as one ZIP instead (issue 654), in lesson order. */
  deckVersionIds?: number[] | null
}

export const EMAIL_VERSION_ARTIFACT_SLUG = 'emailVersionArtifact' as const

export const emailVersionArtifactTask: TaskConfig<{
  input: EmailVersionArtifactInput
  output: object
}> = {
  slug: EMAIL_VERSION_ARTIFACT_SLUG,
  retries: 0,
  inputSchema: [
    { name: 'versionId', type: 'number', required: true },
    { name: 'kind', type: 'text', required: true },
    { name: 'to', type: 'text', required: true },
    { name: 'requestedByUserId', type: 'number', required: true },
    { name: 'requestedByName', type: 'text', required: true },
    { name: 'deckVersionId', type: 'number' },
    { name: 'deckVersionIds', type: 'json' },
  ],
  handler: async ({ input, req }) => {
    const { versionId, kind, to, requestedByUserId, requestedByName } = input
    try {
      if (input.deckVersionId != null || input.deckVersionIds != null) {
        await emailPresentations(req, input)
        return { output: {} }
      }
      assertExportKind(kind) // the inputSchema is `text` — reject a bad row before any cache write
      const spec: ArtifactSpec = { scope: versionScope(versionId), kind }

      // `version` (needed for the email body/filename regardless of cache state) and a first cache
      // read are independent — run them concurrently, same as generateVersionArtifact's Promise.all
      // of generation + the prefix read.
      const [version, cached] = await Promise.all([
        req.payload.findByID({
          collection: 'lesson-bundle-versions',
          id: versionId,
          depth: 0,
          overrideAccess: true,
        }) as Promise<LessonBundleVersion>,
        loadCachedExportZip(spec),
      ])
      const prefix = safePrefix(version.meta?.filePrefix)

      // Warm the cache exactly like an export would; a prior export/email of this spec makes the
      // cache read above already a hit. The zip MUST resolve afterwards — a null here is a real
      // fault, not a race.
      let zip = cached
      if (!zip) {
        // Reuse the `version` already loaded above rather than re-reading the row inside the generator.
        await produceArtifacts(spec, await generateFromVersionSnapshot(version), prefix, docxToPdf)
        zip = await loadCachedExportZip(spec)
      }
      if (!zip) throw new Error('export artifacts missing after generation')

      const filename = `${prefix}_${kind}.zip`
      // The stored title is admin-edited content headed into the Subject HEADER — strip control
      // characters (CR/LF) so it can never carry header-shaped bytes (audit 2026-07-04).
      const title = sanitizeEmailHeaderText(version.title) || 'Lesson plan'
      await req.payload.sendEmail({
        to,
        subject: `Lesson plan: ${title}`,
        text:
          `${requestedByName} sent you a lesson plan from ARES Lesson Plans.\n\n` +
          `${title}\nVersion ${version.semver ?? ''} (${kind.toUpperCase()})\n\n` +
          `The generated documents are attached as ${filename}.`,
        attachments: [{ filename, content: zip }],
      })
      req.payload.logger.info(
        { versionId, to, kind, requestedByUserId },
        'emailVersionArtifact sent',
      )
      return { output: {} }
    } catch (err) {
      // Same posture as generateVersionArtifact: structured log WITH context, rethrow so the job is
      // marked failed (visible on the payload-jobs row; retries: 0 keeps a failed send failed).
      req.payload.logger.error(
        { err, versionId, to, kind, requestedByUserId },
        'emailVersionArtifact failed',
      )
      // Tracker context deliberately omits `to` (an email address — the log stream keeps it).
      captureException(err, { job: 'emailVersionArtifact', versionId, kind, requestedByUserId })
      throw err
    }
  },
}

/** One presentation, or all of a plan version's as one ZIP: attached when small, else a link. */
async function emailPresentations(req: PayloadRequest, input: EmailVersionArtifactInput) {
  const { payload } = req
  const { versionId, kind, to, requestedByUserId, requestedByName } = input
  if (kind !== 'pdf' && kind !== 'pptx') {
    throw new Error(`Invalid presentation kind "${String(kind)}" — expected pdf|pptx`)
  }
  const read = { depth: 0, overrideAccess: true, req } as const
  const planVersion = await payload.findByID({
    collection: 'lesson-bundle-versions',
    id: versionId,
    ...read,
  })
  const planId = relId(planVersion.lessonPlan)
  if (planId == null) throw new Error(`Lesson plan version ${versionId} has no lesson plan`)
  const prefix = safePrefix(planVersion.meta?.filePrefix)
  const format = kind === 'pdf' ? 'PDF' : 'PowerPoint'

  let subject: string
  let intro: string
  let href: string
  let filename: string
  let file: { size: number; bytes: () => Promise<Buffer> }
  if (input.deckVersionId != null) {
    const deckVersionId = input.deckVersionId
    const version = await payload.findByID({
      collection: 'deck-versions',
      id: deckVersionId,
      ...read,
    })
    const deck = await payload.findByID({ collection: 'decks', id: relId(version.deck)!, ...read })
    const target = await findReferenceTarget(payload, {
      kind: 'deckVersion',
      id: deckVersionId,
      user: null,
      req,
    })
    const renderer = await deckVersionRenderer(req, {
      planId,
      lessonNumber: deck.lessonNumber,
      version,
      planVersion,
    })
    const bytes = await renderer.file(kind)
    const label =
      sanitizeEmailHeaderText(target?.label) || `Lesson ${deck.lessonNumber} presentation`
    subject = `Presentation: ${label}`
    intro = `${requestedByName} sent you a presentation from ARES Lesson Plans.\n\n${label} (${format})`
    href = presentationHref(planId, deck.lessonNumber, deckVersionId)
    filename = `${prefix}_L${deck.lessonNumber}_Slides.${kind}`
    file = { size: bytes.length, bytes: async () => bytes }
  } else {
    // The versions the endpoint checked the caller could read, in lesson order, as it listed them.
    const ids = input.deckVersionIds ?? []
    const { docs: versions } = await payload.find({
      collection: 'deck-versions',
      where: { id: { in: ids } },
      pagination: false,
      ...read,
    })
    const { docs: decks } = await payload.find({
      collection: 'decks',
      where: { id: { in: versions.map((v) => relId(v.deck)!) } },
      pagination: false,
      ...read,
    })
    const entries = ids.flatMap((id) => {
      const version = versions.find((v) => v.id === id)
      const deck = decks.find((d) => d.id === relId(version?.deck))
      return version && deck ? [{ deck, version }] : []
    })
    if (!entries.length) throw new Error('None of the presentations to email exist any more')
    const zip = await planDeckZipFor(req, { planVersion, planId, kind, entries })
    let cached = await openArtifact(zip.key)
    if (!cached) {
      await writePlanDeckZip(zip)
      cached = await openArtifact(zip.key)
    }
    if (!cached) throw new Error('presentations ZIP missing after it was written')
    const { stream, size } = cached
    const title = sanitizeEmailHeaderText(planVersion.title) || 'Lesson plan'
    subject = `Presentations: ${title}`
    intro =
      `${requestedByName} sent you the presentations of a lesson plan from ARES Lesson Plans.\n\n` +
      `${title}\nVersion ${planVersion.semver ?? ''} (${format})`
    href = `/lessons/${planId}?version=${planVersion.id}`
    filename = zip.filename
    // Read only when it will be attached; a large ZIP is never held in memory.
    file = {
      size,
      bytes: async () => Buffer.concat(await stream.toArray()),
    }
    if (size >= EMAIL_ATTACHMENT_LIMIT_BYTES) stream.destroy()
  }

  const attach = file.size < EMAIL_ATTACHMENT_LIMIT_BYTES
  const megabytes = (file.size / (1024 * 1024)).toFixed(1)
  await payload.sendEmail({
    to,
    subject,
    text: attach
      ? `${intro}\n\nIt is attached as ${filename}.`
      : `${intro}\n\nThe file ${filename} is too large to attach (${megabytes} MB). ` +
        `Sign in to open it: ${emailLinkBase()}${href}`,
    ...(attach ? { attachments: [{ filename, content: await file.bytes() }] } : {}),
  })
  payload.logger.info(
    {
      versionId,
      deckVersionId: input.deckVersionId,
      deckVersionIds: input.deckVersionIds,
      to,
      kind,
      requestedByUserId,
      attached: attach,
    },
    'emailVersionArtifact sent',
  )
}
