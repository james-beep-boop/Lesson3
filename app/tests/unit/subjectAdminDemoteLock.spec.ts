/**
 * Subject-Admin grant-lock WIRING guard (Codex 2026-07-05 #3 / Bucket A #10, Phase 5 A2).
 *
 * "≤1 Subject Admin per subject-grade" is enforced procedurally by `autoDemotePriorSubjectAdmins`,
 * which had a read-then-write race: two transactions granting DIFFERENT users the same grade each
 * scan before the other commits, neither demotes, both commit → two Subject Admins. The fix
 * serializes grants with a `SELECT … FOR UPDATE` on the granted subject_grades rows BEFORE the
 * scan (tx-bound connection, mirroring endpoints/userAssignments.ts). True concurrency can't be
 * pinned in a unit test, so this asserts the WIRING the fix depends on — lock present, on the
 * right rows, in deadlock-free order, BEFORE the scan, on the transaction's own connection — plus
 * the pagination of the demote scan (the old single find silently capped at 1000 users). If this
 * file goes red, read hooks/userRoles.ts before "fixing" it.
 */
import { describe, it, expect } from 'vitest'

import { Users } from '../../src/collections/Users'
import { autoDemotePriorSubjectAdmins } from '../../src/hooks/userRoles'
import { renderSql } from '../helpers/renderSql'

type Event =
  | { type: 'lock'; via: 'session' | 'drizzle'; text: string; params: number[] }
  | { type: 'find'; sgId: unknown; page: unknown }
  | { type: 'demote'; userId: number; assignments: unknown }

function makeHarness(opts: {
  transactionID?: string
  pagesBySg?: Record<number, { docs: unknown[]; hasNextPage: boolean }[]>
}) {
  const events: Event[] = []
  const makeExecute = (via: 'session' | 'drizzle') => (q: unknown) => {
    events.push({ type: 'lock', via, ...renderSql(q) })
    return Promise.resolve([])
  }
  const pageCursors: Record<number, number> = {}
  const req = {
    transactionID: opts.transactionID,
    payload: {
      db: {
        sessions: opts.transactionID
          ? { [opts.transactionID]: { db: { execute: makeExecute('session') } } }
          : undefined,
        drizzle: { execute: makeExecute('drizzle') },
      },
      find: (args: {
        where: { and: { 'assignments.subjectGrade'?: { equals: number } }[] }
        page?: number
      }) => {
        const sgId = args.where.and.find((c) => c['assignments.subjectGrade'])?.[
          'assignments.subjectGrade'
        ]?.equals as number
        events.push({ type: 'find', sgId, page: args.page })
        const pages = opts.pagesBySg?.[sgId] ?? [{ docs: [], hasNextPage: false }]
        const idx = pageCursors[sgId] ?? 0
        pageCursors[sgId] = idx + 1
        return Promise.resolve(pages[Math.min(idx, pages.length - 1)])
      },
      update: (args: { id: number; data: { assignments: unknown } }) => {
        events.push({ type: 'demote', userId: args.id, assignments: args.data.assignments })
        return Promise.resolve({})
      },
    },
  }
  return { events, req }
}

// No default `previousDoc`: the wiring cases below run with it absent, as a create may pass it.
const run = (args: Record<string, unknown>) =>
  (autoDemotePriorSubjectAdmins as unknown as (a: unknown) => Promise<unknown>)(args)

