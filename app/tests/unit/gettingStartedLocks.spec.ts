import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { gettingStartedEndpoint } from '../../src/endpoints/gettingStarted'
import { renderSql } from '../helpers/renderSql'

describe('administrator welcome account locks', () => {
  it.each([
    ['read-site', 'FOR NO KEY UPDATE'],
    ['remind', 'FOR NO KEY UPDATE'],
    ['read-grant', 'FOR UPDATE'],
  ])('%s uses %s before refreshing and writing the account', async (action, lockMode) => {
    const transactionID = 'welcome'
    const grant = { subjectGradeId: 23, grantedAt: '2026-12-01T12:00:00.000Z' }
    const user = {
      collection: 'users',
      id: 17,
      roles: ['siteAdmin'],
      assignments: [
        { subjectGrade: grant.subjectGradeId, role: 'subjectAdmin', grantedAt: grant.grantedAt },
      ],
      _verified: true,
    }
    const execute = vi.fn(async (statement: unknown) => {
      const { text, params } = renderSql(statement)
      expect(text).toContain('FROM "users"')
      expect(text).toMatch(new RegExp(`${lockMode}$`))
      expect(params).toEqual([user.id])
    })
    const poolExecute = vi.fn()
    const findByID = vi.fn(async () => user)
    const update = vi.fn()
    const commitTransaction = vi.fn()
    const request = new Request('http://localhost/api/getting-started/' + action, {
      method: 'POST',
      body: action === 'read-grant' ? JSON.stringify(grant) : undefined,
    })
    const req = Object.assign(request, {
      routeParams: { action },
      user: { ...user },
      payload: {
        db: {
          beginTransaction: async () => transactionID,
          sessions: { [transactionID]: { db: { execute } } },
          drizzle: { execute: poolExecute },
          commitTransaction,
        },
        findByID,
        update,
      },
    }) as unknown as PayloadRequest

    expect((await gettingStartedEndpoint.handler(req)).status).toBe(200)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledBefore(findByID)
    expect(findByID).toHaveBeenCalledBefore(update)
    expect(update).toHaveBeenCalledBefore(commitTransaction)
    expect(poolExecute).not.toHaveBeenCalled()
  })
})
