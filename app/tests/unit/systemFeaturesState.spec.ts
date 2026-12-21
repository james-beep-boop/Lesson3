import { describe, expect, it } from 'vitest'
import { featuresReducer, pendingChanges } from '../../src/components/Manage/systemFeaturesState'

describe('pending System settings', () => {
  const initial = {
    saved: {
      forumEnabled: true,
      advancedTools: false,
      emailConfirmation: false,
      onlineSchool: true,
      classroomManager: true,
    },
    pending: {
      forumEnabled: true,
      advancedTools: false,
      emailConfirmation: false,
      onlineSchool: true,
      classroomManager: true,
    },
    savedName: 'Kisumu',
    pendingName: 'Kisumu',
    savedAddress: '',
    pendingAddress: '',
    savedCode: 'ARES-S0035',
    pendingCode: 'ARES-S0035',
    updatedAt: 'before-save',
  }

  it('a toggle changes only that pending value, preserving the Save freshness token', () => {
    const state = featuresReducer(initial, { type: 'toggle', flag: 'forumEnabled', enabled: false })
    expect(state.saved).toEqual(initial.saved)
    expect(state.updatedAt).toBe('before-save')
    expect(pendingChanges(state)).toEqual({ forumEnabled: false })
    expect(
      pendingChanges(
        featuresReducer(state, { type: 'toggle', flag: 'forumEnabled', enabled: true }),
      ),
    ).toBeNull()
  })

  it('switching Advanced tools leaves Discussions untouched', () => {
    const state = featuresReducer(initial, { type: 'toggle', flag: 'advancedTools', enabled: true })
    expect(state.pending.forumEnabled).toBe(true)
    expect(pendingChanges(state)).toEqual({ advancedTools: true })
  })

  it('only a confirmed Save adopts the persisted values and new freshness token', () => {
    const state = featuresReducer(initial, {
      type: 'saved',
      features: {
        forumEnabled: false,
        advancedTools: true,
        emailConfirmation: false,
        onlineSchool: true,
        classroomManager: true,
      },
      schoolName: 'Kisumu Boys',
      schoolAddress: 'http://ares.local:3001',
      aresSchoolCode: 'ARES-S0036',
      updatedAt: 'after-save',
    })
    expect(state).toEqual({
      saved: {
        forumEnabled: false,
        advancedTools: true,
        emailConfirmation: false,
        onlineSchool: true,
        classroomManager: true,
      },
      pending: {
        forumEnabled: false,
        advancedTools: true,
        emailConfirmation: false,
        onlineSchool: true,
        classroomManager: true,
      },
      savedName: 'Kisumu Boys',
      pendingName: 'Kisumu Boys',
      savedAddress: 'http://ares.local:3001',
      pendingAddress: 'http://ares.local:3001',
      savedCode: 'ARES-S0036',
      pendingCode: 'ARES-S0036',
      updatedAt: 'after-save',
    })
    expect(pendingChanges(state)).toBeNull()
    expect(
      pendingChanges(
        featuresReducer(state, { type: 'toggle', flag: 'forumEnabled', enabled: true }),
      ),
    ).toEqual({ forumEnabled: true })
  })

  it('the school name is a change only when its trimmed text differs, and an empty one clears it', () => {
    const rename = (schoolName: string) =>
      pendingChanges(featuresReducer(initial, { type: 'rename', schoolName }))
    expect(rename('  Kisumu ')).toBeNull()
    expect(rename(' Kisumu Boys ')).toEqual({ schoolName: 'Kisumu Boys' })
    expect(rename('   ')).toEqual({ schoolName: '' })
  })

  it('sends the school address normalised, an empty one to clear it, and nothing when unchanged', () => {
    const edit = (schoolAddress: string) =>
      pendingChanges(featuresReducer(initial, { type: 'editAddress', schoolAddress }))
    expect(edit('  ')).toBeNull()
    expect(edit(' HTTP://ARES.local:3001/ ')).toEqual({ schoolAddress: 'http://ares.local:3001' })
    // Not an address: sent as typed, so the panel can refuse it (and the server would).
    expect(edit('ares.local')).toEqual({ schoolAddress: 'ares.local' })
    const saved = { ...initial, savedAddress: 'http://ares.local:3001' }
    expect(
      pendingChanges(featuresReducer(saved, { type: 'editAddress', schoolAddress: '' })),
    ).toEqual({ schoolAddress: '' })
  })

  it('only sends a code change when the normalized value differs', () => {
    const edit = (aresSchoolCode: string) =>
      pendingChanges(featuresReducer(initial, { type: 'editCode', aresSchoolCode }))
    expect(edit('  ares-s0035 ')).toBeNull()
    expect(edit('  ares-s0036 ')).toEqual({ aresSchoolCode: 'ARES-S0036' })
  })
})
