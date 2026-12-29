import { PRODUCT_NAME } from '@/lib/productName'
import { GettingStartedPanel } from '@/components/Manage/GettingStartedPanel'
import { ManageHeading } from '@/components/Manage/ManageHeading'
import { ManageSetupMaterialsProgress } from '@/components/Manage/SetupMaterialsProgress'
import { TechnicianGuideLink } from '@/components/Guide/TechnicianGuideLink'
import { readSiteFacts } from '@/lib/adminWelcome'
import { Notices } from '@/components/Notices'
import SchoolName from '@/components/SchoolName'
import { schoolNameForRender } from '@/lib/systemFlags'
import React from 'react'
import Link from 'next/link'
import type { PayloadRequest } from 'payload'

import { RecentlyDeleted } from '../Manage/RecentlyDeleted'
import { countReplacedItems, listReplacedItems } from '../../lib/replacedItems'
import { canUseRecentlyDeleted, listDeletedItems } from '../../lib/deletedItems'
import { readRemovedDocuments } from '../../lib/readRemovedDocuments'
import {
  findDocumentRows,
  groupDuplicateDocuments,
  readCleanupDocuments,
} from '../../lib/documentCleanup'
import { DocumentCleanup } from '../Manage/DocumentCleanup'
import { countCleanupCandidates, listCleanupCandidates } from '../../lib/cleanupCandidates'
import { listDeleteRows } from '../../lib/deleteRows'
import { CleanupVersions, LazyDeletePanel, LazyReplacedItems } from '../Manage/LazyPanels'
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
import { readSetupProgress } from '../../ingest/schoolSetup/status'
import { backupBrowserEnabled, backupUsbConfigured } from '../../lib/backupJobs'
import { BackupJobsPanel } from '../Manage/BackupJobsPanel'
import { ManageBackupSetup } from '../Manage/BackupSetup'
import { ManageOffsiteBackup } from '../Manage/OffsiteBackup'
import { collectSystemFacts } from '../../lib/systemFacts'
import { readEmailOutcome } from '../../lib/emailOutcome'
import { relId, distinctIds } from '../../lib/relId'
import { lessonDisplayName } from '../../lib/substrand'
import { CandidateList, type CandidateRow } from './CandidateList'
import { buildRolesAccess } from '../../lib/editorGroups'
import { startRenderTimings } from '../../lib/renderTimings'
import { RolesAccessPanel } from '../Manage/RolesAccessPanel'
import { BackupStatusPanel } from '../Manage/BackupStatusPanel'
import { SystemFactsPanel } from '../Manage/SystemFactsPanel'
import { SystemFeaturesPanel } from '../Manage/SystemFeaturesPanel'
import { ClassroomKeyPanel } from '../Manage/ClassroomKeyPanel'
import { readClassroomKey } from '../Manage/readClassroomKey'
import { TermDatesPanel } from '../Manage/TermDatesPanel'
import { UsagePanel } from '../Manage/UsagePanel'
import { SystemUpdatePanel } from '../Manage/SystemUpdatePanel'
import type { FeatureValues } from '../Manage/systemFeaturesState'
import { SAVEABLE_FLAGS } from '../../lib/systemFlagNames'
import { readFeaturesSettings } from '../Manage/readFeaturesSettings'
import { AccordionPanel, AccordionProvider } from '../Manage/Accordion'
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
import { TEACHING_GRADES, type GridRow } from '../../lib/teachingGrid'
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
 * hydration can't mismatch.
 *
 * ⚑ A FRONTEND PAGE, NOT A PAYLOAD VIEW (`app/(frontend)/manage`, owner decision 2026-12-22, issue 1116).
 * This is not a Payload-first violation: every panel here is our own code and none uses a Payload view,
 * list or form, so the admin shell added only its CSS, which the panels fought, and about 2 MB of
 * JavaScript. Payload keeps the lesson plan and presentation editors under `/admin`.
 */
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

/**
 * One heading and the boxes under it (issue 1142): always visible, not a box itself, and absent when
 * this person has none of its boxes.
 */
