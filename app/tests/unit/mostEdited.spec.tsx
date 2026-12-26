/**
 * Most edited (issues 1295 and 1296), the parts that need no database: its URL, its page for each kind of reader,
 * and its CSV file. Counting: `tests/int/mostEdited.int.spec.ts`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ payload: null as unknown, user: {} as object }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  notFound: () => {
    throw new Error('not found')
  },
}))
vi.mock('../../src/lib/session', () => ({
  requireUser: async () => ({ payload: session.payload, user: session.user }),
}))

import MostEditedPage from '../../src/app/(frontend)/discuss/most-edited/page'
import EditedVersionsPage from '../../src/app/(frontend)/discuss/most-edited/versions/page'
import {
  EDITED_PLAN_PARTS,
  EDITED_SLIDES,
  editedView,
  readMostEdited,
} from '../../src/lib/mostEdited'
import { mostEditedCsv } from '../../src/lib/mostEditedCsv'

const person = (more: object) => ({ id: 7, collection: 'users', roles: [], ...more })
const teacher = person({})
const editor = person({ assignments: [{ subjectGrade: 2, role: 'editor' }] })
const otherEditor = person({ assignments: [{ subjectGrade: 3, role: 'editor' }] })
const siteAdmin = person({ roles: ['siteAdmin'] })

const row = {
  parent: 30,
  release: '34',
  part: '5',
  teachers: '2',
  edits: '3',
  tag_mistake: '1',
  tag_unclear: '2',
  'tag_too-long': '0',
  tag_idea: '0',
  newest_ms: String(Date.parse('2026-12-23T22:00:00Z')),
  current: true,
  plan_id: 3,
  lesson: '3',
  lesson_key: 'ares:bio-10-1-3',
  substrand_id: '1.1',
  name: '=1+1',
  subject: 'Biology',
  subject_grade: 2,
  grade: '10',
  title: 'BIOLOGY',
  substrand_name: 'Cell Structure',
  unit_id: 'bio-10-1',
  semver: '1.0.0',
  round: '1',
  release_fingerprint: 'ares-content-v1:sha256:1',
  lineage_keys: null,
  total: '61',
  versions: [41],
}
/** A phase of a lesson, in a lesson plan. */
const planRow = {
  ...row,
  parent: 3,
  release: '12',
  part: 'Explain Phase',
  part_lesson_key: 'ares:bio-10-1-3',
  substrand_id: null,
  name: null,
  total: '7',
  versions: [52, 50],
}
/** A part of the plan itself. */
const planPartRow = {
  ...planRow,
  part: 'finalExplanation',
  part_lesson_key: null,
  lesson: null,
  lesson_key: null,
}
const PHASE = 'Biology · Grade 10 · Cell Structure · Lesson 3 · Explain Phase · v1.0.0'
const LABEL = 'Biology · Grade 10 · Cell Structure · Lesson 3 · Slide 5 · v1.0.0'
const VERSIONS = '/discuss/most-edited/versions?presentation=30&amp;release=34&amp;slide=5'

let forumEnabled = true
function setup(
  user: object,
  rows: object[] = [row],
  versions: object[] = [],
  planRows: object[] = [],
  planVersions: object[] = [plan],
) {
  const queries: string[] = []
  const find = vi.fn(async ({ collection }: { collection: string }) => ({
    docs: collection.endsWith('-versions') ? versions : [],
  }))
  session.user = user
  session.payload = {
    find,
    findGlobal: async () => ({ features: { forumEnabled }, termCorrections: [] }),
    logger: { error: () => {} },
    db: {
      drizzle: {
        execute: async (query: unknown) => {
          const { sql } = new PgDialect().sqlToQuery(query as never)
          queries.push(sql)
          // The other query reads the lesson plans' lessons.
          if (!sql.includes('"edits"')) return { rows: planVersions }
          return { rows: sql.includes('lesson_bundle_versions_changed_parts') ? planRows : rows }
        },
      },
    },
  }
  return { payload: session.payload as never, queries, find }
}
const LESSONS = [{ lessonId: 'bio-10-1-3', number: 3, title: 'Root hair' }]
const KEYS = ['ares:bio-10-1-3']
const meta = { substrand_id: '1.1' }
const plan = { plan: 3, lessons: LESSONS, lessonKeys: KEYS, meta }

