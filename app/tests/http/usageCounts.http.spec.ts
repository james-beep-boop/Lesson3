/**
 * Usage counts over the wire (issue 877): the lesson page's `lesson-opened` beacon (401 signed out,
 * 404 for an unknown lesson, 204 with no body, and it writes nothing but a count), who may read the
 * counts through REST (Site and Subject Administrators) and that nobody writes them there, and the
 * page, a file download and a save counted by the running app. A download Payload does not send whole
 * (a file missing on disk, a byte range) and a presentation picture are not counted. A count that
 * fails (its table renamed away) never breaks the page, the beacon or the download.
 *
 * The beacon answers a non-staff login 403. No such login can be made over the wire (Payload signs
 * tokens only for the `users` collection), so `tests/int/usageCounts.int.spec.ts` proves the 403
 * through Payload's REST router with a test-only sign-in, and the unit sweep
 * `nonStaffLoginSignedOut.spec.ts` pins it for the handler.
 */
import { readFile } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { usageWeek } from '../../src/lib/usageCounts'
import type { UsageReport } from '../../src/lib/usageReport'
import type { LessonBundleVersion, SupportingFile } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let version: LessonBundleVersion
const tokens: Partial<Record<RoleKey, string>> = {}
const sessionCookies: Partial<Record<RoleKey, string>> = {}
const unitId = `${MARK}http-unit`
const lessonId = `${MARK}http-lesson-1`
/** The plan's and the lesson's keys in the counts (`planKeyOf`, `lessonKeyAt`). */
const planKey = `ares:${unitId}`
const lessonKey = `ares:${lessonId}`
const pdf = new Uint8Array(
  await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)),
)

const db = () => drizzleOf(fx.payload)

const wire = (path: string, role?: RoleKey, init: RequestInit = {}) => {
  const headers = new Headers(init.headers)
  if (role) headers.set('Authorization', `JWT ${tokens[role]}`)
  return fetch(url(path), { ...init, headers })
}

const beacon = (role: RoleKey | undefined, lesson: string, id: number = version.id) =>
  wire(`/api/lesson-bundle-versions/${id}/lesson-opened?lesson=${lesson}`, role, {
    method: 'POST',
  })

/** This week's count for `action` on the fixture plan (or one of its lessons). */
async function count(action: string, lesson: string | null = null): Promise<number> {
  const [row] = rowsOf<{ count: string }>(
    await db().execute(sql`
      SELECT "count" FROM "usage_counts"
      WHERE "action" = ${action} AND "week" = ${usageWeek(new Date())}
        AND "subject_grade" = ${fx.subjectGrade.id} AND "plan_key" = ${planKey}
        AND "lesson_key" IS NOT DISTINCT FROM ${lesson} AND "period_kind" IS NULL
    `),
  )
  return Number(row?.count ?? 0)
}

/** Counts written after the response (not awaited by the app) land shortly after it. */
async function eventually(read: () => Promise<number>, expected: number): Promise<number> {
  const deadline = Date.now() + 10_000
  let value = await read()
  while (value !== expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    value = await read()
  }
  return value
}

