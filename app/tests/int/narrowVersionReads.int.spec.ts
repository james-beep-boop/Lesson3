/**
 * Narrow version reads (issue 963): export, edit recovery, the lesson page's version list and the
 * presentation landing read only the fields they use, and give the same answers as the whole-version
 * reads they replaced, on a plan with many versions.
 *
 * Each case compares the narrow read with the whole document read with the same caller access, so a
 * field dropped from a `select` that a caller still needs shows up here as a difference. The status
 * poll's `select` itself is pinned DB-free in `tests/unit/exportVersionSelect.spec.ts`.
 */
import { sql } from '@payloadcms/db-postgres'
import { readFile } from 'node:fs/promises'
import { createLocalReq, type Endpoint, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { downloadPlanDecksEndpoint, planDeckZipFor } from '../../src/endpoints/downloadPlanDecks'
import { authorizeVersionExportRequest } from '../../src/endpoints/exportAuth'
import {
  exportVersionEndpoint,
  exportVersionStatusEndpoint,
} from '../../src/endpoints/exportVersion'
import { recoveryEndpoints } from '../../src/endpoints/recovery'
import { versionDeliverables } from '../../src/generator/adapter'
import { deleteArtifact, putArtifact } from '../../src/generator/artifactCache'
import { writeImportAttachment } from '../../src/ingest/importSupportingFiles'
import { readCatalogueDeliverables } from '../../src/lib/catalogueDeliverables'
import { deckOnPlanVersion, lessonAttachmentSelect } from '../../src/lib/derivedLessonEffects'
import { planVersionWithPresentation } from '../../src/lib/presentationLanding'
import { findReadableVersions } from '../../src/lib/readBundle'
import { readSelectedVersion } from '../../src/lib/selectedDeliverables'
import type { DeckVersion, LessonBundleVersion, User } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
let payload: Payload
/** Every version of the fixture plan made here, oldest first (the fixture's Official is older). */
const made: LessonBundleVersion[] = []
let withGroups: LessonBundleVersion
let replaced: LessonBundleVersion

const user = (role: RoleKey) => fx.users[role] as User

/** The four shapes of the two optional groups the document strip is decided from. */
const groupVariants = [
  { finalExplanation: {}, summaryTable: {} },
  {
    finalExplanation: {
      subjectLabel: 'Biology',
      instructions: 'Explain your thinking.',
      sections: [{ title: 'Evidence', prompt: 'What happened?', exemplar: 'It grew.' }],
      rubric: [{ criterion: 'Clarity', excellent: '4', proficient: '3', developing: '2' }],
    },
    summaryTable: {
      subStrand: 'Probe',
      drivingQuestion: 'Why?',
      lessons: [{ number: 1, title: 'One', observed: 'o', learned: 'l', explained: 'e' }],
    },
  },
  // Only array rows: a row-id-only projection of these would clean to `{}` (the ⚑ in page.tsx).
  { finalExplanation: { sections: [{ prompt: 'Only a section' }] }, summaryTable: {} },
  { finalExplanation: {}, summaryTable: { lessons: [{ title: 'Only a row', observed: 'o' }] } },
]

async function makeVersion(semver: string, data: Record<string, unknown> = {}) {
  const version = (await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...minimalBundleContent(),
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver,
      title: `${MARK}Narrow ${semver}`,
      ...data,
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  made.push(version)
  return version
}

/** The whole version, read as the caller reads it. */
const whole = (id: number, role: RoleKey = 'siteAdmin') =>
  payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    depth: 0,
    overrideAccess: false,
    user: user(role),
  })

async function call(endpoint: Endpoint, role: RoleKey, id: number, url = '') {
  const req = await createLocalReq(
    { user: user(role), urlSuffix: `/api/lesson-bundle-versions/${id}${url}` },
    payload,
  )
  req.routeParams = { id: String(id) }
  try {
    return (await endpoint.handler(req)).status
  } catch (e) {
    return (e as { status?: number }).status
  }
}

