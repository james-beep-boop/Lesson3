/**
 * Issue 958 over the wire: the GETs that fill Manage panels when they are opened
 * (`endpoints/managePanels.ts`), and the Manage page reading those rows only for `?open=`.
 *
 *   401 not signed in · 403 a Teacher, with or without editing access · 404 unknown series or
 *   collection · 200 the caller's rows, for a Site Administrator and a Subject Administrator.
 *   The delete lists (`delete-rows`) are for a Site Administrator only: 403 for a Subject
 *   Administrator too.
 *
 * Issue 1046: the Presentations "Delete individual versions" list (read with SQL since then) still
 * refuses the same callers and lists a teacher's save, never the Official.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'

import type { CandidateRow } from '../../src/components/AdminDashboard/CandidateList'
import type { PlanRow } from '../../src/components/AdminDashboard/DeletePlansPanel'
import type { RemovedDocument } from '../../src/components/Manage/RemovedDocuments'
import { storeDeckSpec } from '../../src/decks/storage'
import { PREWARM_AFTER_COMMIT } from '../../src/jobs/prewarmDeckArtifacts'
import type { DeckVersion } from '../../src/payload-types'
import { clearLoginTargetBudget } from '../helpers/db'
import {
  MARK,
  createVersionFixture,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

/** A version number no other fixture uses, so the Manage page text can be searched for it. */
const SEMVER = '1.0.958'
let fx: RoleFixture
const tokens: Partial<Record<RoleKey, string>> = {}
let saveId: number
let deckId: number
let deckSaveId: number
let deckOfficialId: number

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as const) {
    await clearLoginTargetBudget(fx.payload, fx.users[role].email)
    tokens[role] = await login(fx.users[role].email, fx.password)
  }
  // A teacher's save: in both administrators' "Delete individual versions".
  saveId = (
    await createVersionFixture(fx.payload, {
      planId: fx.plan.id,
      subjectGradeId: fx.subjectGrade.id,
      semver: SEMVER,
      authorId: fx.users.editor.id,
    })
  ).id
  // A presentation whose lesson is not in the Official version: in "Documents without a lesson".
  deckId = (
    await fx.payload.create({
      collection: 'decks',
      depth: 0,
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: '99.1',
        lessonNumber: 1,
        lessonKey: `ares:${MARK}GONE`,
        title: `${MARK}Presentation without a lesson`,
        importFingerprint: `${MARK}without-a-lesson`,
      },
      overrideAccess: true,
    })
  ).id
  // The presentation's Official and a teacher's save: only the save is in "Delete individual versions".
  const deckVersion = async (semver: string, author?: number) =>
    (
      await fx.payload.create({
        collection: 'deck-versions',
        depth: 0,
        data: {
          deck: deckId,
          subjectGrade: fx.subjectGrade.id,
          semver,
          ...(author != null ? { author } : {}),
          spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
        },
        overrideAccess: true,
      })
    ).id
  deckOfficialId = await deckVersion('1.0.0')
  deckSaveId = await deckVersion(SEMVER, fx.users.editor.id)
  await fx.payload.update({
    collection: 'decks',
    id: deckId,
    data: { officialVersion: deckOfficialId },
    context: { [PREWARM_AFTER_COMMIT]: true },
    overrideAccess: true,
  })
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

const get = (path: string, role?: RoleKey) =>
  fetch(url(`/api/manage/${path}`), {
    headers: role ? { Authorization: `JWT ${tokens[role]}` } : {},
  })

const CLEANUP = 'version-cleanup?series=plans'
const CLEANUP_PRESENTATIONS = 'version-cleanup?series=presentations'
const REMOVED = 'removed-documents?collection=all'
const FIND = 'document-cleanup?view=find'
const DUPLICATES = 'document-cleanup?view=duplicates'
const DELETE_PLANS = 'delete-rows?series=plans'
const DELETE_PRESENTATIONS = 'delete-rows?series=presentations'

it('refuses anyone signed out, then anyone who is not an administrator', async () => {
  for (const path of [
    CLEANUP,
    CLEANUP_PRESENTATIONS,
    REMOVED,
    FIND,
    DUPLICATES,
    'version-cleanup',
    'removed-documents?collection=x',
  ]) {
    expect((await get(path)).status, path).toBe(401)
    expect((await get(path, 'teacher')).status, path).toBe(403)
    expect((await get(path, 'editor')).status, path).toBe(403)
  }
})