/** Run `fn` with the counts table renamed away, so every count fails. */
async function withCountsBroken(fn: () => Promise<void>) {
  await db().execute(sql`ALTER TABLE "usage_counts" RENAME TO "usage_counts_off"`)
  try {
    await fn()
  } finally {
    await db().execute(sql`ALTER TABLE "usage_counts_off" RENAME TO "usage_counts"`)
  }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  await db().execute(
    sql`UPDATE "lesson_plans" SET "ares_unit_id" = ${unitId} WHERE "id" = ${fx.plan.id}`,
  )
  const content = minimalBundleContent()
  version = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessons: [{ ...content.lessons[0], number: 1, lessonId }],
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.3',
      title: `${MARK}Counted plan`,
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })
  for (const role of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as const) {
    const response = await wire('/api/users/login', undefined, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    expect(response.status, role).toBe(200)
    const { token } = (await response.json()) as { token: string }
    expect(token, role).toBeTruthy()
    tokens[role] = token
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    expect(cookie, role).toMatch(/^payload-token=.+/)
    sessionCookies[role] = cookie
  }
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('the lesson-opened beacon', () => {
  it('returns 401 signed out and counts nothing', async () => {
    const before = await count('lesson-opened', lessonKey)
    expect((await beacon(undefined, '1')).status).toBe(401)
    expect(await count('lesson-opened', lessonKey)).toBe(before)
  })

  it('returns 404 for an unknown lesson or version', async () => {
    const before = await count('lesson-opened', lessonKey)
    for (const lesson of ['2', '0', 'abc']) {
      expect((await beacon('teacher', lesson)).status, lesson).toBe(404)
    }
    expect((await beacon('teacher', '1', 999_999_999)).status).toBe(404)
    expect(await count('lesson-opened', lessonKey)).toBe(before)
  })

  it('counts the lesson, answers 204 with no body, and changes nothing else', async () => {
    const before = await count('lesson-opened', lessonKey)
    const stored = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: version.id,
      depth: 0,
    })
    const res = await beacon('teacher', '1')
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    expect(await count('lesson-opened', lessonKey)).toBe(before + 1)
    const after = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: version.id,
      depth: 0,
    })
    expect(after.updatedAt).toBe(stored.updatedAt)
    // A second open (another page view) is another count on the same row.
    expect((await beacon('editor', '1')).status).toBe(204)
    expect(await count('lesson-opened', lessonKey)).toBe(before + 2)
  })
})

describe('reading and writing counts through the API', () => {
  it('protects Usage and its CSV and rejects unknown periods', async () => {
    for (const path of ['/api/usage-report', '/api/usage-counts.csv']) {
      const week = `${path}?period=week`
      expect((await wire(week)).status).toBe(401)
      expect((await wire(week, 'teacher')).status).toBe(403)
      expect((await wire(week, 'editor')).status).toBe(403)
      expect((await wire(`${path}?period=day`, 'siteAdmin')).status).toBe(404)
    }
  })

  it.each(['week', 'term', 'year', 'all'] as const)(
    'downloads the %s tables in panel order for administrators using their session cookies',
    async (period) => {
      const metrics = [
        ['unique-users', 'Unique users'],
        ['plan-opened', 'Lesson plans opened'],
        ['lesson-opened', 'Lessons opened'],
        ['presentation-viewed', 'Presentations viewed'],
        ['download-word', 'Word'],
        ['download-pdf', 'PDF'],
        ['download-presentation', 'Presentation'],
        ['download-quick-check', 'Quick Checks'],
        ['download-answer-key', 'Answer keys'],
        ['download-other', 'Other files'],
        ['emailed', 'Emailed'],
        ['edit-saved', 'Edits saved'],
        ['forum-post', 'Forum posts'],
        ['favourite-added', 'Favourites added'],
        ['sign-in', 'Sign-ins'],
      ] as const
      const csvLine = (...cells: (string | number)[]) =>
        cells
          .map((cell) => {
            const value = String(cell)
            return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
          })
          .join(',')
      for (const role of ['siteAdmin', 'subjectAdmin'] as const) {
        const init = { headers: { Cookie: sessionCookies[role]!, 'Sec-Fetch-Site': 'same-origin' } }
        const response = await wire(`/api/usage-report?period=${period}`, undefined, init)
        expect(response.status, role).toBe(200)
        const report = (await response.json()) as UsageReport
        const own = report.subjects.find(({ id }) => id === fx.subjectGrade.id)!
        expect(own.yours).toBe(role === 'subjectAdmin')
        const blocks = [report.school, ...report.subjects]
        if (role === 'subjectAdmin') {
          blocks.splice(blocks.indexOf(own), 1)
          blocks.unshift(own)
        }

        const csv = await wire(`/api/usage-counts.csv?period=${period}`, undefined, init)
        expect(csv.status, role).toBe(200)
        expect(csv.headers.get('content-type')).toMatch(/^text\/csv/)
        expect(csv.headers.get('content-disposition')).toMatch(
          new RegExp(
            `^attachment; filename="maandalio-usage-${period}-\\d{4}-\\d{2}-\\d{2}\\.csv"$`,
          ),
        )
        const lines = [
          csvLine(
            'Block',
            'Count',
            ...report.columns.map(({ label, coverage }) => `${label} (${coverage})`),
          ),
        ]
        if (report.columns.length) {
          for (const block of blocks) {
            for (const [action, label] of metrics) {
              if (action === 'sign-in' && block.id != null) continue
              const values = block.counts.map((counts) =>
                counts == null || (period === 'all' && action === 'unique-users')
                  ? ''
                  : (counts[action] ?? 0),
              )
              lines.push(csvLine(block.title, label, ...values))
            }
          }
        }
        lines.push('', 'Not used', 'Block,Plan,Lesson,Opened but not used')
        for (const block of blocks) {
          for (const plan of report.unusedPlans) {
            if (block.id != null && plan.subjectGrade !== block.id) continue
            for (const lesson of plan.lessons) {
              lines.push(
                csvLine(
                  block.title,
                  plan.title,
                  `Lesson ${lesson.number}: ${lesson.title}`,
                  lesson.opened ? 'Yes' : 'No',
                ),
              )
            }
          }
        }
        expect(await csv.text(), role).toBe([...lines, ''].join('\r\n'))
      }
    },
  )

  it('lets Site and Subject Administrators read, and refuses Teachers and the signed out', async () => {
    for (const role of ['siteAdmin', 'subjectAdmin'] as const) {
      const res = await wire('/api/usage-counts?limit=5', role)
      expect(res.status, role).toBe(200)
      expect(((await res.json()) as { docs: unknown[] }).docs.length, role).toBeGreaterThan(0)
    }
    for (const role of ['teacher', 'editor', undefined] as const) {
      expect((await wire('/api/usage-counts', role)).status, String(role)).toBe(403)
    }
  })

  it('lets nobody create, change or delete a count', async () => {
    const [row] = rowsOf<{ id: number; count: string }>(
      await db().execute(sql`SELECT "id", "count" FROM "usage_counts" ORDER BY "id" LIMIT 1`),
    )
    expect(row).toBeDefined()
    const json = { 'Content-Type': 'application/json' }
    for (const role of ['siteAdmin', 'subjectAdmin', 'teacher'] as const) {
      const created = await wire('/api/usage-counts', role, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({
          key: `${MARK}forged`,
          week: '2026-12-14',
          action: 'sign-in',
          count: 9,
        }),
      })
      expect(created.status, role).toBe(403)
      const changed = await wire(`/api/usage-counts/${row!.id}`, role, {
        method: 'PATCH',
        headers: json,
        body: JSON.stringify({ count: 999 }),
      })
      expect(changed.status, role).toBe(403)
      expect((await wire(`/api/usage-counts/${row!.id}`, role, { method: 'DELETE' })).status).toBe(
        403,
      )
    }
    const [after] = rowsOf<{ count: string }>(
      await db().execute(sql`SELECT "count" FROM "usage_counts" WHERE "id" = ${row!.id}`),
    )
    expect(after?.count).toBe(row!.count)
  })

  it('lets nobody read the seen list', async () => {
    for (const role of ['siteAdmin', 'subjectAdmin', 'teacher'] as const) {
      expect((await wire('/api/usage-seen', role)).status, role).toBe(403)
    }
  })
})