const recoveryEndpoint = (path: string, method: string) =>
  recoveryEndpoints.find((e) => e.path === path && e.method === method)!

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  for (const [i, groups] of groupVariants.entries()) {
    await makeVersion(`1.1.${i}`, { ...groups, author: fx.users.editor.id })
  }
  withGroups = made[1]
  replaced = await makeVersion('1.2.0')
  await drizzleOf(payload).execute(
    sql`UPDATE lesson_bundle_versions SET replaced_at = NOW() WHERE id = ${replaced.id}`,
  )
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('export reads', () => {
  it('give the id, plan and file prefix the whole version has, and nothing else', async () => {
    for (const version of [fx.version, ...made.slice(0, 4)]) {
      const req = await createLocalReq(
        {
          user: user('editor'),
          urlSuffix: `/api/lesson-bundle-versions/${version.id}/export?as=pdf`,
        },
        payload,
      )
      req.routeParams = { id: String(version.id) }
      const { version: read, spec } = await authorizeVersionExportRequest(req)
      const full = await whole(version.id, 'editor')
      expect(read).toEqual({
        id: full.id,
        lessonPlan: full.lessonPlan,
        meta: { filePrefix: full.meta?.filePrefix },
      })
      expect(spec.kind).toBe('pdf')
    }
  })

  it('still refuse a version the caller cannot read', async () => {
    // A replaced version is hidden from everyone but Site administrators (issue 770); a teacher
    // without editing access reads only the Official.
    expect(await call(exportVersionEndpoint, 'editor', replaced.id, '/export')).toBe(404)
    expect(await call(exportVersionEndpoint, 'teacher', made[0].id, '/export')).toBe(404)
  })

  it('the status poll does not read the lessons', async () => {
    const findByID = vi.spyOn(payload, 'findByID')
    try {
      const req = await createLocalReq(
        {
          user: user('editor'),
          urlSuffix: `/api/lesson-bundle-versions/${withGroups.id}/export/status?jobId=0`,
        },
        payload,
      )
      req.routeParams = { id: String(withGroups.id) }
      req.query = { jobId: '0' }
      await exportVersionStatusEndpoint.handler(req)
      const versionReads = findByID.mock.calls.flatMap(([args], i) =>
        args.collection === 'lesson-bundle-versions' ? [i] : [],
      )
      // The caller's own read, then only the IDs that name the cached files (issues 1177 and 1284).
      expect(versionReads).toHaveLength(2)
      expect(findByID.mock.calls[versionReads[1]][0].select).toEqual({
        meta: { unitId: true, documents: true },
      })
      const [args] = findByID.mock.calls[versionReads[0]]
      expect(args.select).toBeDefined()
      expect(args.select).not.toHaveProperty('lessons')
      const read = await findByID.mock.results[versionReads[0]].value
      expect(read).toMatchObject({ id: withGroups.id })
      expect(read).not.toHaveProperty('lessons')
    } finally {
      findByID.mockRestore()
    }
  })
})

