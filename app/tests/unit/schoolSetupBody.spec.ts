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

describe('parseSetupBody: school address for teachers (issue 979)', () => {
  const body = { ...details, onlineSchool: false }

  it.each([
    [undefined, null],
    ['', null],
    ['http://localhost:3000', null],
    ['http://127.0.0.1:3000', null],
    ['http://[::ffff:127.0.0.1]:3000', null],
    ['http://[::1]:3000', null],
    ['http://[::]:3000', null],
    ['HTTP://ARES.local:3001/', 'http://ares.local:3001'],
    ['http://10.42.0.1:3001', 'http://10.42.0.1:3001'],
  ])('stores %j as %j', (schoolAddress, stored) => {
    expect(parseSetupBody({ ...body, schoolAddress }).schoolAddress).toBe(stored)
  })

  it.each(['ares.local', 'http://x/path', 'javascript:alert(1)', 7])(
    'refuses %j with 400',
    (schoolAddress) => {
      expect(() => parseSetupBody({ ...body, schoolAddress })).toThrow(
        expect.objectContaining({
          status: 400,
          message: expect.stringContaining('ares.local:3001'),
        }),
      )
    },
  )
})

describe('parseSetupBody: email address (Mark, v1.26)', () => {
  const body = { ...details, onlineSchool: false }

  // The browser accepts these, but Payload's email check refuses them with a message the page
  // cannot show. The server answers with the same plain sentence as the page.
  it.each(['name@school', 'name@school.', 'name@@school.org', 'name school@school.org'])(
    'refuses %j with a sentence a technician can act on',
    (email) => {
      expect(() => parseSetupBody({ ...body, email })).toThrow(
        expect.objectContaining({
          status: 400,
          message: 'Write a full email address, such as name@school.org.',
        }),
      )
    },
  )

  it('keeps a full address, trimmed', () => {
    expect(parseSetupBody({ ...body, email: ' tech@school.org ' }).userData.email).toBe(
      'tech@school.org',
    )
  })
})
