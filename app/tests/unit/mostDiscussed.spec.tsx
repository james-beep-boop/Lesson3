/**
 * Most discussed (issue 1192), the parts that need no database: its URL, its item links, the off
 * switch, the names of its rows, and the privacy line. Counting: `tests/int/mostDiscussed.int.spec.ts`.
 */
import React from 'react'
import { PgDialect } from 'drizzle-orm/pg-core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ payload: null as unknown }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }), notFound: () => {} }))
vi.mock('../../src/lib/session', () => ({
  requireUser: async () => ({ ...session, user: { id: 7, collection: 'users', roles: [] } }),
}))

import MostDiscussedPage from '../../src/app/(frontend)/discuss/most-discussed/page'
import Pager from '../../src/components/Discussions/Pager'
import ReplyComposer from '../../src/components/Discussions/ReplyComposer'
import TopicComposer from '../../src/components/Discussions/TopicComposer'
import {
  discussedHref,
  discussedView,
  itemFromParam,
  readMostDiscussed,
  topicIdsAbout,
  topicsAboutHref,
  type DiscussedItem,
} from '../../src/lib/mostDiscussed'

const teacher = { id: 7, collection: 'users', roles: [] }
const siteAdmin = { id: 1, collection: 'users', roles: ['siteAdmin'] }

function fakePayload(forumEnabled: boolean, rows: Record<string, unknown>[] = []) {
  const execute = vi.fn(async (_query: unknown) => ({ rows }))
  const payload = {
    findGlobal: async () => ({
      features: { forumEnabled },
      termCorrections: [],
    }),
    logger: { error: () => {} },
    db: { drizzle: { execute } },
  } as never
  return { payload, execute }
}

describe('the URL', () => {
  it('starts at lesson plans, different teachers and this term', () => {
    expect(discussedView({})).toEqual({
      level: 'plan',
      by: 'teachers',
      period: 'term',
      subject: null,
      grade: null,
      tag: null,
      page: 1,
    })
  })

  it('keeps every choice in its links, and drops values that are not choices', () => {
    const view = discussedView({
      level: 'slide',
      by: 'comments',
      period: 'all',
      subject: '4',
      grade: '10',
      tag: 'too-long',
      page: '2',
    })
    const params = new URL(discussedHref(view), 'http://x').searchParams
    expect(discussedView(Object.fromEntries(params))).toEqual(view)
    expect(discussedView({ level: 'x', by: 'y', period: 'z', subject: '-1', tag: 'q' })).toEqual(
      discussedView({}),
    )
  })

  it('names one item, and reads the same item back', () => {
    const items: DiscussedItem[] = [
      { level: 'plan', plan: 3 },
      { level: 'lesson', plan: 3, lessonKey: 'ares:bio-10-1-1' },
      { level: 'lesson', plan: 3, lessonKey: 'legacy:[2,"Cells & \\"tissues\\": a+b"]' },
      { level: 'presentation', deck: 4 },
      { level: 'slide', deckVersion: 40, slide: 5 },
    ]
    for (const item of items) {
      const about = new URL(topicsAboutHref(item), 'http://x').searchParams.get('about')!
      expect(itemFromParam(about)).toEqual(item)
    }
    for (const bad of [
      '',
      'plan',
      'plan:0',
      'plan:3:4',
      'lesson:3',
      'slide:40',
      'slide:40:x',
      'x:1',
    ])
      expect(itemFromParam(bad), bad).toBeNull()
  })
})

