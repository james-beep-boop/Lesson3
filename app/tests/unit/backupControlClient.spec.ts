import { afterEach, describe, expect, it, vi } from 'vitest'
import { readRecent, runBackupJob } from '../../src/components/Manage/backupControlClient'

afterEach(() => {
  vi.unstubAllGlobals()
})

const stubAnswer = (status: number, body: unknown = {}) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('runBackupJob', () => {
  it('sends the request as JSON to the run endpoint', async () => {
    const fetch = stubAnswer(200, { id: 7 })
    await runBackupJob({ job: 'backup-now' })
    expect(fetch).toHaveBeenCalledWith('/api/backup-control/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: 'backup-now' }),
      signal: undefined,
    })
  })

  it('returns the answer body when the server accepts the job', async () => {
    stubAnswer(202, { id: 7 })
    expect(await runBackupJob<{ id: number }>({ job: 'backup-now' })).toEqual({
      ok: true,
      body: { id: 7 },
    })
  })

  it('maps 409 to busy', async () => {
    stubAnswer(409)
    expect(await runBackupJob({ job: 'backup-now' })).toEqual({
      ok: false,
      refusal: 'busy',
      status: 409,
    })
  })

  it('maps 403 to offline', async () => {
    stubAnswer(403)
    expect(await runBackupJob({ job: 'offsite-copy' })).toEqual({
      ok: false,
      refusal: 'offline',
      status: 403,
    })
  })

  it.each([400, 404, 500, 503])('maps %i to unavailable and keeps the status', async (status) => {
    stubAnswer(status)
    expect(await runBackupJob({ job: 'list' })).toEqual({
      ok: false,
      refusal: 'unavailable',
      status,
    })
  })

  it('maps a lost connection to unavailable with no status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const reply = await runBackupJob({ job: 'list' })
    expect(reply).toEqual({ ok: false, refusal: 'unavailable' })
    expect(reply).not.toHaveProperty('status')
  })

  it('maps an answer that is not JSON to unavailable with no status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>', { status: 200 })),
    )
    const reply = await runBackupJob({ job: 'list' })
    expect(reply).toEqual({ ok: false, refusal: 'unavailable' })
    expect(reply).not.toHaveProperty('status')
  })
})

describe('readRecent', () => {
  it('returns the status and the parsed answer', async () => {
    stubAnswer(200, { jobs: [] })
    expect(await readRecent()).toEqual({ ok: true, status: 200, data: { jobs: [] } })
  })

  it('keeps the status of a refused read', async () => {
    stubAnswer(401)
    expect(await readRecent()).toEqual({ ok: false, status: 401 })
  })

  it('reports a lost connection with no status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const reply = await readRecent()
    expect(reply).toEqual({ ok: false })
    expect(reply).not.toHaveProperty('status')
  })
})