it('gives the delete lists to a Site Administrator only', async () => {
  for (const path of [DELETE_PLANS, DELETE_PRESENTATIONS, 'delete-rows?series=x']) {
    expect((await get(path)).status, path).toBe(401)
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
      expect((await get(path, role)).status, `${path} as ${role}`).toBe(403)
    }
  }

  const plans = await get(DELETE_PLANS, 'siteAdmin')
  expect(plans.status).toBe(200)
  expect(plans.headers.get('cache-control')).toContain('no-store')
  const planRows = ((await plans.json()) as { rows: PlanRow[] }).rows
  expect(planRows.some((row) => row.id === fx.plan.id)).toBe(true)

  const decks = await get(DELETE_PRESENTATIONS, 'siteAdmin')
  expect(decks.status).toBe(200)
  const deckRows = ((await decks.json()) as { rows: PlanRow[] }).rows
  expect(deckRows.find((row) => row.id === deckId)).toMatchObject({
    substrandName: `Lesson 1 · ${MARK}Presentation without a lesson`,
    substrandId: '99.1',
  })
})

it('answers 404 for an unknown series or collection', async () => {
  for (const path of [
    'version-cleanup',
    'version-cleanup?series=lesson-plans',
    'removed-documents',
    'removed-documents?collection=lesson-plans',
    'document-cleanup?view=unknown',
    'delete-rows',
    'delete-rows?series=deck-versions',
  ]) {
    expect((await get(path, 'siteAdmin')).status, path).toBe(404)
  }
})

it('lists each administrator’s rows, never cached', async () => {
  for (const role of ['siteAdmin', 'subjectAdmin'] as const) {
    const cleanup = await get(CLEANUP, role)
    expect(cleanup.status).toBe(200)
    expect(cleanup.headers.get('cache-control')).toContain('no-store')
    const rows = ((await cleanup.json()) as { rows: CandidateRow[] }).rows
    expect(rows.find((row) => row.id === saveId)).toMatchObject({
      semver: SEMVER,
      authorName: fx.users.editor.name,
      canDelete: true,
      isOfficial: false,
    })
    expect(
      rows.some((row) => row.id === fx.version.id),
      'never the Official',
    ).toBe(false)

    const presentations = await get(CLEANUP_PRESENTATIONS, role)
    expect(presentations.status).toBe(200)
    expect(presentations.headers.get('cache-control')).toContain('no-store')
    const deckRows = ((await presentations.json()) as { rows: CandidateRow[] }).rows
    expect(deckRows.find((row) => row.id === deckSaveId)).toMatchObject({
      semver: SEMVER,
      label: expect.stringMatching(/^Lesson 1 · /),
      sgLabel: fx.subjectGrade.displayName,
      authorName: fx.users.editor.name,
      officialVersionId: deckOfficialId,
      canDelete: true,
      isOfficial: false,
    })
    expect(
      deckRows.some((row) => row.id === deckOfficialId),
      'never the presentation’s Official',
    ).toBe(false)

    const removed = await get(REMOVED, role)
    expect(removed.status).toBe(200)
    const documents = ((await removed.json()) as { rows: RemovedDocument[] }).rows
    expect(documents.find((row) => row.id === deckId)).toMatchObject({
      collection: 'decks',
      planId: fx.plan.id,
      lessonRemoved: false,
    })
  }
  const files = await get('removed-documents?collection=supporting-files', 'siteAdmin')
  expect(files.status).toBe(200)
  const fileRows = ((await files.json()) as { rows: RemovedDocument[] }).rows
  expect(fileRows.some((row) => row.id === deckId)).toBe(false)
})

it('reads the rows on the Manage page only when the request opens their panel', async () => {
  const manage = async (query: string) => {
    const response = await fetch(url(`/manage${query}`), {
      headers: { Cookie: `payload-token=${tokens.siteAdmin}` },
    })
    expect(response.status).toBe(200)
    return response.text()
  }
  const closed = await manage('')
  expect(closed).toContain('Delete individual versions')
  expect(closed).not.toContain(`Version ${SEMVER}`)
  expect(closed).not.toContain('Lesson no longer matches')
  // Neither delete list's rows, rendered or as the page's component data: only those rows carry
  // a `substrandName` (`DeletePlansPanel.PlanRow`).
  expect(closed).not.toContain('substrandName')

  const open = await manage('?open=plans.versions,presentations')
  expect(open).toContain(`Version ${SEMVER}`)
  expect(open).not.toContain('Lesson no longer matches')
  const unlinked = await manage('?open=other-files.unlinked')
  expect(unlinked).toContain('Lesson no longer matches')
  expect(unlinked).not.toContain('href="/admin/collections/supporting-files"')
  expect(open).not.toContain('substrandName')

  const deleting = await manage('?open=presentations.delete')
  expect(deleting).toContain('substrandName')
  // Strands start closed (issue 1144), so the server renders the strand's row, not its plan's
  // checkbox: the plan line appears only once the strand is opened in the browser.
  expect(deleting).toContain('Strand 99')
  expect(deleting).not.toContain(`Select Lesson 1 · ${MARK}Presentation without a lesson`)
})
