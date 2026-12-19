import { PRODUCT_NAME } from '@/lib/productName'
import AdminWelcomeDialog from '@/components/WelcomeDialog/AdminWelcomeDialog'
import { GettingStartedPanel } from '@/components/Manage/GettingStartedPanel'
import { ManageHeading } from '@/components/Manage/ManageHeading'
import { TechnicianGuideLink } from '@/components/Guide/TechnicianGuideLink'
import { readAdminWelcome, readSiteFacts, welcomeDeferred } from '@/lib/adminWelcome'
import SchoolName from '@/components/SchoolName'
import { schoolNameForRender } from '@/lib/systemFlags'
import React from 'react'
import Link from 'next/link'
import { Gutter } from '@payloadcms/ui'
import type { AdminViewServerProps } from 'payload'

import { RecentlyDeleted } from '../Manage/RecentlyDeleted'
import { countReplacedItems, listReplacedItems } from '../../lib/replacedItems'
import { canUseRecentlyDeleted, listDeletedItems } from '../../lib/deletedItems'
import { readRemovedDocuments } from '../../lib/readRemovedDocuments'
import { countCleanupCandidates, listCleanupCandidates } from '../../lib/cleanupCandidates'
import { CleanupVersions, LazyRemovedDocuments, LazyReplacedItems } from '../Manage/LazyPanels'
import {
  canImportDecks,
  canReadUsageCounts,
  isSiteAdmin,
  staffUser,
  subjectGradeIdsByRole,
} from '../../access'
import { deletableVersionsWhere } from '../../access/versioning'
import { resolveAccessSummary } from '../../lib/accessScopes'
import { assignmentCountsBySubjectGrade, NO_ASSIGNMENTS } from '../../lib/assignmentCounts'
import { collectBackupStatus } from '../../lib/backupStatus'
import { updateBrowserEnabled } from '../../lib/updateJobs'
import { currentAppVersion, releaseTagVersion } from '../../lib/appVersion'
import { newestMaterialsDate } from '../../ingest/schoolSetup/installed'
import { backupBrowserEnabled, backupUsbConfigured } from '../../lib/backupJobs'
import { BackupJobsPanel } from '../Manage/BackupJobsPanel'
import { BackupSetup } from '../Manage/BackupSetup'
import { ManageOffsiteBackup } from '../Manage/OffsiteBackup'
import { collectSystemFacts } from '../../lib/systemFacts'
import { readEmailOutcome } from '../../lib/emailOutcome'
import { relId, distinctIds } from '../../lib/relId'
import { lessonDisplayName } from '../../lib/substrand'
import type { User } from '../../payload-types'
import { CandidateList, type CandidateRow } from './CandidateList'
import { DeletePlansPanel, type PlanRow } from './DeletePlansPanel'
import { buildRolesAccess } from '../../lib/editorGroups'
import { startRenderTimings } from '../../lib/renderTimings'
import { RolesAccessPanel } from '../Manage/RolesAccessPanel'
import { BackupStatusPanel } from '../Manage/BackupStatusPanel'
import { SystemFactsPanel } from '../Manage/SystemFactsPanel'
import { SystemFeaturesPanel } from '../Manage/SystemFeaturesPanel'
import { TermDatesPanel } from '../Manage/TermDatesPanel'
import { UsagePanel } from '../Manage/UsagePanel'
import { SystemUpdatePanel } from '../Manage/SystemUpdatePanel'
import type { FeatureValues } from '../Manage/systemFeaturesState'
import { SAVEABLE_FLAGS } from '../../lib/systemFlagNames'
import { readFeaturesSettings } from '../Manage/readFeaturesSettings'
import { AccordionPanel, AccordionProvider, WhenOpened } from '../Manage/Accordion'
import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import { backgroundStatus } from '@/ingest/aresUpload/backgroundJobs'
import { UploadIntro } from '@/app/(frontend)/ares-upload/UploadIntro'
import {
  PANEL_IDS,
  resolveServerPanelState,
  withAncestors,
  type PanelId,
} from '../Manage/panelState'
import { SECOND_SITE_ADMIN_STEP } from '@/lib/gettingStarted'
import {
  SubjectsAndGradesPanel,
  type SubjectRow,
  type SubjectGradeRow,
} from '../Manage/SubjectsAndGradesPanel'
import { UsersPanel } from '../Manage/UsersPanel'
import { PendingApprovals } from '../Manage/PendingApprovals'
import { TeacherImportPanel } from '../Manage/TeacherImportPanel'
import { UnsavedWorkList, type UnsavedWorkItem } from '../Manage/UnsavedWorkList'
import { ClockCheck } from '../Manage/ClockCheck'
import { listUnsavedWork } from '../../lib/editRecovery/unsavedWork'
import {
  findCleanupSeriesParents,
  listPersonalVersions,
  type PersonalVersionRow,
} from '../../lib/personalVersions'
import { deckSeries, planSeries, type VersionSeries } from '../../lib/versionSeries'
import { captureKeptUntil } from '../../lib/editRecovery/ttl'
import { formatDay } from '../../lib/formatDate'
import { listPendingEditingAccess } from '../../lib/editingAccessRequests'
import { listAwaitingApproval } from '../../lib/awaitingApproval'
import { awaitingApprovalHeading, TEACHING_GRADES, type GridRow } from '../../lib/teachingGrid'
import type { AccessGrid } from '../Manage/UserAccessForm'
import { canEmailAccountConfirmation, usesEmailedConfirmation } from '../../lib/accountConfirmation'
import { readInstallationId } from '../../lib/identity/installationId'
import { termCorrectionsOf } from '../../lib/termDates'
import { termDatesToday } from '../../lib/termDatesToday'

/**
 * Manage — THE role-scoped functions page (IA redesign, DECISIONS 2026-07-01 "late"), replacing the
 * old quiet dashboard. ONE scrollable page of stacked sections, strictly cumulative by role;
 * everything else in the product happens in the library (`/`) and on the lesson page.
 *
 * The per-section rationale lives at each section in the JSX rather than in a second inventory here,
 * which drifted the last time the order changed — and drifted again by 2026-08-18, when this header
 * still described five flat sections (two under names that were never panel titles) after the page had
 * become groups of nested panels. The inventory is gone rather than corrected; the ⚑ above
 * `AccordionProvider` is the one account of the shape, and it deliberately gives no box COUNT —
 * availability is data-dependent, so every count written here has gone stale. Two claims worth keeping out of the JSX:
 *
 *   - Both cleanup queues use the same `deletableVersionsWhere` policy as collection delete
 *     access. Only administrators get these queues. Personal lists use the same version read with
 *     an authorship filter (Proposal B, 2026-10-22).
 *   - The editors widget is deliberately NOT the native Users table (decided); the server-side
 *     `enforceAssignmentScope` hook remains the write authority regardless of what it renders.
 *
 * Server component: gathers everything with the CALLER's access (`overrideAccess: false`), renders
 * client components for the interactive bits. Dates are formatted server-side (fixed locale) so
 * hydration can't mismatch. Wrapped in Payload's `Gutter` so it lines up with every admin page.
 */
