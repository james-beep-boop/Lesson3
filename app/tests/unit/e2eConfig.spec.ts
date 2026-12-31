import { describe, expect, it } from 'vitest'

import {
  AGENTD_E2E_PAYLOAD_SECRET,
  agentdAppEnv,
  agentdE2eEnv,
  needsNodeEsmFixes,
  writesGuidePictures,
} from '../helpers/e2eConfig'

const DATABASE = 'postgres://coder@/lesson3?host=/run/agentd/pg'

describe('agentdE2eEnv (the variables agentd gives the app and the test process)', () => {
  it('gives the app its database and a test secret when agentd sets the database', () => {
    expect(agentdE2eEnv({ AGENTD_DATABASE_URL: DATABASE })).toEqual({
      DATABASE_URI: DATABASE,
      PAYLOAD_SECRET: AGENTD_E2E_PAYLOAD_SECRET,
    })
  })

  it('adds GOTENBERG_URL from AGENTD_GOTENBERG_URL when Gotenberg is on', () => {
    expect(
      agentdE2eEnv({
        AGENTD_DATABASE_URL: DATABASE,
        AGENTD_GOTENBERG_URL: 'http://127.0.0.1:23000',
      }),
    ).toEqual({
      DATABASE_URI: DATABASE,
      PAYLOAD_SECRET: AGENTD_E2E_PAYLOAD_SECRET,
      GOTENBERG_URL: 'http://127.0.0.1:23000',
    })
  })

  it('gives nothing when agentd does not set a database (a local run keeps its .env)', () => {
    expect(agentdE2eEnv({})).toBeNull()
    expect(agentdE2eEnv({ AGENTD_GOTENBERG_URL: 'http://127.0.0.1:23000' })).toBeNull()
  })

  it('gives nothing in CI, where E2E_BASE_URL points at a running stack', () => {
    expect(agentdE2eEnv({ AGENTD_DATABASE_URL: DATABASE, E2E_BASE_URL: 'http://app:3000' })).toBe(
      null,
    )
  })
})

describe('writesGuidePictures (whether the picture spec replaces the pictures in public/)', () => {
  it('writes them when agentd runs the browser check, with nothing else set', () => {
    expect(writesGuidePictures({ AGENTD_DATABASE_URL: DATABASE })).toBe(true)
  })

  it('writes them when a person asks, against any app', () => {
    expect(writesGuidePictures({ GUIDE_PICTURES_WRITE: '1' })).toBe(true)
    expect(
      writesGuidePictures({ GUIDE_PICTURES_WRITE: '1', E2E_BASE_URL: 'http://app:3000' }),
    ).toBe(true)
  })

  it('leaves them alone in CI and in a local run', () => {
    expect(writesGuidePictures({ E2E_BASE_URL: 'http://app:3000' })).toBe(false)
    expect(
      writesGuidePictures({ AGENTD_DATABASE_URL: DATABASE, E2E_BASE_URL: 'http://app:3000' }),
    ).toBe(false)
    expect(writesGuidePictures({})).toBe(false)
    expect(writesGuidePictures({ GUIDE_PICTURES_WRITE: '0' })).toBe(false)
  })
})

describe('agentdAppEnv (shared app settings for agentd test runs)', () => {
  it('uses agentd Postgres, a test secret, and optional Gotenberg', () => {
    expect(
      agentdAppEnv({
        AGENTD_DATABASE_URL: DATABASE,
        AGENTD_GOTENBERG_URL: 'http://127.0.0.1:23000',
      }),
    ).toEqual({
      DATABASE_URI: DATABASE,
      PAYLOAD_SECRET: AGENTD_E2E_PAYLOAD_SECRET,
      GOTENBERG_URL: 'http://127.0.0.1:23000',
    })
  })

  it('has no app environment without the agentd database', () => {
    expect(agentdAppEnv({})).toBeNull()
  })
})

describe('needsNodeEsmFixes (when the config adds the Node ESM fixes itself)', () => {
  it('is on for a plain playwright run, such as agentd makes', () => {
    expect(needsNodeEsmFixes({})).toBe(true)
    expect(needsNodeEsmFixes({ AGENTD_DATABASE_URL: DATABASE })).toBe(true)
    expect(needsNodeEsmFixes({ NODE_OPTIONS: '--no-deprecation' })).toBe(true)
  })

  it('is off when npm run test:e2e already loads tsx/esm', () => {
    expect(needsNodeEsmFixes({ NODE_OPTIONS: '--no-deprecation --import=tsx/esm' })).toBe(false)
  })

  it('is off in CI, where E2E_BASE_URL is set', () => {
    expect(needsNodeEsmFixes({ E2E_BASE_URL: 'http://lesson3-e2e:3000' })).toBe(false)
  })
})
