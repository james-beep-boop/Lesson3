/**
 * The browser-free parts of the page benchmark (scripts/bench-pages.mjs → scripts/lib/benchPages.mjs,
 * issue 948): the median, which log lines count for this run, what each user type should get from
 * each page, which plan each account's version edit page uses, which Manage panels each account opens
 * (issue 958), and the Upload ARES files answers that reveal the password box.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  MANAGE_PANELS,
  REPLACING_ANSWER,
  editScope,
  expectedOutcome,
  heaviestPlan,
  median,
  outcomeError,
  panelRowCount,
  panelTriggerId,
  panelsFor,
  parseQueryCounts,
} from '../../scripts/lib/benchPages.mjs'
import {
  PANEL_IDS,
  managePanelAnchor,
  withAncestors,
  type PanelId,
} from '../../src/components/Manage/panelState'

describe('median', () => {
  it('takes the middle value of an odd count', () => {
    expect(median([50, 10, 20])).toBe(20)
    expect(median([7])).toBe(7)
  })

  it('averages the middle two of an even count', () => {
    expect(median([10, 20, 50, 60])).toBe(35)
    expect(median([60, 10])).toBe(35)
  })
})

describe('parseQueryCounts', () => {
  const line = (benchId: string | undefined, queries: number) =>
    `[12:00:00] INFO: ${JSON.stringify({ level: 30, msg: 'query count', queries, ...(benchId ? { benchId } : {}) })}`

  it("keeps only this run's requests, never an earlier run's in the same log", () => {
    const log = [
      line('aaaa1111-siteAdmin-lessons-1', 40),
      line('bbbb2222-siteAdmin-lessons-1', 12),
      line(undefined, 99),
      'a line that mentions "query count" but is not JSON {',
      line('bbbb2222-teacher-usage-2', 3),
    ].join('\n')
    const counts = parseQueryCounts(log, 'bbbb2222')
    expect([...counts]).toEqual([
      ['bbbb2222-siteAdmin-lessons-1', 12],
      ['bbbb2222-teacher-usage-2', 3],
    ])
    expect(parseQueryCounts(log, 'cccc3333').size).toBe(0)
  })
})

describe('expected answers per user type', () => {
  const ok = (status: number, location: string | null = null) => ({ status, location })

  it('fails a page a user type should open when it does not answer 200', () => {
    for (const [user, page, run] of [
      ['teacher', 'discussions', ok(404)],
      ['siteAdmin', 'manage', ok(307, '/admin/unauthorized')],
      ['editor', 'version-edit', ok(500)],
      ['subjectAdmin', 'usage', ok(403)],
      ['siteAdmin', 'lessons', ok(307, '/login')],
    ] as const)
      expect(outcomeError(user, page, [ok(200), run, ok(200)]), `${user} ${page}`).toBeDefined()
  })

  it('passes 200 everywhere it should', () => {
    for (const user of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'])
      for (const page of ['lessons', 'lesson', 'lesson-decks', 'messages', 'discussions', 'guide'])
        expect(outcomeError(user, page, [ok(200), ok(200)])).toBeUndefined()
    expect(outcomeError('siteAdmin', 'usage', [ok(200)])).toBeUndefined()
    expect(outcomeError('subjectAdmin', 'version-edit', [ok(200)])).toBeUndefined()
  })

  it('expects 403 for the usage report without administrator access', () => {
    expect(expectedOutcome('editor', 'usage')).toEqual({ status: 403 })
    expect(outcomeError('teacher', 'usage', [ok(403)])).toBeUndefined()
    expect(outcomeError('editor', 'usage', [ok(200)])).toBeDefined()
  })

  it('expects a Teacher to be sent away from Manage and the version edit page, not to sign-in', () => {
    expect(outcomeError('teacher', 'manage', [ok(307, '/admin/unauthorized')])).toBeUndefined()
    expect(outcomeError('teacher', 'version-edit', [ok(303, 'http://x/')])).toBeUndefined()
    expect(outcomeError('teacher', 'manage', [ok(200)])).toBeDefined()
    expect(outcomeError('teacher', 'manage', [ok(307, '/login?next=/admin')])).toBeDefined()
    expect(outcomeError('teacher', 'version-edit', [ok(307, null)])).toBeDefined()
  })
})

describe('the version edit page each account opens', () => {
  // Grade 10 is sg 1, Grade 12 is sg 3; plan 9 (Grade 12) has the most presentations overall.
  const plans = [
    { id: 1, subjectGrade: 1, officialVersion: 101 },
    { id: 2, subjectGrade: 1, officialVersion: 102 },
    { id: 5, subjectGrade: 2, officialVersion: 105 },
    { id: 8, subjectGrade: 3, officialVersion: 108 },
    { id: 9, subjectGrade: 3, officialVersion: 109 },
  ]
  const deckCount = new Map([
    [1, 10],
    [2, 10],
    [5, 11],
    [8, 12],
    [9, 12],
  ])

  it('is the heaviest plan overall (ties: newest) for a Site administrator', () => {
    const scope = editScope({ roles: ['siteAdmin'], assignments: [] })
    expect(heaviestPlan(plans, deckCount, scope)?.id).toBe(9)
  })

  it("stays inside a Subject administrator's or editor's own subject-grades", () => {
    const subjectAdmin = { assignments: [{ subjectGrade: 1, role: 'subjectAdmin' }] }
    expect(heaviestPlan(plans, deckCount, editScope(subjectAdmin))?.id).toBe(2)
    const editor = {
      assignments: [
        { subjectGrade: { id: 2 }, role: 'editor' },
        { subjectGrade: { id: 1 }, role: 'editor' },
      ],
    }
    expect(heaviestPlan(plans, deckCount, editScope(editor))?.id).toBe(5)
  })

  it('finds nothing for someone with no editing access', () => {
    expect(heaviestPlan(plans, deckCount, editScope({ assignments: [] }))).toBeUndefined()
  })
})

describe('Upload ARES files answers that show the password box', () => {
  it('matches both replacing answers the form offers, and nothing else', () => {
    const form = readFileSync('src/app/(frontend)/ares-upload/UploadForm.tsx', 'utf8')
    for (const label of ['Replace (start again at 1.0.0)', 'Update them']) {
      expect(form).toContain(`'${label}'`)
      expect(label).toMatch(REPLACING_ANSWER)
    }
    for (const label of ['Add as a new version', "Don't update these"]) {
      expect(form).toContain(label)
      expect(label).not.toMatch(REPLACING_ANSWER)
    }
  })
})

describe('the Manage panels each account opens (issue 958)', () => {
  it('times every panel that reads its rows when opened, as a Site administrator', () => {
    expect(panelsFor('siteAdmin').map(({ path }) => path)).toEqual([
      '/api/manage/version-cleanup?series=plans',
      '/api/manage/delete-rows?series=plans',
      '/api/manage/removed-documents?collection=decks',
      '/api/manage/version-cleanup?series=presentations',
      '/api/manage/delete-rows?series=presentations',
      '/api/manage/removed-documents?collection=supporting-files',
      '/api/replaced-items',
    ])
  })

  it('gives a Subject administrator only the panels Manage shows them, and Teachers none', () => {
    expect(panelsFor('subjectAdmin').map(({ key }) => key)).toEqual([
      'plan-versions',
      'presentation-removed',
      'presentation-versions',
      'files-removed',
    ])
    expect(panelsFor('editor')).toEqual([])
    expect(panelsFor('teacher')).toEqual([])
  })

  it('expects each panel to answer 200 for the accounts that open it', () => {
    for (const panel of MANAGE_PANELS)
      for (const user of panel.users)
        expect(expectedOutcome(user, panel.key)).toEqual({ status: 200 })
  })

  it('presses the real disclosure buttons, parent first, to open each panel', () => {
    for (const panel of MANAGE_PANELS) {
      const target = panel.open.at(-1) ?? ''
      // Exactly the panel and its ancestors, in the order the page nests them.
      expect(panel.open, panel.key).toEqual(withAncestors([target]))
      for (const id of panel.open) {
        expect(PANEL_IDS, panel.key).toContain(id)
        expect(panelTriggerId(id), panel.key).toBe(managePanelAnchor(id as PanelId))
      }
    }
  })

  it('counts the rows a panel answered with', () => {
    expect(panelRowCount({ rows: [{}, {}] })).toBe(2)
    expect(panelRowCount({ items: [{}] })).toBe(1)
    expect(panelRowCount({ rows: [] })).toBe(0)
    expect(panelRowCount({ errors: [{ message: 'Forbidden' }] })).toBeUndefined()
    expect(panelRowCount(null)).toBeUndefined()
  })
})
