import { APIError, type PayloadRequest } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const reauthenticate = vi.hoisted(() => vi.fn())
vi.mock('../../src/endpoints/reauthenticate', () => ({ reauthenticate }))

import { backupJobsEndpoints } from '../../src/endpoints/backupJobs'
import { backupJobFrame } from '../../src/lib/backupJobProtocol'
import * as host from '../../src/lib/backupJobs'

const handler = backupJobsEndpoints.find(({ path }) => path.endsWith('/move-old'))!.handler
const run = vi.spyOn(host, 'runHostBackupJob')
let account: { roles: string[]; _verified: boolean }

const ask = (body: unknown, roles = ['siteAdmin']) => {
  const request = new Request('http://school.test/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body),
  })
  return handler({
    user: { id: 7, collection: 'users', roles },
    headers: request.headers,
    body: request.body,
    payload: { findByID: async () => account, logger: { info: () => {} } },
  } as unknown as PayloadRequest)
}
const status = (work: Promise<unknown>) =>
  work.then(
    () => 200,
    (error: APIError) => error.status,
  )
const refusal = 'a1'.repeat(32)
const disk = { place: 'disk', refusal, password: 'typed again' }

beforeEach(() => {
  vi.stubEnv('BACKUP_BROWSER_CONTROL', '1')
  account = { roles: ['siteAdmin'], _verified: true }
  reauthenticate.mockReset().mockResolvedValue(undefined)
  run.mockReset().mockResolvedValue({ result: 'moved', backups: [] } as never)
})
afterEach(() => vi.unstubAllEnvs())

it('asks the host for the chosen place after the password check', async () => {
  const response = await ask(disk)
  expect(await response.json()).toEqual({ result: 'moved' })
  expect(reauthenticate).toHaveBeenCalledWith(expect.anything(), 'typed again')
  expect(run).toHaveBeenCalledExactlyOnceWith(
    { job: 'move-old', place: 'disk', refusal },
    expect.anything(),
  )
  expect(backupJobFrame({ job: 'move-old', place: 'disk', refusal })).toBe(
    `move-old disk ${refusal}\n`,
  )
  expect(host.backupJobSlot.active).toBeUndefined()
})

it('never reaches the host for a refused request', async () => {
  vi.stubEnv('BACKUP_BROWSER_CONTROL', '0')
  expect(await status(ask(disk) as Promise<unknown>)).toBe(404)
  vi.stubEnv('BACKUP_BROWSER_CONTROL', '1')
  expect(await status(ask(disk, ['teacher']) as Promise<unknown>)).toBe(403)
  for (const body of [
    null,
    { place: 'disk' },
    { place: 'disk', password: 'typed again' },
    { ...disk, refusal: 7 },
    { ...disk, refusal: refusal.slice(1) },
    { ...disk, refusal: refusal.toUpperCase() },
    { ...disk, refusal: `${refusal}\n` },
    { ...disk, place: 'remote' },
    { ...disk, extra: 1 },
  ]) {
    expect(await status(ask(body) as Promise<unknown>)).toBe(400)
  }
  expect(reauthenticate).not.toHaveBeenCalled()

  reauthenticate.mockRejectedValueOnce(new APIError('That password is not correct.', 401))
  expect(await status(ask(disk) as Promise<unknown>)).toBe(401)
  // Access lost while the password was being checked.
  account.roles = []
  expect(await status(ask(disk) as Promise<unknown>)).toBe(403)
  expect(run).not.toHaveBeenCalled()
  expect(host.backupJobSlot.active).toBeUndefined()
})

it('refuses while a backup job is running, here or on the server', async () => {
  const lease = host.backupJobSlot.acquire()!
  expect(await status(ask(disk) as Promise<unknown>)).toBe(409)
  expect(run).not.toHaveBeenCalled()
  lease.release()
  run.mockResolvedValueOnce({ result: 'busy', backups: [] } as never)
  expect(await status(ask(disk) as Promise<unknown>)).toBe(409)
  expect(host.backupJobSlot.active).toBeUndefined()
})

it('says it cannot confirm the result when the server does not answer', async () => {
  run.mockRejectedValueOnce(new Error('connect ENOENT'))
  expect(await (await ask(disk)).json()).toEqual({ result: 'unavailable' })
  expect(host.backupJobSlot.active).toBeUndefined()
})
