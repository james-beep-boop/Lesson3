/**
 * Hermetic role + content fixture for Vitest integration tests (`tests/int`).
 *
 * Seeds, via the Local API with `overrideAccess: true`, a complete authorization world that the
 * access-control specs assert against, then tears it all down:
 *   - one Subject + one SubjectGrade (the scope the unit roles attach to),
 *   - one user per role: Site Admin, Subject Admin, one with editing access (both scoped to the SG), Teacher,
 *   - one LessonPlan + its Official `1.0.0` LessonBundleVersion (a MINIMAL but generatable bundle).
 *
 * Unlike `scripts/verify-*.ts` (which lean on pre-seeded Rock corpus + users via `payload run`),
 * this fixture creates everything it needs, so the specs are repeatable on any DB and CI-gateable.
 * Every record is tagged with {@link MARK} and removed in {@link teardownRoleFixture} (reverse order).
 *
 * The minimal bundle deliberately carries NO FINAL_EXPLANATION / SUMMARY_TABLE content — per SPEC §3
 * (resolved 2026-06-26) single-document sub-strands are legitimate, and an empty FE/ST is skipped by
 * the generator, so the bundle still passes `validateGeneratable` (META + 1 lesson with SLO,
 * summaryTablePrompt, resourceLinks, and 1 valid framework phase).
 *
 * NOTE: requires a database → runs on the Rock only (like all of `tests/int`).
 */
import { randomUUID, createHash } from 'node:crypto'
import { networkInterfaces } from 'node:os'

import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { getPayload } from 'payload'
import config from '../../src/payload.config.js'

import type {
  LessonBundleVersion,
  LessonPlan,
  Subject,
  SubjectGrade,
  User,
} from '../../src/payload-types.js'
import { jobMatchesVersion } from '../../src/jobs/generateVersionArtifact.js'
import { RESOURCE_PHASE_KEYS } from '../../src/ingest/resourceLinks.js'
import { REPLACED_DELETE_CONTEXT } from '../../src/lib/replaceSeries.js'
import { sqlIdList } from '../../src/lib/txDb.js'
import { drizzleOf, rowsOf } from './db.js'

/**
 * Stable namespace prefix shared by every fixture run. Used ONLY for the crashed-run safety sweep at
 * setup (clear leftovers from any prior run, whatever its run id). Never tag records with this alone.
 */
export const MARK_BASE = 'ZZ_INT_'

/**
 * Per-run marker: every record THIS run seeds (here and in the specs) is tagged with it, so teardown
 * deletes ONLY this run's rows — not a concurrent run's, and not unrelated live data that merely shares
 * the namespace. Generated once per test process; the specs import this same module binding, so their
 * ad-hoc records inherit the run marker for free (no spec changes needed). Bounds the blast radius of
 * the broad `like`-delete against the live `lesson3` DB the HTTP suite runs against.
 *
 * ⚑ "not a concurrent run's" describes TEARDOWN only. `setupRoleFixture` below opens with a
 * namespace-wide sweep (`purgeMarked(payload, MARK_BASE)`) for crashed-run leftovers, which DOES reach a
 * concurrent run's rows — so two spec files running at once still destroy each other. That is why
 * `playwright.config.ts` pins `workers: 1` and `vitest.config.mts` sets `fileParallelism: false`. Before
 * re-enabling parallelism, age-bound the sweep (`createdAt < now - 15min`) or move it to a `globalSetup`
 * that runs once; do not simply narrow it to `MARK`, or crashed-run rows accumulate forever.
 */
export const MARK = `${MARK_BASE}${randomUUID()}_`

export type RoleKey = 'siteAdmin' | 'subjectAdmin' | 'editor' | 'teacher'

/**
 * Every Local-API user create in specs goes through here (auth.verify, 2026-07-09): seeded users
 * are born `_verified: true` — the JWT strategy rejects falsy `_verified` — and never send the
 * verification email (a relay bounce on a fixture address would fail the create itself). One
 * owner so the next scratch-user spec can't forget the flags; a caller testing unverified
 * behavior overrides `_verified` via `data`.
 */
export const createUserVerified = (
  payload: Payload,
  data: Partial<User> & { email: string; name: string; password: string },
): Promise<User> =>
  payload.create({
    collection: 'users',
    data: { _verified: true, teachingGridCompleted: true, ...data } as never,
    disableVerificationEmail: true,
    overrideAccess: true,
  })