describe('subject-admin grant lock wiring', () => {
  it('autoDemotePriorSubjectAdmins is wired into Users afterChange', () => {
    expect(Users.hooks?.afterChange).toContain(autoDemotePriorSubjectAdmins)
  })

  it('locks every granted subject-grade FOR UPDATE, ascending, BEFORE any scan, on the tx connection', async () => {
    const { events, req } = makeHarness({ transactionID: 't1' })
    await run({
      req,
      context: {},
      doc: {
        id: 1,
        assignments: [
          { subjectGrade: 7, role: 'subjectAdmin' },
          { subjectGrade: 3, role: 'subjectAdmin' },
          { subjectGrade: 9, role: 'editor' }, // editor rows must NOT be locked
        ],
      },
    })

    const locks = events.filter((e) => e.type === 'lock')
    // ONE statement for the whole set now (`lib/txDb.ts` → `lockRows`), ascending via ORDER BY.
    expect(locks).toHaveLength(1)
    expect(locks[0].params).toEqual([3, 7]) // ascending → deadlock-free
    expect(locks[0].text).toContain('"subject_grades"')
    expect(locks[0].text).toContain('FOR UPDATE')
    expect(locks[0].text).toContain('ORDER BY id')
    expect(locks[0].via).toBe('session') // the TRANSACTION's connection, not the global pool
    const firstFind = events.findIndex((e) => e.type === 'find')
    const lastLock = events.map((e) => e.type).lastIndexOf('lock')
    expect(firstFind).toBeGreaterThan(lastLock) // every lock precedes every scan
  })

  /**
   * ⚑ THIS CASE USED TO ASSERT THE BUG — it required a fallback to the global pool when no
   * transaction existed, which produced a `FOR UPDATE` that is released the instant it returns and
   * therefore serialised nothing, silently. `lockRows` refuses instead.
   */
  it('REFUSES to lock outside a transaction rather than running on the pool', async () => {
    const { events, req } = makeHarness({})
    await expect(
      run({
        req,
        context: {},
        doc: { id: 1, assignments: [{ subjectGrade: 5, role: 'subjectAdmin' }] },
      }),
    ).rejects.toThrow(/must run inside the caller’s transaction/i)
    expect(events.filter((e) => e.type === 'lock')).toHaveLength(0)
  })

  it('paginates the demote scan and demotes subjectAdmin rows of others on every page', async () => {
    const { events, req } = makeHarness({
      transactionID: 't1',
      pagesBySg: {
        3: [
          {
            docs: [{ id: 2, assignments: [{ subjectGrade: 3, role: 'subjectAdmin' }] }],
            hasNextPage: true,
          },
          {
            docs: [
              { id: 4, assignments: [{ subjectGrade: 3, role: 'editor' }] }, // not a holder → untouched
              { id: 5, assignments: [{ subjectGrade: 3, role: 'subjectAdmin' }] },
            ],
            hasNextPage: false,
          },
        ],
      },
    })
    await run({
      req,
      context: {},
      doc: { id: 1, assignments: [{ subjectGrade: 3, role: 'subjectAdmin' }] },
    })

    expect(events.filter((e) => e.type === 'find')).toHaveLength(2) // both pages fetched
    const demotes = events.filter((e) => e.type === 'demote')
    expect(demotes.map((d) => d.userId)).toEqual([2, 5]) // page-2 holder found despite page 1
    expect(demotes[0].assignments).toEqual([{ subjectGrade: 3, role: 'editor' }])
  })

  it('does nothing (no lock, no scan) when skipping or when nothing grants subjectAdmin', async () => {
    const skip = makeHarness({ transactionID: 't1' })
    await run({
      req: skip.req,
      context: { skipAutoDemote: true },
      doc: { id: 1, assignments: [{ subjectGrade: 3, role: 'subjectAdmin' }] },
    })
    expect(skip.events).toHaveLength(0)

    const editorOnly = makeHarness({ transactionID: 't1' })
    await run({
      req: editorOnly.req,
      context: {},
      doc: { id: 1, assignments: [{ subjectGrade: 3, role: 'editor' }] },
    })
    expect(editorOnly.events).toHaveLength(0)
  })
})

/**
 * Demotion is for APPOINTMENTS only (`autoDemotePriorSubjectAdmins` compares `previousDoc`). Legacy
 * data can hold two Subject Administrators for one subject-grade; a later save of either of them
 * must not demote the other. Without the comparison, a rename of one of them demoted the other.
 */
