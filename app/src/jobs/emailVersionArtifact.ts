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
 * PRESENTATIONS (issue 654). The same task sends one presentation (`deckVersionId`) in PDF or
 * PowerPoint, or every presentation of a plan version as one PDF ZIP (`deckVersionIds`), rendered
 * through the same cached render path as their downloads (`decks/renderVersion.ts`,
 * `endpoints/downloadPlanDecks.ts`).
 * `versionId` is then the lesson plan version the slides are shown with. Slides can be large, so a
 * file of `EMAIL_ATTACHMENT_LIMIT_BYTES` or more is not attached: the email says it was too large and
 * carries a sign-in link to each presentation version it was to hold (`/login?next=`, so a
 * signed-out reader lands on it after signing in), naming the plan version it was rendered with so
 * the page's downloads make the same file. When the site has no address a recipient could
 * open (neither ADMIN_URL nor SERVER_URL set to one that is not `localhost`), nothing reaches the
 * recipient: the sender is emailed that it was not sent and why, and the job fails. The
 * presentations of a ZIP are rendered one at a time and no further once they reach the limit; the ZIP
 * is built in memory only below it and never written to the artifact cache, so a large set cannot
 * fail on the cache's size or keep rendering after the email has gone. A
 * presentation removed before the job runs is named in the email by its lesson number
 * (`deckLessonNumbers`, recorded at enqueue). A lesson plan email is unchanged.
 */
import { PRODUCT_NAME } from '../lib/productName'
import type { Readable } from 'node:stream'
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
import {
  EMAIL_ATTACHMENT_LIMIT_BYTES,
  EMAIL_ATTACHMENT_LIMIT_TEXT,
  sanitizeEmailHeaderText,
} from '../lib/emailAddress'
import { captureException } from '../lib/errorTracking'
import { deckVersionRenderer } from '../decks/renderVersion'
import { planDeckUsageTargets, planDeckZipFor, zipStream } from '../endpoints/downloadPlanDecks'
import { reachableEmailLinkBase } from '../lib/emailLinkBase'
import { presentationHref } from '../lib/lessonReference'
import { findReferenceTarget } from '../lib/referenceTarget'
import { signInHref } from '../lib/signInReturn'
import { deckOnPlanVersion } from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import type { LessonBundleVersion } from '../payload-types'
import { STAFF_COLLECTION } from '../access'
import { countUsage, lessonKeyAt, type UsageTarget } from '../lib/usageCounts'

/**
 * Usage counts (issue 877): an email counts once the mail server has taken it, not when it was
 * queued, so a refused or failed send is never counted. Payload's console adapter (no SMTP when the
 * app started) only logs the message, so nothing it "sends" counts. It is counted for the person who
 * asked for it (the endpoint checked they were a signed-in staff user); never throws.
 */
const countEmailed = async (
  req: PayloadRequest,
  requestedByUserId: number,
  targets: UsageTarget[],
) => {
  if (req.payload.email?.name === 'console') return
  await countUsage(
    req.payload,
    { id: requestedByUserId, collection: STAFF_COLLECTION },
    'emailed',
    targets,
  )
}

