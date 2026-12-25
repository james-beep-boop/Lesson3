import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'

import { approveAccountsEndpoint } from '../../src/endpoints/approveAccounts.js'
import { saveSystemSettingsEndpoint } from '../../src/endpoints/systemSettingsSave.js'
import { listAwaitingApproval } from '../../src/lib/awaitingApproval.js'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'
import { jsonBody } from '../helpers/fakeReq'
import { drizzleOf } from '../helpers/db.js'

let fx: RoleFixture
const created: number[] = []
const jobs: number[] = []
const readSettings = () => fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })

const userData = () => ({
  name: `${MARK} Teacher`,
  email: `${MARK.toLowerCase()}${randomUUID()}@example.test`,
  password: 'account-confirmation-test-1234',
})

const signUp = async () => {
  const user = await fx.payload.create({
    collection: 'users',
    data: { ...userData(), _verified: true },
    overrideAccess: false,
    depth: 0,
  })
  created.push(user.id)
  return user
}

const readUser = (id: number) =>
  fx.payload.findByID({ collection: 'users', id, depth: 0, showHiddenFields: true })

const findJobs = async (userId: number) => {
  const { docs } = await fx.payload.find({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'accountConfirmationEmail' } },
    pagination: false,
    depth: 0,
  })
  return docs.filter(
    ({ input }) =>
      input && typeof input === 'object' && 'userId' in input && input.userId === userId,
  )
}

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

afterAll(async () => {
  if (!fx) return
  try {
    for (const id of jobs) {
      await fx.payload.delete({ collection: 'payload-jobs', where: { id: { equals: id } } })
    }
    for (const id of created) await deleteUserFixture(fx.payload, id)
  } finally {
    await fx.teardown()
  }
})

describe('new accounts', () => {
  it('waits for administrator approval by default even when SMTP is set', async () => {
    vi.stubEnv('SMTP_HOST', 'smtp.example.test')
    expect((await readSettings()).features?.emailConfirmation).toBe(false)
    const inlineSend = vi.spyOn(fx.payload.email, 'sendEmail').mockResolvedValue(undefined)
    const send = vi.spyOn(fx.payload, 'sendEmail').mockResolvedValue(undefined)
    const user = await signUp()

    expect((await readUser(user.id))._verified).toBe(false)
    expect(inlineSend).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(await findJobs(user.id)).toEqual([])
  })

  it.each(['', '   '])('refuses emailed confirmation when SMTP_HOST is %j', async (host) => {
    vi.stubEnv('SMTP_HOST', host)
    const before = await readSettings()
    const req = await createLocalReq({ user: fx.users.siteAdmin }, fx.payload)
    Object.assign(
      req,
      jsonBody({
        changes: { emailConfirmation: true },
        expectedUpdatedAt: before.updatedAt,
        password: fx.password,
      }),
    )

    await expect(saveSystemSettingsEndpoint.handler(req)).rejects.toMatchObject({ status: 400 })
    expect(await readSettings()).toEqual(before)
  })

  it('saves the account before delivery and retries a failed send with the stored link', async () => {
    vi.stubEnv('SMTP_HOST', 'smtp.example.test')
    const before = await readSettings()
    const inlineSend = vi
      .spyOn(fx.payload.email, 'sendEmail')
      .mockRejectedValue(new Error('SMTP unavailable'))
    const send = vi
      .spyOn(fx.payload, 'sendEmail')
      .mockRejectedValueOnce(new Error('SMTP unavailable'))
      .mockResolvedValue(undefined)
    try {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: { emailConfirmation: true } },
        user: fx.users.siteAdmin,
      })
      const user = await signUp()
      const stored = await readUser(user.id)
      expect(stored._verified).toBe(false)
      expect(stored._verificationToken).toBeTruthy()
      expect(inlineSend).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      const queued = await findJobs(user.id)
      jobs.push(...queued.map(({ id }) => id))
      expect(queued).toHaveLength(1)
      const job = queued[0]!
      expect(job.input).toEqual({ userId: user.id })

      await fx.payload.jobs.runByID({ id: job.id })
      const [retry] = await findJobs(user.id)
      expect(retry).toMatchObject({ totalTried: 1 })
      expect(retry?.hasError).not.toBe(true)
      expect(Date.parse(retry?.waitUntil ?? '')).toBeGreaterThan(Date.now())
      expect((await readUser(user.id))._verified).toBe(false)

      await fx.payload.jobs.runByID({ id: job.id })
      expect(send).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          to: stored.email,
          html: expect.stringContaining(`/verify-email?token=${stored._verificationToken}`),
        }),
      )
      expect(await findJobs(user.id)).toEqual([])
      expect((await readUser(user.id))._verified).toBe(false)
      await fx.payload.verifyEmail({ collection: 'users', token: stored._verificationToken! })
      expect((await readUser(user.id))._verified).toBe(true)
    } finally {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: before.features },
      })
    }
  })

  it('approves exactly the listed ids and clears their confirmation tokens', async () => {
    const waiting = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const user = await createUserVerified(fx.payload, { ...userData(), _verified: false })
        created.push(user.id)
        return user.id
      }),
    )
    // Older accounts can have no stored confirmation value. They still belong in the queue.
    await drizzleOf(fx.payload).execute(
      sql`UPDATE users SET _verified = NULL WHERE id = ${waiting[2]}`,
    )
    const req = await createLocalReq({ user: fx.users.siteAdmin }, fx.payload)
    expect((await listAwaitingApproval(req)).map(({ id }) => id)).toEqual(
      expect.arrayContaining(waiting),
    )
    Object.assign(req, jsonBody({ ids: waiting.slice(0, 2) }))
    expect((await approveAccountsEndpoint.handler(req)).status).toBe(200)
    for (const id of waiting.slice(0, 2)) {
      const user = await readUser(id)
      expect(user._verified).toBe(true)
      expect(user._verificationToken).toBeFalsy()
    }
    const other = await readUser(waiting[2]!)
    expect(other._verified).toBeFalsy()
    expect(other._verificationToken).toBeTruthy()
  })
})