const page = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(await MostEditedPage({ searchParams: Promise.resolve(params) }))

beforeEach(() => {
  forumEnabled = true
})

it('starts at different teachers and this term, and never takes a hand-typed choice', () => {
  const start = {
    by: 'teachers',
    period: 'term',
    subject: null,
    grade: null,
    tag: null,
    page: 1,
    plansPage: 1,
  }
  expect(editedView({})).toEqual(start)
  expect(editedView({ by: 'x', period: 'x', tag: "'", grade: 'x', page: '-1' })).toEqual(start)
  const chosen = { by: 'edits', period: 'all', tag: 'idea' }
  expect(editedView({ ...chosen, subject: '4', grade: '10' })).toEqual({
    ...chosen,
    subject: 4,
    grade: 10,
    page: 1,
    plansPage: 1,
  })
})

describe('the page', () => {
  it('shows the counts, the reasons and how many slides there are', async () => {
    setup(teacher)
    const html = await page()
    expect(html).toContain('<h2 id="disc-edited-slides" class="disc-section-title">Slides</h2>')
    const cells = (tag: string) =>
      [...html.matchAll(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'g'))].map(([, text]) => text)
    expect(cells('th')).toEqual([
      'Slide',
      'Different teachers',
      'Edits',
      'Mistake',
      'Unclear',
      'Too long',
      'Idea',
      'Newest edit',
    ])
    expect(cells('td')).toEqual([LABEL, '2', '3', '1', '2', '0', '0', '24 Dec 2026'])
    expect(html).toContain(
      'Showing 1 of 61 slides. A slide counts once for each saved version that changed it.',
    )
    expect(html).toContain('Page 1 of 2')
  })

  it('has the lesson plans under the slides and above the CSV file, with pages of their own', async () => {
    setup(
      siteAdmin,
      [row],
      [],
      [planRow, planPartRow].map((at) => ({ ...at, total: '61' })),
    )
    const html = await page({ period: 'all', page: '2' })
    const at = [
      '>Slides</h2>',
      '<h2 id="disc-edited-lesson-plans" class="disc-section-title">Lesson plans</h2>',
      '<th scope="col">Part of a lesson plan</th>',
      `>${PHASE}</a>`,
      '>Biology · Grade 10 · Cell Structure · Final explanation · v1.0.0</a>',
      'Showing 2 of 61 parts. Each lesson phase, the final explanation and the summary table count separately.',
      'Download as CSV',
    ].map((text) => html.indexOf(text))
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    // The slides are on their page 2 and the lesson plans on their page 1.
    expect(html).toContain('page=1&amp;plansPage=1#disc-edited-slides')
    expect(html).toContain('page=2&amp;plansPage=2#disc-edited-lesson-plans')
  })

  it.each([
    ['a teacher', teacher, false],
    ['a teacher with editing access', editor, true],
  ])(
    'links a lesson plan row only for a reader of its versions: %s',
    async (_who, user, linked) => {
      setup(user, [], [], [planRow, planPartRow])
      const html = await page()
      const versions = '/discuss/most-edited/versions?plan=3&amp;release=12'
      expect(html).toContain(PHASE)
      expect(
        html.includes(`${versions}&amp;lesson=ares%3Abio-10-1-3&amp;part=Explain+Phase"`),
      ).toBe(linked)
      expect(html.includes(`${versions}&amp;part=finalExplanation"`)).toBe(linked)
    },
  )

  it('explains both orders and the period', async () => {
    setup(teacher)
    expect(await page({ period: 'all' })).toContain(
      'What teachers changed most when they saved a new version. The items that the most different teachers changed come first. Edits from all time.',
    )
    setup(teacher)
    expect(await page({ by: 'edits', period: 'all' })).toContain(
      'The items changed in the most saved versions come first.',
    )
  })

  it('says so when there is nothing', async () => {
    setup(teacher, [])
    expect(await page()).toContain('No edits match. Try a longer period or fewer filters.')
  })

  it.each([
    ['a teacher', teacher, row, false],
    ['a teacher who edits another subject', otherEditor, row, false],
    ['a teacher with editing access', editor, row, true],
    ['the same, when only replaced versions are left', editor, { ...row, current: false }, false],
    ['a Site Administrator then', siteAdmin, { ...row, current: false }, true],
  ])(
    'links a row to its versions only for a reader of them: %s',
    async (_who, user, at, linked) => {
      setup(user, [at])
      const html = await page()
      expect(html).toContain(LABEL)
      expect(html.includes(`<a href="${VERSIONS}">${LABEL}</a>`)).toBe(linked)
      expect(html.includes('/versions')).toBe(linked)
    },
  )

  it('offers the CSV file to Site Administrators only', async () => {
    setup(editor)
    expect(await page()).not.toContain('Download as CSV')
    setup(siteAdmin)
    expect(await page()).toContain('Download as CSV')
  })

  it('stays while Discussions are off, without the tabs and the button that need them', async () => {
    const names = ['All discussions', 'Most discussed', 'Most edited', 'Start a discussion']
    const links = (html: string) => names.filter((name) => html.includes(`>${name}</a>`))
    setup(teacher)
    expect(links(await page())).toEqual(names)
    forumEnabled = false
    setup(teacher)
    expect(links(await page())).toEqual(['Most edited'])
    // The administrator too: Moderate discussions on Manage opens the list.
    setup(siteAdmin)
    expect(links(await page())).toEqual(['Most edited'])
  })
})

