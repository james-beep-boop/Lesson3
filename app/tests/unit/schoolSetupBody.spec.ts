/** The setup form's first question, Offline or Online school (issue 897), is required. */
import { describe, expect, it } from 'vitest'

import { parseSetupBody } from '../../src/endpoints/schoolSetup'

const details = {
  schoolName: 'Kisumu School',
  aresSchoolCode: 'ares-s0035',
  name: 'Technician',
  email: 'tech@example.test',
  password: 'School setup password!',
  passwordAgain: 'School setup password!',
}

describe('parseSetupBody: Offline or Online school', () => {
  it.each([true, false])('keeps the choice onlineSchool = %s', (onlineSchool) => {
    expect(parseSetupBody({ ...details, onlineSchool }).onlineSchool).toBe(onlineSchool)
  })

  it.each([undefined, null, 'true', 'online', 1, 0, {}])(
    'refuses a missing or invalid choice (%j) with 400',
    (onlineSchool) => {
      expect(() => parseSetupBody({ ...details, onlineSchool })).toThrow(
        expect.objectContaining({
          status: 400,
          message: 'Choose Offline school setup or Online school setup.',
        }),
      )
    },
  )
})