/**
 * Remove one exact fixture user while preserving Payload's ordinary delete cascades.
 *
 * A fresh database auto-promotes its first user to Site Administrator, and the production hook
 * correctly refuses to delete the last usable administrator. For test-owned users only, strip this
 * exact user's roles below the hook layer, then perform a normal by-id Payload delete. Restore the
 * roles and fail loudly if deletion does not complete.
 */
export async function deleteUserFixture(payload: Payload, userId: number | string): Promise<void> {
  // One statement, not a SELECT then a DELETE: `RETURNING` hands back exactly the rows it removed,
  // so there is no window in which the restore data has been read but the delete has not happened.
  const roles = rowsOf<{ value: string; order: number }>(
    await drizzleOf(payload).execute(
      sql`DELETE FROM users_roles WHERE parent_id = ${userId} RETURNING value, "order"`,
    ),
  )

  try {
    await payload.delete({ collection: 'users', id: userId, overrideAccess: true })
  } catch (deleteError) {
    try {
      for (const role of roles) {
        await drizzleOf(payload).execute(
          sql`INSERT INTO users_roles ("order", parent_id, value) VALUES (${role.order}, ${userId}, ${role.value})`,
        )
      }
    } catch (restoreError) {
      throw new AggregateError(
        [deleteError, restoreError],
        `Fixture user ${String(userId)} could not be deleted and its roles could not be restored`,
      )
    }
    throw deleteError
  }
}

export interface RoleFixture {
  payload: Payload
  subject: Subject
  subjectGrade: SubjectGrade
  users: Record<RoleKey, User>
  /** Known password for every seeded user (for HTTP login fixtures). */
  password: string
  plan: LessonPlan
  /** The plan's Official, immutable 1.0.0 version. */
  version: LessonBundleVersion
  teardown: () => Promise<void>
}

/** A complete definitive-1.0.0 resource map suitable for DB-backed fixture lessons. */
export function minimalResourceLinks() {
  const record = (phase: string, kind: 'video' | 'reading') => ({
    title: `${MARK}${phase} ${kind}`,
    source: 'ARES fixture',
    content_type: kind === 'video' ? 'video' : 'html',
    direct_url: `https://ares.example/${phase}/${kind}`,
    search_url: `https://ares.example/search/${phase}/${kind}`,
    search_terms: `${phase} ${kind}`,
    exact_search_url: `https://ares.example/exact/${phase}/${kind}`,
    has_transcript: kind === 'video',
    tier: 0,
  })

  return Object.fromEntries(
    RESOURCE_PHASE_KEYS.map(
      (phase) =>
        [
          phase,
          {
            video: record(phase, 'video'),
            reading: record(phase, 'reading'),
            fallback_search_url: `https://ares.example/search/${phase}`,
          },
        ] as const,
    ),
  )
}

/** The native child-row form used when a fixture writes a LessonBundleVersion directly. */
function minimalStoredResourceLinks() {
  const links = minimalResourceLinks()
  return RESOURCE_PHASE_KEYS.map((phase) => ({ ...links[phase], phase }))
}

/**
 * The smallest bundle that satisfies `validateGeneratable`: META present, ≥1 lesson carrying an
 * `slo` group, a `summaryTablePrompt` group, a complete `resourceLinks` map, and ≥1 framework phase
 * from the controlled vocabulary.
 * FINAL_EXPLANATION / SUMMARY_TABLE intentionally omitted (optional content, SPEC §3).
 */
export function minimalBundleContent() {
  return {
    meta: {
      subject: 'Biology',
      grade: 12,
      substrand_id: '99.1',
      substrand_name: `${MARK}Sub-strand`,
      titleDoc: `${MARK}Lesson Sequence`,
      col3Label: 'Sensemaking',
      col5Label: 'Resources',
    },
    unit: {},
    lessons: [
      {
        title: `${MARK}Lesson One`,
        duration: '40 min',
        slo: {
          purpose: 'Understand the fixture.',
          knowledge: 'Knows the fixture.',
          skills: 'Builds the fixture.',
          attitudes: 'Values the fixture.',
          keyInquiry: 'What is a fixture?',
        },
        overview: 'A minimal generatable lesson.',
        framework: [
          {
            phase: 'Predict Phase',
            learnerExperience: 'Predict the outcome.',
            teacherMoves: 'Elicit predictions.',
            sensemakingStrategy: 'Discussion.',
            formativeAssessment: 'Observe responses.',
          },
        ],
        teacherReflection: 'Reflect on the fixture.',
        summaryTablePrompt: {
          observed: 'Observed the fixture.',
          learned: 'Learned the fixture.',
          explained: 'Explained the fixture.',
        },
        resourceLinks: minimalStoredResourceLinks(),
      },
    ],
    finalExplanation: {},
    summaryTable: {},
  }
}

