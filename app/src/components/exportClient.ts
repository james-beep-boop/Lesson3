/**
 * Client-side export driver (SPEC §9). Export is two-phase AND split by HTTP method (audit #3):
 * the side-effecting "prepare" is a **POST** (CSRF-guarded by the SameSite=Lax cookie); the
 * download is an idempotent **GET**. A plain `<a href>` can't follow that, so the admin button and
 * the teacher links both call this:
 *   POST `…/export` → 200 {ready} download via GET · 202 → poll status → download via GET.
 * Reports progress so the UI can show "Preparing…". Same-origin fetch carries the auth cookie, so
 * both requests still see `req.user`.
 */
export type ExportState = 'idle' | 'preparing' | 'downloading' | 'error'

interface DownloadOpts {
  onState?: (state: ExportState, message?: string) => void
  /** Max status polls before giving up (default ~150s at the endpoint's suggested 1.5s cadence). */
  maxPolls?: number
}

/** Pull the server-suggested filename out of Content-Disposition, with a safe fallback. */
function filenameFrom(res: Response, fallback: string): string {
  const cd = res.headers.get('content-disposition') ?? ''
  const m = /filename="?([^"]+)"?/i.exec(cd)
  return m?.[1] ?? fallback
}

/** Save an in-page blob under `filename`. Only `saveBlob` calls this. */
// ⚑ `blob:` only: Safari sends a link download without the sign-in proof, so it saves the 401 as download.json (PRs #919 and #1033, issue #1109).
function clickDownloadLink(url: string, filename: string): void {
  if (!url.startsWith('blob:')) throw new Error('Download server files with downloadDirect.')
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Trigger a browser download of a blob without navigating away from the current page. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  clickDownloadLink(url, filename)
  // Revoke after a tick so the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const BACKLOG_MESSAGE = 'The site is still preparing documents for new lessons.'

async function messageFrom(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.clone().json()) as { errors?: { message?: string }[]; message?: string }
    return body.errors?.[0]?.message ?? body.message ?? fallback
  } catch {
    return fallback
  }
}

/** Turn transport failures into the same visible error state as HTTP/job failures. */
async function fetchExport(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  onState: NonNullable<DownloadOpts['onState']>,
): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch {
    const msg = 'Could not reach the export service — check your connection and try again.'
    onState('error', msg)
    throw new Error(msg)
  }
}

/**
 * Ensure the (version, kind) export named by `exportUrl` is warm: prepare via POST (ready
 * immediately, or 202 → poll status until ready). Resolves once artifacts are cached; rejects
 * with a user-facing message on failure (incl. 429 rate-limit and job errors). Drives `onState`
 * through 'preparing' and 'error' only — what happens next (zip download, per-document open) is
 * the caller's. Shared by `downloadExport` and the per-document buttons (teacher-first T2).
 */
export async function ensureExportReady(exportUrl: string, opts: DownloadOpts = {}): Promise<void> {
  return prepareAndPoll(exportUrl, opts, true)
}

async function prepareAndPoll(exportUrl: string, opts: DownloadOpts, canRetry: boolean) {
  // Gotenberg may legitimately spend up to 120s converting one PDF; leave queue/startup headroom
  // and match the HTTP suite's 150s cold-export budget instead of timing out first at ~90s.
  const { onState = () => {}, maxPolls = 100 } = opts

  // Phase 1: prepare via POST — the only state-changing call (CSRF-guarded by SameSite=Lax).
  onState('preparing')
  const prep = await fetchExport(exportUrl, { method: 'POST', credentials: 'same-origin' }, onState)

  if (prep.status === 429) {
    const msg = await messageFrom(prep, 'Too many requests — please wait and try again.')
    onState('error', msg)
    throw new Error(msg)
  }
  if (prep.status !== 200 && prep.status !== 202) {
    const msg = await messageFrom(prep, `Export failed (${prep.status}).`)
    onState('error', msg)
    throw new Error(msg)
  }

  const prepBody = (await prep.json().catch(() => ({}))) as {
    state?: string
    statusUrl?: string
    retryAfterMs?: number
  }

  // WARM: artifacts already cached.
  if (prep.status === 200 && prepBody.state === 'ready') return

  // COLD (202): poll the status URL until the artifacts are ready.
  const cadence = prepBody.retryAfterMs ?? 1500
  const statusUrl = prepBody.statusUrl
  if (!statusUrl) {
    const msg = 'Export failed — please try again.'
    onState('error', msg)
    throw new Error(msg)
  }

  let backlog = false
  for (let i = 0; i < maxPolls; i++) {
    await sleep(cadence)
    const poll = await fetchExport(statusUrl, { credentials: 'same-origin' }, onState)
    const body = (await poll.json().catch(() => ({}))) as {
      errors?: { message?: string }[]
      state?: string
      message?: string
      backlog?: boolean
    }
    if (body.state === 'error') {
      // A download can join an already claimed prewarm. If that job skipped for capacity and
      // finished, a fresh POST can enqueue the download on the interactive queue.
      if (canRetry && (poll.status === 404 || poll.status === 409)) {
        return prepareAndPoll(exportUrl, opts, false)
      }
      const msg = body.message ?? 'Export failed — please try again.'
      onState('error', msg)
      throw new Error(msg)
    }
    if (!poll.ok) {
      const msg =
        body.errors?.[0]?.message ??
        body.message ??
        `Could not check export status (${poll.status}).`
      onState('error', msg)
      throw new Error(msg)
    }
    if (body.state === 'ready') return
    const waitingForPrewarm = body.backlog === true
    if (waitingForPrewarm !== backlog) {
      backlog = waitingForPrewarm
      onState('preparing', backlog ? BACKLOG_MESSAGE : undefined)
    }
  }

  const timeoutMsg = backlog
    ? 'The site is busy preparing documents for newly added lessons. Try again in a few minutes.'
    : 'Export is taking longer than expected — please try again.'
  onState('error', timeoutMsg)
  throw new Error(timeoutMsg)
}

