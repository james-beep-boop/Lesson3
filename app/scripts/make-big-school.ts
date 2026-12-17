/**
 * Build "a school after two years" on a NEW, EMPTY, THROWAWAY database, so slow pages show up before
 * teachers find them (issue 947). Exact commands: docs/TESTING.md → "Big-school test data".
 *
 *   NODE_ENV=production npx payload migrate
 *   NODE_ENV=production npx payload run scripts/make-big-school.ts -- [--grades 10,11,12]
 *     [--units 67] [--lessons 728] [--picture-mb 0.05] [--seed big-school]
 *
 * What it makes, in order:
 *   1. Lesson plans and presentations for each grade (`make-full-grade.ts --grade N --quick-checks`,
 *      imported with the folder import, as `import-lessons.ts --yes` does), with a Quick Check and an
 *      answer key for every lesson.
 *   2. People: one Site administrator, one Subject administrator per subject-grade, 150 Teachers, a
 *      third of them with editing access in one subject-grade.
 *   3. History: for every third plan and every third presentation, five more saved versions, the
 *      third of which becomes Official. Then three private drafts for each Teacher with editing access.
 *   4. Usage counts for 104 weeks, forum topics with replies, and messages.
 * It prints the counts and how long each step took.
 *
 * Writes go through the Local API with `overrideAccess: true`, as the app's own save paths do, so the
 * collection hooks run. The forum and messages use the trusted system path (no `req.user`, author
 * given), as tests/helpers do. Usage counts use the app's own counting statement (`addCounts`).
 *
 * ⚑ It refuses to run unless NODE_ENV is production (so Payload changes no tables before the check)
 * and the database has no accounts and no lesson plans. Every account it makes shares one password,
 * BIG_SCHOOL_PASSWORD or a random one, printed at the end.
 */
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import config from '@payload-config'
import { createLocalReq, getPayload, type Payload } from 'payload'

import { importLessons } from '../src/ingest/importLessons'
import { nextLessonKeys } from '../src/lib/derivedDocumentSave'
import { lessonAttachmentSelect, type DocumentSnapshot } from '../src/lib/derivedLessonEffects'
import { capture, start } from '../src/lib/editRecovery/kernel'
import { CAPTURE_SCHEMA_VERSION } from '../src/lib/editRecovery/provenance'
import { relId } from '../src/lib/relId'
import { nextSemverForPlan } from '../src/lib/semver'
import { stripIds } from '../src/lib/stripIds'
import { poolDb } from '../src/lib/txDb'
import {
  addCounts,
  countKey,
  lessonKeyAt,
  planKeyOf,
  usageWeek,
  type UsageAction,
} from '../src/lib/usageCounts'
import { DROP_KEYS } from '../src/lib/versionContent'
import { deckSeries, planSeries, type VersionSeries } from '../src/lib/versionSeries'
import type { User } from '../src/payload-types'
import { createUserVerified } from '../tests/helpers/fixtures'
import {
  BIG_SCHOOL_EMAIL_DOMAIN,
  bigSchoolModeRefusal,
  bigSchoolRefusal,
  pastWeeks,
  pick,
} from './lib/bigSchool'
import { makeFullGrade } from './make-full-grade'

const TEACHERS = 150
const SAVED_VERSIONS = 5
const OFFICIAL_AT = 3
const DRAFTS_PER_EDITOR = 3
const WEEKS = 104
const TOPICS = 200
const REPLIES = 10
const MESSAGES = 500

type Doc = Record<string, unknown> & { id: number }

const timings: [string, number][] = []
async function step<T>(name: string, work: () => Promise<T>): Promise<T> {
  const began = performance.now()
  console.log(`make-big-school: ${name}…`)
  const result = await work()
  timings.push([name, performance.now() - began])
  return result
}