export interface EmailVersionArtifactInput {
  /** The lesson plan version: the one emailed, or the one a presentation is shown with. */
  versionId: number
  /** docx | pdf for a lesson plan; pdf for a bundle of presentations, pptx | pdf for one. */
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
  /** Every presentation version to send together as one PDF ZIP (issue 654), in lesson order. */
  deckVersionIds?: number[] | null
  /** The lesson number of each of `deckVersionIds`, in the same order, so the email can name any
   *  presentation removed before it is sent (its record is gone by then). */
  deckLessonNumbers?: number[] | null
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
    { name: 'deckLessonNumbers', type: 'json' },
  ],
  handler: async ({ input, req }) => {
    const { versionId, kind, to, requestedByUserId, requestedByName } = input
    try {
      if (input.deckVersionId != null || input.deckVersionIds != null) {
        if (input.deckVersionIds != null && kind !== 'pdf') {
          throw new Error(
            `Bulk presentation email kind "${String(kind)}" is no longer supported; expected pdf`,
          )
        }
        await emailPresentations(req, input)
        return { output: {} }
      }
      assertExportKind(kind) // the inputSchema is `text` — reject a bad row before any cache write
      // `version` (needed for the email body/filename regardless of cache state) comes first: its
      // document IDs are part of the cache scope.
      const version = (await req.payload.findByID({
        collection: 'lesson-bundle-versions',
        id: versionId,
        depth: 0,
        overrideAccess: true,
        showHiddenFields: true, // the document IDs
      })) as LessonBundleVersion
      const spec: ArtifactSpec = { scope: versionScope(versionId, version.meta?.documents), kind }
      const cached = await loadCachedExportZip(spec)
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
          `${requestedByName} sent you a lesson plan from ${PRODUCT_NAME}.\n\n` +
          `${title}\nVersion ${version.semver ?? ''} (${kind.toUpperCase()})\n\n` +
          `The generated documents are attached as ${filename}.`,
        attachments: [{ filename, content: zip }],
      })
      req.payload.logger.info(
        { versionId, to, kind, requestedByUserId },
        'emailVersionArtifact sent',
      )
      const planId = relId(version.lessonPlan)
      await countEmailed(req, requestedByUserId, planId == null ? [] : [{ planId }])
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

/**
 * Read `stream` into memory while it stays under `limit` bytes; null (and the stream stopped) once it
 * reaches it. A ZIP too large to attach is never needed whole, so it is never held or cached whole.
 */
