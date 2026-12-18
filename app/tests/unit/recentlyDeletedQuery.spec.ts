import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { listDeletedItems } from '../../src/lib/deletedItems'

it('reads only list fields and applies the caller’s scopes in SQL', async () => {
  const execute = vi.fn(async (_query: SQL) => ({ rows: [] }))
  const req = {
    user: {
      collection: 'users',
      id: 7,
      assignments: [
        { subjectGrade: 11, role: 'subjectAdmin' },
        { subjectGrade: { id: 12 }, role: 'editor' },
      ],
    },
    payload: { db: { drizzle: { execute } } },
  } as unknown as PayloadRequest

  await listDeletedItems(req)

  expect(execute).toHaveBeenCalledTimes(1)
  const { sql, params } = new PgDialect().sqlToQuery(execute.mock.calls[0][0])
  expect(sql).not.toMatch(/\bsnapshot\b|SELECT\s+\*/i)
  expect(sql).toMatch(/WHERE deleted_at > \$\d+\s+AND NOT replaced/)
  expect(sql).toMatch(/subject_grade IN \(\$\d+\)/)
  expect(sql).toMatch(/author = \$\d+/)
  expect(params.slice(1)).toEqual([11, 12, 7])
})