/** Message shown when the browser refuses BOTH the synchronous open and the post-await retry. */
const POPUP_BLOCKED_MESSAGE =
  'Your browser blocked the preview window. Allow pop-ups for this site, then try again.'

/**
 * Hand `url` to the placeholder tab opened during the click gesture, or — if that open was blocked —
 * try once more now.
 *
 * THE RETRY MUST BE CHECKED. It runs after an `await`, which is exactly the case popup blockers
 * reject, so it is EXPECTED to fail under strict blocking. Both callers previously ignored its
 * result, which meant a blocked preview resolved successfully: the caller cleared its busy state and
 * the user saw nothing at all, with no error to explain it. Silent success is the worst outcome for
 * this feature, so a blocked retry throws and the caller surfaces it.
 *
 * Shared because the two `open*InNewTab` functions are deliberate twins. When only one of them was
 * fixed (2026-07-21) the other kept the silent-success bug AND the stale comment claiming the retry
 * was fine — with the divergence invisible, since the mirroring is asserted in prose rather than
 * structure. One helper is what actually keeps them mirrored.
 */
function deliverToTab(tab: Window | null, url: string): void {
  if (tab) {
    // Replace the temporary about:blank document instead of adding the PDF after it in history.
    // Otherwise Back in the PDF tab reveals a blank page rather than having no prior tab history.
    tab.location.replace(url)
    return
  }
  if (!window.open(url, '_blank')) throw new Error(POPUP_BLOCKED_MESSAGE)
}

/**
 * Paint the "Preparing document…" holding page into a tab we just opened.
 *
 * ⚑ IT WRITES A VIEWPORT META, and that is the entire point of this helper existing rather than the
 * two lines it replaces. `window.open('')` yields an `about:blank` document with NO viewport meta, so
 * iOS Safari lays it out at its ~980px fallback width and scales the result down to the screen —
 * rendering 16px text at roughly 6px. Reported from an iPhone as "the text is too small to see"
 * (2026-08-29); it was never a font-size problem. Desktop browsers never showed it, because they do
 * not do the fallback-width scaling.
 *
 * Kept deliberately plain: this page is visible for the second or two a conversion takes, and it is
 * replaced by the document itself. It borrows no stylesheet — a blank tab has none, and linking one
 * would race the navigation it exists to cover.
 *
 * ⚑ AND IT IS A HELPER RATHER THAN TWO COPIES, which is why `exportClient.spec.ts` asserts the meta
 * for `openPreparedPdfInNewTab` ALONE. In a suite framed entirely around twins, a test that covers
 * one twin normally reads as an oversight — here it is the point: both call sites reach the viewport
 * meta through this function, so the pair cannot drift apart the way the two inline copies could.
 */
const PREPARING_DOCUMENT = 'Preparing document…'

