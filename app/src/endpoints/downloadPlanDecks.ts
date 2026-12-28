/**
 * /api/lesson-plan-presentations/:planVersionId?as=pdf — every Official presentation of a
 * lesson plan version in one ZIP, in lesson order (issue 653, the Share menu's "Download all
 * presentations" rows). Two steps, split by method like the lesson exports (`exportVersion.ts`),
 * then a report. The Share menu asks the POST to stream the file directly, so it can reuse
 * the authorized ZIP lookup. JSON preparation and the standalone GET remain available.
 * - **POST prepares**: on a cache miss it renders and counts against the export rate limit, so it
 *   is CSRF-guarded by the SameSite=Lax cookie; a cross-site link cannot make a teacher spend quota
 *   or conversions. It answers `{ state: 'ready' }` once the ZIP is in the cache.
 * - **GET downloads** the prepared ZIP and never renders: on a miss it answers 409. It counts
 *   nothing: a proxy in between can take the whole file while the browser gives up (issue 1120).
 *   Its `X-Downloaded-Url` header is the address to report this download to.
 * - **POST to that address** is the page saying the whole ZIP arrived. Only this counts Usage, for
 *   the lessons in the ZIP that was sent.
 *
 * Same gates as the single download (`downloadDeck.ts`): signed in, the plan version and each deck
 * version read with the caller's access, the export rate limit and one conversion slot on a cache
 * miss. Each file comes from the shared `deckRenderer`, so a deck already prepared by a single
 * download or by the background prewarm (`jobs/prewarmDeckArtifacts.ts`) is not rendered again.
 *
 * MEMORY. The ZIP is written to the artifact cache as it is built, one presentation at a time (JSZip
 * pulls each entry's stream only when it reaches it), and served from the cache as a stream, so
 * neither step holds the whole set in memory.
 */
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'
import JSZip from 'jszip'

import { DeckBuildError } from '../decks'
import { artRowMatches, pickNewestArt } from '../decks/artMatch'
import {
  DECK_RENDER_VERSION,
  deckArtifactKeys,
  deckBuildInputs,
  deckPictureKeys,
  deckVersionRenderer,
} from '../decks/renderVersion'
import {
  ArtifactTooLargeError,
  artifactKey,
  hasArtifact,
  openArtifact,
  putArtifactStream,
} from '../generator/artifactCache'
import { PdfConversionError } from '../generator/docxToPdf'
import { safePrefix } from '../generator/exportArtifacts'
import { runWithConversionSlot } from '../lib/conversionLimit'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { findReadablePlan, findReadableVersion } from '../lib/readBundle'
import {
  deckOnPlanVersion,
  lessonAttachmentSelect,
  noAssessment,
  type DocumentSnapshot,
} from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { json } from './respond'
import type { DeckVersion, LessonBundleVersion, User } from '../payload-types'
import { staffUser } from '../access'
import { countUsage, lessonKeyAt } from '../lib/usageCounts'

/** The plan version (`:id`) and its plan, read with the caller's access; 404 when not visible. */
async function readablePlanVersion(req: PayloadRequest, user: User) {
  const { payload } = req
  const id = relId(req.routeParams?.id)
  const planVersion = id
    ? await findReadableVersion(payload, {
        id,
        req,
        user,
        select: {
          lessonPlan: true,
          meta: { substrand_id: true, filePrefix: true },
          ...lessonAttachmentSelect,
          ...noAssessment,
        },
      })
    : null
  const planId = relId(planVersion?.lessonPlan)
  const plan = planId ? await findReadablePlan(payload, { id: planId, req, user }) : null
  if (!planVersion || !planId || !plan) throw new APIError('Lesson plan not found.', 404)
  return { planVersion, planId }
}

/**
 * The Official presentations the caller may have for this plan version (`:id`), in lesson order, read
 * with the caller's access: the plan version, its plan, the decks and each deck version. Shared by the
 * ZIP download and the email of all presentations (`emailVersion.ts`, issue 654).
 */
