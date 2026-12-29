/**
 * The real slide from a link or while editing a presentation, and the fit check on saving one.
 *
 *   - GET /api/deck-versions/:id/real-slide?slide=<n>&planVersion=<id> — open one page of a saved
 *     version as an inline PDF. Slide numbers start at 1, as in forum references (issue 1233).
 *   - POST /api/deck-versions/:id/real-slide?slide=<n>&planVersion=<id> — build the editor's unsaved
 *     presentation with the real builder, from the same inputs as a download (`readDeckBuildInputs`,
 *     `buildDeckFromSpec`), convert it to PDF and return the one page that shows the chosen entry
 *     (no `slide`: the title slide, for About this lesson), with the builder's errors and warnings in
 *     plain words. Body: multipart `data`, the form's content, as save-as-new takes it.
 *   - GET /api/deck-versions/:id/lesson-minutes?planVersion=<id> — the lesson's length a save would check
 *     the slides' minutes against, for the editor.
 *   - `deckSaveFitRefusal` — save-as-new's check: the same build, no PDF, refusing problems the saved
 *     version did not already have.
 *
 * The page is a one-page PDF, not a picture: the app has no PDF-to-image step (the reference figures
 * copy PDF pages with pdf-lib, as this does). The admin page's CSP lets no PDF show inside it, so the
 * editor opens it in a new tab (DECISIONS 2026-12-08).
 */
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { isEditorFor, staffUser, toId } from '../access'
import {
  builderNotes,
  deckEntryPage,
  fitRefusalLines,
  newBuilderErrors,
} from '../decks/buildMessages'
import { lessonMinutes } from '../decks'
import { singlePagePdf } from '../decks/referenceFigures'
import { buildDeckFromSpec, deckBuildData, storedDeckInputs } from '../decks/renderVersion'
import { deckFieldSplit, readDeckSpec } from '../decks/storage'
import { PdfConversionError, pptxToPdf } from '../generator/docxToPdf'
import { VERSION_EDITOR_KEYS } from '../hooks/bundleVersion'
import { applyEditorFieldSplit } from '../hooks/fieldSplit'
import { isObject } from '../ingest/resourceLinks'
import { runWithConversionSlot } from '../lib/conversionLimit'
import { escapeHtml } from '../lib/escapeHtml'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { relId } from '../lib/relId'
import { lessonPageHref } from '../lib/selectedDeliverables'
import { allowDraftBaseRead } from '../lib/versionReadAccess'
import { countUsage, lessonKeyAt } from '../lib/usageCounts'
import type { User } from '../payload-types'
import { readDeckBuildInputs } from './downloadDeck'
import { parsePreviewForm } from './previewParse'
import { json } from './respond'

/** The heading of a refused save's list. */
const FIT_REFUSAL = 'Not saved. Fix these first, so the presentation can be downloaded:'
const BUILD_FAILURE = 'Could not build this slide.'

type BuildInputs = Awaited<ReturnType<typeof readDeckBuildInputs>>

/** The builder's spec of a stored or merged deck version's `spec` group. */
function builderSpec(spec: unknown): Record<string, unknown> {
  const read = readDeckSpec(spec)
  if (!isObject(read)) throw new APIError('Could not read this presentation.', 500)
  return read
}

/** A saved-slide link opens in a browser tab, so build failures need a way back to the lesson. */
function savedSlideFailure(
  lessonHref: string,
  status: number,
  message: string,
  retryAfter?: string | null,
): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Slide preview unavailable</title>
</head>
<body>
  <main>
    <h1>Slide preview unavailable</h1>
    <p>${escapeHtml(message)}</p>
    <p><a href="${escapeHtml(lessonHref)}">Open the lesson plan</a></p>
  </main>