describe('the versions behind a row', () => {
  const versions = async (params: Record<string, string>) =>
    renderToStaticMarkup(await EditedVersionsPage({ searchParams: Promise.resolve(params) }))
  const about = { presentation: '30', release: '34', slide: '5' }
  const version = {
    id: 41,
    semver: '1.0.3',
    author: { id: 9, name: 'Wanjiru Otieno' },
    createdAt: '2026-12-23T22:00:00Z',
    changeTags: ['mistake', 'unclear'],
    changeNote: 'The unit was wrong.',
  }

  it('lists each version with its reason and note, read as the reader', async () => {
    const { find } = setup(editor, [row], [version])
    const html = await versions(about)
    expect(html).toContain(LABEL)
    expect(html).toContain('<a href="/admin/collections/deck-versions/41">v1.0.3</a>')
    for (const text of ['Wanjiru Otieno', 'Mistake, Unclear', 'The unit was wrong.'])
      expect(html).toContain(`<td>${text}</td>`)
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'deck-versions',
        overrideAccess: false,
        user: editor,
        where: { id: { in: [41] } },
      }),
    )
  })

  it('lists the versions of a lesson plan’s part', async () => {
    const { find } = setup(editor, [], [version], [planRow])
    const html = await versions({
      plan: '3',
      release: '12',
      lesson: 'ares:bio-10-1-3',
      part: 'Explain Phase',
    })
    expect(html).toContain('Versions that changed this part')
    expect(html).toContain('Only people who can edit this lesson plan see this page.')
    expect(html).toContain('<a href="/admin/collections/lesson-bundle-versions/41">v1.0.3</a>')
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'lesson-bundle-versions',
        overrideAccess: false,
        user: editor,
        where: { id: { in: [52, 50] } },
      }),
    )
  })

  it('is not found for a teacher, for no such slide, or without all three parts', async () => {
    setup(teacher, [row], [version])
    await expect(versions(about)).rejects.toThrow('not found')
    setup(editor, [])
    await expect(versions(about)).rejects.toThrow('not found')
    await expect(versions({ presentation: '30', slide: '5' })).rejects.toThrow('not found')
  })
})