/** Heading fallback when a subject-grade's Subject can't be resolved (can't-happen; fails visibly). */
const UNKNOWN_SUBJECT = 'Unknown subject'

const documentSections = [
  {
    series: planSeries,
    id: 'plans',
    title: 'Lesson plans',
    deleteName: 'plan',
    deleteDescription:
      'This removes all versions, presentations and other files for each selected plan.',
  },
  {
    series: deckSeries,
    id: 'presentations',
    title: 'Presentations',
    deleteName: 'presentation',
    deleteDescription: 'This removes their saved versions and drafts.',
  },
] as const satisfies readonly {
  series: VersionSeries
  id: PanelId
  title: string
  deleteName: string
  deleteDescription: string
}[]

export default async function AdminDashboard({
  initPageResult,
  searchParams,
}: AdminViewServerProps) {
  const { req } = initPageResult
  const user = (req.user as User | null) ?? null
  const payload = req.payload

  const siteAdmin = isSiteAdmin(user)
  const adminSgIds = subjectGradeIdsByRole(user, ['subjectAdmin'])
  const isAdmin = siteAdmin || adminSgIds.length > 0
  const canEditSomewhere =
    siteAdmin || subjectGradeIdsByRole(user, ['editor', 'subjectAdmin']).length > 0
  const canUpload = canImportDecks(user)
  const showRecentlyDeleted = canUseRecentlyDeleted(user)
  const showUsage = canReadUsageCounts(staffUser(req.user))

  // The deletable-candidates scope comes from the SAME where-builder the delete access uses
  // (`deletableVersionsWhere`) — single source, so this list can never drift from what the server
  // would actually let the user delete. Run independent queries concurrently.
  // No-op unless RENDER_TIMINGS=1 (lib/renderTimings.ts). Kept after the depth-0 rewrite so the next
  // change to this page can be measured rather than reasoned about — on the catalogue every plausible
  // cause turned out to be the wrong one (DECISIONS 2026-08-03 perf). Each find is timed individually;
  // the `Promise.all` barrier is deliberately NOT wrapped, since it is just the largest of them.
  const t = startRenderTimings('/admin')
  const deletable = deletableVersionsWhere(user)
  // Issue 958. Big-school baseline (docs/TESTING.md, main e154abf): Manage took 3.2 s for a Site
  // Administrator, 3.07 s of it `presentations.versions` for a panel that was closed. Panels with many
  // rows now read them when first opened (`components/Manage/LazyPanels.tsx`), and this render reads
  // them only when the request asks for that panel open, so a `?open=` link still arrives filled.
  // Resolved against EVERY panel id so these reads can join the first wave; each still has its role
  // gate, and a panel the caller cannot see is never rendered.
  const requestedOpen = resolveServerPanelState(searchParams, PANEL_IDS).open
  const opening = (id: PanelId) => requestedOpen.includes(id)
  // New on every server render, so those panels re-read their rows after a `router.refresh()`.
  const renderKey = crypto.randomUUID()
  // The same Site Administrator reads also feed repair and whole-document deletion.
  const plans = siteAdmin
    ? t.time('plans', () =>
        payload.find({
          collection: planSeries.parent,
          overrideAccess: false,
          user,
          depth: 0,
          pagination: false,
          sort: 'title',
          select: { title: true, subjectGrade: true, officialVersion: true },
        }),
      )
    : null
  const decks = siteAdmin
    ? t.time('decks', () =>
        payload.find({
          collection: deckSeries.parent,
          overrideAccess: false,
          user,
          depth: 0,
          pagination: false,
          select: {
            title: true,
            lessonPlan: true,
            subjectGrade: true,
            lessonNumber: true,
            substrandId: true,
            officialVersion: true,
          },
        }),
      )
    : null
  // Never throws: a failed read renders Features as "unavailable" (`readFeaturesSettings`).
  const settings = siteAdmin
    ? t.time('systemSettings', () => readFeaturesSettings(payload, { user, req }))
    : null
  const updatesEnabled = updateBrowserEnabled()
  const [
    // ⚑ `typeLabel` is deliberately NOT taken. The user type stopped being printed beside the page
    // title on 2026-08-18 (operator decision): a signed-in user knows which kind of account they hold,
    // and the avatar menu states it on every page anyway — this page said it a second time, in the
    // one position on the page reserved for the page's own identity. `resolveAccessSummary` still
    // returns it, unchanged, for the menu; only the `lines` half is rendered here. The truthfulness
    // contract documented in `AppNav` is about that menu and is untouched.
    recentlyDeleted,
    replacedRows,
    replacedTotal,
    { lines: roleLines },
    rolesAccess,
    plansRes,
    taxonomySubjectsRes,
    taxonomyGradesRes,
    assignmentCounts,
    systemFacts,
    backupStatus,
    systemSettings,
    materialsDate,
    removedDecks,
    removedFiles,
    unsavedWork,
    seriesWork,
    decksRes,
    pendingAccounts,
    pendingTeachers,
    installationId,
  ] = await Promise.all([
    showRecentlyDeleted ? t.time('recentlyDeleted', () => listDeletedItems(req)) : [],
    // Issue 770: Site-Admin-only, and the panel appears only when something is in it. Issue 958:
    // counted, and listed only for a request that opens the panel.
    siteAdmin && opening('replaced') ? t.time('replacedItems', () => listReplacedItems(req)) : null,
    siteAdmin && !opening('replaced')
      ? t.time('replacedCount', () => countReplacedItems(req))
      : null,
    t.time('accessSummary', () => resolveAccessSummary(req.payload, user)),
    // ---- Editors widget: the whole role gate + trusted query + projection, as ONE unit ----
    // `buildRolesAccess` (lib/editorGroups.ts) owns the gate, the `overrideAccess: true` read and
    // the client projection together, because the email carve-out is only sound while they cannot be
    // separated — inlined here it was an emergent property of several conditions consulting the same
    // general-purpose `isAdmin`. It returns [] for a non-administrator without querying, and it is
    // covered per-role by `tests/int/editorGroupsAccess.int.spec.ts`.
    t.time('rolesAccess', () => buildRolesAccess({ payload, user })),
    plans,
    // ---- Taxonomy panels (PR 3) ----
    // ⚑ THE WHOLE TAXONOMY, not the subset the delete panel resolves further down. That lookup is
    // keyed by the subject-grades this page's CONTENT references; these panels edit the taxonomy
    // itself, so a subject with no grades yet — exactly the one an administrator is most likely to
    // be here to fix — would be missing from it. Two separate reads for two separate jobs.
    //
    // Server-loaded rather than lazy: D11 makes only the Users panel lazy and keeps every bounded
    // panel server-rendered, and a curriculum is tens of rows. The panels filter what is already
    // here instead of issuing a request per keystroke.
    siteAdmin
      ? t.time('taxonomySubjects', () =>
          payload.find({
            collection: 'subjects',
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            sort: 'name',
            select: { name: true },
          }),
        )
      : null,
    siteAdmin
      ? t.time('taxonomyGrades', () =>
          payload.find({
            collection: 'subject-grades',
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            sort: 'displayName',
            select: { displayName: true, subject: true, grade: true },
          }),
        )
      : null,
    // Counts only — no identities, so this is a plain trusted aggregate rather than a second
    // `editorGroups`-style projection. It feeds the delete confirmation's cascade warning; see the
    // ⚑ in lib/assignmentCounts.ts for why that warning exists at all.
    siteAdmin ? t.time('assignmentCounts', () => assignmentCountsBySubjectGrade(payload)) : null,
    // ---- Manage → System (Site-Admin only) ----
    // Computed, never stored, and skipped entirely for everyone else — it probes the PDF sidecar over
    // the network and stats the artifact cache, which nobody but a Site Admin can see the result of.
    // `collectSystemFacts` never throws; a failed probe reports `unknown`. Nor does
    // `readEmailOutcome` (when email last went out or failed, issue 737): unreadable means no record.
    siteAdmin
      ? t.time('systemFacts', async () => collectSystemFacts(await readEmailOutcome(payload)))
      : null,
    // Host-written records and the restore journal, read through the read-only `out/ops` mount, plus
    // the agreement settings. Never throws: an unreadable record is simply absent (design A5).
    siteAdmin ? t.time('backupStatus', () => collectBackupStatus()) : null,
    settings,
    settings && updatesEnabled
      ? settings.then((settings) =>
          settings?.features?.onlineSchool === true
            ? null
            : t.time('materialsDate', () => newestMaterialsDate(payload)),
        )
      : null,
    // "Documents without a lesson", read only for a request that opens the panel showing them.
    isAdmin && opening('presentations')
      ? t.time('removedDocuments.presentations', () => readRemovedDocuments(payload, user, 'decks'))
      : undefined,
    isAdmin && opening('other-files')
      ? t.time('removedDocuments.files', () =>
          readRemovedDocuments(payload, user, 'supporting-files'),
        )
      : undefined,
    // ---- Your drafts (every role that can edit; empty for everyone else) ----
    // The CALLER's own captures only — `listUnsavedWork` keys on `user.id` and re-applies the read
    // and editing-access gates the restore path would. See `lib/editRecovery/unsavedWork.ts`.
    user ? t.time('unsavedWork', () => listUnsavedWork(req, user)) : [],
    Promise.all(
      documentSections.map(async (section) => {
        const { series, id } = section
        const loadCleanup = async () => {
          if (!user || !isAdmin || deletable === false)
            return { cleanupCount: 0, cleanupRows: undefined, parents: [] }
          const parentRead = series.parent === planSeries.parent ? plans : decks
          // Issue 958: the rows only for a request that opens "Delete individual versions" (still
          // timed as `presentations.versions`, the big-school baseline's 3.07 s); otherwise a count,
          // which decides whether that panel is shown.
          if (opening(`${id}.versions` as const)) {
            const cleanupRows = await t.time(`${id}.versions`, () =>
              listCleanupCandidates(req, user, series),
            )
            const parents = parentRead ? (await parentRead).docs : []
            return { cleanupCount: cleanupRows.length, cleanupRows, parents }
          }
          const parents = parentRead
            ? (await parentRead).docs
            : await t.time(`${id}.parents`, () => findCleanupSeriesParents(req, user, series))
          const cleanupCount = await t.time(`${id}.versionCount`, () =>
            countCleanupCandidates(req, user, series, parents),
          )
          return { cleanupCount, cleanupRows: undefined, parents }
        }
        const [cleanup, personal] = await Promise.all([
          loadCleanup(),
          user ? t.time(`${id}.mine`, () => listPersonalVersions(req, user, series)) : [],
        ])
        return { ...section, ...cleanup, personal }
      }),
    ),
    decks,
    // ---- Accounts awaiting approval (Site-Admin only) ----
    siteAdmin ? t.time('awaitingApproval', () => listAwaitingApproval(req)) : [],
    isAdmin ? t.time('pendingEditingAccess', () => listPendingEditingAccess(req)) : [],
    // ---- Installation id (Site-Admin only; never throws) ----
    siteAdmin ? t.time('installationId', () => readInstallationId(payload)) : null,
  ])
  const awaitingApproval = pendingAccounts.length
  const replacedCount = replacedRows?.length ?? replacedTotal ?? 0
  // Same scope as the Manage badge (`countWaitingForApproval`): accounts plus decidable requests.
  const awaitingHeading = awaitingApprovalHeading(
    awaitingApproval,
    pendingTeachers.reduce((sum, teacher) => sum + teacher.requests.length, 0),
  )
  const onlineSchool = systemSettings?.features?.onlineSchool === true
  const emailEnabled = usesEmailedConfirmation(systemSettings?.features?.emailConfirmation)
  // Hoisted beside the other unwraps because `sgById` below reads it for a Site Admin — see wave 2.
  const taxonomyGradeDocs = taxonomyGradesRes?.docs ?? []
  const planDocs = plansRes?.docs ?? []
  const deckDocs = decksRes?.docs ?? []

  // ---- Wave 2: resolve the few display strings the rows need, EXPLICITLY. ----
  // This replaces `depth: 2` on the version reads above. No collection sets `defaultPopulate`, so
  // a populated document came back WHOLE, and depth 2 walked version → lessonPlan → officialVersion —
  // refetching entire lesson bundles (`lessons[]`, `finalExplanation`, `summaryTable`) to render a
  // title, a grade label, an author and a date. Measured 2026-08-04 on a 43-plan corpus: ~8.0s to
  // produce ONE candidate row, ~1.8× the catalogue's ~4.6s. After this rewrite: ~170ms, same rows.
  // The catalogue had the same shape and was fixed the same way (DECISIONS 2026-08-04 late): ~4.5s →
  // ~0.63s, `depth: 0` plus a subject-grade and a subject lookup.
  //
  // Each lookup is depth 0, over DISTINCT ids, projected to the one field it needs, and keeps the
  // caller's access (`overrideAccess: false` + `user`) — population respected access too, so this
  // widens nothing. The cleanup queue's author names moved with its rows to `lib/cleanupCandidates.ts`
  // (issue 958), which reads `users` the same way: the names-only roster, selecting ONLY `name`.
  const sgIds = distinctIds([
    ...planDocs.map((p) => relId(p.subjectGrade)),
    // Labels for "Your drafts" and "Your saved versions" ride this lookup rather than queries of their own.
    ...unsavedWork.map((w) => w.subjectGradeId),
    ...seriesWork.flatMap(({ personal }) => personal.map((v) => v.subjectGradeId)),
  ])
  const officialIds = distinctIds(planDocs.map((p) => relId(p.officialVersion)))

  const [sgRes, officialMetaRes] = await Promise.all([
    // ⚑ SKIPPED FOR A SITE ADMIN, who already holds every subject-grade from the taxonomy read in
    // wave 1 with this exact projection. PR 3 introduced that superset read and left this subset
    // query running beside it — two concurrent scans of one table for one page.
    sgIds.length === 0 || siteAdmin
      ? null
      : t.time('subjectGrades', () =>
          payload.find({
            collection: 'subject-grades',
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            where: { id: { in: sgIds } },
            // `displayName` labels the candidate rows; `grade` + `subject` feed the delete panel's
            // curriculum grouping, which composes its own heading with `subjectGradeLabel()` so it
            // reads identically to the library catalogue's (lib/substrand.ts).
            select: { displayName: true, grade: true, subject: true },
          }),
        ),
    officialIds.length === 0
      ? null
      : t.time('officialMeta', () =>
          payload.find({
            collection: 'lesson-bundle-versions',
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            where: { id: { in: officialIds } },
            // `substrand_id` + `unit.strand` are the delete panel's curriculum coordinates (its
            // "1.1" and its strand heading). Two extra projected columns on a find that already
            // runs — NOT a reason to raise `depth`, which is what cost 8s here (see the ⚑ below).
            select: { meta: { substrand_name: true, substrand_id: true }, unit: { strand: true } },
          }),
        ),
  ])

  /** Official version id → the display fields BOTH Site-Admin panels read off it. */
  const officialInfoById = new Map<
    number,
    { substrandName?: string; substrandId: string; strandName: string | null }
  >()
  for (const v of officialMetaRes?.docs ?? []) {
    officialInfoById.set(v.id, {
      substrandName: v.meta?.substrand_name ?? undefined,
      substrandId: v.meta?.substrand_id ?? '',
      strandName: v.unit?.strand ?? null,
    })
  }

  // The delete panel's headings are "<Subject> · Grade N", so the subject NAME is needed — one hop
  // past the subject-grade rows, hence one more depth-0 find over distinct ids. Sequential because
  // the subject ids live on those rows (the catalogue page resolves the same thing the same way,
  // for ~8ms). Site-Admin-only: nothing else on the page needs it, so no other role pays for it.
  // ⚑ THIS WAVE IS GONE, and it was the page's ONLY sequential await outside a barrier. It existed
  // because the subject ids lived on the subject-grade rows fetched in wave 2 — a real dependency
  // when written, and gated `siteAdmin` because only the delete panel needed it. PR 3 then fetched
  // EVERY subject in wave 1, for the same role, with the identical projection and access posture,
  // which made this read a strict subset of data already in memory and its serialising dependency
  // false. A Site Admin's Manage render now runs two DB waves instead of three.
  const subjectNameById = new Map<number, string>()
  for (const s of taxonomySubjectsRes?.docs ?? []) if (s.name) subjectNameById.set(s.id, s.name)
  /**
   * subject-grade id → every display field the rows on this page read off it: the stored
   * `displayName` for candidate rows, and the subject name + grade the delete panel's curriculum
   * grouping needs. ONE map keyed by subject-grade id rather than two built from the same docs —
   * and one home for the missing-subject fallback.
   */
  const sgById = new Map<number, { label: string; subjectName: string; grade: number | null }>()
  // One source or the other, never both: a Site Admin has the whole taxonomy from wave 1, every
  // other role has the referenced subset from wave 2.
  for (const sg of sgRes?.docs ?? taxonomyGradeDocs) {
    const subjectId = relId(sg.subject)
    sgById.set(sg.id, {
      label: sg.displayName ?? '',
      subjectName:
        (subjectId != null ? subjectNameById.get(subjectId) : undefined) ?? UNKNOWN_SUBJECT,
      grade: sg.grade ?? null,
    })
  }
  const sgLabelOf = (id: number | null) => (id != null ? sgById.get(id)?.label : undefined) ?? ''

  const unsavedRows: UnsavedWorkItem[] = unsavedWork.map(
    ({ capturedAt, subjectGradeId, ...rest }) => ({
      ...rest,
      sgLabel: sgLabelOf(subjectGradeId),
      capturedOn: formatDay(capturedAt),
      keptUntil: formatDay(captureKeptUntil(capturedAt)),
    }),
  )
  // "Your saved versions". The cleanup queue's rows are built the same way in `listCleanupCandidates`.
  const candidateRow = ({
    subjectGradeId,
    createdAt,
    official,
    ...version
  }: PersonalVersionRow): CandidateRow => ({
    ...version,
    sgLabel: sgLabelOf(subjectGradeId),
    authorName: null,
    savedAt: createdAt ? formatDay(createdAt) : '',
    isOfficial: official === 'yes',
  })

  // The Site Admin's parent rows supply the delete panel and the links for Official-version repair.
  const planRows: PlanRow[] = []
  if (plansRes) {
    for (const p of planDocs) {
      const officialId = relId(p.officialVersion)
      const sgId = relId(p.subjectGrade)
      const official = officialId != null ? officialInfoById.get(officialId) : undefined
      const sg = sgId != null ? sgById.get(sgId) : undefined
      const label = lessonDisplayName(official?.substrandName, p.title)
      // The panel groups these with the SAME `groupLessons` the library catalogue uses, so a plan
      // carries curriculum coordinates rather than a pre-formatted scope string. A plan with no
      // Official version (the Repair case below) has no coordinates — it lands in an "Other" strand
      // sorted last, and stays deletable, which is the whole point of listing it.
      planRows.push({
        id: p.id,
        substrandName: label,
        substrandId: official?.substrandId ?? '',
        strandName: official?.strandName ?? null,
        subjectName: sg?.subjectName ?? UNKNOWN_SUBJECT,
        grade: sg?.grade ?? null,
      })
    }
  }

  const planRowsById = new Map(planRows.map((row) => [row.id, row]))
  const deckRows: PlanRow[] = deckDocs.map((deck) => {
    const plan = planRowsById.get(relId(deck.lessonPlan) ?? -1)
    const grade = sgById.get(relId(deck.subjectGrade) ?? -1)
    return {
      id: deck.id,
      substrandName: `Lesson ${deck.lessonNumber} · ${deck.title}`,
      substrandId: deck.substrandId,
      strandName: plan?.strandName ?? null,
      subjectName: grade?.subjectName ?? UNKNOWN_SUBJECT,
      grade: grade?.grade ?? null,
    }
  })

  const seriesPanels = seriesWork.map(
    ({
      id,
      title,
      series,
      deleteName,
      deleteDescription,
      cleanupCount,
      cleanupRows,
      personal,
      parents,
    }) => {
      const parentRows = series.parent === planSeries.parent ? planRows : deckRows
      const parentsById = new Map(parents.map((p) => [p.id, p]))
      const repair = parentRows.filter(
        (row) => relId(parentsById.get(row.id)?.officialVersion) == null,
      )
      const saved = personal.map(candidateRow)
      const drafts = unsavedRows.filter(
        (row) => (row.collection ?? planSeries.versions) === series.versions,
      )
      const showSavedVersions = canEditSomewhere || saved.length > 0
      const showDrafts = canEditSomewhere || drafts.length > 0
      const savedEmpty = `You have no saved versions yet. Open a ${series.label}, choose Edit, then save your changes. Your saved work will appear here.`
      const showCleanup = isAdmin && cleanupCount > 0

      const panels: (
        { id: PanelId; title: string; count?: number; children: React.ReactNode } | false | null
      )[] = [
        showSavedVersions && {
          id: `${id}.mine`,
          title: 'Your saved versions',
          count: saved.length,
          children: (
            <>
              <p className="lp-manage__desc">Versions you have saved, newest first.</p>
              <CandidateList
                rows={saved}
                collection={series.versions}
                emptyText={savedEmpty}
                showAuthor={false}
                showContinueEditing
                searchLabel={
                  id === 'plans' ? 'Search your saved versions' : 'Search your saved presentations'
                }
              />
            </>
          ),
        },
        showDrafts && {
          id: `${id}.drafts`,
          title: 'Your drafts',
          count: drafts.length,
          children: <UnsavedWorkList rows={drafts} />,
        },
        siteAdmin && {
          id: `${id}.delete`,
          title: `Delete a ${deleteName} (all versions)`,
          children: (
            <>
              <p className="lp-manage__desc">
                Select the {deleteName}s to delete. {deleteDescription}
              </p>
              {/* Every plan or presentation is a row: built only once the panel is opened. */}
              <WhenOpened id={`${id}.delete`}>
                <DeletePlansPanel rows={parentRows} collection={series.parent} />
              </WhenOpened>
            </>
          ),
        },
        showCleanup && {
          id: `${id}.versions`,
          title: 'Delete individual versions',
          children: (
            <>
              <p className="lp-manage__desc">
                Open a saved version to review it, or delete one that is not currently Official.
              </p>
              <CleanupVersions
                series={id}
                collection={series.versions}
                emptyText={savedEmpty}
                searchLabel={
                  id === 'plans'
                    ? 'Search versions to delete'
                    : 'Search presentation versions to delete'
                }
                renderKey={renderKey}
                initial={cleanupRows}
              />
            </>
          ),
        },
        siteAdmin &&
          repair.length > 0 && {
            id: `${id}.repair`,
            title: 'Set an Official version',
            children: (
              <>
                <p className="lp-manage__desc">
                  These {deleteName}s have no Official version selected. Open a {deleteName} to
                  choose which saved version should be Official.
                </p>
                <ul className="lp-manage__list">
                  {repair.map((row) => (
                    <li key={row.id}>
                      <Link
                        className="lp-manage__link"
                        href={`/admin/collections/${series.parent}/${row.id}`}
                      >
                        {row.substrandName}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ),
          },
      ]
      return {
        id,
        title,
        panels: panels.filter((panel) => panel !== false && panel !== null),
        candidateCount: cleanupCount,
      }
    },
  )
  t.report(payload.logger, {
    candidates: seriesPanels.reduce((count, section) => count + section.candidateCount, 0),
    plans: planRows.length,
  })

  /**
   * The taxonomy panels' rows (PR 3).
   *
   * `subjectGradeCount` is tallied from the grades list already fetched rather than counted per
   * subject: it exists only to tell an administrator why `guardSubjectDelete` will refuse — a Subject
   * cannot be deleted while grades still belong to it — and one pass over a bounded list beats one
   * query per row for a number that is advisory either way.
   */
  const gradeCountBySubject = new Map<number, number>()
  for (const doc of taxonomyGradeDocs) {
    const subjectId = relId(doc.subject)
    if (subjectId != null)
      gradeCountBySubject.set(subjectId, (gradeCountBySubject.get(subjectId) ?? 0) + 1)
  }
  // The review grid lists only subjects with a Grade 10-12 subject-grade, like the teacher's (#856).
  const teachingSubjectIds = new Set(
    taxonomyGradeDocs.flatMap((doc) =>
      TEACHING_GRADES.includes(doc.grade) ? [relId(doc.subject)] : [],
    ),
  )
  const approvalSubjects = (taxonomySubjectsRes?.docs ?? []).filter(({ id }) =>
    teachingSubjectIds.has(id),
  )
  const taxonomySubjects: SubjectRow[] = (taxonomySubjectsRes?.docs ?? []).map((doc) => ({
    id: doc.id,
    name: doc.name,
    subjectGradeCount: gradeCountBySubject.get(doc.id) ?? 0,
  }))
  const taxonomyGrades: SubjectGradeRow[] = taxonomyGradeDocs.flatMap((doc) => {
    const subjectId = relId(doc.subject)
    // A subject-grade with no resolvable subject cannot be edited by a form whose subject control is
    // a picker over known subjects, so drop it rather than render a row whose Save would be a guess.
    // `subject` is required and NOT NULL, so this is unreachable rather than expected.
    if (subjectId == null || doc.grade == null) return []
    return [
      {
        id: doc.id,
        // ⚑ `||`, NOT `??` — and I wrote the ⚑ recording exactly this in `endpoints/userSearch.ts`
        // during PR 2b, then copied the pre-fix spelling here. `displayName` can be a present EMPTY
        // string, which `??` passes through. Not cosmetic on this row: the same value becomes the
        // delete button's accessible name and the confirmation sentence, so an empty one yields a
        // destructive control called "Delete " and a dialog reading "Delete ? This cannot be undone."
        displayName: doc.displayName || `Subject grade ${doc.id}`,
        subjectId,
        grade: doc.grade,
        assignments: assignmentCounts?.get(doc.id) ?? NO_ASSIGNMENTS,
      },
    ]
  })
  // Access can be set as soon as the subject-grade exists, before lesson plans arrive.
  const accessCellsBySubject = new Map<number, GridRow['cells']>()
  const accessGrades = new Set<number>()
  for (const { id, subjectId, grade } of taxonomyGrades) {
    if (!TEACHING_GRADES.includes(grade)) continue
    const cells = accessCellsBySubject.get(subjectId) ?? {}
    cells[grade] = { id }
    accessCellsBySubject.set(subjectId, cells)
    accessGrades.add(grade)
  }
  const rosterById = new Map(
    (siteAdmin ? rolesAccess.roster : []).map(({ id, name }) => [id, { id, name }]),
  )
  const accessGrid: AccessGrid = {
    rows: approvalSubjects.map(({ id, name }) => ({
      id,
      name,
      cells: accessCellsBySubject.get(id) ?? {},
    })),
    columns: TEACHING_GRADES.map((grade) => ({ grade, comingLater: !accessGrades.has(grade) })),
    administrators: Object.fromEntries(
      rolesAccess.groups.map(({ sgId, subjectAdminIds }) => [
        sgId,
        [...new Set(subjectAdminIds)].flatMap((id) => rosterById.get(id) ?? []),
      ]),
    ),
  }

  // One entry per LEAF `AccordionPanel` below, in the same order and with the same condition, so the
  // two can be diffed by eye. Document sections share their leaf lists with the render. Typed
  // `PanelId`, so a typo is a compile error rather than a panel that
  // silently refuses to open.
  //
  // ⚑ THE GROUPS ARE DERIVED, NOT LISTED, and that is a correctness property rather than brevity.
  // A group must be available exactly when at least one of its children is: broader and it renders as
  // an empty box, narrower and `parseOpen` drops the visible children as orphans, so a deep link to a
  // panel the caller CAN see silently opens nothing. Hand-writing the disjunction states that rule in
  // a second place — `(siteAdmin || canSeeRolesAccess) && 'users'` was correct on the day it was
  // typed, and `siteAdmin && 'curriculum'` was only correct by coincidence, waiting for the first
  // child with a different gate. `withAncestors` IS this rule (it is what `parseOpen` uses to open a
  // nested panel's parents) and it returns render order, so the list stays diffable against the JSX.
  const canSeeRolesAccess = rolesAccess.groups.length > 0
  const availablePanels = withAncestors(
    (
      [
        siteAdmin && 'users.accounts',
        siteAdmin && 'users.import-teachers',
        canSeeRolesAccess && 'users.access',
        siteAdmin && 'curriculum',
        showUsage && 'usage',
        ...seriesPanels.flatMap(({ panels }) => panels.map(({ id }) => id)),
        isAdmin && 'other-files',
        canUpload && 'upload',
        showRecentlyDeleted && 'recently-deleted',
        siteAdmin && replacedCount > 0 && 'replaced',
        // `systemFacts &&`, the same clause the JSX uses — the ⚑ above asks for one spelling so the
        // list can be diffed against the render by eye. It is non-null exactly when `siteAdmin` is.
        !!systemFacts && 'system.deployment',
        !!backupStatus && 'system.backups',
        !!systemFacts && updatesEnabled && 'system.update',
        siteAdmin && 'system.features',
        siteAdmin && 'system.term-dates',
      ] satisfies (PanelId | false)[]
    ).filter((id) => id !== false),
  )

  // Resolve the accordion's opening state HERE, on the server. Deriving it on the client instead
  // produced a genuine hydration mismatch — server "closed" against client "open" — which React
  // reports and does NOT patch up; deferring it to an effect would instead make every deep link
  // visibly flash open after paint. Server-resolved, a shared `?open=…` link renders in its final
  // shape on first paint, the same property the frontend's `LibraryBrowser` has for its filters.
  //
  // ⚑ The query comes from the `searchParams` PROP, not from `req`. `PayloadRequest` does expose a
  // `search`, and it is EMPTY here — verified in the browser (2026-08-17), where a deep link silently
  // opened nothing and then had its query scrubbed away. `@payloadcms/next`'s Root view awaits Next's
  // `searchParams` and passes it to the custom view as its own prop
  // (`views/Root/index.js`), which is the only copy that carries the page's query.
  const { open: serverOpen, at: serverAt } = resolveServerPanelState(searchParams, availablePanels)

  const panelEnabled =
    siteAdmin &&
    systemSettings &&
    !systemSettings.gettingStarted?.finished &&
    !systemSettings.gettingStarted?.panelHidden
  const needsSiteWelcome = user && siteAdmin && !user.siteWelcomeRead && !welcomeDeferred(user)
  const siteFacts =
    systemSettings &&
    !systemSettings.gettingStarted?.finished &&
    (panelEnabled || needsSiteWelcome || (siteAdmin && systemSettings.gettingStarted?.panelHidden))
      ? await readSiteFacts(payload, systemSettings, {
          req,
          planCount: plansRes?.totalDocs,
          backupAt: backupStatus?.recentRoutineSuccessAt ?? null,
        })
      : undefined
  const adminWelcome =
    user && isAdmin
      ? await readAdminWelcome(payload, user, { settings: systemSettings, facts: siteFacts })
      : null

  const schoolName = await schoolNameForRender(payload)

  return (
    <Gutter className="lp-admin-dash lp-manage">
      {user && adminWelcome && <AdminWelcomeDialog name={user.name} welcome={adminWelcome} />}
      {/* Just the title. The user-type line that used to sit beside it ("Manage · Site administrator")
          is gone — see the ⚑ on the `typeLabel` destructure above — and with it the `__head` flex row
          that existed only to put two elements on one baseline. The SCOPE lines below stay: those say
          something no other surface does. Copy rationale:
          docs/DESIGN-user-model-language-2026-07-29.md; why a site admin has no scope line: the ⚑ in
          lib/accessScopes.ts. */}
      <ManageHeading
        siteAdmin={siteAdmin}
        setupFinished={Boolean(systemSettings?.setupFinishedAt)}
        panelHidden={Boolean(systemSettings?.gettingStarted?.panelHidden)}
        checklistFinished={Boolean(systemSettings?.gettingStarted?.finished)}
      />
      <SchoolName name={schoolName} />
      {panelEnabled && siteFacts && (
        <GettingStartedPanel
          facts={siteFacts}
          setupFinished={Boolean(systemSettings.setupFinishedAt)}
        />
      )}
      {roleLines.length > 0 && (
        <div className="lp-admin-dash__identity">
          {roleLines.map((line) => (
            <p key={line} className="lp-admin-dash__scope">
              {line}
            </p>
          ))}
        </div>
      )}

      {/* Site Administrators only: an offline server's clock can drift years after a power cut. */}
      {siteAdmin && <ClockCheck />}
      {awaitingHeading && (
        <section className="lp-manage__awaiting" aria-labelledby="lp-awaiting-heading">
          <h2 id="lp-awaiting-heading" className="lp-manage__awaiting-title">
            {awaitingHeading}
          </h2>
          <p className="lp-manage__desc">
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- open the Users panel on a full load */}
            <a href="/admin?open=users&at=users">Review what’s waiting for you</a>
          </p>
        </section>
      )}

      <AccordionProvider available={availablePanels} initialOpen={serverOpen} initialAt={serverAt}>
        {(siteAdmin || canSeeRolesAccess) && (
          <AccordionPanel id="users" title="Users">
            {(pendingAccounts.length > 0 || pendingTeachers.length > 0) && (
              <PendingApprovals
                accounts={pendingAccounts}
                teachers={pendingTeachers}
                subjects={siteAdmin ? approvalSubjects : null}
              />
            )}
            {siteAdmin && (
              <AccordionPanel id="users.accounts" title="People">
                <p className="lp-manage__desc">
                  Find a person to change their details or access. Use Disable sign-in when a
                  teacher leaves; it keeps their work.
                </p>
                {panelEnabled && !siteFacts?.secondAdmin && (
                  <p className="lp-manage__desc">{SECOND_SITE_ADMIN_STEP}</p>
                )}
                <UsersPanel
                  accessGrid={accessGrid}
                  schoolName={schoolName}
                  emailEnabled={emailEnabled}
                  awaitingApprovalCount={awaitingApproval}
                  initialStatus={searchParams?.accounts === 'awaiting' ? 'awaiting' : ''}
                />
              </AccordionPanel>
            )}

            {siteAdmin && (
              <AccordionPanel id="users.import-teachers" title="Add people">
                <TeacherImportPanel schoolName={schoolName} />
              </AccordionPanel>
            )}

            {canSeeRolesAccess && (
              <AccordionPanel id="users.access" title="Roles & Access">
                <p className="lp-manage__desc">
                  Who administers each subject grade and who may edit its lesson plans.
                </p>
                {/* ⚑ `'handover'` FOR EVERY NON-SITE-ADMIN WHO REACHES THIS LINE, and that is sound
                    only because of an invariant in another file: `buildRolesAccess` returns NOTHING to
                    a caller who administers no subject-grade (rule 1) and otherwise only the
                    subject-grades they administer (rule 2). So a non-Site-Admin rendering this panel
                    administers every group in it, and "may hand this one over" needs no per-group
                    check. `canSeeRolesAccess` is the same condition one level up.

                    That is a load-bearing dependency on a projection this component does not own, so
                    it is pinned rather than trusted: `tests/int/editorGroupsAccess.int.spec.ts` asserts
                    both rules against a real database. If either ever widened — a panel shown to a
                    teacher with editing access, say — this line would start offering handover controls
                    for subject-grades the viewer merely edits, and the server would refuse every one
                    of them (`enforceAssignmentScope`'s scope loop), so the failure is a broken-looking
                    UI rather than an authorization hole. */}
                <RolesAccessPanel
                  access={rolesAccess}
                  subjectAdminControl={siteAdmin ? 'full' : 'handover'}
                />
              </AccordionPanel>
            )}
          </AccordionPanel>
        )}

        {siteAdmin && (
          <AccordionPanel id="curriculum" title="Subjects and grades">
            <SubjectsAndGradesPanel subjects={taxonomySubjects} grades={taxonomyGrades} />
          </AccordionPanel>
        )}

        {showUsage && (
          <AccordionPanel id="usage" title="Usage" help="manage.usage">
            <UsagePanel />
          </AccordionPanel>
        )}

        {seriesPanels.map(
          ({ id, title, panels }) =>
            panels.length > 0 && (
              <AccordionPanel key={id} id={id} title={title}>
                {id === 'plans' && panelEnabled && !siteFacts?.download && (
                  <p className="lp-manage__desc">
                    <Link href="/">Open Lessons</Link> and download one lesson as Word and PDF. Just
                    after a big upload, the first download can take a few minutes.
                  </p>
                )}
                {id === 'presentations' && isAdmin && (
                  <LazyRemovedDocuments
                    collection="decks"
                    canDelete={siteAdmin}
                    renderKey={renderKey}
                    initial={removedDecks}
                  />
                )}
                {panels.map(({ id, title, count, children }) => (
                  <AccordionPanel key={id} id={id} title={title} count={count}>
                    {children}
                  </AccordionPanel>
                ))}
              </AccordionPanel>
            ),
        )}

        {isAdmin && (
          <AccordionPanel id="other-files" title="Supporting documents">
            <LazyRemovedDocuments
              collection="supporting-files"
              renderKey={renderKey}
              initial={removedFiles}
            />
            <Link className="btn lp-btn" href="/admin/collections/supporting-files">
              View and delete supporting documents
            </Link>
          </AccordionPanel>
        )}

        {/* The form stays mounted while the row is closed (the
            `hidden` panel), so a picked file, a check in progress and the receipt all survive a
            collapse and reopen. */}
        {canUpload && (
          <AccordionPanel
            id="upload"
            title="Upload lesson plans, presentations and documents"
            help="manage.upload"
          >
            <p className="lp-manage__desc">One ZIP file. The site works out what each file is.</p>
            <UploadIntro siteAdmin={siteAdmin} />
            <UploadForm
              headingLevel="h3"
              earlierUpload={Boolean(user && backgroundStatus(Number(user.id), null))}
            />
          </AccordionPanel>
        )}

        {showRecentlyDeleted && (
          <AccordionPanel id="recently-deleted" title="Recently deleted">
            <RecentlyDeleted items={recentlyDeleted} />
          </AccordionPanel>
        )}

        {siteAdmin && replacedCount > 0 && (
          <AccordionPanel id="replaced" title="Replaced plans and presentations">
            <LazyReplacedItems renderKey={renderKey} initial={replacedRows ?? undefined} />
          </AccordionPanel>
        )}

        {/* ⚑ LAST, because render order must match `PANEL_IDS` — `inRenderOrder` canonicalises
            `?open=` against that list, so a box out of order here would serialise its state in a
            position that does not match the page.

            Features offers only switches with an enforcement point and a Save endpoint. */}
        {siteAdmin && systemFacts && (
          <AccordionPanel id="system" title="System">
            <p className="lp-manage__desc">
              Steps for the technician who looks after the server, such as backups, updates and
              recovery, are in the <TechnicianGuideLink />.
            </p>
            {siteAdmin && (
              <AccordionPanel id="system.features" title="Features">
                {typeof systemSettings?.updatedAt === 'string' &&
                typeof systemSettings.features?.forumEnabled === 'boolean' ? (
                  <SystemFeaturesPanel
                    key={systemSettings.updatedAt}
                    smtpConfigured={canEmailAccountConfirmation()}
                    initial={{
                      // Every saveable switch, read as stored; a missing value reads as off.
                      features: Object.fromEntries(
                        SAVEABLE_FLAGS.map((flag) => [
                          flag,
                          (systemSettings.features as Record<string, unknown> | null | undefined)?.[
                            flag
                          ] === true,
                        ]),
                      ) as FeatureValues,
                      schoolName: systemSettings.schoolName ?? '',
                      schoolAddress: systemSettings.schoolAddress ?? '',
                      aresSchoolCode: systemSettings.aresSchoolCode ?? '',
                      updatedAt: systemSettings.updatedAt,
                    }}
                  />
                ) : (
                  <p role="alert">Settings are unavailable. Reload before changing them.</p>
                )}
              </AccordionPanel>
            )}
            {siteAdmin && (
              <AccordionPanel id="system.term-dates" title="Term dates" help="manage.system">
                {typeof systemSettings?.updatedAt === 'string' ? (
                  <TermDatesPanel
                    corrections={termCorrectionsOf(systemSettings.termCorrections)}
                    updatedAt={systemSettings.updatedAt}
                    today={termDatesToday()}
                  />
                ) : (
                  <p role="alert">Settings are unavailable. Reload before changing them.</p>
                )}
              </AccordionPanel>
            )}
            {/* ⚑ THE PANEL ID STAYS `system.deployment` — it is a URL contract (`?open=…`) and a
                closed vocabulary in `PANEL_IDS`. Only the visible title changed to "Installation
                status", which is what an administrator would call this. */}
            <AccordionPanel id="system.deployment" title="Installation status">
              <p className="lp-manage__desc">
                This page shows how this installation of {PRODUCT_NAME} is set up, and whether the
                services it depends on are working. It is for information only — changes are made on
                the server, and most of these take effect only when it restarts. The last two rows
                are different: they report what is working right now. The smaller technical names
                are included for whoever maintains the server. Backups have their own box below.
              </p>
              <SystemFactsPanel facts={systemFacts} />
              {/* ⚑ NOT A FACT ROW. Every row above names the server setting that controls it, so an
                  administrator knows where to fix it; this identity has no setting and nothing to fix
                  (2026-10-19, `lib/identity/installationId.ts`). */}
              {installationId && (
                <p className="lp-manage__desc">
                  Installation ID: <code>{installationId}</code> — this installation’s permanent
                  identity, for joining a network of schools in the future. A restored backup keeps
                  it; a database copied to set up another school needs a new one.
                </p>
              )}
              {siteAdmin && systemSettings && (
                <p className="lp-manage__desc">
                  ARES school code:{' '}
                  {systemSettings.aresSchoolCode ? (
                    <code>{systemSettings.aresSchoolCode}</code>
                  ) : (
                    'Not set'
                  )}
                </p>
              )}
            </AccordionPanel>
            {backupStatus && (
              <AccordionPanel id="system.backups" title="Backups" help="manage.backups">
                {backupBrowserEnabled() ? (
                  <>
                    <BackupSetup school={schoolName} installation={installationId} />
                    {systemSettings?.features?.onlineSchool === true && <ManageOffsiteBackup />}
                    <BackupJobsPanel usb={backupUsbConfigured()} />
                  </>
                ) : (
                  <p className="lp-manage__desc">
                    What the backup records on this server show, one statement at a time. This page
                    reports status only; it cannot start a backup or restore data. Site
                    Administrator access does not grant access to the server command line or the
                    private recovery key. See the{' '}
                    <Link href="/guide?open=manage&at=manage.backups">
                      backup and recovery instructions
                    </Link>
                    .
                  </p>
                )}
                <BackupStatusPanel status={backupStatus} />
              </AccordionPanel>
            )}
            {updatesEnabled && (
              <SystemUpdatePanel
                online={onlineSchool}
                versions={
                  onlineSchool
                    ? undefined
                    : {
                        materialsDate,
                        appVersion: releaseTagVersion(currentAppVersion()),
                      }
                }
              />
            )}
          </AccordionPanel>
        )}
      </AccordionProvider>
    </Gutter>
  )
}