</body>
</html>`,
    {
      status,
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        ...(retryAfter == null ? {} : { 'Retry-After': retryAfter }),
      },
    },
  )
}

export const savedDeckSlidePreviewEndpoint: Endpoint = {
  path: '/:id/real-slide',
  method: 'get',
  handler: async (req) => {
    const user = staffUser(req.user)
    if (!user) throw new APIError('Sign in to view presentations.', 401)
    const id = relId(req.routeParams?.id)
    const readable = id
      ? await req.payload.findByID({
          collection: 'deck-versions',
          id,
          depth: 0,
          overrideAccess: false,
          disableErrors: true,
          select: { deck: true },
          req,
        })
      : null
    const deckId = relId(readable?.deck)
    if (!readable || !deckId) throw new APIError('Presentation not found.', 404)
    const inputs = await readDeckBuildInputs(req, {
      deckId,
      deckVersionId: readable.id,
      planVersionId: requestedPlanVersion(req),
    })
    // Build the return link from the versions the caller can read. Omitting `slide` opens the
    // presentation in the lesson without asking the server to build another preview.
    const lessonHref =
      lessonPageHref(inputs.planId, {
        version: String(inputs.planVersion.id),
        presentation: String(inputs.version.id),
      }) + `#lesson-${inputs.deck.lessonNumber}`
    try {
      const { spec } = await storedDeckInputs(req, inputs.version.id)
      const requested = relId(req.query?.slide) ?? 1
      const total = Array.isArray(spec.slides) ? spec.slides.length : 0
      const slide = requested <= total ? requested : 1
      const response = await previewSlide(req, user, inputs, spec, total ? slide - 1 : null, 'pdf')
      if (response.ok) return response
      return savedSlideFailure(
        lessonHref,
        response.status,
        'Too many slide previews. Wait a moment and try again.',
        response.headers.get('Retry-After'),
      )
    } catch (err) {
      if (err instanceof APIError) {
        return savedSlideFailure(lessonHref, err.status, err.isPublic ? err.message : BUILD_FAILURE)
      }
      req.payload.logger.error({ err, versionId: inputs.version.id }, 'Saved slide preview failed')
      return savedSlideFailure(lessonHref, 500, BUILD_FAILURE)
    }
  },
}

/** The caller, and what names the build of a presentation version they may edit (`:id`, `?planVersion=`). */
async function editableDeck(req: PayloadRequest) {
  const user = staffUser(req.user)
  if (!user) throw new APIError('Sign in to edit presentations.', 401)
  const id = relId(req.routeParams?.id)
  const planVersionId = requestedPlanVersion(req)

  // The gate of editing this version (versionEdit.ts `authorize`): read it as the caller, then
  // require editing access for its subject-grade. Like Save, it may read the caller's draft base
  // after an upload replaced it (issue 770).
  allowDraftBaseRead(req, id)
  const readable = id
    ? await req.payload.findByID({
        collection: 'deck-versions',
        id,
        depth: 0,
        overrideAccess: false,
        disableErrors: true,
        req,
      })
    : null
  const deckId = relId(readable?.deck)
  if (!readable || !deckId) throw new APIError('Presentation not found.', 404)
  if (!isEditorFor(user, toId(readable.subjectGrade as never))) {
    throw new APIError('Not allowed', 403)
  }
  return { user, named: { deckId, deckVersionId: readable.id, planVersionId } }
}

/**
 * What a save is checked with, or null when it is not checked: with no lesson plan version named, a plan
 * whose Official version lacks this lesson.
 */
async function saveCheckInputs(
  req: PayloadRequest,
  named: Parameters<typeof readDeckBuildInputs>[1],
): Promise<BuildInputs | null> {
  try {
    return await readDeckBuildInputs(req, named)
  } catch (error) {
    if (named.planVersionId === null && error instanceof APIError && error.status === 404) {
      return null
    }
    throw error
  }
}

// By presentation version and lesson plan version. Neither changes once saved, and each answer costs a
// build, so an answer is kept.
const checkedMinutes = new Map<string, Promise<number | null>>()

