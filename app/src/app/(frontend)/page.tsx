import PageHeader from '@/components/PageHeader'
import SchoolName from '@/components/SchoolName'
import { schoolNameForRender } from '@/lib/systemFlags'
import React from 'react'
import { cookies } from 'next/headers'
import { createLocalReq } from 'payload'

import { requireUser } from '@/lib/session'
import { startRenderTimings } from '@/lib/renderTimings'
import { relId, distinctIds } from '@/lib/relId'
import { firstParam } from '@/lib/firstParam'
import { pageTitle } from '@/lib/productName'
import { readCatalogueDeliverables } from '@/lib/catalogueDeliverables'
import { isEditorFor, isSiteAdmin, subjectGradeIdsByRole } from '@/access'
import LibraryBrowser from './LibraryBrowser'
import { catalogueViewCookieName, parseCatalogueView } from './catalogueView'
import { lessonDisplayName, presentationKey, type LessonRow } from '@/lib/substrand'
import { planSeries, versionRoundNote } from '@/lib/versionSeries'
import { versionCountsByPlan } from '@/lib/versionCounts'
import {
  findLibraryPresentationFavorites,
  findPersonalFavorites,
  presentationFavoriteRow,
} from '@/lib/personalFavorites'
import { findPresentationLesson } from '@/lib/presentationLanding'
import { listUnsavedWork } from '@/lib/editRecovery/unsavedWork'
import { editVersionHref } from '@/lib/editVersionHref'
import {
  deckOnPlanVersion,
  lessonAttachmentSelect,
  presentationsShown,
} from '@/lib/derivedLessonEffects'
import { supportingFileLinks, supportingFileLinkSelect } from '@/lib/supportingFiles'

// Next does not apply a layout's title template to the page beside it, so this one is written in full.
export const metadata = { title: { absolute: pageTitle('Lessons') } }

/**
 * Lesson Plans — the one browse page shared by all roles (SPEC §13). Strand-first: subject-grade
 * → strand → sub-strands, in curriculum order (by `meta.substrand_id`, numerically). Pure server
 * component. Official-version model: list each Lesson Plan via its Official version (the snapshot
 * carrying meta/unit/lessons); the row links to the plan, which opens its Official version.
 */
