/**
 * A background import checks each unit twice: once before its locks and again under them. Only
 * what the import compares is kept from the first check, so its files can be freed (#819).
 */
import type { PayloadRequest } from 'payload'
import { expect, it } from 'vitest'

import { firstCheck } from '../../src/ingest/aresUpload/background'
import type { UploadContext, UploadInput, UploadReport } from '../../src/ingest/aresUpload/types'

function check(token: string) {
  const input = { id: '1', json: { LESSONS: new Array(1000).fill({}) } } as unknown as UploadInput
  const ctx = {
    req: {} as PayloadRequest,
    locks: { grades: [1], plans: [2], decks: [3] },
    plans: [{ id: 2 }],
    rows: new Map([['1', { id: '1' }]]),
    write: [async () => void input],
  } as unknown as UploadContext
  const report = {
    rows: [{ id: '1', file: 'plan.json', sentence: 'Lesson plan.', status: 'new' }],
    missing: [],
    plans: [{ id: 2, label: 'Biology', lessons: [] }],
    taxonomyDecided: true,
    checkToken: token,
  } as UploadReport
  return { ctx, report }
}

it('keeps only the locks, rows, missing items and token of the first check', async () => {
  const full = check('token')
  const summary = await firstCheck(async () => full, 'token')
  expect(summary).toEqual({
    ctx: { req: full.ctx.req, locks: full.ctx.locks },
    report: { rows: full.report.rows, missing: [], checkToken: 'token' },
  })
  expect(JSON.stringify(summary.report)).not.toContain('LESSONS')
  expect(Object.keys(summary.ctx)).toEqual(['req', 'locks'])
})

it('refuses a unit that no longer matches its review', async () => {
  await expect(firstCheck(async () => check('changed'), 'token')).rejects.toThrow(
    'may have changed',
  )
})