/**
 * The lesson's length the builder checks this version's minutes against, or null when its build stops
 * before that check (a plan without ARES IDs, a presentation made for another lesson, a length it cannot
 * read). A save's build then stops there too, with a problem the version already had, so its minutes'
 * total is not refused. Only a real build knows, so this makes one.
 */
function minutesCheckedAgainst(
  req: PayloadRequest,
  { version, deck, planId, planVersion }: BuildInputs,
): Promise<number | null> {
  const key = `${version.id}:${planVersion.id}`
  const known = checkedMinutes.get(key)
  if (known) return known
  // `readDeckBuildInputs` refuses a presentation without a lesson number.
  const lessonNumber = deck.lessonNumber!
  const minutes = (async () => {
    const { spec } = await storedDeckInputs(req, version.id)
    const { pptx } = await buildDeckFromSpec(req, { planId, lessonNumber, planVersion, spec })
    return pptx ? lessonMinutes(deckBuildData(planVersion), lessonNumber) : null
  })()
  checkedMinutes.set(key, minutes)
  // A build that died says nothing about the presentation: the next request tries again.
  minutes.catch(() => checkedMinutes.delete(key))
  return minutes
}

/**
 * GET /:id/lesson-minutes — the lesson's length a save would check the slides' minutes against, for the
 * editor's running total (issue 1422). Null when a save would not check the total.
 */
export const deckLessonMinutesEndpoint: Endpoint = {
  path: '/:id/lesson-minutes',
  method: 'get',
  handler: async (req) => {
    const { named } = await editableDeck(req)
    const inputs = await saveCheckInputs(req, named)
    const minutes = inputs && (await minutesCheckedAgainst(req, inputs))
    return json({ minutes }, 200, { 'Cache-Control': 'private, no-store' })
  },
}

export const deckSlidePreviewEndpoint: Endpoint = {
  path: '/:id/real-slide',
  method: 'post',
  handler: async (req) => {
    const { user, named } = await editableDeck(req)
    const inputs = await readDeckBuildInputs(req, named)
    const slide = req.query?.slide === undefined ? null : Number(req.query.slide)
    if (slide !== null && !(Number.isInteger(slide) && slide >= 0)) {
      throw new APIError('Choose a slide.', 400)
    }
    const edited = (await parsePreviewForm(req)).candidate

    // What a save of this form would store: the system fields come from the stored version, and a
    // change this role may not make is refused (403), as save-as-new refuses it.
    const source = await req.payload.findByID({
      collection: 'deck-versions',
      id: inputs.version.id,
      depth: 0,
      overrideAccess: true,
      showHiddenFields: true,
      req,
    })
    const merged = applyEditorFieldSplit({
      data: { ...edited, subjectGrade: toId(source.subjectGrade as never) },
      originalDoc: source as never,
      operation: 'update',
      req,
      editorTopLevelKeys: VERSION_EDITOR_KEYS,
      policy: deckFieldSplit,
    }) as Record<string, unknown>
    const spec = builderSpec(merged.spec)
    if (slide !== null && slide >= (Array.isArray(spec.slides) ? spec.slides.length : 0)) {
      throw new APIError('Choose a slide.', 400)
    }

    return previewSlide(req, user, inputs, spec, slide, 'json')
  },
}