describe('actions counted by the running app', () => {
  it('counts a sign-in through the sign-in endpoint, for the school only', async () => {
    const schoolSignIns = async () =>
      Number(
        rowsOf<{ count: string }>(
          await db().execute(sql`
            SELECT "count" FROM "usage_counts"
            WHERE "action" = 'sign-in' AND "week" = ${usageWeek(new Date())}
              AND "period_kind" IS NULL AND "subject_grade" IS NULL
          `),
        )[0]?.count ?? 0,
      )
    const before = await schoolSignIns()
    await login(fx.users.teacher.email, fx.password)
    // Counted once the sign-in commits, just after the answer is sent.
    expect(await eventually(schoolSignIns, before + 1)).toBe(before + 1)
  })

  const lessonPage = () =>
    fetch(url(`/lessons/${fx.plan.id}`), {
      headers: { Cookie: `payload-token=${tokens.teacher}` },
    })

  it('counts the lesson plan page as it is sent', async () => {
    const before = await count('plan-opened')
    expect((await lessonPage()).status).toBe(200)
    expect(await eventually(() => count('plan-opened'), before + 1)).toBe(before + 1)
  })

  it('counts a supporting file download by its kind and lesson', async () => {
    const body = new FormData()
    body.append(
      '_payload',
      JSON.stringify({
        lessonPlan: fx.plan.id,
        lessonNumber: 1,
        kind: 'quick-check',
        title: `${MARK}Counted quick check`,
      }),
    )
    body.append('file', new File([pdf], 'quick-check.pdf', { type: 'application/pdf' }))
    const uploaded = await wire('/api/supporting-files', 'subjectAdmin', { method: 'POST', body })
    expect(uploaded.status).toBe(201)
    const file = ((await uploaded.json()) as { doc: SupportingFile }).doc
    const download = `/api/supporting-files/file/${file.filename}`

    const before = await count('download-quick-check', lessonKey)
    const res = await wire(download, 'teacher')
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdf)
    expect(await count('download-quick-check', lessonKey)).toBe(before + 1)

    // A byte range (a resumed download, a viewer reading parts) is not a new download.
    const part = await wire(download, 'teacher', { headers: { Range: 'bytes=0-9' } })
    expect(part.status).toBe(206)
    await part.arrayBuffer()
    expect(await count('download-quick-check', lessonKey)).toBe(before + 1)

    // The file, the page and the beacon still work when every count fails.
    await withCountsBroken(async () => {
      const broken = await wire(download, 'teacher')
      expect(broken.status).toBe(200)
      expect(new Uint8Array(await broken.arrayBuffer())).toEqual(pdf)
      expect((await lessonPage()).status).toBe(200)
      expect((await beacon('teacher', '1')).status).toBe(204)
      // Let the page's count (not awaited) fail while the table is still away.
      await new Promise((resolve) => setTimeout(resolve, 500))
    })
  })

  it('counts no presentation picture, and no file Payload cannot send', async () => {
    const upload = async (title: string) => {
      const body = new FormData()
      body.append(
        '_payload',
        JSON.stringify({ lessonPlan: fx.plan.id, lessonNumber: 1, kind: 'quick-check', title }),
      )
      body.append('file', new File([pdf], 'not-counted.pdf', { type: 'application/pdf' }))
      const res = await wire('/api/supporting-files', 'subjectAdmin', { method: 'POST', body })
      expect(res.status).toBe(201)
      return ((await res.json()) as { doc: SupportingFile }).doc
    }
    const total = async () =>
      Number(
        rowsOf<{ n: string | null }>(
          await db().execute(sql`
            SELECT SUM("count") AS "n" FROM "usage_counts"
            WHERE "week" = ${usageWeek(new Date())} AND "period_kind" IS NULL
              AND "action"::text LIKE 'download-%' AND "plan_key" = ${planKey}
          `),
        )[0]?.n ?? 0,
      )

    // A presentation picture is served, and never counted (not even as download-other).
    const picture = await upload(`${MARK}Picture`)
    await db().execute(
      sql`UPDATE "supporting_files" SET "kind" = 'deck-art' WHERE "id" = ${picture.id}`,
    )
    const before = await total()
    const served = await wire(`/api/supporting-files/file/${picture.filename}`, 'teacher')
    expect(served.status).toBe(200)
    await served.arrayBuffer()
    expect(await total()).toBe(before)

    // A row whose file is gone from the disk: Payload answers 500 and nothing is counted.
    const gone = await upload(`${MARK}Gone`)
    const missing = `${MARK}missing.pdf`
    await db().execute(
      sql`UPDATE "supporting_files" SET "filename" = ${missing} WHERE "id" = ${gone.id}`,
    )
    try {
      expect((await wire(`/api/supporting-files/file/${missing}`, 'teacher')).status).toBe(500)
      expect(await total()).toBe(before)
    } finally {
      // Point the row back at its file, so teardown removes both.
      await db().execute(
        sql`UPDATE "supporting_files" SET "filename" = ${gone.filename} WHERE "id" = ${gone.id}`,
      )
    }
  })

  it('counts a saved version against its plan', async () => {
    const before = await count('edit-saved')
    const form = new FormData()
    form.set(
      'data',
      JSON.stringify({
        ...version,
        lessons: version.lessons!.map((lesson) => ({ ...lesson, overview: `${MARK}edited` })),
      }),
    )
    const res = await wire(`/api/lesson-bundle-versions/${version.id}/save-as-new`, 'editor', {
      method: 'POST',
      body: form,
    })
    expect(res.status, await res.clone().text()).toBe(200)
    expect(await eventually(() => count('edit-saved'), before + 1)).toBe(before + 1)
  })
})