async function readBelow(stream: Readable, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += (chunk as Buffer).length
    if (size >= limit) return null // leaving the loop destroys the stream
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/**
 * One presentation, or all of a plan version's as one ZIP: attached when under the limit, else a
 * sign-in link to each presentation version sent, so the reader opens exactly what was sent.
 */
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
  let filename: string
  /** The file, or null when it is too large to attach. */
  let content: Buffer | null
  /** What the reader opens instead of a file too large to attach: each presentation version sent. */
  let sent: { label: string; path: string }[]
  /** Said in the email when some of the requested presentations no longer exist. */
  let missingNote = ''
  /** What the email counts once sent: each presentation's lesson. */
  let usage: UsageTarget[]
  if (input.deckVersionId != null) {
    const deckVersionId = input.deckVersionId
    const version = await payload.findByID({
      collection: 'deck-versions',
      id: deckVersionId,
      ...read,
    })
    const savedDeck = await payload.findByID({
      collection: 'decks',
      id: relId(version.deck)!,
      ...read,
    })
    const deck = relId(savedDeck.lessonPlan) === planId && deckOnPlanVersion(savedDeck, planVersion)
    if (!deck) throw new Error('The presentation is no longer attached to this lesson plan version')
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
    intro = `${requestedByName} sent you a presentation from ${PRODUCT_NAME}.\n\n${label} (${format})`
    filename = `${prefix}_L${deck.lessonNumber}_Slides.${kind}`
    content = bytes.length < EMAIL_ATTACHMENT_LIMIT_BYTES ? bytes : null
    sent = [{ label, path: presentationHref(planId, deck.lessonNumber, deckVersionId, versionId) }]
    usage = [{ planId, lessonKey: lessonKeyAt(planVersion, deck.lessonNumber) }]
  } else {
    if (kind !== 'pdf') {
      throw new Error(`Bulk presentation email kind "${String(kind)}" is no longer supported`)
    }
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
      const savedDeck = decks.find(
        (d) => d.id === relId(version?.deck) && relId(d.lessonPlan) === planId,
      )
      const deck = savedDeck && deckOnPlanVersion(savedDeck, planVersion)
      return version && deck ? [{ deck, version }] : []
    })
    if (!entries.length) throw new Error('None of the presentations to email exist any more')
    // A presentation removed after the email was requested is named, not silently left out.
    const missing = ids.flatMap((id, index) =>
      entries.some(({ version }) => version.id === id)
        ? []
        : [`Lesson ${input.deckLessonNumbers?.[index] ?? '?'} presentation`],
    )
    if (missing.length) {
      missingNote =
        `\n\n${missing.length} of the ${ids.length} presentations could not be included because ` +
        `${missing.length === 1 ? 'it was' : 'they were'} removed after this email was requested: ` +
        `${missing.join(', ')}.`
    }
    const zip = await planDeckZipFor(req, { planVersion, planId, kind, entries })
    usage = planDeckUsageTargets({ planVersion, planId, entries })
    const title = sanitizeEmailHeaderText(planVersion.title) || 'Lesson plan'
    subject = `Presentations: ${title}`
    intro =
      `${requestedByName} sent you the presentations of a lesson plan from ${PRODUCT_NAME}.\n\n` +
      `${title}\nVersion ${planVersion.semver ?? ''} (${format})`
    filename = zip.filename
    // Rendered here one at a time, in lesson order, stopping as soon as the files alone reach the
    // limit: a ZIP is never smaller than the files it stores, so the rest could not be attached and
    // are not rendered for nothing. JSZip is given only files already in memory, so nothing it does
    // can start a render after the email has gone.
    const files: { name: string; date: Date; bytes: () => Promise<Buffer> }[] = []
    let total = 0
    for (const { name, renderer } of zip.renderers) {
      const bytes = await renderer.file(kind)
      total += bytes.length
      if (total >= EMAIL_ATTACHMENT_LIMIT_BYTES) break
      files.push({ name, date: renderer.timestamp, bytes: async () => bytes })
    }
    content =
      total < EMAIL_ATTACHMENT_LIMIT_BYTES
        ? await readBelow(zipStream(files), EMAIL_ATTACHMENT_LIMIT_BYTES)
        : null
    sent = entries.map(({ deck, version }) => ({
      label: `Lesson ${deck.lessonNumber} presentation (${version.semver ?? '?'})`,
      path: presentationHref(planId, deck.lessonNumber, version.id, versionId),
    }))
  }

  // Too large to attach: a sign-in link to each presentation version sent (`/login?next=`, so a
  // signed-out reader still gets there). Without an address a recipient could open, the recipient
  // would get neither the file nor a way to it, so nothing is sent to them: the sender is told, and
  // the job fails loudly.
  const base = content ? null : reachableEmailLinkBase()
  const tooLarge = `The file ${filename} is too large to attach (${EMAIL_ATTACHMENT_LIMIT_TEXT} or more).`
  if (!content && !base) {
    await tellSenderNotSent(req, input, subject, tooLarge)
    throw new Error(
      'Presentation too large to attach and no usable address for emailed links ' +
        '(ADMIN_URL / SERVER_URL unset or localhost); the sender was told it was not sent',
    )
  }
  const instead =
    sent.length === 1
      ? ` Sign in to open it: ${base}${signInHref(sent[0]!.path)}`
      : ` Sign in to open each presentation:\n\n${sent
          .map(({ label, path }) => `${label}: ${base}${signInHref(path)}`)
          .join('\n')}`
  await payload.sendEmail({
    to,
    subject,
    text: content
      ? `${intro}\n\nIt is attached as ${filename}.${missingNote}`
      : `${intro}\n\n${tooLarge}${instead}${missingNote}`,
    ...(content ? { attachments: [{ filename, content }] } : {}),
  })
  payload.logger.info(
    {
      versionId,
      deckVersionId: input.deckVersionId,
      deckVersionIds: input.deckVersionIds,
      to,
      kind,
      requestedByUserId,
      attached: !!content,
    },
    'emailVersionArtifact sent',
  )
  await countEmailed(req, requestedByUserId, usage)
}

/**
 * Tell the sender their presentation email was not sent: the file is too large to attach and this
 * site has no address a recipient could open a link at. Sent to the sender's own account address.
 */
async function tellSenderNotSent(
  req: PayloadRequest,
  { to, requestedByUserId }: EmailVersionArtifactInput,
  subject: string,
  tooLarge: string,
) {
  const sender = await req.payload.findByID({
    collection: 'users',
    id: requestedByUserId,
    depth: 0,
    overrideAccess: true,
    req,
  })
  await req.payload.sendEmail({
    to: sender.email,
    subject: `Not sent: ${subject}`,
    text:
      `Your email to ${to} was not sent.\n\n${tooLarge} A link to it could not be sent instead: ` +
      `this site's address for emailed links is not set, or is one only the server itself can open.` +
      `\n\nAsk a site administrator to set it (Manage → Installation status, "Address in emailed links"), then ` +
      `send it again. Until then, download the presentation and share the file another way.`,
  })
}