/** Build and extract the same single page for a saved-slide link or the editing preview. */
async function previewSlide(
  req: PayloadRequest,
  user: User,
  { version, deck, planId, planVersion }: BuildInputs,
  spec: Record<string, unknown>,
  slide: number | null,
  format: 'pdf' | 'json',
): Promise<Response> {
  const limited = await enforceUserRateLimit(req, 'export')
  if (limited) return limited
  let result: { page: Buffer | null; notes: ReturnType<typeof builderNotes> } | null
  try {
    result = await runWithConversionSlot(async () => {
      const { pptx, report } = await buildDeckFromSpec(req, {
        planId,
        lessonNumber: deck.lessonNumber,
        planVersion,
        spec,
      })
      const notes = builderNotes(report, spec)
      if (!pptx) return { page: null, notes }
      const pdf = await pptxToPdf(pptx, { includeHiddenSlides: true })
      const page = deckEntryPage(report.slides, slide)
      if (page < 0) throw new Error(`The built deck has no page for slide ${slide}.`)
      return { page: await singlePagePdf(pdf, page), notes }
    })
  } catch (err) {
    req.payload.logger.error({ err, versionId: version.id, slide }, 'Real slide preview failed')
    if (err instanceof PdfConversionError) {
      throw new APIError('Could not make a PDF of this slide. Try again.', 502)
    }
    throw new APIError(BUILD_FAILURE, 500)
  }
  if (!result) throw new APIError('Downloads are busy. Try again in a moment.', 503)
  // Usage counts (issue 877): a presentation preview sent. Builder notes with no slide are not one.
  if (result.page) {
    await countUsage(req.payload, user, 'presentation-viewed', [
      { planId, lessonKey: lessonKeyAt(planVersion, deck.lessonNumber) },
    ])
  }
  const headers = { 'Cache-Control': 'private, no-store' }
  if (format === 'pdf') {
    if (!result.page) {
      const reason = result.notes.errors.find(({ plain }) => plain)
      throw new APIError(reason?.text ?? BUILD_FAILURE, 422)
    }
    return new Response(new Uint8Array(result.page), {
      headers: {
        ...headers,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="slide-${slide == null ? 'title' : slide + 1}.pdf"`,
        'Content-Length': String(result.page.length),
      },
    })
  }
  return json(
    {
      pdf: result.page?.toString('base64') ?? null,
      errors: result.notes.errors,
      warnings: result.notes.warnings,
    },
    200,
    headers,
  )
}

/** The `?planVersion=` to build with, or null for the Official version. */
function requestedPlanVersion(req: PayloadRequest): number | null {
  const planVersionId = relId(req.query?.planVersion)
  if (req.query?.planVersion !== undefined && !planVersionId) {
    throw new APIError('Choose a lesson plan version.', 400)
  }
  return planVersionId
}

/**
 * Save-as-new's fit check for a presentation: build the merged save as a download would, with the
 * lesson plan version the editor was opened with (`?planVersion=`, as *Show real slide* uses), else
 * the plan's Official version, and list under {@link FIT_REFUSAL}, in plain words, the builder errors
 * whose problem the version it was edited from does not have (`newBuilderErrors`). The source is
 * built only when the save has errors, so a clean save costs one build.
 *
 * A named lesson plan version that cannot build this lesson is refused (404), as *Show real slide*
 * refuses it. With none named, a plan whose Official version lacks this lesson is not checked: the
 * source cannot be built with it either, and its download already says why.
 */
export async function deckSaveFitRefusal(
  req: PayloadRequest,
  source: Record<string, unknown>,
  merged: Record<string, unknown>,
): Promise<string[]> {
  const deckId = relId(source.deck)
  const sourceId = relId(source.id)
  if (!deckId || !sourceId) throw new Error('A presentation version names no presentation.')
  const planVersionId = requestedPlanVersion(req)
  const inputs = await saveCheckInputs(req, { deckId, deckVersionId: sourceId, planVersionId })
  if (!inputs) return []
  const build = (spec: Record<string, unknown>) =>
    buildDeckFromSpec(req, {
      planId: inputs.planId,
      lessonNumber: inputs.deck.lessonNumber,
      planVersion: inputs.planVersion,
      spec,
    })
  const spec = builderSpec(merged.spec)
  const edited = await build(spec)
  if (!edited.report.errors.length) return []
  const beforeSpec = builderSpec(source.spec)
  const before = await build(beforeSpec)
  const added = newBuilderErrors(
    { report: edited.report, spec },
    { report: before.report, spec: beforeSpec },
  )
  return added.length ? [FIT_REFUSAL, ...fitRefusalLines(added)] : []
}
