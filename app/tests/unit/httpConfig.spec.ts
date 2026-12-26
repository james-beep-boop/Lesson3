import { describe, expect, it } from 'vitest'
import { agentdHttpSetup } from '../helpers/e2eConfig'

const DATABASE = 'postgres://coder@/lesson3?host=/run/agentd/pg'

describe('agentdHttpSetup', () => {
  it('starts the app on loopback and supplies its database settings for agentd', () => {
    expect(
      agentdHttpSetup({
        AGENTD_DATABASE_URL: DATABASE,
        AGENTD_GOTENBERG_URL: 'http://127.0.0.1:23000',
      }),
    ).toEqual({
      baseUrl: 'http://127.0.0.1:3000',
      appEnv: {
        DATABASE_URI: DATABASE,
        PAYLOAD_SECRET: 'agentd-e2e-test-secret-not-for-production',
        GOTENBERG_URL: 'http://127.0.0.1:23000',
      },
    })
  })

  it('does not start an app when agentd has no database', () => {
    expect(agentdHttpSetup({})).toBeNull()
  })

  it('leaves a configured CI app alone when E2E_BASE_URL is set', () => {
    expect(
      agentdHttpSetup({ AGENTD_DATABASE_URL: DATABASE, E2E_BASE_URL: 'http://app:3000' }),
    ).toBe(null)
  })
})