/**
 * A numbered version written the way the system paths write one (`overrideAccess`, which also lets a
 * spec set the system-only `author`). With `authorId` it is a person's save, as save-as-new stamps
 * it; without, an upload. The title carries `MARK`, so teardown removes it.
 */
export async function createVersionFixture(
  payload: Payload,
  args: {
    planId: number
    subjectGradeId: number
    semver: string
    authorId?: number
    title?: string
  },
): Promise<LessonBundleVersion> {
  return (await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      lessonPlan: args.planId,
      subjectGrade: args.subjectGradeId,
      semver: args.semver,
      title: `${MARK}${args.title ?? `Version ${args.semver}`}`,
      ...(args.authorId != null ? { author: args.authorId } : {}),
      ...minimalBundleContent(),
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
}

/**
 * Seed the full role world + a plan with an Official version. Idempotent w.r.t. prior runs: any
 * leftover `MARK`-tagged records (from a crashed run) are cleared first.
 */
export async function setupRoleFixture(password = 'test1234'): Promise<RoleFixture> {
  const payload = await getPayload({ config })
  // Crashed-run safety sweep: clear leftovers from ANY prior run (match the whole namespace).
  await purgeMarked(payload, MARK_BASE)
  // This fixture-writing suite runs only on a disposable DB. Remove only this runner's source-IP
  // login budget between files; use normal production limits within each file.
  for (const nic of Object.values(networkInterfaces()).flat()) {
    if (!nic) continue
    const client = createHash('sha256').update(nic.address).digest('hex')
    await drizzleOf(payload).execute(
      sql`DELETE FROM rate_limit_counters WHERE bucket_key = ${`loginClient:${client}`}`,
    )
  }
  // A Playwright worker can call this once per spec file. Reusing MARK's email four times trips the
  // real per-address signup limit (3) and CI only hides that defect by retrying in a fresh worker.
  // Keep MARK in every address for cleanup, but give each setup its own rate-limit target.
  const setupId = randomUUID()

  const subject = await payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Biology` },
    overrideAccess: true,
  })
  const subjectGrade = await payload.create({
    collection: 'subject-grades',
    data: { subject: subject.id, grade: 12 },
    overrideAccess: true,
  })

  // RFC 2606-reserved domain: fixture users can now RECEIVE system email (the §10 message ping
  // goes to the recipient's account address), so on a live stack with SMTP the sends must go to
  // example.com's blackhole — same idiom as the email-a-doc http tests — not to a fake TLD that
  // would fail at the relay and leave failed job rows behind. createUserVerified supplies the
  // auth.verify defaults (born verified, no verification email).
  const mkUser = (key: RoleKey, data: Partial<User>) =>
    createUserVerified(payload, {
      ...data,
      name: `${MARK}${key}`,
      email: `${MARK.toLowerCase()}${setupId}_${key.toLowerCase()}@example.com`,
      password,
    })

  const users: Record<RoleKey, User> = {
    siteAdmin: await mkUser('siteAdmin', { roles: ['siteAdmin'] }),
    // Order matters: create the editor BEFORE the subjectAdmin so the ≤1-subject-admin auto-demote
    // hook (which fires on the subjectAdmin create) does not touch the editor.
    editor: await mkUser('editor', {
      assignments: [{ subjectGrade: subjectGrade.id, role: 'editor' }],
    }),
    subjectAdmin: await mkUser('subjectAdmin', {
      assignments: [{ subjectGrade: subjectGrade.id, role: 'subjectAdmin' }],
    }),
    teacher: await mkUser('teacher', {}), // no assignments → default Teacher
  }

  // Plan first, then its 1.0.0 version, then point the plan's Official pointer at it (ingest order).
  const plan = await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Plan`, subjectGrade: subjectGrade.id },
    overrideAccess: true,
  })
  const version = (await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      semver: '1.0.0',
      title: `${MARK}Plan v1.0.0`,
      ...minimalBundleContent(),
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  const planWithOfficial = await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })

  const teardown = async () => {
    // Precise: delete only the records THIS run tagged with its unique marker.
    await purgeMarked(payload, MARK)
  }

  return {
    payload,
    subject,
    subjectGrade,
    users,
    password,
    plan: planWithOfficial,
    version,
    teardown,
  }
}

/**
 * Empty Recently deleted for these subject-grades, which cannot be deleted while it holds their items
 * (issue 1183). Call it after deleting their plans and before deleting them. Held files go to the
 * cleanup job, as in `clearCopiedSchool`.
 */