describe('edit recovery reads', () => {
  it('start files the capture under the version’s plan and save time, as before', async () => {
    for (const version of made.slice(0, 4)) {
      expect(
        await call(recoveryEndpoint('/:id/recovery/start', 'post'), 'editor', version.id),
      ).toBe(200)
      const [row] = rowsOf<{ lesson_plan_id: number; base_updated_at: string }>(
        await drizzleOf(payload).execute(sql`
          SELECT lesson_plan_id, base_updated_at FROM edit_recovery
          WHERE user_id = ${fx.users.editor.id} AND source_version_id = ${version.id}
        `),
      )
      const full = await whole(version.id, 'editor')
      expect(row.lesson_plan_id).toBe(fx.plan.id)
      expect(new Date(row.base_updated_at).toISOString()).toBe(
        new Date(full.updatedAt).toISOString(),
      )
    }
  })

  it('refuses a teacher without editing access (the subject-grade is read)', async () => {
    expect(await call(recoveryEndpoint('/:id/recovery/start', 'post'), 'teacher', made[0].id)).toBe(
      404,
    )
  })

  it('the unsaved-work count still sees the author and the replaced mark', async () => {
    const count = recoveryEndpoint('/:id/recovery/unsaved-count', 'get')
    // The author's own version: allowed. Nobody's (an upload): refused to the author.
    expect(await call(count, 'editor', made[0].id)).toBe(200)
    expect(await call(count, 'editor', fx.version.id)).toBe(403)
    expect(await call(count, 'subjectAdmin', made[0].id)).toBe(200)
    // A replaced version can never be deleted, so even a Site administrator is refused.
    expect(await call(count, 'siteAdmin', made[0].id)).toBe(200)
    expect(await call(count, 'siteAdmin', replaced.id)).toBe(403)
  })
})

describe('the lesson page’s version list', () => {
  const listKeys = [
    'id',
    'semver',
    'round',
    'replacedAt',
    'releaseFingerprint',
    'aresReleaseDate',
    'author',
    'title',
    'createdAt',
  ] as const

  it.each([
    ['editor', true],
    ['teacher', false],
    ['siteAdmin', true],
  ] as const)(
    'is the whole versions’ fields, minus their content (%s)',
    async (role, withAncestry) => {
      const list = await findReadableVersions(
        payload,
        { planId: fx.plan.id, user: user(role) },
        { withAncestry },
      )
      const { docs } = await payload.find({
        collection: 'lesson-bundle-versions',
        where: { lessonPlan: { equals: fx.plan.id } },
        overrideAccess: false,
        user: user(role),
        depth: 0,
        pagination: false,
        sort: 'createdAt',
      })
      // The Official and the four versions made here, and the replaced one for a Site administrator
      // only; a teacher without editing access sees only the Official.
      expect(list.length).toBe({ teacher: 1, editor: 5, siteAdmin: 6 }[role])
      expect(list.map((v) => v.id)).toEqual(docs.map((v) => v.id))
      docs.forEach((full, i) => {
        const item = list[i] as Record<string, unknown>
        for (const key of listKeys) expect(item[key], key).toEqual(full[key])
        if (withAncestry) expect(item.lineage).toEqual(full.lineage)
        expect(item.meta).toEqual({
          subject: full.meta?.subject,
          grade: full.meta?.grade,
          substrand_id: full.meta?.substrand_id,
          substrand_name: full.meta?.substrand_name,
        })
        expect(item).not.toHaveProperty('finalExplanation')
        expect(item).not.toHaveProperty('summaryTable')
        expect(item).not.toHaveProperty('lessons')
      })
    },
  )

  it('the selected version’s documents are the same as from the whole version', async () => {
    const seen = new Set<string>()
    for (const version of [fx.version, ...made.slice(0, 4)]) {
      const { deliverables: tags } = await readSelectedVersion(payload, {
        versionId: version.id,
        user: user('editor'),
        pageHref: '/unused',
      })
      const expected = versionDeliverables(await whole(version.id, 'editor'))
      expect(tags).toEqual(expected)
      seen.add(expected.join())
    }
    // The fixtures cover a strip with and without each optional document.
    expect(seen.size).toBe(4)
  })

  it('loads the page again when the selected version is no longer readable', async () => {
    // As after another version is made Official: a Teacher without editing access reads only the
    // Official, so the version the list chose a moment ago is now refused.
    const pageHref = `/lessons/${fx.plan.id}`
    let digest = ''
    try {
      await readSelectedVersion(payload, {
        versionId: made[0].id,
        user: user('teacher'),
        pageHref,
      })
    } catch (e) {
      digest = String((e as { digest?: unknown }).digest)
    }
    expect(digest).toContain(`NEXT_REDIRECT;replace;${pageHref};`)
  })
})

