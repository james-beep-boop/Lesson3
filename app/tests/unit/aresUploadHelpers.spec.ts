import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import {
  checkedToken,
  matchesToken,
  signJob,
  signSetup,
  signUpload,
} from '../../src/ingest/aresUpload/tokens'
import { mayUploadTo, siteUpload } from '../../src/ingest/aresUpload/types'

describe('ARES upload permissions', () => {
  const subjectGrade = 10

  it.each([
    {
      name: 'Site administrator',
      roles: ['siteAdmin'],
      assignments: [],
      site: true,
      matching: true,
      other: true,
    },
    {
      name: 'Subject administrator for this grade',
      assignments: [{ subjectGrade, role: 'subjectAdmin' }],
      site: false,
      matching: true,
      other: false,
    },
    {
      name: 'Subject administrator for another grade',
      assignments: [{ subjectGrade: 20, role: 'subjectAdmin' }],
      site: false,
      matching: false,
      other: true,
    },
    {
      name: 'Teacher with editing access',
      assignments: [{ subjectGrade, role: 'editor' }],
      site: false,
      matching: false,
      other: false,
    },
  ])('checks the destination for a $name', ({ roles, assignments, site, matching, other }) => {
    const user = { collection: 'users', roles, assignments } as PayloadRequest['user']
    const ctx = { req: { user } }
    const folder = { ...ctx, folder: true as const }
    expect(siteUpload(ctx)).toBe(site)
    expect(mayUploadTo(ctx, subjectGrade)).toBe(matching)
    expect(mayUploadTo(ctx, 20)).toBe(other)
    expect(mayUploadTo(ctx, null)).toBe(site)
    expect(mayUploadTo(folder, subjectGrade, { allowFolder: false })).toBe(matching)
    // The same roles on a login that is not staff count for nothing (`staffUser`). Payload names the
    // collection on every login, so one without it is not a real one.
    for (const other of [{ collection: 'classroom-keys' }, {}]) {
      const notStaff = { req: { user: { ...other, roles, assignments } as PayloadRequest['user'] } }
      expect(siteUpload(notStaff)).toBe(false)
      expect(mayUploadTo(notStaff, subjectGrade)).toBe(false)
    }
  })

  it('trusts a server folder import while keeping the plan picker tied to the caller', () => {
    const ctx = { folder: true as const, req: { user: null } }
    expect(siteUpload(ctx)).toBe(true)
    expect(mayUploadTo(ctx, subjectGrade)).toBe(true)
    expect(mayUploadTo(ctx, subjectGrade, { allowFolder: false })).toBe(false)
  })
})

describe('ARES upload signatures', () => {
  const payload = { secret: 'upload-fixture-secret' } as PayloadRequest['payload']
  const req = { payload, user: { id: 42 } } as PayloadRequest

  it('preserves the check and confirmation signatures', () => {
    expect(checkedToken(req, 'upload-id', 'digest')).toBe(
      'digest.9eafc0afff0e98e93c17072de91ed680bc7bb426e083dcfeb8b14efafcbd1285',
    )
    expect(signUpload(req, 'confirm', 'checked-token', { replaceAll: false, replace: ['1'] })).toBe(
      '32e9c1ab6df03d57670dcf1121cb7875f9808838abab72e5f96cfb5ca123abeb',
    )
  })

  it('preserves the upload job and school setup signatures', () => {
    expect(signJob(payload, 'upload-id')).toBe(
      '4d1f0caaee1a4da3a0a8d765b60d52eaa954c3362e0f721f57f3f1f7e8bb71d5',
    )
    expect(
      signSetup(payload, {
        ticket: 'ticket-id',
        sources: ['archive'],
        selected: ['2', '1'],
        review: 'review-digest',
        owner: 42,
      }),
    ).toBe('eeb1ad4035821ab1a92393e262352d4643aff4bf0c29ca39de5865ceb6fe1559')
  })

  it('rejects tokens of the wrong type or length', () => {
    const expected = signJob(payload, 'upload-id')
    expect(matchesToken(expected, expected)).toBe(true)
    for (const given of [
      null,
      expected.slice(1),
      expected + '0',
      `é${expected.slice(1)}`,
      '0'.repeat(expected.length),
    ]) {
      expect(matchesToken(expected, given)).toBe(false)
    }
  })
})
