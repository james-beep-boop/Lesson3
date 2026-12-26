/**
 * Most edited over the wire (issue 1295): who may download the CSV file, who gets a link to the
 * versions behind a row, who may ask for the next version number, who sees the reasons in a
 * presentation's version history, and the limits on the reason a save sends. Counting and the backfill:
 * `tests/int/mostEdited.int.spec.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { createUserVerified, MARK, setupRoleFixture, withForumOff } from '../helpers/fixtures'
import type { RoleFixture, RoleKey } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const CSV = '/api/discussion-topics/most-edited.csv'
const NOTE = 'A note only readers of the version see.'
const HEADER =
  'school name,ARES school code,level,subject,grade,lesson plan,unit ID,lesson number,' +
  'lesson title,lesson ID,presentation,release,slide,different teachers,edits,mistake,unclear,' +
  'too long,idea,newest edit'

let fx: RoleFixture
/** `otherGrade`: a teacher with editing access in another grade only. */
type Reader = RoleKey | 'otherGrade'
const token: Partial<Record<Reader, string>> = {}
let imported: number
let edited: number
/** The page of versions behind the one row this suite makes. */
let versionsPath: string

const get = (path: string, role?: Reader) =>
  fetch(url(path), {
    redirect: 'manual',
    headers: role
      ? { Authorization: `JWT ${token[role]}`, Cookie: `payload-token=${token[role]}` }
      : {},
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as const)
    token[role] = await login(fx.users[role].email, fx.password)
  const otherGrade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const outside = await createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}most-edited-outside@example.com`,
    name: `${MARK}Teacher outside this grade`,
    password: fx.password,
    assignments: [{ subjectGrade: otherGrade.id, role: 'editor' }],
  })
  token.otherGrade = await login(outside.email, fx.password)
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: '=1+1',
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: `${MARK}most-edited-http`,
    },
  })
  const version = async (data: Partial<DeckVersion> & { semver: string }) =>
    (
      await fx.payload.create({
        collection: 'deck-versions',
        data: {
          deck: deck.id,
          subjectGrade: fx.subjectGrade.id,
          spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
          ...data,
        },
      })
    ).id
  imported = await version({ semver: '1.0.0' })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: imported },
  })
  edited = await version({
    semver: '1.0.1',
    author: fx.users.editor.id,
    sourceVersion: imported,
    changedSlides: [2],
    releaseBase: imported,
    changeTags: ['mistake'],
    changeNote: NOTE,
  })
  versionsPath = `/discuss/most-edited/versions?presentation=${deck.id}&release=${imported}&slide=2`
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('the CSV file', () => {
  it('refuses an anonymous caller (401) and every role but the Site Administrator (403)', async () => {
    expect((await get(CSV)).status).toBe(401)
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const)
      expect((await get(CSV, role)).status, role).toBe(403)
  })

  it('gives the Site Administrator the agreed columns, with no formula and no note', async () => {
    const response = await get(`${CSV}?period=all&subject=${fx.subject.id}`, 'siteAdmin')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/^text\/csv/)
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="content-manager-most-edited-[A-Za-z0-9-]+-\d{4}-\d{2}-\d{2}\.csv"$/,
    )
    const text = await response.text()
    const [header, row, ...rest] = text.split('\r\n')
    expect(header).toBe(HEADER)
    expect(row).toContain(`,Slide,${MARK}Biology,12,`)
    // This import has no fingerprint, so its own worldwide id names the release.
    const { uid } = await fx.payload.findByID({ collection: 'deck-versions', id: imported })
    expect(uid).toBeTruthy()
    expect(row).toMatch(new RegExp(`,'=1\\+1,${uid},2,1,1,1,0,0,0,\\d{4}-\\d{2}-\\d{2}$`))
    expect(rest).toEqual([''])
    expect(text).not.toContain(NOTE)
  })

  it('works while Discussions are off, as the page does', async () => {
    await withForumOff(fx.payload, async () => {
      expect((await get(CSV, 'siteAdmin')).status).toBe(200)
      expect((await get('/discuss/most-edited', 'teacher')).status).toBe(200)
    })
  })
})