export async function readablePlanDecks(
  req: PayloadRequest,
  { requireAll = false }: { requireAll?: boolean } = {},
) {
  const { payload } = req
  const user = staffUser(req.user)
  if (!user) throw new APIError('Sign in to download presentations.', 401)
  if (!relId(req.routeParams?.id)) throw new APIError('Lesson plan not found.', 404)
  if (req.query?.as !== 'pdf') throw new APIError('Choose PDF.', 400)

  const { planVersion, planId } = await readablePlanVersion(req, user)

  const { docs: decks } = await payload.find({
    collection: 'decks',
    where: {
      lessonPlan: { equals: planId },
      officialVersion: { exists: true },
    },
    select: { substrandId: true, lessonKey: true, lessonNumber: true, officialVersion: true },
    pagination: false,
    depth: 0,
    overrideAccess: false,
    req,
  })
  const shown = decks
    .flatMap((deck) => deckOnPlanVersion(deck, planVersion) ?? [])
    .sort((a, b) => a.lessonNumber - b.lessonNumber)
  const versionIds = shown.map((deck) => relId(deck.officialVersion)).filter((id) => id != null)
  const { docs: versions } = versionIds.length
    ? await payload.find({
        collection: 'deck-versions',
        where: { id: { in: versionIds } },
        select: { deck: true, createdAt: true, spec: {} },
        pagination: false,
        depth: 0,
        overrideAccess: false,
        req,
      })
    : { docs: [] }
  const entries = shown.flatMap((deck) => {
    const version = versions.find(
      ({ id, deck: owner }) => id === relId(deck.officialVersion) && relId(owner) === deck.id,
    )
    return version ? [{ deck, version }] : []
  })
  // An all-presentations download must refuse if a visible attachment has an unreadable version.
  if (requireAll && entries.length !== shown.length)
    throw new APIError('You cannot download all the presentations for this lesson plan.', 403)
  if (!entries.length) throw new APIError('This lesson plan has no presentations.', 404)
  return { planVersion, planId, kind: 'pdf' as const, entries }
}

type PlanDecks = Awaited<ReturnType<typeof readablePlanDecks>>

// The key needs the pictures in spec order, and whether all the documents have IDs (including the
// handouts). Empty selections keep the Postgres adapter from joining unrelated nested arrays.
const scopeSelect = {
  deck: true,
  spec: {
    documents: true,
    hero: { art_id: true, omit_art: true },
    slides: { blocks: { type: true, art_id: true }, notes: {}, cfu: {} },
    glance: {},
    summary: { notes: {} },
    safety: { notes: {} },
    unit_map_notes: {},
    goals_notes: {},
  },
  aids: { documentId: true },
  aidsLayout: true,
} as const

