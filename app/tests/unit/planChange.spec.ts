/**
 * Which parts of a lesson plan a saved version changed (issue 1296), the parts that need no database:
 * comparing two versions, naming what differs, and the backfill of older versions. Saving, the
 * backfill's rows and the counts: `tests/int/mostEditedPlans.int.spec.ts`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { lessonContentFields } from '../../src/fields/lessonContent'
import { changedPlanParts, LESSON_PARTS, planChange, planPartName } from '../../src/lib/planChange'
import { carriedLessonKeys } from '../../src/lib/derivedLessonEffects'
import {
  backfillPlanChanges,
  PLAN_FIELDS,
} from '../../src/migrations/20261226_213021_plan_saved_changes'
import snapshot from '../../src/migrations/20261226_213021_plan_saved_changes.json'

const row = (phase: string, teacherMoves = 'Ask.') => ({ phase, teacherMoves })
const lesson = (name: string, more: object = {}) => ({
  lessonId: `bio-10-1-${name}`,
  title: `Lesson ${name}`,
  slo: { knowledge: 'Name the parts.' },
  framework: [row('Predict Phase'), row('Explain Phase'), row('Explain Phase', 'Listen.')],
  ...more,
})
const plan = {
  unit: { strand: 'Cells' },
  lessons: [lesson('a'), lesson('b'), lesson('c')],
  finalExplanation: { instructions: 'Write.', sections: [{ title: 'One', prompt: 'Why?' }] },
  summaryTable: { lessons: [{ number: 1, observed: 'A cell.' }] },
}
type Plan = Parameters<typeof changedPlanParts>[1]

/** What saving `after` from {@link plan} changes, as "lesson key, number, part". */
const changed = (after: object, before: object = plan) => {
  const saved = { ...before, ...after } as Plan
  const lessonKeys = carriedLessonKeys(before as Plan, saved)
  return changedPlanParts(before as Plan, { ...saved, lessonKeys }).map(
    ({ lessonKey, lessonNumber, part }) => [lessonKey, lessonNumber, part],
  )
}
const withLesson = (index: number, more: object) => ({
  lessons: plan.lessons.map((at, i) => (i === index ? { ...at, ...more } : at)),
})

describe('the changed parts of a lesson plan', () => {
  it('names the phase whose rows changed, once for all its rows', () => {
    const framework = [row('Predict Phase'), row('Explain Phase', 'x'), row('Explain Phase', 'y')]
    expect(changed(withLesson(1, { framework }))).toEqual([['ares:bio-10-1-b', 2, 'Explain Phase']])
  })

  it('names both phases when a row moves from one to the other', () => {
    const framework = [row('Predict Phase'), row('Explain Phase'), row('Observe Phase', 'Listen.')]
    expect(changed(withLesson(0, { framework })).map(([, , part]) => part)).toEqual([
      'Explain Phase',
      'Observe Phase',
    ])
  })

  it('names another field of a lesson', () => {
    expect(changed(withLesson(2, { slo: { knowledge: 'Draw the parts.' } }))).toEqual([
      ['ares:bio-10-1-c', 3, 'slo'],
    ])
    expect(planPartName('slo')).toBe('Specific learning outcomes')
  })

  it('finds a lesson by its key after a renumber, and does not count the move', () => {
    const [a, b, c] = plan.lessons
    expect(changed({ lessons: [c, a, b] })).toEqual([])
    expect(changed({ lessons: [c, { ...a, title: 'New name' }, b] })).toEqual([
      ['ares:bio-10-1-a', 2, 'title'],
    ])
  })

  it('finds a lesson without an ARES ID by the key it was saved with', () => {
    const old = {
      ...plan,
      lessons: plan.lessons.map((at, i) => ({ ...at, lessonId: null, id: `row-${i}` })),
      lessonKeys: ['local:a', 'local:b', 'local:c'],
    }
    const [a, b, c] = old.lessons
    expect(changed({ lessons: [b, { ...a, title: 'New name' }, c] }, old)).toEqual([
      ['local:a', 2, 'title'],
    ])
  })

  it('names an added and a removed lesson as whole lessons, not by their phases', () => {
    const [a, , c] = plan.lessons
    const added = { ...lesson('d'), lessonId: undefined, title: 'Extra practice' }
    expect(changed({ lessons: [a, c, added] })).toEqual([
      [expect.stringContaining('Extra practice'), 3, 'lesson'],
      ['ares:bio-10-1-b', 2, 'lesson'],
    ])
  })

  it.each([
    ['unit', { unit: { strand: 'Living things' } }, 'Unit'],
    [
      'finalExplanation',
      {
        finalExplanation: {
          ...plan.finalExplanation,
          sections: [{ title: 'One', prompt: 'How?' }],
        },
      },
      'Final explanation',
    ],
    [
      'summaryTable',
      { summaryTable: { lessons: [{ number: 1, observed: 'Two cells.' }] } },
      'Summary table',
    ],
  ])('names the plan’s own part: %s', (part, after, name) => {
    expect(changed(after)).toEqual([[null, null, part]])
    expect(planPartName(part)).toBe(name)
  })

  it('names nothing when nothing differs, whatever the row ids, numbers and empty fields', () => {
    const stored = {
      unit: { ...plan.unit, subject: null },
      lessons: plan.lessons.map((at, i) => ({
        ...at,
        id: `row-${i}`,
        number: i + 1,
        overview: '',
        // Not edited by anyone, so never named.
        resourceLinks: [{ phase: 'predict' }],
        framework: at.framework.map((phase, j) => ({
          ...phase,
          id: `${i}-${j}`,
          learnerExperience: null,
        })),
      })),
      finalExplanation: { ...plan.finalExplanation, rubric: 0 },
      summaryTable: { lessons: [{ observed: 'A cell.' }] },
    }
    expect(changed(stored)).toEqual([])
  })
})