describe('the CSV file', () => {
  const csv = async (rows: object[], planRows: object[] = [], planVersions?: object[]) => {
    const { payload, queries } = setup(siteAdmin, rows, [], planRows, planVersions)
    const text = await mostEditedCsv(payload, siteAdmin, editedView({ page: '2' }), {
      name: 'Alliance',
      code: 'ARES-S0035',
    })
    return { lines: text.split('\r\n'), queries }
  }

  it('has one line for each slide, with every row and not one page', async () => {
    const { lines, queries } = await csv([row])
    expect(lines).toEqual([
      'school name,ARES school code,level,subject,grade,lesson plan,unit ID,lesson number,lesson title,lesson ID,presentation,release,slide,part,different teachers,edits,mistake,unclear,too long,idea,newest edit',
      "Alliance,ARES-S0035,Slide,Biology,10,Cell Structure,bio-10-1,3,Root hair,bio-10-1-3,'=1+1,ares-content-v1:sha256:1,5,,2,3,1,2,0,0,2026-12-24",
      '',
    ])
    expect(queries.filter((query) => query.includes('LIMIT'))).toEqual([])
    // One for the slides and one for the lesson plans.
    expect(queries.filter((query) => query.includes('"edits"'))).toHaveLength(2)
  })

  it('has the parts of lesson plans after the slides, with no slide and no presentation', async () => {
    const { lines } = await csv(
      [row],
      [planRow, { ...planRow, part: 'slo' }, { ...planRow, part: 'lesson' }, planPartRow],
    )
    const counts = '2,3,1,2,0,0,2026-12-24'
    const release = 'ares-content-v1:sha256:1'
    const line = (level: string, lesson: string, part: string) =>
      `Alliance,ARES-S0035,${level},Biology,10,Cell Structure,bio-10-1,${lesson},,${release},,${part},${counts}`
    const lesson = '3,Root hair,bio-10-1-3'
    expect(lines.slice(2)).toEqual([
      line('phase', lesson, 'Explain Phase'),
      line('plan part', lesson, 'Specific learning outcomes'),
      line('plan part', lesson, 'Whole lesson'),
      line('plan part', ',,', 'Final explanation'),
      '',
    ])
  })

  it('names a lesson of a lesson plan as it was in the release, not as a later one has it', async () => {
    const at = (id: number, number: number, title: string, more: object = {}) => ({
      ...plan,
      id,
      lessons: [{ lessonId: 'bio-10-1-3', number, title }],
      ...more,
    })
    const official = at(90, 5, 'Renamed by ARES')
    const local = { lessonKeys: ['local:a'] }
    const noId = (id: number, title: string) => ({
      ...at(id, 3, title, local),
      lessons: [{ lessonId: null, number: 3, title }],
    })
    const title = async (...versions: object[]) => (await csv([], [planRow], versions)).lines[1]
    // The newest version counted is 52, and the release is 12.
    expect(await title(official, at(52, 3, 'Edited'), at(12, 3, 'First'))).toContain(
      ',bio-10-1,3,Edited,bio-10-1-3,',
    )
    // Those versions know the lesson only by a key from before its ARES ID.
    expect(await title({ ...official, ...local }, noId(52, 'Edited'), noId(12, 'First'))).toContain(
      ',bio-10-1,3,Edited,bio-10-1-3,',
    )
    // The lesson was removed in 52.
    expect(await title(official, { ...plan, id: 52, lessons: [] }, at(12, 3, 'First'))).toContain(
      ',bio-10-1,3,First,bio-10-1-3,',
    )
    // Both are deleted.
    expect(await title(official)).toContain(',bio-10-1,3,Renamed by ARES,bio-10-1-3,')
  })

  it('finds the lesson of a presentation from before lesson keys by its number', async () => {
    const { lines } = await csv([{ ...row, lesson_key: null }])
    expect(lines[1]).toContain(',bio-10-1,3,Root hair,bio-10-1-3,')
  })

  it.each([
    ['the plan has no such lesson', { lesson: '4' }, '4'],
    ['the plan is now another sub-strand', { substrand_id: '9.9' }, '3'],
    ['it is attached to no lesson', { lesson: null }, ''],
  ])('names no lesson by number when %s', async (_why, more, number) => {
    const { lines } = await csv([{ ...row, lesson_key: null, ...more }])
    expect(lines[1]).toContain(`,bio-10-1,${number},,,`)
  })

  it.each([
    ['its fingerprint', ['uid-0', 'ares-deck-v1:sha256:7', 'uid-8'], 'ares-deck-v1:sha256:7'],
    ['its own id, from before fingerprints', ['uid-0', 'uid-8'], 'uid-0'],
  ])('names a release that is deleted or has no fingerprint by %s', async (_by, keys, release) => {
    const { lines } = await csv([
      { ...row, semver: null, release_fingerprint: null, lineage_keys: keys },
    ])
    expect(lines[1]).toContain(`,'=1+1,${release},5,,`)
  })
})

it('gives nothing to a login that is not staff', async () => {
  const { payload, queries } = setup(teacher)
  for (const user of [null, { ...teacher, collection: 'school-devices' }])
    for (const section of [EDITED_SLIDES, EDITED_PLAN_PARTS])
      expect(await readMostEdited(payload, user, section, editedView({}))).toBeNull()
  expect(queries).toHaveLength(0)
})
