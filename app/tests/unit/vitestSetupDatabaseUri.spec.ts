import { readFileSync } from 'node:fs'
import { parse } from 'dotenv'
import { afterEach, describe, expect, it, vi } from 'vitest'

// vitest.setup.ts loads test.env at import time, so each case imports it again with the
// environment it needs. The setup reads 'test.env' relative to the working directory (app/).
const testEnvDatabaseUri = parse(readFileSync('test.env', 'utf8')).DATABASE_URI
const ORIGINAL_ENV = { ...process.env }

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})

async function databaseUriAfterSetup(env: { shell?: string; agentd?: string }) {
  delete process.env.DATABASE_URI
  delete process.env.AGENTD_DATABASE_URL
  if (env.shell !== undefined) process.env.DATABASE_URI = env.shell
  if (env.agentd !== undefined) process.env.AGENTD_DATABASE_URL = env.agentd
  vi.resetModules()
  await import('../../vitest.setup')
  return process.env.DATABASE_URI
}

describe('vitest.setup DATABASE_URI choice', () => {
  it('uses test.env when agentd provides no database', async () => {
    expect(await databaseUriAfterSetup({})).toBe(testEnvDatabaseUri)
  })

  it('still overrides a shell DATABASE_URI with test.env when agentd provides no database', async () => {
    expect(await databaseUriAfterSetup({ shell: 'postgres://x@postgres:5432/other' })).toBe(
      testEnvDatabaseUri,
    )
  })

  it('uses the agentd database when AGENTD_DATABASE_URL is set', async () => {
    const agentd = 'postgres://coder@/lesson3?host=/run/agentd/pg'
    expect(await databaseUriAfterSetup({ agentd })).toBe(agentd)
  })

  it('uses the agentd database over a shell DATABASE_URI', async () => {
    const agentd = 'postgres://coder@/lesson3?host=/run/agentd/pg'
    expect(await databaseUriAfterSetup({ shell: 'postgres://x@postgres:5432/other', agentd })).toBe(
      agentd,
    )
  })
})