describe('the presentation landing', () => {
  /** What it did before reading in pages: every readable version, newest first, first match. */
  async function everyVersion(deckId: number) {
    const deck = await payload.findByID({ collection: 'decks', id: deckId, depth: 0 })
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { lessonPlan: { equals: fx.plan.id } },
      sort: ['-createdAt', '-id'],
      pagination: false,
      overrideAccess: false,
      user: user('editor'),
      depth: 0,
      select: { semver: true, meta: { substrand_id: true }, ...lessonAttachmentSelect },
    })
    for (const version of docs) {
      const shown = deckOnPlanVersion(deck, version)
      if (shown) {
        return {
          versionId: version.id,
          semver: version.semver ?? null,
          lessonNumber: shown.lessonNumber,
        }
      }
    }
    return null
  }

  it('finds the same version when it is older than a page of newer ones', async () => {
    const content = minimalBundleContent()
    // Lesson 3 only in this version; 21 newer ones have one lesson each, more than one page of 20.
    const three = await makeVersion('1.3.0', {
      lessons: [1, 2, 3].map(() => ({ ...content.lessons[0]! })),
    })
    for (let i = 0; i < 21; i++) await makeVersion(`1.4.${i}`)
    const deck = await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 3 deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: content.meta.substrand_id,
        lessonNumber: 3,
        importFingerprint: `${MARK}narrow-3`,
      },
    })
    const found = await planVersionWithPresentation(payload, {
      user: user('editor'),
      planId: fx.plan.id,
      deckId: deck.id,
    })
    expect(found).toEqual({ versionId: three.id, semver: '1.3.0', lessonNumber: 3 })
    expect(found).toEqual(await everyVersion(deck.id))

    // Two versions on the first page are deleted after it is read: the match moves up to the first
    // row of an offset second page, which would skip it. The lookup continues after the last row read.
    const find = payload.find.bind(payload)
    const newest = made.slice(-2)
    const spy = vi.spyOn(payload, 'find').mockImplementation((async (args: never) => {
      const first = spy.mock.calls.length === 1
      const result = await find(args)
      if (first) {
        for (const v of newest) {
          await payload.delete({
            collection: 'lesson-bundle-versions',
            id: v.id,
            overrideAccess: true,
          })
        }
      }
      return result
    }) as never)
    try {
      expect(
        await planVersionWithPresentation(payload, {
          user: user('editor'),
          planId: fx.plan.id,
          deckId: deck.id,
        }),
      ).toEqual({ versionId: three.id, semver: '1.3.0', lessonNumber: 3 })
    } finally {
      spy.mockRestore()
    }
    made.splice(-2)

    // A lesson no version has: none, after every page.
    const none = await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 8 deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: content.meta.substrand_id,
        lessonNumber: 8,
        importFingerprint: `${MARK}narrow-8`,
      },
    })
    expect(
      await planVersionWithPresentation(payload, {
        user: user('editor'),
        planId: fx.plan.id,
        deckId: none.id,
      }),
    ).toBeNull()
  }, 120_000)
})