it('names every field of a lesson that a person can edit, with the editor’s label', () => {
  type Shown = { name: string; label?: string; hidden?: boolean; admin?: { hidden?: boolean } }
  const lessons = lessonContentFields.find((field) => 'name' in field && field.name === 'lessons')
  const editable = (lessons as unknown as { fields: Shown[] }).fields.filter(
    ({ name, hidden, admin }) => name !== 'framework' && !hidden && !admin?.hidden,
  )
  expect(Object.fromEntries(editable.map(({ name, label }) => [name, label]))).toEqual(LESSON_PARTS)
})

it('gives a save its changed parts and the ARES release the plan is based on', async () => {
  const source = { ...plan, id: 3, sourceVersion: 2 }
  const saved = {
    ...plan,
    unit: { strand: 'Life' },
    lessonKeys: carriedLessonKeys(plan as Plan, plan as Plan),
  }
  const versions = [
    // Only a fingerprint makes a plan version an import: this first one was not uploaded by ARES.
    { id: 1, releaseFingerprint: null },
    { id: 2, sourceVersion: 1, releaseFingerprint: 'ares-content-v1:sha256:1' },
  ]
  expect(
    await planChange(
      source as Parameters<typeof planChange>[0],
      saved as Plan,
      async (id) => versions.find((version) => version.id === id) ?? null,
      async () => versions,
    ),
  ).toEqual({
    changedParts: [{ lessonKey: null, lessonNumber: null, part: 'unit' }],
    releaseBase: 2,
  })
})

describe('the backfill', () => {
  it('fills versions a person saved, a combination once, and nothing on an import', async () => {
    const dialect = new PgDialect()
    const writes: { sql: string; params: unknown[] }[] = []
    const fingerprint = 'ares-content-v1:sha256:1'
    const none = { release_fingerprint: null, lineage_keys: [], lesson_keys: [], lesson_plan_id: 1 }
    const rows = [
      { ...none, id: 1, uid: 'uid-1', source_version_id: null, release_fingerprint: fingerprint },
      { ...none, id: 2, uid: 'uid-2', source_version_id: 1 },
      // Its lesson has a new title, and no key was kept in those days.
      { ...none, id: 3, uid: 'uid-3', source_version_id: 2 },
      // A new ARES release added over the Official: it has a source, and is still not an edit.
      {
        ...none,
        id: 4,
        uid: 'uid-4',
        source_version_id: 1,
        release_fingerprint: `${fingerprint}2`,
      },
      // Versions 2 and 3 combined, starting from 2.
      { ...none, id: 5, uid: 'uid-5', source_version_id: 2, merged_from_id: 3 },
    ]
    const old = (more: object[] = [{}, {}, {}], rest: object = {}) => ({
      ...plan,
      lessons: plan.lessons.map((at, i) => ({
        ...at,
        lessonId: null,
        id: `${Math.random()}`,
        ...more[i],
      })),
      ...rest,
    })
    const plans: Record<number, object> = {
      1: old(),
      2: old([{ overview: 'New' }, {}, {}]),
      3: old([{ overview: 'New', title: 'Renamed' }, {}, {}]),
      4: old([{ overview: 'ARES' }, {}, {}]),
      5: old([{ overview: 'New', title: 'Renamed' }, {}, {}], { unit: { strand: 'Life' } }),
    }
    const info = vi.fn()
    await backfillPlanChanges({
      db: {
        execute: async (query: unknown) => {
          const { sql, params } = dialect.sqlToQuery(query as never)
          if (sql.includes('SELECT')) return { rows }
          writes.push({ sql, params })
          return { rows: [] }
        },
      },
      payload: {
        logger: { info },
        find: async ({ where }: { where: { id: { in: number[] } } }) => ({
          docs: [...new Set(where.id.in)].map((id) => ({ id, ...plans[id] })),
        }),
      },
    } as never)

    const params = (kind: string) =>
      writes.filter(({ sql }) => sql.includes(kind)).map((write) => write.params)
    // The release, and the version.
    expect(params('UPDATE')).toEqual([
      [1, 2],
      [1, 3],
      [1, 5],
    ])
    // The place in the list, the version, the lesson's key and number, and the part.
    const first = 'legacy:[1,"Lesson a"]'
    expect(params('INSERT')).toEqual([
      [1, 2, first, 1, 'overview'],
      [1, 3, first, 1, 'title'],
      [1, 5, first, 1, 'title'],
      [2, 5, null, null, 'unit'],
    ])
    expect(info).toHaveBeenCalledWith({ versions: 3 }, expect.any(String))
  })

  it('reads every field the database had at this migration, except those no one edits', () => {
    const named = (select: object, path = ''): string[] =>
      Object.entries(select).flatMap(([name, value]) => {
        const column = `${path}${name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}`
        return value === true ? [column] : named(value as object, `${column}_`)
      })
    const prefix = 'public.lesson_bundle_versions'
    const stored = Object.entries(snapshot.tables)
      .filter(([table]) => table.startsWith(prefix))
      .flatMap(([table, { columns }]) =>
        Object.keys(columns)
          .filter((column) => !['_order', '_parent_id', 'id'].includes(column))
          .map((column) => `${table.slice(prefix.length)}_${column}`.slice(1)),
      )
      .filter((column) => /^(unit|lessons|final_explanation|summary_table)_/.test(column))
      .filter(
        (column) =>
          !/^lessons_(resource_links_.*|number|substrand|ares_keywords)$/.test(column) &&
          column !== 'summary_table_lessons_number',
      )
    expect(stored.length).toBeGreaterThan(50)
    expect(named(PLAN_FIELDS).sort()).toEqual(stored.sort())
  })
})