describe('the data', () => {
  it('is refused while the forum is off, for administrators too, and to anyone not staff', async () => {
    const off = fakePayload(false)
    for (const user of [teacher, siteAdmin]) {
      expect(await readMostDiscussed(off.payload, user, discussedView({}))).toBeNull()
    }
    const on = fakePayload(true)
    for (const user of [null, { id: 9, collection: 'students' }]) {
      expect(await readMostDiscussed(on.payload, user, discussedView({}))).toBeNull()
    }
    expect(off.execute).not.toHaveBeenCalled()
    expect(on.execute).not.toHaveBeenCalled()
  })

  const row = {
    plan_id: 3,
    lesson_key: 'ares:a',
    deck_id: 4,
    deck_version_id: 40,
    slide: '5',
    lesson: '3',
    teachers: '2',
    topics: '1',
    replies: '6',
    newest_ms: '1798000000000.000',
    subject: 'Biology',
    grade: '10',
    title: 'Plan',
    substrand_name: 'Cell Structure',
    total: '51',
  }
  it.each([
    ['plan', null, 'Biology 10 · Cell Structure'],
    ['lesson', null, 'Biology 10 · Cell Structure · Lesson 3'],
    ['presentation', null, 'Biology 10 · Cell Structure · Lesson 3 presentation'],
    ['slide', '1.0.2', 'Biology 10 · Cell Structure · Lesson 3 · slide 5 · v1.0.2'],
  ])('names a %s row', async (level, semver, label) => {
    const { payload, execute } = fakePayload(true, [{ ...row, semver }])
    const result = await readMostDiscussed(payload, teacher, discussedView({ level }))
    expect(result!.rows[0]).toMatchObject({
      label: level === 'plan' ? 'Biology 10 · Cell Structure' : label,
      teachers: 2,
      topics: 1,
      replies: 6,
      newestAt: 1798000000000,
    })
    expect(result!.totalPages).toBe(2)
    // At the lesson level, one more finds the lessons that have two keys.
    expect(execute).toHaveBeenCalledTimes(level === 'lesson' ? 2 : 1)
  })

  it('says which rebuild a version is from, since each starts again at v1.0.0', async () => {
    const label = async (round: string | null) => {
      const { payload } = fakePayload(true, [{ ...row, semver: '1.0.0', round }])
      return (await readMostDiscussed(payload, teacher, discussedView({ level: 'slide' })))!
        .rows[0]!.label
    }
    const labels = await Promise.all(['1', '2', '3'].map(label))
    expect(labels.map((text) => text.split(' · ').at(-1))).toEqual([
      'v1.0.0',
      'v1.0.0 (rebuild 1)',
      'v1.0.0 (rebuild 2)',
    ])
  })

  it('shows the last page for a page past the end', async () => {
    const page = async (asked: string, rows: Record<string, unknown>[]) => {
      const { payload } = fakePayload(true, rows)
      return (await readMostDiscussed(payload, teacher, discussedView({ page: asked })))!.page
    }
    expect(await page('1', [row])).toBe(1)
    expect(await page('2', [row])).toBe(2)
    expect(await page('9', [row])).toBe(2)
    expect(await page('9', [])).toBe(1)
  })

  it('a tag filter reads the tags of the post being counted, not of its topic', async () => {
    const { payload, execute } = fakePayload(true)
    await readMostDiscussed(payload, teacher, discussedView({ level: 'slide', tag: 'mistake' }))
    const { sql } = new PgDialect().sqlToQuery(execute.mock.calls[0]![0] as never)
    const tagTables = sql
      .split('"items" AS')[0]!
      .split('UNION ALL')
      .map((part) => part.match(/"discussion_\w+_tags" g\s+WHERE g."parent_id" = "\w"/g))
    expect(tagTables.map((found) => found?.map((text) => text.replace(/\s+/g, ' ')))).toEqual([
      ['"discussion_topics_tags" g WHERE g."parent_id" = "t"'],
      ['"discussion_replies_tags" g WHERE g."parent_id" = "r"'],
      ['"discussion_replies_tags" g WHERE g."parent_id" = "r"'],
    ])
  })

  it('one lesson with a local key and an ARES key is one row, and either key finds its topics', async () => {
    // Newest first, after the Official version: an older title still leads to the same lesson.
    const versions = [
      { plan: 3, lessons: [{ lessonId: 'a', title: 'New title' }, { title: 'Two' }] },
      { plan: 3, lessons: [{ lessonId: 'a', title: 'Old title' }], lessonKeys: null },
      { plan: 3, lessons: [{ lessonId: 'b', title: 'New title' }] },
      { plan: 9, lessons: [{ lessonId: 'c', title: 'Kept' }], lessonKeys: ['local:1'] },
    ]
    const run = async (read: (payload: never) => Promise<unknown>) => {
      const { payload, execute } = fakePayload(true)
      execute.mockResolvedValueOnce({ rows: versions })
      await read(payload)
      return new PgDialect().sqlToQuery(execute.mock.calls[1]![0] as never)
    }
    const names = ['legacy:[1,"New title"]', 'legacy:[1,"Old title"]']
    const ranking = await run((p) =>
      readMostDiscussed(p, teacher, discussedView({ level: 'lesson', period: 'all' })),
    )
    expect(ranking.sql).toContain('COALESCE(a."key", m."ref_lesson_key")')
    expect(ranking.params.slice(0, 9)).toEqual([
      ...[3, names[0], 'ares:a'],
      ...[3, names[1], 'ares:a'],
      ...[9, 'local:1', 'ares:c'],
    ])
    for (const lessonKey of ['ares:a', ...names]) {
      const { params } = await run((p) => topicIdsAbout(p, { level: 'lesson', plan: 3, lessonKey }))
      expect(params, lessonKey).toEqual([3, 'ares:a', ...names, 3, 'ares:a', ...names])
    }
    const { params } = await run((p) =>
      topicIdsAbout(p, { level: 'lesson', plan: 3, lessonKey: 'legacy:[2,"Two"]' }),
    )
    expect(params).toEqual([3, 'legacy:[2,"Two"]', 3, 'legacy:[2,"Two"]'])
  })

  it('finds a presentation’s posts by the presentation, not by a version that can be deleted', async () => {
    const { payload, execute } = fakePayload(true)
    await topicIdsAbout(payload, { level: 'presentation', deck: 4 })
    await readMostDiscussed(payload, teacher, discussedView({ level: 'presentation' }))
    for (const [query] of execute.mock.calls) {
      const { sql } = new PgDialect().sqlToQuery(query as never)
      expect(sql).toMatch(/WHERE [^;]*"t"\."ref_deck_id"/)
      expect(sql).not.toMatch(/ref_deck_version_id" (IN|IS NOT NULL)/)
      expect(sql).not.toMatch(/\n\s+JOIN "deck_versions"/)
    }
  })

  it('names the period: the term, the last 90 days without term dates, the year', async () => {
    const name = async (period: string, now: string) =>
      (await readMostDiscussed(fakePayload(true).payload, teacher, discussedView({ period }), {
        now: new Date(now),
      }))!.periodName
    expect(await name('term', '2026-09-20T09:00:00Z')).toBe('Term 3, 2026')
    expect(await name('term', '2099-06-01T09:00:00Z')).toContain('last 90 days')
    // Already the new year in Kenya.
    expect(await name('year', '2026-12-31T22:00:00Z')).toBe('2027')
    expect(await name('all', '2026-09-20T09:00:00Z')).toBe('all time')
  })

  it('counts a term from its first day to its last, in a holiday too; other periods have no end', async () => {
    const dates = async (period: string, now: string) => {
      const { payload, execute } = fakePayload(true)
      await readMostDiscussed(payload, teacher, discussedView({ period }), { now: new Date(now) })
      const { params } = new PgDialect().sqlToQuery(execute.mock.calls[0]![0] as never)
      return [...new Set(params.filter((value) => /^\d{4}-\d\d-\d\dT/.test(String(value))))]
    }
    // Term 3 ends on 23 October: midnight that night in Kenya is 21:00 UTC.
    const term3 = ['2026-08-24T00:00:00+03:00', '2026-10-23T21:00:00.000Z']
    expect(await dates('term', '2026-09-20T09:00:00Z')).toEqual(term3)
    expect(await dates('term', '2026-12-23T09:00:00Z')).toEqual(term3)
    expect(await dates('term', '2099-06-01T09:00:00Z')).toHaveLength(1)
    expect(await dates('year', '2026-12-23T09:00:00Z')).toEqual(['2026-01-01T00:00:00+03:00'])
    expect(await dates('all', '2026-12-23T09:00:00Z')).toEqual([])
  })

  it('lists a redacted topic only while a reply in it still counts', async () => {
    const { payload, execute } = fakePayload(true)
    await topicIdsAbout(payload, { level: 'slide', deckVersion: 40, slide: 5 })
    const { sql } = new PgDialect().sqlToQuery(execute.mock.calls[0]![0] as never)
    expect(sql.replace(/\s+/g, ' ')).toContain(
      `AND (t."redacted_at" IS NULL OR EXISTS ( SELECT 1 FROM "discussion_replies" r WHERE r."topic_id" = t."id" AND r."redacted_at" IS NULL))`,
    )
  })
})

describe('the page', () => {
  it('passes no function to a client component, which would stop it rendering', async () => {
    const { payload } = fakePayload(true)
    session.payload = Object.assign(payload, {
      find: async ({ collection }: { collection: string }) => ({
        docs: collection === 'subjects' ? [{ id: 4, name: 'Biology' }] : [{ id: 1, grade: 10 }],
      }),
    })
    const page = await MostDiscussedPage({ searchParams: Promise.resolve({ subject: '4' }) })

    const given: unknown[] = []
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (typeof node === 'function') given.push('a function as children')
      if (!React.isValidElement(node)) return
      const { children, ...props } = node.props as Record<string, unknown>
      if (Object.values(props).some((value) => typeof value === 'function')) given.push(node.type)
      walk(children)
    }
    walk(page)
    // `Pager` is a server component, so its `href` function never leaves the server.
    expect(given).toEqual([Pager])

    const html = renderToStaticMarkup(page)
    for (const name of ['level', 'subject', 'grade', 'period', 'tag']) {
      expect(html).toContain(`<label for="disc-filter-${name}">`)
      expect(html).toContain(`<select id="disc-filter-${name}" name="${name}">`)
    }
    expect(html).toContain('<option value="4" selected="">Biology</option>')
  })
})