export default async function BrowsePage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string | string[]
    subject?: string | string[]
    grade?: string | string[]
    view?: string | string[]
  }>
}) {
  // No-op unless RENDER_TIMINGS=1 (see lib/renderTimings.ts) — this render is the open perf question
  // after the 2026-08-03 double-render fix, and it must be measured before anything is denormalised.
  const t = startRenderTimings('/')
  const { payload, user } = await t.time('auth', () => requireUser())
  const siteAdmin = isSiteAdmin(user)
  const taughtIds = siteAdmin ? [] : distinctIds((user.teaches ?? []).map(relId))
  const editableSgIds = siteAdmin ? [] : subjectGradeIdsByRole(user, ['editor', 'subjectAdmin'])
  // The request carries the browser's preference so the first render can use it.
  const savedView = siteAdmin
    ? undefined
    : parseCatalogueView((await cookies()).get(catalogueViewCookieName(user.id))?.value)
  const params = await searchParams
  const q = firstParam(params.q).trim()
  const subject = firstParam(params.subject).trim()
  const grade = firstParam(params.grade).trim()
  const view = firstParam(params.view).trim()

  // 1. Access-gated plans (every authenticated user reads all plans). We only need each plan's id +
  //    its Official version pointer; the listable content lives on that version.
  //    `pagination: false` returns the WHOLE corpus, not a silently-truncated first page — this is a
  //    grouped curriculum catalogue (subject-grade → strand → sub-strand), so paginating would fragment
  //    strands across pages; completeness + search is the right discoverability model here. The
  //    projection is light (ids + small meta), so all-of-hundreds is cheap; revisit (lazy-load /
  //    virtualize) only if the corpus reaches thousands. (Backlog #8.)
  // The favorites fetch (§10, per-version) explicitly selects the caller's own rows, even for Site
  // Admins, and is independent of the plans fetch — one parallel round-trip. Rows
  // key their star to the plan's OFFICIAL version (the version the row opens), so a favorite on a
  // non-Official version (saved from the lesson page) simply never matches a row's lookup here —
  // deliberately not surfaced yet; the versions-panel redesign PR ② adds the any-version indicator.
  // The third fetch is a DB-side GROUP BY for the per-plan version COUNT behind the
  // `[N versions ▾]` chip. Returning one aggregate row per plan avoids transferring one stub per
  // version as history grows.
  // Timed individually, with no wrapper around the `Promise.all`: these start together, so the
  // barrier the render waits on is just the largest of the three — derivable, not worth an indent.
  // The fourth is the "Pick up where you left off" row: the caller's own unsaved work, through the
  // SAME helper as Manage's "Your drafts", so ownership, expiry, readable-source and editing-access
  // checks all apply. It returns before any query for someone with editing access nowhere.
  // The last is every Official presentation, for the row's "· N presentations" (issue 652): one query
  // for the whole catalogue, counted per plan by the lesson page's own rule (`presentationsShown`).
  const [
    { docs: plans },
    { docs: favorites },
    presentationStars,
    versionCountByPlan,
    unsavedWork,
    supportingFiles,
    { docs: officialDecks },
  ] = await Promise.all([
    t.time('plans', () =>
      payload.find({
        collection: 'lesson-plans',
        overrideAccess: false,
        user,
        depth: 0,
        pagination: false,
        select: { officialVersion: true, round: true },
      }),
    ),
    t.time('favorites', () => findPersonalFavorites(payload, { user })),
    t.time('presentationStars', () => findLibraryPresentationFavorites(payload, user)),
    t.time('versionCounts', () => versionCountsByPlan(payload, { includeReplaced: siteAdmin })),
    t.time('unsavedWork', async () =>
      listUnsavedWork(await createLocalReq({ user }, payload), user),
    ),
    // Only rows the caller can edit show supporting documents, so fetch just those plans' files.
    t.time('supportingFiles', async () =>
      siteAdmin || editableSgIds.length
        ? (
            await payload.find({
              collection: 'supporting-files',
              where: {
                kind: { not_equals: 'deck-art' },
                ...(siteAdmin ? {} : { 'lessonPlan.subjectGrade': { in: editableSgIds } }),
              },
              overrideAccess: false,
              user,
              depth: 0,
              pagination: false,
              sort: 'title',
              select: { lessonPlan: true, ...supportingFileLinkSelect },
            })
          ).docs
        : [],
    ),
    t.time('presentations', () =>
      payload.find({
        collection: 'decks',
        where: { officialVersion: { exists: true } },
        overrideAccess: false,
        user,
        depth: 0,
        pagination: false,
        select: {
          lessonPlan: true,
          substrandId: true,
          lessonNumber: true,
          lessonKey: true,
          title: true,
          officialVersion: true,
        },
      }),
    ),
  ])
  // Newest first, as listed; one row only (plan §4). The link is Manage's exact-version continuation.
  const newest = unsavedWork[0]
  const resume = newest
    ? {
        label: newest.label,
        href: editVersionHref({ collection: newest.collection, versionId: newest.versionId }),
        restorable: newest.restorable,
      }
    : null
  const officialIds = distinctIds(plans.map((p) => relId(p.officialVersion)))
  // For "Based on an older plan" in the versions panel (issue 770).
  const roundByPlan = new Map(plans.map((p) => [p.id, p.round ?? null]))

  // version id → the caller's favorite row id (drives the star's filled state + DELETE target).
  const favByVersion = new Map<number, number>()
  for (const f of favorites) {
    const versionId = relId(f.version)
    if (versionId != null) favByVersion.set(versionId, f.id)
  }

  // PR ②: "My favorites" is a list of VERSIONS. A favorite on a non-Official version (an editor's
  // pin — teachers' stars follow the Official by T4) has no catalogue row, so it is resolved into a
  // pseudo row below: same display shape, suffixed `· vX (pinned)`, linking straight to `?version=`.
  // This closes PR ①'s documented gap (pinned favorites were invisible here).
  const officialIdSet = new Set(officialIds)
  const pinnedIds = [...favByVersion.keys()].filter((vid) => !officialIdSet.has(vid))

  // 2. The two version reads, at `depth: 0` and CONCURRENT.
  //
  //    ⚑ These were `depth: 2`, which is what made this page slow: `select` does not constrain
  //    POPULATED documents (those are projected by `defaultPopulate`, which no collection here sets),
  //    so depth 2 walked `lessonPlan → officialVersion` and pulled whole lesson bundles back. Depth was
  //    buying exactly ONE thing: `subject.name`, two hops out — hence step 3. Everything else the rows
  //    display lives on the version document itself and is depth-independent, and `lessonPlan` is only
  //    ever read through `relId`. Numbers and the full argument: DECISIONS 2026-08-04 (late).
  //
  //    `pinnedIds` needs only step 1's results, so the pinned read no longer waits on the Official one.
  //    ONE select for both, `semver` included: two shapes would give the two result sets two different
  //    doc types, and `buildRow` would typecheck for pinned rows only by structural coincidence.
  //    (`as const` is load-bearing — a widened `boolean` fails Payload's `SelectIncludeType` constraint
  //    and silently flips the projection to its exclude branch.)
  const versionSelect = {
    title: true,
    semver: true,
    round: true,
    replacedAt: true,
    subjectGrade: true,
    lessonPlan: true,
    meta: { substrand_id: true, substrand_name: true },
    unit: { strand: true },
    ...lessonAttachmentSelect,
  } as const
  const findVersions = (label: string, ids: number[]) =>
    ids.length === 0
      ? null
      : t.time(label, () =>
          payload.find({
            collection: 'lesson-bundle-versions',
            where: { id: { in: ids } },
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            select: versionSelect,
          }),
        )
  const [officialRes, pinnedRes] = await Promise.all([
    findVersions('officialVersions', officialIds),
    findVersions('pinnedVersions', pinnedIds),
  ])
  const versions = officialRes?.docs ?? []
  const pinned = pinnedRes?.docs ?? []

  const readableVersions = [...versions, ...pinned]
  // 3. Resolve the ONE thing depth was buying: each row's "<Subject> · Grade N" heading. Two depth-0
  //    lookups over distinct ids, caller's access preserved. Sequential because the subject ids live on
  //    the subject-grade rows, so this is one extra round-trip — 7–8ms of a ~630ms render. It COULD be
  //    one find (`subject-grades` at depth 1 plus `populate: { subjects: { name: true } }`, which does
  //    constrain populated docs), and that would save ~3ms; not worth `populate`'s extra concept here.
  //    Note the reason is the saving, NOT that depth 1 is unsafe — `populate` exists precisely for that.
  const sgIds = distinctIds([...taughtIds, ...readableVersions.map((v) => relId(v.subjectGrade))])
  const [subjectGrades, deliverablesByVersion] = await Promise.all([
    sgIds.length
      ? t.time('subjectGrades', () =>
          payload.find({
            collection: 'subject-grades',
            where: { id: { in: sgIds } },
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            select: { grade: true, subject: true },
          }),
        )
      : null,
    // ⚑ An id-only group projection loses real documents. Read content flags for the readable
    // versions in parallel with the headings (equivalence test in narrowVersionReads.int.spec.ts).
    t.time('versionDeliverables', () =>
      readCatalogueDeliverables(
        payload,
        readableVersions.map(({ id }) => id),
      ),
    ),
  ])
  const sgDocs = subjectGrades?.docs ?? []
  const subjectIds = distinctIds(sgDocs.map((sg) => relId(sg.subject)))
  const subjectDocs =
    subjectIds.length === 0
      ? []
      : (
          await t.time('subjects', () =>
            payload.find({
              collection: 'subjects',
              where: { id: { in: subjectIds } },
              overrideAccess: false,
              user,
              depth: 0,
              pagination: false,
              select: { name: true },
            }),
          )
        ).docs
  // Raw, nullable — `buildRow` owns the one 'Unknown subject' default, so it is not also applied here.
  const subjectNameById = new Map(subjectDocs.map((s) => [s.id, s.name]))
  /** subject-grade id → the row's two display fields. */
  const sgInfoById = new Map(
    sgDocs.map((sg) => [
      sg.id,
      { subjectName: subjectNameById.get(relId(sg.subject) as number), grade: sg.grade ?? null },
    ]),
  )
  const teachingSubjects = taughtIds
    .flatMap((id) => {
      const sg = sgInfoById.get(id)
      return sg?.subjectName && sg.grade != null
        ? [{ id, label: `${sg.subjectName} Grade ${sg.grade}` }]
        : []
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))

  const supportingFilesByPlan = new Map<number, typeof supportingFiles>()
  for (const file of supportingFiles) {
    const id = relId(file.lessonPlan)
    if (id === null || !file.filename) continue
    const files = supportingFilesByPlan.get(id)
    if (files) files.push(file)
    else supportingFilesByPlan.set(id, [file])
  }

  const decksByPlan = new Map<number, typeof officialDecks>()
  for (const deck of officialDecks) {
    const id = relId(deck.lessonPlan)
    if (id === null) continue
    const list = decksByPlan.get(id)
    if (list) list.push(deck)
    else decksByPlan.set(id, [deck])
  }

  // ONE row builder. The two lists differ only in the pinned suffix and the direct `?version=` link, so
  // the pinned caller decorates the finished row rather than the builder taking a mode flag — every
  // shared field is still written exactly once, which is the property the two old builders lacked.
  const buildRow = (v: (typeof versions)[number]): LessonRow | null => {
    const planId = relId(v.lessonPlan)
    const deliverables = deliverablesByVersion.get(v.id)
    if (planId == null || !deliverables) return null
    const sgId = relId(v.subjectGrade)
    const sg = sgId != null ? sgInfoById.get(sgId) : undefined
    const canEdit = isEditorFor(user, sgId ?? undefined)
    const lessonCount = v.lessons?.length ?? 0
    return {
      id: planId, // the row links to the plan; the detail page opens its Official version
      versionId: v.id, // …and the star toggles a favorite on that Official version (§10)
      subjectGradeId: sgId,
      subjectName: sg?.subjectName ?? 'Unknown subject',
      grade: sg?.grade ?? null,
      substrandId: v.meta?.substrand_id ?? '',
      // Clean structured name, else de-shout the stored `title` ("BIOLOGY GRADE 10: …"). Shared rule.
      substrandName: lessonDisplayName(v.meta?.substrand_name, v.title),
      strandName: v.unit?.strand ?? null,
      // Already read by `lessonAttachmentSelect`, so search by lesson title costs no extra query.
      lessonTitles: (v.lessons ?? []).flatMap((lesson) => lesson.title ?? []),
      lessonCount,
      presentationCount: presentationsShown(decksByPlan.get(planId), v),
      deliverables,
      supportingFiles: canEdit
        ? supportingFileLinks(supportingFilesByPlan.get(planId), lessonCount, v)
        : undefined,
      versionCount: versionCountByPlan.get(planId) ?? 1,
      planRound: roundByPlan.get(planId) ?? null,
      canEdit,
    }
  }

  const presentationRows: LessonRow[] = []
  const presentationPairs: [string, number][] = []
  const rows: LessonRow[] = []
  for (const v of versions) {
    const row = buildRow(v)
    if (!row) continue
    rows.push(row)
    if (!presentationStars.size) continue
    const planId = Number(row.id)
    for (const deck of decksByPlan.get(planId) ?? []) {
      const star = presentationStars.get(deck.id)
      if (!star) continue
      const shown = deckOnPlanVersion(deck, v)
      if (shown) {
        presentationRows.push(presentationFavoriteRow(row, shown, star))
      } else {
        // A retained version may still have a lesson the Official plan no longer includes.
        const match = await findPresentationLesson(payload, user, planId, deck)
        if (!match) continue
        const { version, lessonNumber } = match
        const context = {
          ...row,
          substrandId: version.meta?.substrand_id ?? '',
          substrandName: lessonDisplayName(version.meta?.substrand_name, version.title),
          strandName: version.unit?.strand ?? null,
        }
        presentationRows.push(
          presentationFavoriteRow(context, { ...deck, lessonNumber }, star, version.id),
        )
      }
      presentationPairs.push([presentationKey(star.versionId), star.id])
    }
  }
  const pinnedRows = pinned.flatMap((v) => {
    const row = buildRow(v)
    // A pinned pseudo-row links straight to its version and carries the ` · vX (pinned)` suffix; the
    // plan's own catalogue row owns the versions chip, so `canEdit` is irrelevant here (LibraryBrowser
    // gates the chip on `!pinnedSemver`).
    return row
      ? [
          {
            ...row,
            pinnedSemver: v.semver ?? undefined,
            // Issue 770: "Based on an older plan" when the pin is from before a replace.
            pinnedNote:
              versionRoundNote(planSeries, v, roundByPlan.get(relId(v.lessonPlan) ?? -1)) ??
              undefined,
            href: `/lessons/${row.id}?version=${v.id}`,
          },
        ]
      : []
  })

  // Data loading is done; everything after this is React render + RSC serialisation, which no timer
  // in here can see. That gap (Next's `application-code` minus `totalMs`) is itself the reading.
  t.report(payload.logger)

  return (
    <section className="lp">
      <PageHeader title="Lesson Plans" />
      <SchoolName name={await schoolNameForRender(payload)} />
      {/* Browsing (search + subject/grade filters) is fully CLIENT-side — the catalogue is one
          loaded dataset, so filtering must not cost a server round-trip per click (perf fix
          2026-07-09). The URL still carries ?q/&subject/&grade for shareable views. */}
      <LibraryBrowser
        rows={rows}
        pinnedRows={pinnedRows}
        presentationRows={presentationRows}
        favPairs={[...favByVersion, ...presentationPairs]}
        initial={{ q, subject, grade, view }}
        resume={resume}
        teaching={
          siteAdmin ? undefined : { userId: user.id, subjects: teachingSubjects, savedView }
        }
      />
    </section>
  )
}