function showPreparingNotice(tab: Window): HTMLParagraphElement {
  const doc = tab.document
  doc.title = PREPARING_DOCUMENT
  const meta = doc.createElement('meta')
  meta.name = 'viewport'
  meta.content = 'width=device-width, initial-scale=1'
  doc.head.appendChild(meta)
  const note = doc.createElement('p')
  note.textContent = PREPARING_DOCUMENT
  note.setAttribute('role', 'status')
  note.setAttribute(
    'style',
    'margin:2rem 1rem;font:400 1rem/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1a1a1a',
  )
  doc.body.appendChild(note)
  return note
}

/**
 * Open an export PDF inline in a NEW TAB: warm the (version, kind) cache (`ensureExportReady`), then
 * navigate the tab to `docUrl` (served `Content-Disposition: inline`). The tab is opened SYNCHRONOUSLY
 * so popup blockers allow it, shows a "Preparing…" note while the cache warms, and is closed on
 * failure (the error is re-thrown for the caller to surface). Shared by the teacher-facing per-document
 * button (`DocButtons`) and the editor toolbar's "View as PDF" (pristine path).
 */
export async function openPreparedPdfInNewTab(
  exportUrl: string,
  docUrl: string,
  opts: DownloadOpts = {},
): Promise<void> {
  // Synchronous open — inside the click handler, so popup blockers allow it.
  const tab = window.open('', '_blank')
  const note = tab ? showPreparingNotice(tab) : null
  try {
    await ensureExportReady(exportUrl, {
      ...opts,
      onState: (state, message) => {
        if (note && state === 'preparing') note.textContent = message ?? PREPARING_DOCUMENT
        opts.onState?.(state, message)
      },
    })
    deliverToTab(tab, docUrl)
  } catch (e) {
    tab?.close()
    throw e
  }
}

/**
 * Open a GENERATED (not cached) PDF in a new tab — the unsaved working-copy twin of
 * `openPreparedPdfInNewTab` above, whose tab choreography it deliberately mirrors.
 *
 * WHY THIS EXISTS (audit 2026-07-20, L3-12). The unsaved "View as PDF" previously submitted a
 * hidden form to `_blank` — fire-and-forget, so the client could not observe completion and gated
 * re-clicks on a FIXED 3-SECOND timer. Measured on the Rock, a 12-lesson conversion takes
 * **5.3–6.9 s** (11.3 s queued behind a busy slot), so the button re-enabled mid-conversion on
 * essentially every production preview. A user staring at an apparently-ready button clicks again,
 * that second click consumes the other conversion slot, and a third attempt renders the endpoint's
 * raw JSON 503 as the whole page of a new tab.
 *
 * Fetching instead makes completion observable: the caller can hold its busy state until the request
 * SETTLES, show a real spinner for the full 5–11 s, and render errors inline rather than as a raw
 * JSON tab. The conversion cap of 2 is NOT the problem and is not touched — Gotenberg saturates a
 * core per conversion against a `cpus=2.0` budget, so raising it would only make everything slower.
 *
 * The tab MUST be opened synchronously inside the click gesture (as here) — `window.open` after an
 * `await` is blocked by popup blockers, which is why this cannot simply be `fetch().then(open)`.
 */
export async function openGeneratedPdfInNewTab(url: string, body: FormData): Promise<void> {
  // Synchronous open — inside the click handler, so popup blockers allow it.
  const tab = window.open('', '_blank')
  if (tab) showPreparingNotice(tab)
  try {
    const res = await fetch(url, { method: 'POST', body, credentials: 'same-origin' })
    if (!res.ok)
      throw new Error(await messageFrom(res, `Could not prepare the PDF (${res.status}).`))
    const blobUrl = URL.createObjectURL(await res.blob())
    try {
      deliverToTab(tab, blobUrl)
    } catch (e) {
      URL.revokeObjectURL(blobUrl) // nothing will load it; don't leak the blob for a minute
      throw e
    }
    // Revoke on a delay, never immediately: the tab still has to LOAD from this URL, and revoking
    // before it does leaves a blank tab. A minute is far longer than any load and bounds the leak.
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000)
  } catch (e) {
    tab?.close() // don't strand a "Preparing…" tab the user has to clean up
    throw e
  }
}

/**
 * Download ONE prepared deliverable to disk — the `attachment` twin of
 * {@link openPreparedPdfInNewTab}, and deliberately shaped like it: warm the (version, kind) cache,
 * then deliver. Only the delivery differs, because only the disposition does.
 *
 * ⚑ IT FETCHES AND SAVES A BLOB RATHER THAN NAVIGATING, and that is the whole reason it exists.
 * The per-document Word button used to point a bare anchor at the `attachment` URL and let the
 * CURRENT page navigate to it, relying on the browser to abort that navigation once it saw the
 * disposition header. Desktop browsers do abort it. iOS Safari commits the navigation and hands the
 * .docx to its own viewer, so the app page stops being the current history entry and the phone's
 * Back button steps straight past it, out of the app (reported 2026-08-29). The PDF path was immune
 * only because it delivers into a separate tab and never touches the caller's history.
 *
 * Saving a blob keeps the lesson page in place at the cost of buffering the document in memory.
 */