describe('the composers', () => {
  const PRIVACY = 'Please don&#x27;t write students&#x27; names or ID numbers.'
  const composers = [
    <TopicComposer key="t" authorId={7} initialReference={null} />,
    <TopicComposer
      key="p"
      authorId={7}
      initialReference={{
        versionId: 40,
        label: 'Cells',
        presentation: true,
        slides: ['1 · Start', '2 · Root hair'],
      }}
    />,
    <ReplyComposer key="r" authorId={7} topicId={1} joinedAtSeq={0} />,
  ]

  it('always say not to write names or ID numbers, with or without a reference', () => {
    for (const composer of composers) expect(renderToStaticMarkup(composer)).toContain(PRIVACY)
  })

  it('offer a slide and tags for a presentation, a lesson for a lesson plan, and nothing without', () => {
    const presentation = renderToStaticMarkup(composers[1])
    expect(presentation).toContain('Which slide?')
    expect(presentation).toContain('2 · Root hair')
    for (const tag of ['Mistake', 'Unclear', 'Too long', 'Idea'])
      expect(presentation).toContain(tag)
    const plan = renderToStaticMarkup(
      <TopicComposer
        authorId={7}
        initialReference={{
          versionId: 20,
          label: 'Cells',
          lessons: [{ number: 1, title: 'Tissues' }],
          tags: ['mistake', 'unclear', 'idea'],
        }}
      />,
    )
    expect(plan).toContain('Which lesson?')
    expect(plan).toContain('Lesson 1 · Tissues')
    // Three tags chosen: the fourth button is off.
    expect(plan).toMatch(/aria-pressed="false" disabled="">Too long/)
    expect(renderToStaticMarkup(composers[0])).not.toContain('Mistake')
  })
})
