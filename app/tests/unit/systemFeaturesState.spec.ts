import { describe, expect, it } from 'vitest'
import { featuresReducer, pendingChanges } from '../../src/components/Manage/systemFeaturesState'

describe('pending System settings', () => {
  const initial = {
    saved: {
      forumEnabled: true,
      advancedTools: false,
      emailConfirmation: false,
      onlineSchool: true,
    },
    pending: {
      forumEnabled: true,
      advancedTools: false,
      emailConfirmation: false,
      onlineSchool: true,
    },
    savedName: 'Kisumu',
    pendingName: 'Kisumu',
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
      },
      schoolName: 'Kisumu Boys',
      aresSchoolCode: 'ARES-S0036',
      updatedAt: 'after-save',
    })
    expect(state).toEqual({
      saved: {
        forumEnabled: false,
        advancedTools: true,
        emailConfirmation: false,
        onlineSchool: true,
      },
      pending: {
        forumEnabled: false,
        advancedTools: true,
        emailConfirmation: false,
        onlineSchool: true,
      },
      savedName: 'Kisumu Boys',
      pendingName: 'Kisumu Boys',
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

  it('only sends a code change when the normalized value differs', () => {
    const edit = (aresSchoolCode: string) =>
      pendingChanges(featuresReducer(initial, { type: 'editCode', aresSchoolCode }))
    expect(edit('  ares-s0035 ')).toBeNull()
    expect(edit('  ares-s0036 ')).toEqual({ aresSchoolCode: 'ARES-S0036' })
  })
})
