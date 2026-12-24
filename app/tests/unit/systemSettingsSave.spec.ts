/**
 * The System Save endpoint's body contract (`src/endpoints/systemSettingsSave.ts`) — an explicit
 * allowlist, never a passthrough (`docs/archive/DESIGN-system-panel-2026-08-21.md`, "THE SAVE ENDPOINT MUST BE
 * THE SOLE WRITER").
 *
 * ⚑ THE LOAD-BEARING CASE is `publicLibraryLive` being REFUSED. It is a real stored flag, so a parser
 * that checked "is this one of `SYSTEM_FLAGS`" instead of `SAVEABLE_FLAGS` would accept it — and make a
 * switch writable that nothing enforces.
 *
 * DB-free and Payload-boot-free → runs in `test:unit`. The wire behaviour (401/403/409/lockout, the lock
 * wait) is `tests/http/systemSettings.http.spec.ts`.
 */
import { describe, expect, it } from 'vitest'

import { parseSaveBody } from '../../src/endpoints/systemSettingsSave.js'

const TOKEN = '2026-10-09T08:00:00.000Z'
const valid = { changes: { forumEnabled: false }, password: 'pw', expectedUpdatedAt: TOKEN }

/** The 400 message, or null when the body parsed. */
const refusal = (body: unknown): string | null => {
  try {
    parseSaveBody(body)
    return null
  } catch (e) {
    expect((e as { status?: number }).status).toBe(400)
    return (e as Error).message
  }
}

describe('parseSaveBody', () => {
  it('accepts exactly the allowed shape', () => {
    expect(parseSaveBody(valid)).toEqual(valid)
    expect(parseSaveBody({ ...valid, changes: { forumEnabled: true } }).changes).toEqual({
      forumEnabled: true,
    })
  })

  it('refuses a stored-but-unsaveable flag (publicLibraryLive)', () => {
    expect(refusal({ ...valid, changes: { publicLibraryLive: true } })).toMatch(/publicLibraryLive/)
    expect(refusal({ ...valid, changes: { forumEnabled: true, publicLibraryLive: true } })).toMatch(
      /publicLibraryLive/,
    )
  })

  it('refuses unknown flags and non-boolean values', () => {
    expect(refusal({ ...valid, changes: { flagChanges: [] } })).toMatch(/flagChanges/)
    for (const value of ['false', 0, 1, null, undefined, {}]) {
      expect(refusal({ ...valid, changes: { forumEnabled: value } }), String(value)).toMatch(
        /true or false/,
      )
    }
  })

  it('normalises the school address, accepts an empty one and refuses anything else (issue 979)', () => {
    const address = (schoolAddress: unknown) =>
      parseSaveBody({ ...valid, changes: { schoolAddress } }).changes.schoolAddress
    expect(address('HTTP://ARES.local:3001/')).toBe('http://ares.local:3001')
    expect(address('  ')).toBe('')
    for (const value of [
      'ares.local',
      'ftp://x',
      'http://x/path',
      'http://x?a=1',
      'javascript:alert(1)',
      7,
    ]) {
      expect(refusal({ ...valid, changes: { schoolAddress: value } }), String(value)).toBe(
        'Enter the address teachers type to open Content Manager, for example http://ares.local:3001',
      )
    }
  })

  it('refuses an empty or missing change set', () => {
    expect(refusal({ ...valid, changes: {} })).toBe('Nothing to save.')
    expect(refusal({ ...valid, changes: undefined })).not.toBeNull()
    expect(refusal({ ...valid, changes: [] })).not.toBeNull()
  })

  it('requires a password and a freshness token', () => {
    expect(refusal({ ...valid, password: '' })).toMatch(/password/)
    expect(refusal({ ...valid, password: undefined })).toMatch(/password/)
    expect(refusal({ ...valid, password: 'x'.repeat(1025) })).toMatch(/password/)
    expect(refusal({ ...valid, expectedUpdatedAt: undefined })).toMatch(/expectedUpdatedAt/)
    expect(refusal({ ...valid, expectedUpdatedAt: 'yesterday' })).toMatch(/expectedUpdatedAt/)
  })

  it('accepts term-date corrections, checked before the password is tried', () => {
    const term3 = { year: 2027, term: 3, start: '2027-08-30', end: '2027-10-29' }
    // Ministry dates drop out: that is how a correction is removed.
    const ministry = { year: 2027, term: 2, start: '2027-05-03', end: '2027-07-30' }
    expect(
      parseSaveBody({ ...valid, changes: { termCorrections: [ministry, term3] } }).changes,
    ).toEqual({ termCorrections: [term3] })
    expect(parseSaveBody({ ...valid, changes: { termCorrections: [] } }).changes).toEqual({
      termCorrections: [],
    })
    expect(refusal({ ...valid, changes: { termCorrections: 'Term 3' } })).toMatch(/list/)
    expect(
      refusal({ ...valid, changes: { termCorrections: [{ ...term3, end: '2027-13-01' }] } }),
    ).toMatch(/first and last day/)
    expect(refusal({ ...valid, changes: { termCorrections: [{ ...term3, year: 2031 }] } })).toMatch(
      /Only the terms listed/,
    )
  })

  it('refuses anything that is not a JSON object', () => {
    for (const body of [null, undefined, 'x', 3, [valid]]) {
      expect(refusal(body), JSON.stringify(body)).not.toBeNull()
    }
  })
})