export async function downloadPreparedDocument(
  exportUrl: string,
  docUrl: string,
  opts: DownloadOpts = {},
): Promise<void> {
  const { onState = () => {} } = opts
  await ensureExportReady(exportUrl, opts)

  onState('downloading')
  const dl = await fetchExport(docUrl, { credentials: 'same-origin' }, onState)
  if (dl.status !== 200) {
    const msg = await messageFrom(dl, 'The document could not be downloaded.')
    onState('error', msg)
    throw new Error(msg)
  }
  saveBlob(await dl.blob(), filenameFrom(dl, 'lesson-plan.docx'))
  onState('idle')
}

/**
 * Download an export .zip. Ensures the artifacts are warm (`ensureExportReady`), then downloads
 * via the idempotent GET. Resolves once the download has been triggered; rejects with a
 * user-facing message on failure. Drives `onState` through preparing → downloading.
 */
export async function downloadExport(exportUrl: string, opts: DownloadOpts = {}): Promise<void> {
  const { onState = () => {} } = opts
  await ensureExportReady(exportUrl, opts)

  onState('downloading')
  const dl = await fetchExport(exportUrl, { credentials: 'same-origin' }, onState)
  if (dl.status !== 200) {
    const msg = await messageFrom(dl, 'Export could not be downloaded.')
    onState('error', msg)
    throw new Error(msg)
  }
  saveBlob(await dl.blob(), filenameFrom(dl, 'export.zip'))
  onState('idle')
}

/**
 * Prepare and download the all-presentations ZIP in a single same-origin POST.
 * `onState` stays at 'preparing' until the file arrives, then the file is saved like the export
 * .zips. When the whole file has arrived, the page reports it once to the address in the file's
 * `X-Downloaded-Url` header, which counts it in Usage; a failed download throws first and reports
 * nothing.
 */
export async function downloadFile(url: string, opts: DownloadOpts = {}): Promise<void> {
  const { onState = () => {} } = opts
  onState('preparing')
  const file = await fetchExport(
    url,
    { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/zip' } },
    onState,
  )
  await saveDownloadResponse(file, 'presentations.zip', onState, 'application/zip')
  const downloadedUrl = file.headers.get('x-downloaded-url')
  // A beacon still goes out if the teacher closes the page now. A lost one loses only a count.
  if (downloadedUrl) navigator.sendBeacon?.(downloadedUrl)
}

/** A download the server refused, with its HTTP status so a caller can tell an ended sign-in. */
export class DownloadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function requireDownloadSuccess(
  res: Response,
  onState: NonNullable<DownloadOpts['onState']>,
): Promise<void> {
  if (res.status !== 200) {
    const msg = await messageFrom(res, `The download failed (${res.status}).`)
    onState('error', msg)
    throw new DownloadError(msg, res.status)
  }
}

/**
 * Fetch and save one file from a GET endpoint, reporting errors before saving anything. With
 * `contentType`, an answer of any other type is an error too. Resolves with the response, its body
 * already read, for a caller that needs a header.
 */
export async function downloadDirect(
  url: string,
  fallbackFilename: string,
  {
    onState = () => {},
    contentType,
  }: Pick<DownloadOpts, 'onState'> & { contentType?: string } = {},
): Promise<Response> {
  const res = await fetchExport(url, { credentials: 'same-origin' }, onState)
  await saveDownloadResponse(res, fallbackFilename, onState, contentType)
  return res
}

async function saveDownloadResponse(
  res: Response,
  fallbackFilename: string,
  onState: NonNullable<DownloadOpts['onState']>,
  contentType?: string,
) {
  await requireDownloadSuccess(res, onState)
  if (contentType && res.headers.get('content-type')?.split(';')[0]?.trim() !== contentType) {
    const msg = 'The server did not send the file. Try again.'
    onState('error', msg)
    throw new Error(msg)
  }
  let blob: Blob
  try {
    blob = await res.blob()
  } catch (err) {
    // The connection dropped part-way through the file: leave the busy state with a message.
    onState('error', 'The download was interrupted. Try again.')
    throw err
  }
  saveBlob(blob, filenameFrom(res, fallbackFilename))
  onState('idle')
}
