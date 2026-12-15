import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { schoolSetupEndpoint } from '../../src/endpoints/schoolSetup'
import config from '../../src/payload.config'
import { clearLoginTargetBudget } from '../helpers/db'
import { deleteUserFixture } from '../helpers/fixtures'

const marker = `school-setup-int-${Date.now()}`
const candidates = ['first', 'second'].map((name, index) => ({
  name,
  email: `${marker}-${name}@example.test`,
  password: 'School setup password!',
  passwordAgain: 'School setup password!',
  schoolName: `Kisumu School ${index + 1}`,
  aresSchoolCode: `ares-s003${index + 5}`,
  onlineSchool: index === 0,
}))

let payload: Payload
const settings = () => payload.findGlobal({ slug: 'system-settings', depth: 0 })
const submit = async (body: (typeof candidates)[number]) =>
  schoolSetupEndpoint.handler(
    await createLocalReq(
      {
        urlSuffix: '/api/users/first-register',
        req: {
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => body,
        },
      },
      payload,
    ),
  )

describe('the school setup transaction', () => {
  beforeAll(async () => {
    payload = await getPayload({ config })
    expect(await payload.count({ collection: 'users' })).toMatchObject({ totalDocs: 0 })
  }, 60_000)

  afterEach(async () => {
    const { docs } = await payload.find({
      collection: 'users',
      where: { email: { in: candidates.map(({ email }) => email) } },
    })
    for (const { id } of docs) await deleteUserFixture(payload, id)
    for (const { email } of candidates) await clearLoginTargetBudget(payload, email)
  })

  it('rolls back the administrator and school details after a failure following the settings write', async () => {
    const before = await settings()
    expect(before.schoolName).toBeFalsy()
    expect(before.aresSchoolCode).toBeFalsy()
    const updateGlobal = payload.updateGlobal.bind(payload)
    const failure = new Error('Forced failure after the settings write')
    const write = vi.spyOn(payload, 'updateGlobal').mockImplementationOnce(async (args) => {
      await updateGlobal(args)
      throw failure
    })
    try {
      await expect(submit(candidates[0]!)).rejects.toBe(failure)
    } finally {
      write.mockRestore()
    }
    await expect(payload.count({ collection: 'users' })).resolves.toMatchObject({ totalDocs: 0 })
    await expect(settings()).resolves.toEqual(before)
  })

  it('commits only the winning account and its school details when two requests race', async () => {
    const before = await settings()
    try {
      const results = await Promise.allSettled(candidates.map(submit))
      const winnerIndex = results.findIndex((result) => result.status === 'fulfilled')
      expect(winnerIndex).toBeGreaterThanOrEqual(0)
      const winner = results[winnerIndex]!
      const loser = results[1 - winnerIndex]!
      expect(loser).toMatchObject({ status: 'rejected', reason: { status: 403 } })
      if (winner.status !== 'fulfilled') throw new Error('School setup did not complete')
      expect(winner.value.status).toBe(200)
      expect(winner.value.headers.get('set-cookie')).toBeTruthy()

      const { docs, totalDocs } = await payload.find({
        collection: 'users',
        showHiddenFields: true,
      })
      expect(totalDocs).toBe(1)
      const account = docs[0]!
      const candidate = candidates[winnerIndex]!
      expect(account).toMatchObject({
        email: candidate.email,
        roles: ['siteAdmin'],
        _verified: true,
      })
      const saved = await settings()
      expect(saved).toMatchObject({
        schoolName: candidate.schoolName,
        aresSchoolCode: candidate.aresSchoolCode.toUpperCase(),
        setupBy: account.id,
        installationId: before.installationId,
        features: { onlineSchool: candidate.onlineSchool },
      })
      expect(Date.parse(saved.setupAt ?? '')).toBeGreaterThan(0)
    } finally {
      const { schoolName, aresSchoolCode, setupBy, setupAt, features } = before
      await payload.updateGlobal({
        slug: 'system-settings',
        data: {
          features,
          schoolName: schoolName ?? null,
          aresSchoolCode: aresSchoolCode ?? null,
          setupBy: setupBy ?? null,
          setupAt: setupAt ?? null,
        },
      })
    }
  })
})