describe('the Lessons catalogue', () => {
  it('keeps every version’s document strip from the whole read', async () => {
    const partial = [
      await makeVersion('1.5.0', {
        finalExplanation: { subjectLabel: 'Biology' },
        summaryTable: { drivingQuestion: 'Why?' },
      }),
      await makeVersion('1.5.1', {
        finalExplanation: { rubric: [{ belowExpectations: 'Only the fourth descriptor' }] },
        summaryTable: { lessons: [{}] },
      }),
      await makeVersion('1.5.2', {
        finalExplanation: { instructions: ' \n\t', sections: [{ prompt: '\u00a0\ufeff' }] },
        summaryTable: { subStrand: '\u2028', lessons: [{ learned: '\u2003' }] },
      }),
      await makeVersion('1.5.3', {
        summaryTable: { lessons: [{ explained: 'Only a legacy row' }] },
      }),
    ]
    // The current save hook numbers all rows. Older rows with no number still need their text
    // checked, and a blank row with an id alone must not make the strip show a document.
    await drizzleOf(payload).execute(sql`
      UPDATE lesson_bundle_versions_summary_table_lessons
      SET number = NULL
      WHERE _parent_id IN (${partial[2].id}, ${partial[3].id})
    `)
    const ids = [fx.version, ...made.slice(0, 4), ...partial].map(({ id }) => id)
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: ids } },
      depth: 0,
      pagination: false,
      overrideAccess: false,
      user: user('editor'),
    })
    const expected = new Map(docs.map((version) => [version.id, versionDeliverables(version)]))
    expect(expected.size).toBe(ids.length)
    expect(new Set([...expected.values()].map((tags) => tags.join())).size).toBe(4)
    expect(expected.get(partial[1].id)).toContain('summaryTable')
    expect(expected.get(partial[2].id)).toEqual(expected.get(made[0].id))
    expect(expected.get(partial[3].id)).toEqual(expected.get(made[3].id))

    expect(
      await readCatalogueDeliverables(
        payload,
        docs.map(({ id }) => id),
      ),
    ).toEqual(expected)
  })
})

it('finds a presentation ZIP under the full renderer key using the real Postgres projections', async () => {
  const planVersion = await whole(fx.version.id, 'teacher')
  const deck = await payload.create({
    collection: 'decks',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: planVersion.meta!.substrand_id!,
      lessonNumber: 1,
      title: `${MARK}Narrow ZIP deck`,
      importFingerprint: `${MARK}narrow-zip`,
    },
  })
  const spec = pilotDeckSpec()
  const { aids, aidsLayout } = storeDeckAids({
    aids: [
      {
        documentId: 'ARES-D-0000000C',
        kind: 'reference_sheet',
        title: 'Cell parts',
        sections: [{ text: 'Name a part.' }],
      },
    ],
  })
  const version = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec({
        ...spec,
        documents: { Presentation: 'ARES-D-0000000A', TeacherNotes: 'ARES-D-0000000B' },
      }) as DeckVersion['spec'],
      aids: aids as DeckVersion['aids'],
      aidsLayout: aidsLayout as DeckVersion['aidsLayout'],
    },
  })
  await payload.update({ collection: 'decks', id: deck.id, data: { officialVersion: version.id } })
  const picture = await readFile(
    new URL('../../src/decks/vendor/data/logos/Seavuria_Logo.png', import.meta.url),
  )
  await writeImportAttachment(
    { payload },
    { kind: 'deck-art', lessonPlan: fx.plan.id, lessonNumber: 1, title: spec.hero.art_id },
    { name: 'hero.png', mimetype: 'image/png', data: picture, size: picture.length },
    [],
  )

  const req = await createLocalReq(
    { user: user('teacher'), urlSuffix: `/api/lesson-plan-presentations/${planVersion.id}?as=pdf` },
    payload,
  )
  req.routeParams = { id: String(planVersion.id) }
  req.query = { as: 'pdf' }
  const { key } = await planDeckZipFor(req, {
    planVersion,
    planId: fx.plan.id,
    kind: 'pdf',
    entries: [{ version, deck: { lessonNumber: 1 } }],
  })
  const bytes = Buffer.from('a prepared ZIP')
  await putArtifact(key, bytes)
  const findByID = vi.spyOn(payload, 'findByID')
  try {
    const response = await downloadPlanDecksEndpoint.handler(req)
    expect(response.status).toBe(200)
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    expect(findByID.mock.calls.some(([args]) => args.collection === 'deck-versions')).toBe(false)
    const planReads = findByID.mock.calls.filter(
      ([args]) => args.collection === 'lesson-bundle-versions',
    )
    expect(planReads).toHaveLength(1)
    expect(planReads[0]![0].select).toHaveProperty('lessons')
  } finally {
    findByID.mockRestore()
    await deleteArtifact(key)
  }
})
