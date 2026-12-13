/**
 * Only `users` signs in (issue 834). The app treats a login from any other auth collection as signed
 * out (`access/staffUser.ts`), and much of it still reads "signed in" as "staff". So the day a second
 * auth collection (a student login) is added, this fails, and whoever adds it has to grant the new
 * collection's access on purpose rather than inherit staff access by accident.
 */
import { describe, expect, it } from 'vitest'

import { STAFF_COLLECTION } from '../../src/access/staffUser'

const builtConfig = async () => (await import('../../src/payload.config')).default

describe('auth collections in the built Payload config', () => {
  it('has exactly one, `users`, and it is the admin user', { timeout: 30_000 }, async () => {
    const config = await builtConfig()
    const authCollections = config.collections.filter((c) => Boolean(c.auth)).map((c) => c.slug)
    expect(
      authCollections,
      'A new collection has `auth` enabled. Every gate treats its logins as signed out ' +
        '(staffUser in src/access/staffUser.ts). Grant the new collection its access on purpose, ' +
        'then update this test; see SPEC §8.',
    ).toEqual([STAFF_COLLECTION])
    expect(config.admin.user).toBe(STAFF_COLLECTION)
  })
})