/** The renderer's exact scopes, using only key inputs. Read hidden fields after access is checked. */
async function narrowZipScopes(req: PayloadRequest, { planVersion, planId, entries }: PlanDecks) {
  const { payload } = req
  const { docs: versions } = await payload.find({
    collection: 'deck-versions',
    where: { id: { in: entries.map(({ version }) => version.id) } },
    select: scopeSelect,
    pagination: false,
    depth: 0,
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  const inputs = []
  for (const { deck, version } of entries) {
    const stored = versions.find(
      ({ id, deck: owner }) => id === version.id && relId(owner) === deck.id,
    )
    if (!stored) return null
    try {
      const { spec } = deckBuildInputs(req, stored)
      inputs.push({
        versionId: version.id,
        planVersionId: planVersion.id,
        lessonNumber: deck.lessonNumber,
        documents: spec.documents,
        pictureKeys: deckPictureKeys(planId, deck.lessonNumber, spec, planVersion),
      })
    } catch {
      // Let the full path handle a version whose projected inputs cannot be decoded.
      return null
    }
  }

  const titles = [
    ...new Set(inputs.flatMap(({ pictureKeys }) => pictureKeys.map(({ artId }) => artId))),
  ]
  const { docs: pictures } = titles.length
    ? await payload.find({
        collection: 'supporting-files',
        where: {
          lessonPlan: { equals: planId },
          kind: { equals: 'deck-art' },
          title: { in: titles },
        },
        select: { title: true, lessonNumber: true, lessonKey: true },
        pagination: false,
        depth: 0,
        overrideAccess: true,
        req,
      })
    : { docs: [] }
  return inputs.map(({ pictureKeys, ...input }) => {
    const matched = pictureKeys.map((key) => ({
      file:
        pickNewestArt(
          pictures.filter((row) => row.title === key.artId && artRowMatches(row, key)),
        ) ?? null,
    }))
    return deckArtifactKeys({ ...input, pictures: matched }).slidesScope
  })
}

function zipDetails(planVersion: Pick<LessonBundleVersion, 'id' | 'meta'>, scopes: string[]) {
  const kind = 'pdf' as const
  return {
    key: artifactKey({
      scope: `deck-zip:${DECK_RENDER_VERSION}:plan-version:${planVersion.id}:${scopes.join('|')}`,
      kind: 'zip',
      doc: `presentations-${kind}`,
    }),
    kind,
    planVersionId: planVersion.id,
    filename: `${safePrefix(planVersion.meta?.filePrefix)}_Slides_${kind}.zip`,
  }
}

/** Usage counts (issue 877): one per lesson in the ZIP, for a download or an email of it. */
export const planDeckUsageTargets = ({
  planVersion,
  planId,
  entries,
}: {
  planVersion: DocumentSnapshot
  planId: number
  entries: { deck: { lessonNumber: number } }[]
}) =>
  entries.map(({ deck }) => ({ planId, lessonKey: lessonKeyAt(planVersion, deck.lessonNumber) }))

/**
 * The ZIP of these presentations, in the order given: its renderers and its cache key. Every deck's
 * render scope names its deck version, this plan version, its pictures and DECK_RENDER_VERSION, so
 * any change to what is inside gives a new key. The caller has checked read access.
 */
export async function planDeckZipFor(
  req: PayloadRequest,
  {
    planVersion,
    planId,
    kind,
    entries,
  }: {
    planVersion: LessonBundleVersion
    planId: number
    kind: 'pdf'
    entries: {
      deck: { lessonNumber: number }
      version: Pick<DeckVersion, 'id' | 'createdAt'>
    }[]
  },
) {
  const prefix = safePrefix(planVersion.meta?.filePrefix)
  const renderers = await Promise.all(
    entries.map(async ({ deck, version }) => ({
      lessonNumber: deck.lessonNumber,
      name: `${prefix}_L${deck.lessonNumber}_Slides.${kind}`,
      renderer: await deckVersionRenderer(req, {
        planId,
        lessonNumber: deck.lessonNumber,
        version,
        planVersion,
      }),
    })),
  )
  return {
    ...zipDetails(
      planVersion,
      renderers.map(({ renderer }) => renderer.slidesScope),
    ),
    renderers,
  }
}

/** On a narrow miss, load the full builder inputs and check the resulting key as usual. */
async function planDeckZip(req: PayloadRequest, decks: PlanDecks) {
  const planVersion = await findReadableVersion(req.payload, {
    id: decks.planVersion.id,
    req,
    user: staffUser(req.user),
  })
  if (!planVersion) throw new APIError('Lesson plan not found.', 404)
  const inputs = { ...decks, planVersion }
  return { ...(await planDeckZipFor(req, inputs)), usage: planDeckUsageTargets(inputs) }
}

type PlanDeckZip = Awaited<ReturnType<typeof planDeckZipFor>>
type ZipDownload = ReturnType<typeof zipDetails> & {
  usage: ReturnType<typeof planDeckUsageTargets>
}

async function cachedPlanDeckZip(req: PayloadRequest, decks: PlanDecks, wantsZip: boolean) {
  const scopes = await narrowZipScopes(req, decks)
  if (!scopes) return null
  return preparedZipResponse(
    req,
    { ...zipDetails(decks.planVersion, scopes), usage: planDeckUsageTargets(decks) },
    wantsZip,
  )
}

class LessonBuildError extends DeckBuildError {
  constructor(
    readonly lessonNumber: number,
    error: DeckBuildError,
  ) {
    super(error.lines)
    this.cause = error
  }
}

/** The ZIP's entries for `zipStream`: each presentation's file, rendered or read from the cache. */
function planDeckZipEntries({ kind, renderers }: Pick<PlanDeckZip, 'kind' | 'renderers'>) {
  return renderers.map(({ name, lessonNumber, renderer }) => ({
    name,
    date: renderer.timestamp,
    bytes: async () => {
      try {
        return await renderer.file(kind)
      } catch (err) {
        if (err instanceof DeckBuildError) throw new LessonBuildError(lessonNumber, err)
        throw err
      }
    },
  }))
}

/** Write the ZIP into the artifact cache, rendering each presentation the cache does not have. */
async function writePlanDeckZip(zip: Pick<PlanDeckZip, 'key' | 'kind' | 'renderers'>) {
  await putArtifactStream(zip.key, zipStream(planDeckZipEntries(zip)))
}

/**
 * A ZIP of `entries`, in order, as a stream. Each entry's bytes are asked for only when JSZip reaches
 * it, so one presentation is rendered (and held) at a time, which is also why one conversion slot is
 * enough for the whole ZIP. A failed entry fails the stream with its own error.
 */
export function zipStream(
  entries: { name: string; date: Date; bytes: () => Promise<Buffer> }[],
): Readable {
  const zip = new JSZip()
  for (const { name, date, bytes } of entries) {
    const file = Readable.from(
      (async function* () {
        yield await bytes()
      })(),
      { objectMode: false },
    )
    zip.file(name, file, { date })
  }
  // JSZip's output is an old-style stream; `wrap` makes it a current Readable (errors included), but
  // starts it at once. Wrapping it only on the first read keeps an entry that fails straight away
  // from failing before the caller listens, which would be an uncaught error in the server.
  return Readable.from(
    (async function* () {
      yield* new Readable().wrap(zip.generateNodeStream({ streamFiles: true }))
    })(),
    { objectMode: false },
  )
}

type SentZip = {
  userId: User['id'] | undefined
  planVersionId: number
  usage: ReturnType<typeof planDeckUsageTargets>
}

/**
 * ZIPs sent but not yet reported: a one-use token → who was sent which lessons, so a report counts
 * what was in that ZIP, once. In memory, oldest dropped first: a restart or a drop loses only a count.
 */
const unreported = new Map<string, SentZip>()
const MAX_UNREPORTED = 1000

/** The address the page reports this download to, once. */
function downloadedUrl(sent: SentZip) {
  const token = randomUUID()
  unreported.set(token, sent)
  if (unreported.size > MAX_UNREPORTED) unreported.delete(unreported.keys().next().value!)
  return `/api/lesson-plan-presentations/${sent.planVersionId}/downloaded?download=${token}`
}

/** POST — prepare the ZIP in the cache. The only step that renders or counts against the limit. */
export const preparePlanDecksEndpoint: Endpoint = {
  path: '/lesson-plan-presentations/:id',
  method: 'post',
  handler: async (req) => {
    const decks = await readablePlanDecks(req, { requireAll: true })
    const wantsZip = req.headers.get('accept') === 'application/zip'
    const cached = await cachedPlanDeckZip(req, decks, wantsZip)
    if (cached) return cached

    const zip = await planDeckZip(req, decks)
    const { kind, planVersionId } = zip
    const prepared = await preparedZipResponse(req, zip, wantsZip)
    if (prepared) return prepared

    const limited = await enforceUserRateLimit(req, 'export')
    if (limited) return limited
    let built: boolean | null
    try {
      built = await runWithConversionSlot(async () => {
        await writePlanDeckZip(zip)
        return true
      })
    } catch (err) {
      req.payload.logger.error({ err, planVersionId, kind }, 'All-presentations download failed')
      if (err instanceof PdfConversionError) {
        throw new APIError('Could not make a PDF of these presentations. Try again.', 502)
      }
      if (err instanceof ArtifactTooLargeError) {
        throw new APIError(
          'These presentations are too large to download together. Download each one from its lesson’s Presentation menu.',
          507,
        )
      }
      if (err instanceof LessonBuildError) {
        throw new APIError(
          `The presentation for Lesson ${err.lessonNumber} can't be made right now. Download the other presentations one at a time.`,
          422,
        )
      }
      throw new APIError('Could not prepare these presentations.', 500)
    }
    if (!built) throw new APIError('Downloads are busy. Try again in a moment.', 503)
    if (!wantsZip) return json({ state: 'ready' }, 200, { 'X-Artifact-Cache': 'MISS' })
    return (await streamPreparedZip(req, zip, 'MISS')) ?? notPrepared()
  },
}

async function preparedZipResponse(req: PayloadRequest, zip: ZipDownload, wantsZip: boolean) {
  if (wantsZip) return streamPreparedZip(req, zip, 'HIT')
  return (await hasArtifact(zip.key))
    ? json({ state: 'ready' }, 200, { 'X-Artifact-Cache': 'HIT' })
    : null
}

function notPrepared(): never {
  throw new APIError('These presentations are not prepared yet. Try again.', 409)
}

async function streamPreparedZip(
  req: PayloadRequest,
  { key, filename, planVersionId, usage }: ZipDownload,
  cache: 'HIT' | 'MISS',
) {
  const cached = await openArtifact(key)
  if (!cached) return null
  return new Response(Readable.toWeb(cached.stream) as unknown as ReadableStream<Uint8Array>, {
    headers: {
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(cached.size),
      'X-Artifact-Cache': cache,
      'X-Downloaded-Url': downloadedUrl({ userId: req.user?.id, planVersionId, usage }),
    },
  })
}

/** GET — download the prepared ZIP from the cache, as a stream. Never renders. */
export const downloadPlanDecksEndpoint: Endpoint = {
  path: '/lesson-plan-presentations/:id',
  method: 'get',
  handler: async (req) => {
    const decks = await readablePlanDecks(req, { requireAll: true })
    return (
      (await cachedPlanDeckZip(req, decks, true)) ??
      (await streamPreparedZip(req, await planDeckZip(req, decks), 'HIT')) ??
      notPrepared()
    )
  },
}

/**
 * POST — the page has the whole ZIP: count one presentation download per lesson in it. No body in or
 * out (204). The lessons are those of the ZIP the GET sent, whatever has changed since. A report
 * already made, or for a download sent to someone else, is a 404. A custom endpoint because only the
 * browser knows the file arrived.
 *
 * ⚑ 403 FOR A NON-STAFF LOGIN, NOT 401, like the lesson beacon (`lessonOpened.ts`): issue 1120 asks for it.
 */
export const planDecksDownloadedEndpoint: Endpoint = {
  path: '/lesson-plan-presentations/:id/downloaded',
  method: 'post',
  handler: async (req) => {
    if (!req.user) throw new APIError('Unauthorized', 401)
    const user = staffUser(req.user)
    if (!user) throw new APIError('Forbidden', 403)
    const { planVersion } = await readablePlanVersion(req, user)
    const token = String(req.query?.download)
    const sent = unreported.get(token)
    if (sent?.userId !== user.id || sent.planVersionId !== planVersion.id) {
      throw new APIError('Download not found.', 404)
    }
    unreported.delete(token)
    await countUsage(req.payload, user, 'download-presentation', sent.usage)
    return new Response(null, { status: 204 })
  },
}