describe('subject-admin demotion runs only for an appointment', () => {
  const admin = (subjectGrade: number) => ({ subjectGrade, role: 'subjectAdmin' })
  const editor = (subjectGrade: number) => ({ subjectGrade, role: 'editor' })

  it('a save that keeps an existing subjectAdmin row (a rename) does no lock and no scan', async () => {
    const { events, req } = makeHarness({ transactionID: 't1' })
    await run({
      req,
      context: {},
      previousDoc: { id: 1, name: 'Old', assignments: [admin(3)] },
      doc: { id: 1, name: 'New', assignments: [admin(3)] },
    })
    expect(events).toHaveLength(0)
  })

  it('a save that changes nothing about subjectAdmin rows does no lock and no scan', async () => {
    const { events, req } = makeHarness({ transactionID: 't1' })
    await run({
      req,
      context: {},
      previousDoc: { id: 1, assignments: [admin(3), editor(9)] },
      doc: { id: 1, assignments: [admin(3), editor(9), editor(4)] },
    })
    expect(events).toHaveLength(0)
  })

  it('an appointment (editor row becomes subjectAdmin) locks and demotes the other holder', async () => {
    const { events, req } = makeHarness({
      transactionID: 't1',
      pagesBySg: {
        3: [{ docs: [{ id: 2, assignments: [admin(3)] }], hasNextPage: false }],
      },
    })
    await run({
      req,
      context: {},
      previousDoc: { id: 1, assignments: [editor(3)] },
      doc: { id: 1, assignments: [admin(3)] },
    })
    expect(events.filter((e) => e.type === 'lock')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'demote').map((d) => d.userId)).toEqual([2])
  })

  it('a re-add of a subjectAdmin row the user already held before is not an appointment', async () => {
    // Same subject-grade, same role, row present before and after: nothing was added.
    const { events, req } = makeHarness({ transactionID: 't1' })
    await run({
      req,
      context: {},
      previousDoc: { id: 1, assignments: [admin(3)] },
      doc: { id: 1, assignments: [admin(3), admin(3)] },
    })
    expect(events).toHaveLength(0)
  })

  it('on create (previousDoc absent or {}) every subjectAdmin row is an appointment', async () => {
    for (const previousDoc of [undefined, {}]) {
      const { events, req } = makeHarness({
        transactionID: 't1',
        pagesBySg: {
          3: [{ docs: [{ id: 2, assignments: [admin(3)] }], hasNextPage: false }],
        },
      })
      await run({
        req,
        context: {},
        operation: 'create',
        previousDoc,
        doc: { id: 1, assignments: [admin(3)] },
      })
      expect(events.filter((e) => e.type === 'lock')).toHaveLength(1)
      expect(events.filter((e) => e.type === 'demote').map((d) => d.userId)).toEqual([2])
    }
  })

  it('an update with no previousDoc throws and touches nothing, rather than demoting', async () => {
    const { events, req } = makeHarness({ transactionID: 't1' })
    await expect(
      run({
        req,
        context: {},
        operation: 'update',
        doc: { id: 1, assignments: [admin(3)] },
      }),
    ).rejects.toThrow(/without previousDoc/)
    expect(events).toHaveLength(0)
  })

  it('a new administrator on a second subject-grade demotes only that grade’s previous holder', async () => {
    const { events, req } = makeHarness({
      transactionID: 't1',
      pagesBySg: {
        7: [{ docs: [{ id: 2, assignments: [admin(7)] }], hasNextPage: false }],
        // Grade 3 has a second, legacy holder who must NOT be touched by this save.
        3: [{ docs: [{ id: 5, assignments: [admin(3)] }], hasNextPage: false }],
      },
    })
    await run({
      req,
      context: {},
      previousDoc: { id: 1, assignments: [admin(3), editor(7)] },
      doc: { id: 1, assignments: [admin(3), admin(7)] },
    })
    expect(events.filter((e) => e.type === 'lock').map((e) => e.params)).toEqual([[7]])
    expect(events.filter((e) => e.type === 'find').map((e) => e.sgId)).toEqual([7])
    expect(events.filter((e) => e.type === 'demote').map((d) => d.userId)).toEqual([2])
  })
})