function ManageSection({ title, children }: { title: string; children: React.ReactNode }) {
  // `toArray` drops the boxes whose condition was false.
  const boxes = React.Children.toArray(children)
  if (!boxes.length) return null
  return (
    <section className="lp-manage__section">
      <h2>{title}</h2>
      {boxes}
    </section>
  )
}

export default async function AdminDashboard({
  req,
  searchParams,
}: {
  req: PayloadRequest
  searchParams: Record<string, string | string[] | undefined>
}) {
  const user = staffUser(req.user)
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
  const t = startRenderTimings('/manage')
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
  // Site Administrator reads for the cleanup count, the "Set an Official version" lists and Getting
  // started's plan count. The whole-document delete lists read their own rows when opened (issue 958,
  // `lib/deleteRows.ts`), so these select only what those three need.
  const plans = siteAdmin
    ? t.time('plans', () =>
        payload.find({
          collection: planSeries.parent,
          overrideAccess: false,
          user,
          depth: 0,
          pagination: false,
          sort: 'title',
          select: { title: true, officialVersion: true, subjectGrade: true },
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
          select: { title: true, lessonNumber: true, officialVersion: true },
        }),
      )
    : null
  // Never throws: a failed read renders Features as "unavailable" (`readFeaturesSettings`).
  const settings = siteAdmin
    ? t.time('systemSettings', () => readFeaturesSettings(payload, { user, req }))
    : null
  const updatesEnabled = updateBrowserEnabled()
  const cleanupSections = [
    'other-files.unlinked',
    'other-files.duplicates',
    'other-files.find',
  ] as const
  const readStoredDocuments = opening('other-files.duplicates') || opening('other-files.find')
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
    setupProgress,
    materialsDate,
    unlinkedDocuments,
    storedDocuments,
    unsavedWork,
    seriesWork,
    decksRes,
    pendingAccounts,
    pendingTeachers,
    installationId,
    classroomKey,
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
    // ⚑ THE WHOLE TAXONOMY, not the subset `lib/deleteRows.ts` resolves for the delete lists. That
    // lookup is keyed by the subject-grades the CONTENT references; these panels edit the taxonomy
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
    settings?.then((current) => {
      if (
        !current ||
        current.setupMaterialsSkipped ||
        (!current.setupMaterialsJobId && !current.setupPreparation)
      )
        return null
      return t
        .time('setupProgress', () => readSetupProgress(payload, current))
        .catch((err) => {
          payload.logger.error({ err }, 'Could not read teaching materials progress on Manage')
          return undefined
        })
    }) ?? null,
    settings && updatesEnabled
      ? settings.then((settings) =>
          settings?.features?.onlineSchool === true
            ? null
            : t.time('materialsDate', () => newestMaterialsDate(payload)),
        )
      : null,
    isAdmin && opening('other-files.unlinked')
      ? t.time('removedDocuments', () => readRemovedDocuments(payload, user))
      : undefined,
    isAdmin && user && readStoredDocuments
      ? t.time('documentCleanup', () => readCleanupDocuments(payload, user))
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
            return { cleanupCount: 0, cleanupRows: undefined }
          const parentRead = series.parent === planSeries.parent ? plans : decks
          // Issue 958: the rows only for a request that opens "Delete individual versions" (still
          // timed as `presentations.versions`, the big-school baseline's 3.07 s); otherwise a count,
          // which decides whether that panel is shown.
          if (opening(`${id}.versions` as const)) {
            const cleanupRows = await t.time(`${id}.versions`, () =>
              listCleanupCandidates(req, user, series),
            )
            return { cleanupCount: cleanupRows.length, cleanupRows }
          }
          const parents = parentRead
            ? (await parentRead).docs
            : await t.time(`${id}.parents`, () => findCleanupSeriesParents(req, user, series))
          const cleanupCount = await t.time(`${id}.versionCount`, () =>
            countCleanupCandidates(req, user, series, parents),
          )
          return { cleanupCount, cleanupRows: undefined }
        }
        const [cleanup, personal, deleteRows] = await Promise.all([
          loadCleanup(),
          user ? t.time(`${id}.mine`, () => listPersonalVersions(req, user, series)) : [],
          // Issue 958: "Delete a plan / presentation" rows, only for a request that opens that panel.
          user && siteAdmin && opening(`${id}.delete` as const)
            ? t.time(`${id}.deleteRows`, () => listDeleteRows(req, user, series))
            : undefined,
        ])
        return { ...section, ...cleanup, personal, deleteRows }
      }),
    ),
    decks,
    // ---- Accounts awaiting approval (Site-Admin only) ----
    siteAdmin ? t.time('awaitingApproval', () => listAwaitingApproval(req)) : [],
    isAdmin ? t.time('pendingEditingAccess', () => listPendingEditingAccess(req)) : [],
    // ---- Installation id (Site-Admin only; never throws) ----
    siteAdmin ? t.time('installationId', () => readInstallationId(payload)) : null,
    // ---- Classroom Navigator's school key (Site-Admin only; never throws) ----
    siteAdmin ? t.time('classroomKey', () => readClassroomKey(payload)) : null,
  ])
  const awaitingApproval = pendingAccounts.length
  const replacedCount = replacedRows?.length ?? replacedTotal ?? 0
  // Same scope as the Manage badge (`countWaitingForApproval`): accounts plus decidable requests.
  const waitingCount =
    awaitingApproval + pendingTeachers.reduce((sum, teacher) => sum + teacher.requests.length, 0)
  const onlineSchool = systemSettings?.features?.onlineSchool === true
  const emailEnabled = usesEmailedConfirmation(systemSettings?.features?.emailConfirmation)
  // Hoisted beside the other unwraps because `sgLabelOf` below reads it for a Site Admin — see wave 2.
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
    // Labels for "Your drafts" and "Your saved versions" ride this lookup rather than queries of their own.
    ...unsavedWork.map((w) => w.subjectGradeId),
    ...seriesWork.flatMap(({ personal }) => personal.map((v) => v.subjectGradeId)),
  ])
  // ⚑ SKIPPED FOR A SITE ADMIN, who already holds every subject-grade from the taxonomy read in
  // wave 1. PR 3 introduced that superset read and left this subset query running beside it — two
  // concurrent scans of one table for one page. The Official versions' curriculum fields this wave
  // also read went with the delete lists to `lib/deleteRows.ts` (issue 958).
  const sgRes =
    sgIds.length === 0 || siteAdmin
      ? null
      : await t.time('subjectGrades', () =>
          payload.find({
            collection: 'subject-grades',
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
            where: { id: { in: sgIds } },
            // `displayName` labels the rows on this page.
            select: { displayName: true },
          }),
        )

  /** subject-grade id → its stored `displayName`. A Site Admin has the whole taxonomy from wave 1,
   *  every other role the referenced subset from wave 2 — one source or the other, never both. */
  const sgLabelById = new Map<number, string>()
  for (const sg of sgRes?.docs ?? taxonomyGradeDocs) sgLabelById.set(sg.id, sg.displayName ?? '')
  const sgLabelOf = (id: number | null) => (id != null ? sgLabelById.get(id) : undefined) ?? ''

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

  // "Set an Official version": the Site Admin's plans and presentations with no Official version.
  const repairRows = {
    plans: planDocs.flatMap((plan) =>
      relId(plan.officialVersion) == null
        ? [{ id: plan.id, label: lessonDisplayName(undefined, plan.title) }]
        : [],
    ),
    presentations: deckDocs.flatMap((deck) =>
      relId(deck.officialVersion) == null
        ? [{ id: deck.id, label: `Lesson ${deck.lessonNumber} · ${deck.title}` }]
        : [],
    ),
  }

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
      deleteRows,
    }) => {
      const repair = repairRows[id]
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
              {/* Every plan or presentation is a row: read when the panel is first opened. */}
              <LazyDeletePanel
                series={id}
                collection={series.parent}
                renderKey={renderKey}
                initial={deleteRows}
              />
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
                        {row.label}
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
    plans: planDocs.length,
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
  const plannedSubjectGrades = new Set(planDocs.map(({ subjectGrade }) => relId(subjectGrade)))
  const gradesWithPlans = new Set(
    taxonomyGrades.filter(({ id }) => plannedSubjectGrades.has(id)).map(({ grade }) => grade),
  )
  // Access can be set as soon as the subject-grade exists, before lesson plans arrive.
  const accessCellsBySubject = new Map<number, GridRow['cells']>()
  for (const { id, subjectId, grade } of taxonomyGrades) {
    if (!TEACHING_GRADES.includes(grade)) continue
    const cells = accessCellsBySubject.get(subjectId) ?? {}
    cells[grade] = { id }
    accessCellsBySubject.set(subjectId, cells)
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
    columns: TEACHING_GRADES.map((grade) => ({ grade, comingLater: !gradesWithPlans.has(grade) })),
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
  // a second place. `withAncestors` IS this rule (it is what `parseOpen` uses to open a
  // nested panel's parents) and it returns render order, so the list stays diffable against the JSX.
  const canSeeRolesAccess = rolesAccess.groups.length > 0
  const availablePanels = withAncestors(
    (
      [
        waitingCount > 0 && 'users.waiting',
        siteAdmin && 'users.accounts',
        siteAdmin && 'users.import-teachers',
        canSeeRolesAccess && 'users.access',
        canUpload && 'upload',
        ...seriesPanels.flatMap(({ panels }) => panels.map(({ id }) => id)),
        ...(isAdmin ? cleanupSections : []),
        showRecentlyDeleted && 'recently-deleted',
        siteAdmin && replacedCount > 0 && 'replaced',
        siteAdmin && 'system.features',
        siteAdmin && 'curriculum',
        siteAdmin && 'system.term-dates',
        showUsage && 'usage',
        // `systemFacts &&`, the same clause the JSX uses — the ⚑ above asks for one spelling so the
        // list can be diffed against the render by eye. It is non-null exactly when `siteAdmin` is.
        !!systemFacts && 'system.deployment',
        !!backupStatus && 'system.backups',
        !!systemFacts && updatesEnabled && 'system.update',
      ] satisfies (PanelId | false)[]
    ).filter((id) => id !== false),
  )

  // Resolve the accordion's opening state HERE, on the server. Deriving it on the client instead
  // produced a genuine hydration mismatch — server "closed" against client "open" — which React
  // reports and does NOT patch up; deferring it to an effect would instead make every deep link
  // visibly flash open after paint. Server-resolved, a shared `?open=…` link renders in its final
  // shape on first paint, the same property the frontend's `LibraryBrowser` has for its filters.
  //
  // ⚑ The query comes from the page's `searchParams`, not from `req`, whose own `search` is empty here.
  const { open: serverOpen, at: serverAt } = resolveServerPanelState(searchParams, availablePanels)

  const panelEnabled =
    siteAdmin &&
    systemSettings &&
    !systemSettings.gettingStarted?.finished &&
    !systemSettings.gettingStarted?.panelHidden
  const siteFacts =
    systemSettings && panelEnabled
      ? await readSiteFacts(payload, systemSettings, {
          req,
          planCount: plansRes?.totalDocs,
          backupAt: backupStatus?.recentRoutineSuccessAt ?? null,
        })
      : undefined
  const schoolName = await schoolNameForRender(payload)

  return (
    <div className="lp-manage">
      {/* No user type beside the title: the avatar menu states it on every page. The SCOPE lines stay,
          because no other surface says them. Copy rationale:
          docs/archive/DESIGN-user-model-language-2026-07-29.md; why a site admin has no scope line: the ⚑ in
          lib/accessScopes.ts. */}
      <ManageHeading
        siteAdmin={siteAdmin}
        setupFinished={Boolean(systemSettings?.setupFinishedAt)}
        panelHidden={Boolean(systemSettings?.gettingStarted?.panelHidden)}
        checklistFinished={Boolean(systemSettings?.gettingStarted?.finished)}
      />
      <SchoolName name={schoolName} />
      {siteAdmin && setupProgress !== null && setupProgress?.state !== 'ready' && (
        <ManageSetupMaterialsProgress
          key={systemSettings?.setupMaterialsJobId}
          initialStatus={setupProgress}
        />
      )}
      {panelEnabled && siteFacts && (
        <GettingStartedPanel
          facts={siteFacts}
          setupFinished={Boolean(systemSettings.setupFinishedAt)}
        />
      )}
      {roleLines.length > 0 && (
        <div className="lp-manage__scopes">
          {roleLines.map((line) => (
            <p key={line} className="muted">
              {line}
            </p>
          ))}
        </div>
      )}

      {/* Site Administrators only: an offline server's clock can drift years after a power cut. */}
      {siteAdmin && <ClockCheck />}

      <AccordionProvider available={availablePanels} initialOpen={serverOpen} initialAt={serverAt}>
        {/* ⚑ Boxes stay in `PANEL_IDS` order: `inRenderOrder` canonicalises `?open=` against that list,
            so a box out of order here would serialise its state in a position that does not match the
            page. */}
        <ManageSection title="People">
          {waitingCount > 0 && (
            <AccordionPanel id="users.waiting" title="Waiting for you" count={waitingCount}>
              <PendingApprovals
                accounts={pendingAccounts}
                teachers={pendingTeachers}
                subjects={siteAdmin ? approvalSubjects : null}
                gradesWithPlans={[...gradesWithPlans]}
              />
            </AccordionPanel>
          )}

          {siteAdmin && (
            <AccordionPanel id="users.accounts" title="People">
              <p className="lp-manage__desc">
                Find a person to change their details or access. Use Disable sign-in when a teacher
                leaves; it keeps their work.
              </p>
              {panelEnabled && !siteFacts?.secondAdmin && (
                <p className="lp-manage__desc">{SECOND_SITE_ADMIN_STEP}</p>
              )}
              <UsersPanel
                accessGrid={accessGrid}
                people={rolesAccess.roster}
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
            <AccordionPanel id="users.access" title="Roles & Access" help="manage.access">
              <p className="lp-manage__desc">
                Who administers each subject grade and who may edit its lesson plans.
              </p>
              {/* ⚑ `'handover'` FOR EVERY NON-SITE-ADMIN WHO REACHES THIS LINE, and that is sound
                  only because of an invariant in another file: `buildRolesAccess` returns NOTHING to
                  a caller who administers no subject-grade (rule 1) and otherwise only the
                  subject-grades they administer (rule 2). So a non-Site-Admin rendering this panel
                  administers every group in it, and "may hand this one over" needs no per-group
                  check. The table's other cells (issue 1141) are names and counts, not groups. `canSeeRolesAccess` is the same condition one level up.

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
        </ManageSection>

        <ManageSection title="Lesson Materials">
          {/* The form stays mounted while the row is closed (the
              `hidden` panel), so a picked file, a check in progress and the receipt all survive a
              collapse and reopen. */}
          {canUpload && (
            <AccordionPanel
              id="upload"
              title="Upload lesson plans, presentations and documents"
              help="manage.upload"
            >
              <UploadIntro siteAdmin={siteAdmin} />
              <UploadForm
                headingLevel="h4"
                earlierUpload={Boolean(user && backgroundStatus(Number(user.id), null))}
              />
            </AccordionPanel>
          )}

          {seriesPanels.map(
            ({ id, title, panels }) =>
              panels.length > 0 && (
                <AccordionPanel key={id} id={id} title={title}>
                  {id === 'plans' && panelEnabled && !siteFacts?.download && (
                    <p className="lp-manage__desc">
                      <Link href="/">Open Lessons</Link> and download one lesson as Word and PDF.
                      Just after a big upload, the first download can take a few minutes.
                    </p>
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
            <AccordionPanel
              id="other-files"
              title="Clean up documents"
              help="manage.document-cleanup"
            >
              <DocumentCleanup
                renderKey={renderKey}
                siteAdmin={siteAdmin}
                unlinked={unlinkedDocuments}
                duplicates={
                  storedDocuments && opening('other-files.duplicates')
                    ? groupDuplicateDocuments(storedDocuments)
                    : undefined
                }
                documents={
                  storedDocuments && opening('other-files.find')
                    ? findDocumentRows(storedDocuments)
                    : undefined
                }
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
        </ManageSection>

        <ManageSection title="School">
          {siteAdmin && (
            // Features offers only switches with an enforcement point and a Save endpoint.
            <AccordionPanel id="system.features" title="School name and features">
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
              {classroomKey && (
                <div className="lp-classroom-key-box">
                  <ClassroomKeyPanel initial={classroomKey} />
                </div>
              )}
            </AccordionPanel>
          )}

          {siteAdmin && (
            <AccordionPanel id="curriculum" title="Subjects and grades">
              <SubjectsAndGradesPanel
                subjects={taxonomySubjects}
                grades={taxonomyGrades}
                gradesWithPlans={[...gradesWithPlans]}
              />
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
        </ManageSection>

        <ManageSection title="Reports">
          {showUsage && (
            <AccordionPanel id="usage" title="Usage" help="manage.usage">
              <UsagePanel />
            </AccordionPanel>
          )}
        </ManageSection>

        <ManageSection title="Server">
          {systemFacts && (
            /* ⚑ THE PANEL ID STAYS `system.deployment` — it is a URL contract (`?open=…`) and a
                closed vocabulary in `PANEL_IDS`. Only the visible title changed to "Installation
                status", which is what an administrator would call this. */
            <AccordionPanel id="system.deployment" title="Installation status">
              <p className="lp-manage__desc">
                Steps for the technician who looks after the server, such as backups, updates and
                recovery, are in the <TechnicianGuideLink />.
              </p>
              <p className="lp-manage__desc">
                This page shows how this installation of {PRODUCT_NAME} is set up, and whether the
                services it depends on are working. This box is for information only. Changes are
                made on the server, and most take effect only when it restarts. Problems are listed
                first. Backups have their own box below.
              </p>
              <SystemFactsPanel facts={systemFacts}>
                {/* ⚑ NOT A FACT ROW. Every row above names the server setting that controls it, so an
                    administrator knows where to fix it; this identity has no setting and nothing to fix
                    (2026-10-19, `lib/identity/installationId.ts`). It is technician-only, so it folds
                    away with the other technical details. */}
                {installationId && (
                  <p className="lp-manage__desc">
                    Installation ID: <code>{installationId}</code> — this installation’s permanent
                    identity, for joining a network of schools in the future. A restored backup
                    keeps it; a database copied to set up another school needs a new one.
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
              </SystemFactsPanel>
            </AccordionPanel>
          )}

          {backupStatus && (
            <AccordionPanel id="system.backups" title="Backups" help="manage.backups">
              {backupBrowserEnabled() ? (
                <>
                  <ManageBackupSetup school={schoolName} installation={installationId} />
                  {systemSettings?.features?.onlineSchool === true && <ManageOffsiteBackup />}
                  <BackupJobsPanel usb={backupUsbConfigured()} />
                </>
              ) : (
                <p className="lp-manage__desc">
                  What the backup records on this server show, one statement at a time. This page
                  reports status only; it cannot start a backup or restore data. Site Administrator
                  access does not grant access to the server command line or the private recovery
                  key. See the{' '}
                  <Link href="/guide?open=manage&at=manage.backups">
                    backup and recovery instructions
                  </Link>
                  .
                </p>
              )}
              <BackupStatusPanel status={backupStatus} canMoveOld={backupBrowserEnabled()} />
            </AccordionPanel>
          )}

          {systemFacts && updatesEnabled && (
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
        </ManageSection>
      </AccordionProvider>
      <Notices />
    </div>
  )
}
