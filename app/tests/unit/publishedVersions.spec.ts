/**
 * "Check for newer versions from this phone" (issue 900): the comparison, its wording, and the one
 * request the browser makes to Kenya Lessons.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  checkPublishedVersions,
  parsePublishedVersions,
  PUBLISHED_VERSIONS_URL,
  sizeLabel,
  UNREACHABLE,
  UNREADABLE,
  UP_TO_DATE,
  versionCheckMessage,
  type ServerVersions,
} from '../../src/lib/publishedVersions'

const published = {
  materials: { id: 'December release', date: '2026-12-10', size: 1_700_000_000 },
  app: { version: '1.21', date: '2026-12-12', size: 1_000_000_000 },
}
const current: ServerVersions = { materialsDate: '2026-12-10', appVersion: '1.21' }
const MATERIALS = 'Newer teaching materials exist (10 Dec 2026, 1.7 GB).'
const APP = 'A newer app version exists (1.21, 1 GB).'

const answering = (response: Response | Error) =>
  vi.fn(async (..._args: Parameters<typeof fetch>) => {
    if (response instanceof Error) throw response
    return response
  })

describe('versionCheckMessage', () => {
  it('names newer teaching materials only', () => {
    expect(versionCheckMessage(published, { ...current, materialsDate: '2026-11-01' })).toBe(
      `${MATERIALS} Download them where you have WiFi, then bring them on your phone or a USB stick.`,
    )
  })

  it('names a newer app version only', () => {
    expect(versionCheckMessage(published, { ...current, appVersion: '1.20' })).toBe(
      `${APP} Download it where you have WiFi, then bring it on your phone or a USB stick.`,
    )
  })

  it('names both when both are newer', () => {
    expect(
      versionCheckMessage(published, { materialsDate: '2026-11-01', appVersion: '1.20' }),
    ).toBe(
      `${MATERIALS} ${APP} Download them where you have WiFi, then bring them on your phone or a USB stick.`,
    )
  })

  it('says the server is up to date when neither is newer', () => {
    expect(versionCheckMessage(published, current)).toBe(UP_TO_DATE)
    // This server is ahead of Kenya Lessons: still up to date.
    expect(
      versionCheckMessage(published, { materialsDate: '2026-12-11', appVersion: '1.22' }),
    ).toBe(UP_TO_DATE)
  })

  it('compares versions by number, not by text', () => {
    const app = (version: string) => ({ app: { ...published.app, version } })
    expect(versionCheckMessage(app('1.10'), { ...current, appVersion: '1.9' })).toContain(
      'A newer app version exists (1.10,',
    )
    expect(versionCheckMessage(app('1.9'), { ...current, appVersion: '1.10' })).toBe(UP_TO_DATE)
    expect(versionCheckMessage(app('1.21.1'), current)).toContain('(1.21.1,')
    expect(versionCheckMessage(app('1.08'), { ...current, appVersion: '1.8' })).toBe(UP_TO_DATE)
  })

  it('counts any published materials as newer when this server has none with a date', () => {
    expect(versionCheckMessage(published, { ...current, materialsDate: null })).toContain(MATERIALS)
  })

  it('does not compare the app on a build without a release version', () => {
    expect(versionCheckMessage(published, { ...current, appVersion: undefined })).toBe(UP_TO_DATE)
  })
})

describe('parsePublishedVersions', () => {
  it('accepts a full list, one part alone, and a leading v on the version', () => {
    expect(parsePublishedVersions(published)).toEqual(published)
    expect(parsePublishedVersions({ materials: published.materials })).toEqual({
      materials: published.materials,
    })
    expect(parsePublishedVersions({ app: { ...published.app, version: 'v1.21' } })).toEqual({
      app: published.app,
    })
  })

  it.each([
    ['not an object', 'versions'],
    ['a list', [published]],
    ['null', null],
    ['no parts', { other: 1 }],
    ['a materials part with no date', { materials: { id: 'x', size: 1 } }],
    ['an impossible date', { materials: { ...published.materials, date: '2026-02-30' } }],
    ['a size as text', { materials: { ...published.materials, size: '1.7 GB' } }],
    ['a negative size', { app: { ...published.app, size: -1 } }],
    ['an empty release id', { materials: { ...published.materials, id: ' ' } }],
    ['a version that is not a number', { app: { ...published.app, version: 'latest' } }],
    ['a good part beside a broken one', { materials: published.materials, app: 'v1.21' }],
  ])('refuses %s', (_name, value) => {
    expect(parsePublishedVersions(value)).toBeNull()
  })
})

describe('checkPublishedVersions', () => {
  it('reads versions.json and answers in plain words', async () => {
    const fetcher = answering(Response.json(published))
    expect(await checkPublishedVersions({ ...current, appVersion: '1.20' }, fetcher)).toContain(APP)
  })

  it('says "try again another time" when the phone cannot reach the internet', async () => {
    expect(await checkPublishedVersions(current, answering(new TypeError('Failed to fetch')))).toBe(
      UNREACHABLE,
    )
    expect(UNREACHABLE).toBe(
      "This phone couldn't reach the internet. That's fine; try again another time.",
    )
  })

  it.each([
    ['a malformed file', new Response('<html>Not JSON</html>')],
    ['a file of the wrong shape', Response.json({ materials: { id: 'x' } })],
    ['a missing file', new Response('Not found', { status: 404 })],
  ])('says it could not read the version list for %s', async (_name, response) => {
    expect(await checkPublishedVersions(current, answering(response))).toBe(UNREADABLE)
    expect(UNREADABLE).toMatch(/^Couldn't read the version list\./)
  })

  it('sends no cookies, credentials or anything about the school', async () => {
    const fetcher = answering(Response.json(published))
    await checkPublishedVersions(
      { materialsDate: '2026-11-01', appVersion: '1.20' },
      fetcher as unknown as typeof fetch,
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    // The fixed address: no query string or path naming the school or server.
    expect(url).toBe(PUBLISHED_VERSIONS_URL)
    expect(url).toBe('https://kenyalessons.org/versions.json')
    const request = new Request(url, init)
    expect(request.method).toBe('GET')
    expect(request.credentials).toBe('omit')
    expect(request.referrerPolicy).toBe('no-referrer')
    expect(request.mode).toBe('cors')
    expect(init?.headers).toBeUndefined()
    expect(init?.body).toBeUndefined()
    expect([...request.headers]).toEqual([])
  })
})

it('labels sizes in plain units', () => {
  expect(sizeLabel(1_700_000_000)).toBe('1.7 GB')
  expect(sizeLabel(1_000_000_000)).toBe('1 GB')
  expect(sizeLabel(350_200_000)).toBe('351 MB')
  expect(sizeLabel(4_200)).toBe('5 KB')
})
