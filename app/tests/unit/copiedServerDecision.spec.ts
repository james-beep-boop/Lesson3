import { expect, it } from 'vitest'

import { readCopiedSchool } from '../../src/lib/copiedServer'

it('binds the copied-school decision to both the stored code and the server secret', async () => {
  const row = {
    id: 1,
    school_name: 'Kisumu School',
    ares_school_code: 'ARES-S80437',
    installation_id: 'test-installation',
    hardware_id: 'old-hardware',
    copied_hardware_id: 'new-hardware',
  }
  const db = { execute: async () => ({ rows: [row] }) }
  const decision = (await readCopiedSchool(db, 'test-secret'))!.decision
  expect((await readCopiedSchool(db, 'test-secret'))?.decision).toBe(decision)
  expect((await readCopiedSchool(db, 'another-test-secret'))?.decision).not.toBe(decision)

  row.ares_school_code = 'ARES-S100000'
  expect((await readCopiedSchool(db, 'test-secret'))?.decision).not.toBe(decision)
})