/** A visible prose change, so each saved version differs from the one it was saved from. */
function edit(series: VersionSeries, version: Doc, change: number): Doc {
  const copy = structuredClone(version)
  if (series === planSeries) {
    const lessons = copy.lessons as { teacherReflection?: string | null }[]
    const lesson = lessons[change % lessons.length]
    lesson.teacherReflection = `${lesson.teacherReflection ?? ''}\nChange ${change}.`.trim()
  } else {
    const spec = copy.spec as { lesson_oneliner?: string | null }
    spec.lesson_oneliner = `${spec.lesson_oneliner ?? ''} (change ${change})`
  }
  return copy
}

async function run(payload: Payload, options: Options) {
  const password = process.env.BIG_SCHOOL_PASSWORD || randomBytes(12).toString('base64url')

  // ── 1. Plans, presentations and supporting files ──────────────────────────────────────────────
  const work = await mkdtemp(join(tmpdir(), 'big-school-'))
  try {
    for (const grade of options.grades) {
      await step(`grade ${grade}: generate and import`, async () => {
        const out = join(work, `grade-${grade}`)
        await makeFullGrade({
          out,
          units: options.units,
          lessons: options.lessons,
          pictureMb: options.pictureMb,
          seed: `${options.seed}-${grade}`,
          grade,
          quickChecks: true,
        })
        const lines: string[] = []
        const code = await importLessons(payload, out, {
          yes: true,
          print: (line) => lines.push(line),
          ask: async () => false,
        })
        if (code !== 0)
          throw new Error(`the Grade ${grade} import stopped (exit ${code}):\n${lines.join('\n')}`)
        await rm(out, { recursive: true, force: true })
      })
    }
  } finally {
    await rm(work, { recursive: true, force: true })
  }

  // ── 2. People ─────────────────────────────────────────────────────────────────────────────────
  const { docs: subjectGrades } = await payload.find({
    collection: 'subject-grades',
    sort: 'id',
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  const people = await step('people', async () => {
    const make = (key: string, name: string, extra: Partial<User> = {}) =>
      createUserVerified(payload, {
        ...extra,
        name,
        email: `${key}@${BIG_SCHOOL_EMAIL_DOMAIN}`,
        password,
      })
    // The first account of a database becomes its Site administrator; make that this one.
    const siteAdmin = await make('siteadmin', 'Site Administrator', { roles: ['siteAdmin'] })
    const teachers: User[] = []
    const editors = new Map<number, User[]>(subjectGrades.map(({ id }) => [id, []]))
    for (let index = 0; index < TEACHERS; index++) {
      const number = String(index + 1).padStart(3, '0')
      // Every third Teacher has editing access in one subject-grade, taken in turn.
      const subjectGrade =
        index % 3 === 0 ? subjectGrades[(index / 3) % subjectGrades.length] : null
      const teacher = await make(`teacher${number}`, `Teacher ${number}`, {
        assignments: subjectGrade ? [{ subjectGrade: subjectGrade.id, role: 'editor' }] : [],
      })
      teachers.push(teacher)
      if (subjectGrade) editors.get(subjectGrade.id)!.push(teacher)
    }
    // After the Teachers: a new Subject administrator demotes an earlier one in the same subject-grade.
    const subjectAdmins = new Map<number, User>()
    for (const { id, grade } of subjectGrades) {
      subjectAdmins.set(
        id,
        await make(`subjectadmin${grade}`, `Subject Administrator Grade ${grade}`, {
          assignments: [{ subjectGrade: id, role: 'subjectAdmin' }],
        }),
      )
    }
    return { siteAdmin, teachers, editors, subjectAdmins }
  })
  const everyone = [people.siteAdmin, ...people.subjectAdmins.values(), ...people.teachers]

  // ── 3. History: saved versions, Official changes, private drafts ──────────────────────────────
  // As `saveVersionEndpoint` writes a save and `promoteVersionEndpoint` moves the pointer, without
  // the request-only parts (form parsing, field split, locks and the caller re-checks).
  async function addHistory(series: VersionSeries) {
    const { docs: parents } = await payload.find({
      collection: series.parent,
      sort: 'id',
      pagination: false,
      depth: 0,
      select: { officialVersion: true },
      overrideAccess: true,
    })
    for (const [index, parent] of parents.entries()) {
      if (index % 3 !== 0) continue
      const officialId = relId(parent.officialVersion)
      if (officialId == null)
        throw new Error(`${series.label} ${parent.id} has no Official version`)
      let previous = (await payload.findByID({
        collection: series.versions,
        id: officialId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Doc
      for (let change = 1; change <= SAVED_VERSIONS; change++) {
        const subjectGrade = relId(previous.subjectGrade)!
        const editors = people.editors.get(subjectGrade) ?? []
        const author =
          change % 2 && editors.length
            ? editors[pick(`${series.label}${parent.id}/${change}`, editors.length)]
            : people.subjectAdmins.get(subjectGrade)!
        const merged = edit(series, previous, change)
        const round = (previous.round as number | null) ?? 1
        previous = (await payload.create({
          collection: series.versions,
          data: {
            ...(stripIds(
              Object.fromEntries(Object.entries(merged).filter(([key]) => !DROP_KEYS.has(key))),
            ) as Doc),
            [series.parentKey]: parent.id,
            subjectGrade,
            round,
            semver: await nextSemverForPlan(payload, parent.id, undefined, series, round),
            sourceVersion: previous.id,
            ...(series === planSeries
              ? {
                  lessonKeys: nextLessonKeys(
                    previous as DocumentSnapshot,
                    merged as DocumentSnapshot,
                  ),
                }
              : {}),
            author: author.id,
          } as never,
          depth: 0,
          overrideAccess: true,
        })) as unknown as Doc
        if (change === OFFICIAL_AT) {
          await payload.update({
            collection: series.parent,
            id: parent.id,
            data: { officialVersion: previous.id } as never,
            depth: 0,
            overrideAccess: true,
          })
        }
      }
    }
  }
  await step('saved versions of lesson plans', () => addHistory(planSeries))
  await step('saved versions of presentations', () => addHistory(deckSeries))

  await step('private drafts', async () => {
    const req = await createLocalReq({}, payload)
    const versionIds = async (series: VersionSeries, subjectGrade: number) => {
      const { docs } = await payload.find({
        collection: series.versions,
        where: { subjectGrade: { equals: subjectGrade } },
        sort: 'id',
        pagination: false,
        depth: 0,
        select: {},
        overrideAccess: true,
      })
      if (!docs.length)
        throw new Error(`no ${series.label} versions in subject-grade ${subjectGrade}`)
      return docs.map(({ id }) => id)
    }
    for (const [subjectGrade, editors] of people.editors) {
      const ids = new Map<VersionSeries, number[]>([
        [planSeries, await versionIds(planSeries, subjectGrade)],
        [deckSeries, await versionIds(deckSeries, subjectGrade)],
      ])
      for (const [index, editor] of editors.entries()) {
        for (let draft = 0; draft < DRAFTS_PER_EDITOR; draft++) {
          // Two plan drafts and one presentation draft each, on versions of their subject-grade.
          const series = draft < 2 ? planSeries : deckSeries
          const choices = ids.get(series)!
          const version = (await payload.findByID({
            collection: series.versions,
            id: choices[(index * DRAFTS_PER_EDITOR + draft) % choices.length],
            depth: 0,
            overrideAccess: true,
          })) as unknown as Doc
          const source = { sourceVersionId: version.id, collection: series.versions }
          const started = await start(req, {
            ...source,
            userId: editor.id,
            lessonPlanId: series === planSeries ? relId(version.lessonPlan)! : undefined,
            sourceUpdatedAt: new Date(String(version.updatedAt)).toISOString(),
            schemaVersion: CAPTURE_SCHEMA_VERSION,
          })
          if (!started.ok) throw new Error(`draft refused: ${started.reason}`)
          const captured = await capture(req, {
            ...source,
            userId: editor.id,
            generation: started.token.generation,
            expectedRevision: started.token.revision,
            formDocument: edit(series, version, 100 + draft),
          })
          if (!captured.ok) throw new Error(`draft not saved: ${captured.reason}`)
        }
      }
    }
  })

  // ── 4. Usage, forum, messages ─────────────────────────────────────────────────────────────────
  await step(`usage counts for ${WEEKS} weeks`, async () => {
    const weeks = pastWeeks(new Date(), WEEKS, usageWeek)
    const { docs: plans } = await payload.find({
      collection: 'lesson-plans',
      sort: 'id',
      pagination: false,
      depth: 0,
      select: { aresUnitId: true, subjectGrade: true, officialVersion: true },
      overrideAccess: true,
    })
    const { docs: versions } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { id: { in: plans.map((plan) => relId(plan.officialVersion)!) } },
      pagination: false,
      depth: 0,
      select: lessonAttachmentSelect,
      overrideAccess: true,
    })
    const lessonsOf = new Map(versions.map((version) => [version.id, version]))
    type Scope = { subjectGrade: number | null; planKey: string | null; lessonKey: string | null }
    const rows: Parameters<typeof addCounts>[1] = []
    const add = (action: UsageAction | 'counting-started', week: string, scope: Scope, n: number) =>
      rows.push({ ...scope, key: countKey({ action, week, ...scope }), week, action, count: n })
    const school = { subjectGrade: null, planKey: null, lessonKey: null }
    add('counting-started', weeks.at(-1)!, school, 0)
    for (const week of weeks) {
      add('sign-in', week, school, 40 + pick(`sign-in${week}`, 200))
      for (const plan of plans) {
        const planScope = {
          subjectGrade: relId(plan.subjectGrade),
          planKey: planKeyOf(plan),
          lessonKey: null,
        }
        for (const action of ['plan-opened', 'download-word', 'download-pdf'] as const)
          add(action, week, planScope, 1 + pick(`${action}${plan.id}${week}`, 12))
        const version = lessonsOf.get(relId(plan.officialVersion)!) as DocumentSnapshot
        for (const { number } of version.lessons ?? []) {
          // Each lesson is taught in about one week of four.
          if (pick(`${plan.id}/${number}${week}`, 4)) continue
          const lessonScope = { ...planScope, lessonKey: lessonKeyAt(version, number) }
          for (const action of ['lesson-opened', 'presentation-viewed'] as const)
            add(action, week, lessonScope, 1 + pick(`${action}${plan.id}/${number}${week}`, 30))
          add('download-quick-check', week, lessonScope, 1 + pick(`qc${plan.id}${week}`, 3))
        }
      }
    }
    for (let first = 0; first < rows.length; first += 2_000)
      await addCounts(poolDb(payload), rows.slice(first, first + 2_000))
  })

  await step('forum', async () => {
    for (let topic = 0; topic < TOPICS; topic++) {
      const author = everyone[pick(`topic${topic}`, everyone.length)]
      const created = await payload.create({
        collection: 'discussion-topics',
        data: {
          title: `Question ${topic + 1} about teaching this term`,
          body: 'How are you teaching this?\nI would like to hear what worked in your class.',
          author: author.id,
          submissionKey: `big-school-topic-${topic}`,
        } as never,
        depth: 0,
        overrideAccess: true,
      })
      for (let reply = 0; reply < REPLIES; reply++) {
        await payload.create({
          collection: 'discussion-replies',
          data: {
            topic: created.id,
            body: `Reply ${reply + 1}: this worked well with my learners.`,
            author: everyone[pick(`reply${topic}/${reply}`, everyone.length)].id,
            submissionKey: `big-school-reply-${topic}-${reply}`,
          } as never,
          depth: 0,
          overrideAccess: true,
        })
      }
    }
  })

  await step('messages', async () => {
    const readAt = new Date().toISOString()
    for (let message = 0; message < MESSAGES; message++) {
      const sender = pick(`sender${message}`, everyone.length)
      // Any other person: shift by 1 to length - 1 places.
      const recipient =
        (sender + 1 + pick(`recipient${message}`, everyone.length - 1)) % everyone.length
      await payload.create({
        collection: 'messages',
        data: {
          sender: everyone[sender].id,
          recipient: everyone[recipient].id,
          body: `Message ${message + 1}: can we plan next week's lessons together?`,
          // Most have been read, as in a school that uses messages.
          ...(message % 5 ? { readAt } : {}),
        } as never,
        depth: 0,
        overrideAccess: true,
      })
    }
  })

  return password
}

type Options = {
  grades: number[]
  units: number
  lessons: number
  pictureMb: number
  seed: string
}

async function printCounts(payload: Payload) {
  const count = async (collection: Parameters<Payload['count']>[0]['collection']) =>
    (await payload.count({ collection, overrideAccess: true })).totalDocs
  const quiz = async (kind: string) =>
    (
      await payload.count({
        collection: 'supporting-files',
        where: { kind: { equals: kind } },
        overrideAccess: true,
      })
    ).totalDocs
  const lines: [string, number][] = [
    ['Accounts', await count('users')],
    ['Subject-grades', await count('subject-grades')],
    ['Lesson plans', await count('lesson-plans')],
    ['Lesson plan versions', await count('lesson-bundle-versions')],
    ['Presentations', await count('decks')],
    ['Presentation versions', await count('deck-versions')],
    ['Quick Checks', await quiz('quick-check')],
    ['Answer keys', await quiz('answer-key')],
    ['Presentation pictures', await quiz('deck-art')],
    ['Private drafts', await count('edit-recovery')],
    ['Usage count rows', await count('usage-counts')],
    ['Forum topics', await count('discussion-topics')],
    ['Forum replies', await count('discussion-replies')],
    ['Messages', await count('messages')],
  ]
  for (const [label, n] of lines) console.log(`  ${label.padEnd(24)} ${n}`)
}

async function main() {
  const { values } = parseArgs({
    // `payload run` passes what follows its literal `--` (see import-lessons.ts).
    args: process.argv.slice(2).filter((arg) => arg !== '--'),
    options: {
      grades: { type: 'string', default: '10,11,12' },
      units: { type: 'string', default: '67' },
      lessons: { type: 'string', default: '728' },
      'picture-mb': { type: 'string', default: '0.05' },
      seed: { type: 'string', default: 'big-school' },
    },
  })
  const options: Options = {
    grades: values.grades.split(',').map(Number),
    units: Number(values.units),
    lessons: Number(values.lessons),
    pictureMb: Number(values['picture-mb']),
    seed: values.seed,
  }
  if (!options.grades.length || !options.grades.every(Number.isSafeInteger))
    throw new Error('--grades takes whole numbers separated by commas, such as 10,11,12.')

  const modeRefusal = bigSchoolModeRefusal(process.env.NODE_ENV)
  if (modeRefusal) throw new Error(modeRefusal)
  const payload = await getPayload({ config, cron: false })
  const refusal = bigSchoolRefusal({
    users: (await payload.count({ collection: 'users', overrideAccess: true })).totalDocs,
    plans: (await payload.count({ collection: 'lesson-plans', overrideAccess: true })).totalDocs,
  })
  if (refusal) throw new Error(refusal)

  const began = performance.now()
  const password = await run(payload, options)
  const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`
  console.log(`make-big-school: done in ${minutes(performance.now() - began)}`)
  for (const [name, ms] of timings) console.log(`  ${name.padEnd(36)} ${minutes(ms)}`)
  await printCounts(payload)
  console.log(
    `Sign in as siteadmin@${BIG_SCHOOL_EMAIL_DOMAIN}, subjectadmin<grade>@…, or teacher001@… to ` +
      `teacher${TEACHERS}@… with the password ${password}`,
  )
}

// Top-level await: `payload run` only awaits the module's evaluation (see scripts/ingest.ts).
try {
  await main()
  process.exit(0)
} catch (error) {
  console.error(`make-big-school: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