describe('the page', () => {
  const page = `/discuss/most-edited?period=all&subject=`

  it('shows a teacher the row without a link, a version or a note', async () => {
    const response = await get(`${page}${fx.subject.id}`, 'teacher')
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('Lesson 1 · Slide 2 · v1.0.0')
    expect(html).not.toContain('/discuss/most-edited/versions')
    expect(html).not.toContain(`/deck-versions/${edited}`)
    expect(html).not.toContain(NOTE)
    expect((await get(versionsPath, 'teacher')).status).toBe(404)
  })

  it('links a reader of the versions to them, where the note is', async () => {
    const html = await (await get(`${page}${fx.subject.id}`, 'editor')).text()
    expect(html).toContain('/discuss/most-edited/versions')
    expect(html).not.toContain(NOTE)
    const versions = await get(versionsPath, 'editor')
    expect(versions.status).toBe(200)
    const list = await versions.text()
    expect(list).toContain(`/admin/collections/deck-versions/${edited}`)
    expect(list).toContain(NOTE)
  })
})

describe("a presentation's version history", () => {
  const path = () => `/admin/collections/deck-versions/${imported}`

  it('has the reason and note for a reader of that version, and for no one else', async () => {
    const editorPage = await get(path(), 'editor')
    expect(editorPage.status).toBe(200)
    expect(await editorPage.text()).toContain(NOTE)
    // Can open the Official version this page shows, but not the version with the note.
    const outsidePage = await get(path(), 'otherGrade')
    expect(outsidePage.status).toBe(200)
    expect(await outsidePage.text()).not.toContain(NOTE)
  }, 60_000)

  it('is closed to a teacher without editing access, as every admin page is', async () => {
    const response = await get(path(), 'teacher')
    expect(response.status).toBe(307)
    expect(new URL(response.headers.get('location')!, url('/')).pathname).toBe(
      '/admin/unauthorized',
    )
    expect(await response.text()).not.toContain(NOTE)
  }, 60_000)
})

describe('the next version number', () => {
  const next = (id: number, role?: RoleKey) => get(`/api/deck-versions/${id}/next-version`, role)

  it('is for those who may save the version', async () => {
    expect((await next(imported)).status).toBe(401)
    expect((await next(imported, 'teacher')).status).toBe(403)
    // A version the teacher cannot open, and one that does not exist, look the same.
    expect((await next(edited, 'teacher')).status).toBe(404)
    expect((await next(2_000_000_000, 'editor')).status).toBe(404)
    for (const role of ['editor', 'subjectAdmin', 'siteAdmin'] as const) {
      const response = await next(imported, role)
      expect(response.status, role).toBe(200)
      expect(await response.json()).toEqual({ semver: '1.0.2' })
    }
  })
})

describe('the reason a save sends', () => {
  const save = async (reason: [string, string][]) => {
    const source = (await fx.payload.findByID({
      collection: 'deck-versions',
      id: imported,
      depth: 0,
    })) as DeckVersion
    const slides = source.spec!.slides!.map((slide, index) =>
      index === 0 ? { ...slide, title: 'Cells up close' } : slide,
    )
    const body = new FormData()
    body.set('data', JSON.stringify({ ...source, spec: { ...source.spec, slides } }))
    for (const [name, value] of reason) body.append(name, value)
    return fetch(url(`/api/deck-versions/${imported}/save-as-new`), {
      method: 'POST',
      headers: { Authorization: `JWT ${token.editor}` },
      body,
    })
  }
  const versions = async () =>
    (
      await fx.payload.count({
        collection: 'deck-versions',
        where: { sourceVersion: { equals: imported } },
      })
    ).totalDocs

  it('is refused (400) with an unknown tag, too many tags or a note that is too long', async () => {
    const before = await versions()
    const tags = ['mistake', 'unclear', 'too-long', 'idea']
    for (const reason of [
      [['changeTags', 'boring']],
      tags.map((tag) => ['changeTags', tag]),
      [['changeNote', 'x'.repeat(501)]],
    ] as [string, string][][])
      expect((await save(reason)).status, JSON.stringify(reason).slice(0, 60)).toBe(400)
    expect(await versions()).toBe(before)
  }, 120_000)

  it('is stored with the version, and the client cannot choose the slides or the release', async () => {
    const response = await save([
      ['changeTags', 'unclear'],
      ['changeNote', 'Too many words.'],
      ['changedSlides', '9'],
      ['releaseBase', String(edited)],
    ])
    const result = await response.json()
    expect(response.status, JSON.stringify(result)).toBe(200)
    const saved = await fx.payload.findByID({
      collection: 'deck-versions',
      id: result.id,
      depth: 0,
    })
    expect(saved).toMatchObject({
      changedSlides: [1],
      releaseBase: imported,
      changeTags: ['unclear'],
      changeNote: 'Too many words.',
    })
  }, 120_000)
})