export async function clearHeldItems(payload: Payload, subjectGradeIds: number[]): Promise<void> {
  if (subjectGradeIds.length === 0) return
  const ids = sqlIdList(subjectGradeIds)
  const db = drizzleOf(payload)
  await db.execute(sql`
    INSERT INTO recently_deleted_file_cleanup (filename)
    SELECT f.filename FROM recently_deleted_files f JOIN recently_deleted d ON d.id = f.item_id
    WHERE d.subject_grade IN (${ids}) ON CONFLICT DO NOTHING
  `)
  await db.execute(sql`DELETE FROM recently_deleted WHERE subject_grade IN (${ids})`)
}

/**
 * Delete every record whose identifying text contains `mark`, in dependency order. Clears each plan's
 * Official pointer first so the Official-not-deletable guard does not block version deletion. Pass the
 * per-run {@link MARK} for a precise teardown, or {@link MARK_BASE} for the setup namespace sweep.
 */
export async function purgeMarked(payload: Payload, mark: string): Promise<void> {
  const assertBulkDeleteSucceeded = (collection: string, result: unknown) => {
    const errors = (result as { errors?: unknown[] })?.errors ?? []
    if (errors.length > 0) {
      throw new Error(
        `Fixture cleanup failed for ${collection} (${mark}): ${errors
          .map((error) => JSON.stringify(error))
          .join('; ')}`,
      )
    }
  }

  // Discussion topics first: deleting a topic cascades its replies and participation
  // (`cascadeDeleteThread`), and nothing else would remove them — deleting their marked authors and
  // lesson plans only CLEARS those references (`ON DELETE SET NULL`), so marked threads would outlive the
  // run. Matched by a marked title OR a marked author: redaction (3b) blanks a title, and a marked user
  // may post under an unmarked one. Must run before the users are deleted, which clears `author`.
  const { docs: markedUsers } = await payload.find({
    collection: 'users',
    where: { name: { like: mark } },
    pagination: false,
    depth: 0,
    select: {},
    overrideAccess: true,
  })
  assertBulkDeleteSucceeded(
    'discussion-topics',
    await payload.delete({
      collection: 'discussion-topics',
      where: {
        or: [
          { title: { like: mark } },
          ...(markedUsers.length ? [{ author: { in: markedUsers.map((u) => u.id) } }] : []),
        ],
      },
      overrideAccess: true,
    }),
  )

  // Unset Official pointers on marked plans so their versions become deletable. Loop (rather than a
  // fixed cap) so an unbounded number of leftover plans is fully cleared.
  for (;;) {
    const { docs: plans } = await payload.find({
      collection: 'lesson-plans',
      where: { title: { like: mark }, officialVersion: { exists: true } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    if (plans.length === 0) break
    await Promise.all(
      plans.map((p) =>
        payload.update({
          collection: 'lesson-plans',
          id: p.id,
          data: { officialVersion: null },
          overrideAccess: true,
        }),
      ),
    )
  }

  assertBulkDeleteSucceeded(
    'lesson-bundle-versions',
    await payload.delete({
      collection: 'lesson-bundle-versions',
      where: { title: { like: mark } },
      // Replaced versions too (issue 770): teardown removes them as the archive's own delete does.
      context: { [REPLACED_DELETE_CONTEXT]: true },
      overrideAccess: true,
    }),
  )
  assertBulkDeleteSucceeded(
    'lesson-plans',
    await payload.delete({
      collection: 'lesson-plans',
      where: { title: { like: mark } },
      overrideAccess: true,
    }),
  )

  // Delete users one at a time. Payload's bulk operation reports per-document hook refusals in its
  // returned `errors` array rather than throwing, and a fresh DB's first fixture user is also its
  // auto-promoted last Site Administrator. The exact helper handles that test-only case and retains
  // all ordinary Payload delete cascades.
  for (;;) {
    const { docs: users } = await payload.find({
      collection: 'users',
      where: { name: { like: mark } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    if (users.length === 0) break
    // Attempt EVERY user before reporting. Stopping at the first refusal leaves the rest of the
    // namespace behind, and the leftovers are what break a later, unrelated suite — the failure
    // mode this whole sweep exists to prevent.
    const failures: unknown[] = []
    for (const user of users) {
      await deleteUserFixture(payload, user.id).catch((error: unknown) => failures.push(error))
    }
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Fixture cleanup could not delete ${failures.length} user(s) (${mark})`,
      )
    }
  }

  const { docs: markedGrades } = await payload.find({
    collection: 'subject-grades',
    where: { displayName: { like: mark } },
    pagination: false,
    depth: 0,
    select: {},
    overrideAccess: true,
  })
  await clearHeldItems(
    payload,
    markedGrades.map(({ id }) => id),
  )
  assertBulkDeleteSucceeded(
    'subject-grades',
    await payload.delete({
      collection: 'subject-grades',
      where: { displayName: { like: mark } },
      overrideAccess: true,
    }),
  )
  assertBulkDeleteSucceeded(
    'subjects',
    await payload.delete({
      collection: 'subjects',
      where: { name: { like: mark } },
      overrideAccess: true,
    }),
  )
}

/**
 * The `generateVersionArtifact` kinds enqueued (pending or done) for `versionId` — the assertion
 * both the make-official (http) and first-ingest (int) pre-warm tests share. Job rows persist
 * after completion (prune is a separate cron), so this is stable however fast autoRun drains.
 */
export async function enqueuedKindsFor(
  payload: Payload,
  versionId: number | string,
): Promise<Set<string>> {
  const { docs } = await payload.find({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'generateVersionArtifact' } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return new Set(
    docs
      .filter((j) => jobMatchesVersion(j, versionId))
      .map((j) => String((j.input as { kind?: string }).kind)),
  )
}

/** The newest job row's id, or 0. Jobs queued after this call have larger ids. */
export async function lastJobId(payload: Payload): Promise<number> {
  const { docs } = await payload.find({
    collection: 'payload-jobs',
    sort: '-id',
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return Number(docs[0]?.id ?? 0)
}

/**
 * The deck versions of the `prewarmDeckArtifacts` jobs queued after job `afterId`, sorted. Only
 * exact where no job runner runs (the int suite): the app's runner deletes a finished job's row.
 */
export async function deckPrewarmsSince(payload: Payload, afterId: number): Promise<number[]> {
  const { docs } = await payload.find({
    collection: 'payload-jobs',
    where: {
      and: [{ taskSlug: { equals: 'prewarmDeckArtifacts' } }, { id: { greater_than: afterId } }],
    },
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  return docs
    .map((job) => Number((job.input as { deckVersionId?: unknown }).deckVersionId))
    .sort((a, b) => a - b)
}

/**
 * Switch the Discuss forum on or off through the trusted path (the Save endpoint's re-authentication is
 * not what these specs are testing). Shared by the discussions int and http specs.
 */
export const setForumEnabled = (payload: Payload, forumEnabled: boolean) =>
  payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { forumEnabled } } as never,
    overrideAccess: true,
  })

/**
 * Switch Advanced tools on or off through the trusted path (2026-10-20). Reads the stored features
 * first so the other switches keep their values. Browser specs run one at a time (`workers: 1`), so a
 * spec may set this in `beforeAll` and restore Standard in `afterAll`.
 */
export async function setAdvancedTools(payload: Payload, advancedTools: boolean): Promise<void> {
  const current = await payload.findGlobal({
    slug: 'system-settings',
    depth: 0,
    overrideAccess: true,
  })
  await payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { ...(current.features ?? {}), advancedTools } } as never,
    overrideAccess: true,
  })
}

/**
 * Make this an Offline or Online school through the trusted path (issue 897), keeping the other
 * switches. Returns the value it replaced, so a spec can put it back in `afterAll`. A fresh test
 * database starts Offline, as a new server does.
 */
export async function setOnlineSchool(payload: Payload, onlineSchool: boolean): Promise<boolean> {
  const current = await payload.findGlobal({
    slug: 'system-settings',
    depth: 0,
    overrideAccess: true,
  })
  await payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { ...(current.features ?? {}), onlineSchool } } as never,
    overrideAccess: true,
  })
  return current.features?.onlineSchool === true
}

/**
 * Switch "Classroom Manager is installed on this server" through the trusted path (issue 1088),
 * keeping the other switches. Returns the stored value it replaced, so a spec can put it back.
 */
export async function setClassroomManager(
  payload: Payload,
  classroomManager: boolean,
): Promise<boolean> {
  const current = await payload.findGlobal({
    slug: 'system-settings',
    depth: 0,
    overrideAccess: true,
  })
  await payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { ...(current.features ?? {}), classroomManager } } as never,
    overrideAccess: true,
  })
  return current.features?.classroomManager === true
}

/** Run `fn` with the forum switched OFF, and switch it back ON afterwards, whatever `fn` does. */
export async function withForumOff<T>(payload: Payload, fn: () => Promise<T>): Promise<T> {
  await setForumEnabled(payload, false)
  try {
    return await fn()
  } finally {
    await setForumEnabled(payload, true)
  }
}
