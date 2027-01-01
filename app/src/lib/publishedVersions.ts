/**
 * "Check for newer versions from this phone or computer" (issue 900). On an Offline school the technician's
 * browser, not the server, reads one small file from Kenya Lessons over the phone's own mobile
 * data and compares it with what this server has. It never downloads the big files.
 *
 * Client-safe: no server imports. The server passes in its newest teaching-materials release date
 * and its release version.
 */
import { formatCalendarDay } from './formatDate'

export const PUBLISHED_VERSIONS_URL = 'https://kenyalessons.org/versions.json'

/**
 * ⚑ The request carries nothing about the school: no cookies or credentials, no Referer (it would
 * name this server's page), no custom headers and no query string. Kenya Lessons serves the file
 * with `Access-Control-Allow-Origin: *`, so this stays a simple CORS GET with no preflight.
 */
const PUBLISHED_VERSIONS_REQUEST: RequestInit = {
  method: 'GET',
  mode: 'cors',
  credentials: 'omit',
  cache: 'no-store',
  referrerPolicy: 'no-referrer',
  // Kenya Lessons serves the file itself; never follow a redirect to something else.
  redirect: 'error',
}

export const UNREACHABLE =
  "This phone or computer couldn't reach the internet. That's fine; try again another time."
export const UNREADABLE = "Couldn't read the version list. Try again another time."
export const UP_TO_DATE = 'This server is up to date.'

type PublishedVersions = {
  materials?: { id: string; date: string; size: number }
  app?: { version: string; date: string; size: number }
}

/** What this server has: its newest teaching-materials release date and its release version. */
export type ServerVersions = {
  /** `YYYY-MM-DD`, or null when no teaching materials with a release date are on this server. */
  materialsDate: string | null
  /** For example `1.20`; undefined for a development or source build, which is not compared. */
  appVersion: string | undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isDay = (value: unknown): value is string =>
  typeof value === 'string' && formatCalendarDay(value) !== null
const VERSION = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/

/** The checked contents of `versions.json`, or null when it is not a version list. */
export function parsePublishedVersions(value: unknown): PublishedVersions | null {
  if (!isRecord(value)) return null
  const { materials, app } = value
  if (materials === undefined && app === undefined) return null
  const result: PublishedVersions = {}
  if (materials !== undefined) {
    if (
      !isRecord(materials) ||
      typeof materials.id !== 'string' ||
      !materials.id.trim() ||
      !isDay(materials.date) ||
      !isSize(materials.size)
    )
      return null
    result.materials = { id: materials.id, date: materials.date, size: materials.size }
  }
  if (app !== undefined) {
    if (
      !isRecord(app) ||
      typeof app.version !== 'string' ||
      !VERSION.test(app.version) ||
      !isDay(app.date) ||
      !isSize(app.size)
    )
      return null
    result.app = { version: app.version.replace(/^v/, ''), date: app.date, size: app.size }
  }
  return result
}

/** Positive when `a` is newer than `b`. Both are `X.Y[.Z]`, optionally with a leading `v`. */
function compareVersions(a: string, b: string): number {
  const parts = (version: string) =>
    (VERSION.exec(version) ?? []).slice(1).map((n) => Number(n ?? 0))
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/** `1.7 GB`, `1 GB`, `350 MB`, `5 KB`. */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${Number((bytes / 1_000_000_000).toFixed(1))} GB`
  if (bytes >= 1_000_000) return `${Math.ceil(bytes / 1_000_000)} MB`
  return `${Math.max(1, Math.ceil(bytes / 1000))} KB`
}

/** The plain-words answer for the technician. */
export function versionCheckMessage(published: PublishedVersions, server: ServerVersions): string {
  const { materials, app } = published
  const newer: string[] = []
  // A part the list leaves out, or a build with no version number, is never called up to date.
  const unknown: string[] = []
  let newerMaterials = false
  if (!materials) unknown.push("The version list doesn't show the newest teaching materials yet.")
  else if (!server.materialsDate || materials.date > server.materialsDate) {
    newerMaterials = true
    newer.push(
      `Newer teaching materials exist (${formatCalendarDay(materials.date)}, ${sizeLabel(materials.size)}).`,
    )
  }
  if (!app) unknown.push("The version list doesn't show the newest app version yet.")
  else if (server.appVersion === undefined)
    unknown.push(
      `The newest app version is ${app.version} (${sizeLabel(app.size)}). This server's version has no number to compare.`,
    )
  else if (compareVersions(app.version, server.appVersion) > 0)
    newer.push(`A newer app version exists (${app.version}, ${sizeLabel(app.size)}).`)

  if (newer.length) {
    const them = newerMaterials ? 'them' : 'it'
    return [
      ...newer,
      `Download ${them} where you have WiFi, then bring ${them} on your phone or a USB stick.`,
      ...unknown,
    ].join(' ')
  }
  if (!unknown.length) return UP_TO_DATE
  const current = [
    materials && 'The teaching materials on this server are up to date.',
    app && server.appVersion !== undefined && "This server's app is up to date.",
  ].filter((line): line is string => Boolean(line))
  return [...current, ...unknown].join(' ')
}

/**
 * The list is a few hundred bytes. Anything bigger is a mistake on Kenya Lessons, so stop reading
 * rather than spend the phone's data on it.
 */
export const MAX_VERSION_LIST_BYTES = 8_000

/** The body as text, or null when it is bigger than the limit. Throws when the connection drops. */
async function readSmallBody(response: Response): Promise<string | null> {
  const tooBig = () => {
    response.body?.cancel().catch(() => undefined)
    return null
  }
  if (Number(response.headers.get('content-length')) > MAX_VERSION_LIST_BYTES) return tooBig()
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let text = ''
  let total = 0
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    total += part.value.byteLength
    if (total > MAX_VERSION_LIST_BYTES) {
      reader.cancel().catch(() => undefined)
      return null
    }
    text += decoder.decode(part.value, { stream: true })
  }
  return text + decoder.decode()
}

/** Reads `versions.json` from Kenya Lessons in this browser and answers in plain words. */
export async function checkPublishedVersions(
  server: ServerVersions,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  let text: string | null
  try {
    const response = await fetcher(PUBLISHED_VERSIONS_URL, {
      ...PUBLISHED_VERSIONS_REQUEST,
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return UNREADABLE
    text = await readSmallBody(response)
  } catch {
    // No internet, a timeout, a dropped connection or a CORS refusal, before or during the
    // download: normal for an Offline school, not an error.
    return UNREACHABLE
  }
  if (text === null) return UNREADABLE
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return UNREADABLE
  }
  const published = parsePublishedVersions(body)
  return published ? versionCheckMessage(published, server) : UNREADABLE
}
