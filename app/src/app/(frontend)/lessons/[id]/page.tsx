import React, { cache } from 'react'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import { getSession, requireUserOrNotFound } from '@/lib/session'
import { isEditorFor, isSiteAdmin, isSubjectAdminFor, toId } from '@/access'
import {
  findReadableDeckVersions,
  findReadablePlan,
  findReadableVersion,
  findReadableVersions,
  findReleaseHistory,
  nullOnNotVisible,
} from '@/lib/readBundle'
import { distinctIds, relId } from '@/lib/relId'
import { planVersionWithPresentation } from '@/lib/presentationLanding'
import { resolveRequestedVersion } from '@/lib/requestedVersion'
import { lessonDisplayName } from '@/lib/substrand'
import type { LessonPlan, User } from '@/payload-types'
import type { Payload } from 'payload'
import { renderVersionSectionsCached } from '@/generator/htmlSectionsCache'
import { type PreviewSection } from '@/generator/previewBundle'
import { readingDisclosures } from '@/lib/lessonAnchors'
import DisclosureLinks from './DisclosureLinks'
import EditActions from './EditActions'
import { hasUnsavedWork } from '@/lib/editRecovery/kernel'
import {
  deckSeries,
  isImportedPlanVersion,
  planSeries,
  versionRoundNote,
} from '@/lib/versionSeries'
import { findVersionLinkTargets } from '@/lib/versionLinkTargets'
import ShareMenu from './ShareMenu'
import PresentationMenu, {
  PresentationButtonSpace,
  PresentationList,
  SlidesIcon,
  type SlideDeck,
} from './PresentationMenu'
import { presentationMenuKey } from './presentationMenuKey'
import NoteForLater from '@/components/Discussions/NoteForLater'
import DocButtons from '@/components/DocButtons'
import { PRIMARY_DELIVERABLE } from '@/generator/deliverables'
import FavoriteToggle from '@/components/FavoriteToggle'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import RequestEditingButton from '@/components/RequestEditingButton'
import { hasPendingEditingRequest } from '@/lib/editingAccessRequests'
import { curationApproverName } from '@/lib/curationApproval'
import CurationApprovalLabel from '@/components/CurationApprovalLabel'
import VersionsChip from '@/components/VersionsChip'
import { lessonPageHref, readSelectedVersion } from '@/lib/selectedDeliverables'
import {
  findPersonalFavorites,
  findPersonalPresentationFavorites,
  findPresentationVersionSummaries,
} from '@/lib/personalFavorites'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { labelOutsideLinks } from '@/lib/outsideLink'
import { thisServerAddresses } from '@/lib/thisServer'
import { resolveMode } from '@/lib/advancedTools'
import {
  releaseVersionLabel,
  officialUpdateNotice,
  newerReleaseSuggestion,
} from '@/lib/aresReleasePresentation'
import NewerAresPrompt from '@/components/NewerAresPrompt'
import OfficialUpdateNotice from '@/components/OfficialUpdateNotice'
import LessonDetails from '@/components/LessonDetails'
import { lessonDetails, readLessonUserNames } from '@/lib/lessonDetails'
import { deckOnPlanVersion } from '@/lib/derivedLessonEffects'
import { findDeckHistory } from '@/components/LessonControls/deckHistory'
import type { HistoryVersion } from '@/components/LessonControls/VersionHistory'
import { noteIdsByLesson, waitingNotesOnPlan } from '@/lib/feedbackNotePages'
import { supportingFileLinks, supportingFileLinkSelect } from '@/lib/supportingFiles'
import { changedPlanLessonTitles } from '@/decks/planLessonTitle'
import { countUsage } from '@/lib/usageCounts'

/** The notice said when a presentation link's menu cannot open; the page lands on it. */
const PRESENTATION_NOTICE_ID = 'presentation-notice'

// Metadata and the page share the same caller-scoped reads within a request.
const readPlan = cache((payload: Payload, id: string, user: User) =>
  findReadablePlan(payload, { id, user }),
)
const readVersions = cache((payload: Payload, planId: number, user: User, canEdit: boolean) =>
  findReadableVersions(payload, { planId, user }, { withAncestry: canEdit }),
)

function lessonPageVersion(
  plan: LessonPlan,
  versions: Awaited<ReturnType<typeof readVersions>>,
  versionParam: string | string[] | undefined,
) {
  const officialId = relId(plan.officialVersion)
  const official = versions.find((v) => v.id === officialId)
  const requested = resolveRequestedVersion(versionParam, versions)
  const selected = requested.kind === 'found' ? requested.version : official
  return {
    officialId,
    official,
    requested,
    selected,
    title: lessonDisplayName(selected?.meta?.substrand_name, selected?.title ?? plan.title),
  }
}

type LessonPageProps = {
  params: Promise<{ id: string }>
  searchParams: Promise<{
    version?: string | string[]
    presentation?: string | string[]
    planVersion?: string | string[]
    slide?: string | string[]
  }>
}

export async function generateMetadata({ params, searchParams }: LessonPageProps) {
  const { payload, user } = await getSession()
  if (!user) return {}
  const plan = await readPlan(payload, (await params).id, user)
  if (!plan) return {}
  const canEdit = isEditorFor(user, toId(plan.subjectGrade))
  const versions = await readVersions(payload, plan.id, user, canEdit)
  const { title } = lessonPageVersion(plan, versions, (await searchParams).version)
  return { title }
}

/**
 * Lesson Plan detail (Official-version model). The route id is a LESSON PLAN id; by default we
 * render its Official version, and `?version=<id>` selects a readable version. A retained
 * working-copy link can also land on the Official when the teacher cannot edit this subject-grade.
 */
export default async function LessonView({ params, searchParams }: LessonPageProps) {
  const { id } = await params
  const sp = await searchParams
  const { payload, user } = await requireUserOrNotFound()

  // Access-gated plan read; not-visible → 404. Real DB/runtime errors propagate.
  const plan = await readPlan(payload, id, user)
  if (!plan) notFound()

  // All retained versions of this plan (for the selector), oldest → newest. The shared
  // access-gated list (lib/readBundle) — also the compare page's READ proof, so the visibility
  // rule lives in one place.
  // The forum switch rides along (the render's one reading, shared with the nav): it only decides
  // whether the Share menu offers "Start a forum discussion…".
  // Edit affordances (Stage 2b, working-copy model): teachers with editing access (and admins) for this plan's
  // subject-grade may fork a working copy and prose-edit it; only Subject/Site Admins may move the
  // Official pointer (Make Official). Known before the version list, so only they load its ancestry
  // (the newer-release suggestion is theirs alone).
  const sgId = toId(plan.subjectGrade as never)
  const canEdit = isEditorFor(user, sgId)
  const canMakeOfficial = isSubjectAdminFor(user, sgId)
  const canApprove = isSiteAdmin(user)
  // Only the signed-in user's own pending request for this subject-grade counts (issue 729).
  const [
    versions,
    { forumEnabled, advancedTools, onlineSchool, classroomManager },
    editingRequested,
  ] = await Promise.all([
    readVersions(payload, plan.id, user, canEdit),
    systemFlagsForRender(payload),
    !canEdit && sgId != null ? hasPendingEditingRequest(payload, user, sgId) : false,
  ])
  const mode = resolveMode({ advancedTools })

  const { officialId, official, requested, selected, title } = lessonPageVersion(
    plan,
    versions,
    sp.version,
  )
  const requestedId = relId(sp.version)
  const planLinkFallsBack =
    requested.kind === 'unavailable' &&
    official != null &&
    !canEdit &&
    requestedId != null &&
    (await findVersionLinkTargets(payload, planSeries, [requestedId])).get(requestedId) === plan.id
  if (requested.kind === 'unavailable' && !planLinkFallsBack) {
    return (
      <article className="lesson">
        <PageHeader
          title={title}
          actions={<PageBackLink href="/" label="Back to lesson plans" showLabel />}
        />
        <p className="muted">This version is no longer available.</p>
        {official && (
          <Link className="btn" href={`/lessons/${plan.id}`}>
            Open the Official version
          </Link>
        )}
      </article>
    )
  }
  if (!selected) notFound() // a plan with no Official version + no version asked for

  // The version list is already access-gated and scoped to this plan, so `selected` proves the user
  // may read its content for rendering. The selected version's own read also keeps caller access.
  const selectedId = selected.id
  // "Based on an older plan" for a version kept from before a replace (issue 770).
  const roundNote = versionRoundNote(planSeries, selected, plan.round)
  const archived = Boolean(selected.replacedAt)
  // Match the library: the heading shows the clean sub-strand name, not the shouty stored
  // "SUBJECT GRADE N:" title (which still appears, faithfully, inside the generated document
  // preview below). A muted context line carries the subject + grade.
  const contextLine = [
    selected.meta?.subject,
    selected.meta?.grade != null ? `Grade ${selected.meta.grade}` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const showVersions = canEdit && versions.length > 1

  const notice =
    canEdit && selectedId === officialId
      ? officialUpdateNotice(plan, official, showVersions ? versions : [])
      : null

  // Everything below needs only what is known by now, so it is read together (issue 1015): one
  // database round trip's wait instead of one after another.
  const [
    { version: selectedVersion, deliverables },
    names,
    releaseHistory,
    hasDraft,
    { docs: favRows },
    { docs: decks },
    supporting,
    rendered,
    ownAddresses,
    waitingNotes,
  ] = await Promise.all([
    // The ONE read of the selected version: the document strip's groups, the lesson layout and the
    // details (`lib/selectedDeliverables`). Loads the page again if the version stopped being
    // readable since the list was read, so it picks from a fresh list.
    readSelectedVersion(payload, {
      versionId: selectedId,
      user,
      pageHref: lessonPageHref(plan.id, sp),
    }),
    // "Saved by" (the selected version's author) and "Updated by" (who uploaded the Official). Each
    // name is read for its own user id, once even when both are the same person.
    canEdit
      ? readLessonUserNames(payload, user, [
          relId(selected.author),
          notice?.uploaderId,
          canApprove ? relId(selected.curationApprovedBy) : null,
        ])
      : new Map<number, string | null>(),
    // Shown in Standard and Advanced alike (operator decision 2026-10-26): a new ARES release is when
    // teachers most need Combine, so this is the one Combine starting point Standard keeps.
    canEdit ? findReleaseHistory(payload, plan.id) : null,
    // "Continue editing" when the signed-in user has a draft on THIS version (SPEC §5). Only asked of
    // someone who will see the Edit button at all.
    canEdit
      ? hasUnsavedWork(
          { payload, transactionID: undefined },
          { userId: user.id, sourceVersionId: selectedId, collection: planSeries.versions },
        )
      : false,
    // The caller's favorite row for the VIEWED version (§10, per-version by design 2026-07-06:
    // favoriting 1.0.2 pins that snapshot). Explicitly own-only, including Site Admins; presence + row
    // id drive the heading star, which follows the version selector.
    findPersonalFavorites(payload, { user, versionId: selectedId }),
    // An ARES lesson key can match even after the plan's sub-strand number has changed.
    payload.find({
      collection: 'decks',
      where: {
        lessonPlan: { equals: plan.id },
        officialVersion: { exists: true },
      },
      overrideAccess: false,
      user,
      depth: 0,
      pagination: false,
      sort: 'lessonNumber',
      select: {
        lessonNumber: true,
        lessonKey: true,
        substrandId: true,
        officialVersion: true,
        round: true,
      },
    }),
    // Teachers find uploaded supporting files in this menu. Editable plans keep them on the catalogue row.
    canEdit
      ? null
      : payload.find({
          collection: 'supporting-files',
          where: { lessonPlan: { equals: plan.id }, kind: { not_equals: 'deck-art' } },
          user,
          overrideAccess: false,
          depth: 0,
          pagination: false,
          sort: 'title',
          select: supportingFileLinkSelect,
        }),
    // Faithful content view: render the REAL generated DOCX to HTML (SPEC §5 content-preview tier).
    // Derived from the generator, never a parallel renderer. Plain-string prose → mammoth escapes it,
    // so the rendered HTML carries no executable markup. FE/ST may be legitimately absent. Cached by
    // the immutable version id (Phase 3) — the access-gated `selected` above proves READ, so the
    // cache's overrideAccess system fetch on a miss is safe.
    renderVersionSectionsCached(payload, selectedId).then(
      (sections) => ({ sections, viewError: null }),
      (e: unknown) => {
        payload.logger.error(
          { err: e, versionId: selectedId, userId: user?.id },
          'lesson render failed',
        )
        return { sections: [] as PreviewSection[], viewError: 'Could not render this lesson.' }
      },
    ),
    // An Offline school (issue 897): each link away from this server says it needs the internet.
    onlineSchool ? [] : thisServerAddresses(payload),
    // The teacher's own notes for later (issue 1194), which are off when the forum is.
    forumEnabled ? waitingNotesOnPlan(payload, user, plan.id) : null,
  ])
  const favoriteId = favRows[0]?.id ?? null
  const versionDetails = canEdit
    ? lessonDetails({ version: selectedVersion, names, versions })
    : null
  const uploaderName = notice?.uploaderId == null ? null : (names.get(notice.uploaderId) ?? null)
  const combineSuggestion = releaseHistory
    ? newerReleaseSuggestion(versions, official, user.id, releaseHistory)
    : null
  const { sections, viewError } = rendered
  const noteIds = waitingNotes && noteIdsByLesson(waitingNotes, selectedVersion)

  // `deliverables`: what the export will contain. The Share menu takes the whole list and renders the
  // SUPPORTING documents from it (it applies `secondaryDeliverables` itself, next to the DocStrip it
  // feeds); the primary Lesson plan is the action bar's own pair below.

  // The reading page opens as a table of contents (interface refinement 2026-11-10, step 5; the
  // August accordion design): Overview, Lesson 1…n by their real titles, Final Explanation and Summary
  // Table, each a closed `<details>` around its slice of the generated document. A per-request split
  // of the cached HTML, on THIS page only: Quick preview and Compare keep their own layouts, and the
  // cache entry is untouched. The jump nav is built from the same split, so every chip has a target.
  const { disclosures: generated, nav: navItems } = readingDisclosures(sections)
  // Only this page's copy of the HTML changes; the cache and the Word and PDF documents do not.
  const disclosures = onlineSchool
    ? generated
    : generated.map((d) => ({ ...d, html: labelOutsideLinks(d.html, ownAddresses) }))
  const lessonNumbers = new Set(disclosures.map(({ lessonNumber }) => lessonNumber))
  const supportingFiles = supportingFileLinks(
    supporting?.docs,
    selectedVersion.lessons?.length ?? 0,
    selectedVersion,
  )
  const pageDecks = decks
    .flatMap((deck) => {
      const shown = deckOnPlanVersion(deck, selectedVersion)
      return shown && (viewError || lessonNumbers.has(shown.lessonNumber)) ? [shown] : []
    })
    .sort((a, b) => a.lessonNumber - b.lessonNumber)
  // A presentation reference (a message, a discussion or an email link, issue 654) lands here with
  // `?presentation=<presentation version id>#lesson-<n>`: that lesson opens on the referenced
  // presentation if readable, or its Official for a teacher following a working link.
  const askedPresentation = sp.presentation != null && sp.presentation !== ''
  const referencedId = askedPresentation ? relId(sp.presentation) : null
  const referenced =
    referencedId != null
      ? await payload
          .findByID({
            collection: 'deck-versions',
            id: referencedId,
            overrideAccess: false,
            user,
            depth: 0,
            select: { deck: true },
          })
          .catch(nullOnNotVisible)
      : null
  const fallbackDeckId =
    !referenced && !canEdit && referencedId != null
      ? (await findVersionLinkTargets(payload, deckSeries, [referencedId])).get(referencedId)
      : undefined
  const presentationLinkFallsBack = decks.some(
    (deck) => deck.id === fallbackDeckId && relId(deck.officialVersion) !== referencedId,
  )
  const referencedDeck =
    relId(referenced?.deck) ?? (presentationLinkFallsBack ? fallbackDeckId : null)
  const arrivalDeck = pageDecks.find((deck) => deck.id === referencedDeck)
  const referencedDeckId = arrivalDeck?.id
  const presentationUnavailable = askedPresentation && referencedDeckId == null
  // Readable, but its lesson is not in this version (the Official one has fewer lessons than the
  // version it was sent from): offer the newest readable version that has it.
  const elsewhere =
    referenced && referencedDeckId == null && referencedDeck != null
      ? await planVersionWithPresentation(payload, {
          user,
          planId: plan.id,
          deckId: referencedDeck,
        })
      : null
  // An emailed link also names the lesson plan version its file was made with (`&planVersion=`). The
  // page still shows the version it would, but that menu's downloads are made with the one sent, so
  // the reader gets the same file. Only a readable version of this plan counts; otherwise the menu
  // uses the version on screen, and the page says the file sent can no longer be made again (it may
  // differ: the slides carry the plan version's resources).
  const sentWithId = referenced ? relId(sp.planVersion) : null
  const sentWith =
    sentWithId != null && sentWithId !== selectedId
      ? await findReadableVersion(payload, { id: sentWithId, user, select: { lessonPlan: true } })
      : null
  const filesPlanVersionId = relId(sentWith?.lessonPlan) === plan.id ? sentWithId : null
  const sentWithGone = sentWithId != null && sentWithId !== selectedId && filesPlanVersionId == null
  const slide = sp.slide === undefined ? null : (relId(sp.slide) ?? 1)
  // Use a top-level PDF tab, as the presentation editor does. Only the named, readable deck
  // version gets a slide preview. A fallback to the Official keeps the working-copy notice.
  if (referenced && arrivalDeck && slide != null) {
    redirect(
      `/api/deck-versions/${referenced.id}/real-slide?slide=${slide}` +
        `&planVersion=${filesPlanVersionId ?? selectedId}`,
    )
  }
  // Usage counts (issue 877): this request opens the lesson plan page.
  void countUsage(payload, user, 'plan-opened', [{ planId: plan.id }])
  // The link keeps the version sent, so the page it opens uses it, or says it is gone, in turn.
  const openElsewhere =
    referenced && elsewhere && elsewhere.versionId !== selectedId
      ? `/lessons/${plan.id}?version=${elsewhere.versionId}&presentation=${referenced.id}` +
        `${sentWithId == null ? '' : `&planVersion=${sentWithId}`}` +
        `${slide == null ? '' : `&slide=${slide}`}` +
        `#lesson-${elsewhere.lessonNumber}`
      : null
  const OpenElsewhereLink = slide == null ? Link : 'a'
  const shownDecks: Pick<SlideDeck, 'id' | 'lessonNumber' | 'officialVersion' | 'planVersionId'>[] =
    pageDecks.map((deck) =>
      referenced && deck.id === referencedDeckId
        ? { ...deck, officialVersion: referenced.id, planVersionId: filesPlanVersionId }
        : deck,
    )
  // A slide set made for a lesson title the plan has since changed carries that title (issue 535).
  const deckVersionIds = distinctIds(shownDecks.map((deck) => relId(deck.officialVersion)))
  const [
    madeFor,
    { docs: deckVersions },
    presentationFavorites,
    readableDeckVersions,
    deckHistory,
  ] = await Promise.all([
    changedPlanLessonTitles(payload, shownDecks, selectedVersion.lessons ?? []),
    // The version numbers for the Presentation menus of the decks the caller can read.
    deckVersionIds.length
      ? payload.find({
          collection: 'deck-versions',
          where: { id: { in: deckVersionIds } },
          depth: canApprove ? 1 : 0,
          pagination: false,
          overrideAccess: true,
          select: {
            semver: true,
            curationApprovedAt: true,
            ...(canApprove ? { curationApprovedBy: true } : {}),
          },
          populate: { users: { name: true } },
        })
      : { docs: [] },
    findPersonalPresentationFavorites(
      payload,
      user,
      pageDecks.map(({ id }) => id),
    ),
    // For Compare. Without editing access a teacher can read only the Official version.
    canEdit && pageDecks.length
      ? findReadableDeckVersions(payload, { deckIds: pageDecks.map(({ id }) => id), user })
      : [],
    // Each presentation's Version history, for the Presentation menus of those who can edit.
    canEdit && pageDecks.length
      ? findDeckHistory(payload, { decks: pageDecks, user })
      : new Map<number, HistoryVersion[]>(),
  ])
  const officialByDeck = new Map(pageDecks.map((deck) => [deck.id, relId(deck.officialVersion)]))
  const favoriteVersions = await findPresentationVersionSummaries(
    payload,
    user,
    distinctIds([
      ...Array.from(presentationFavorites.values(), (favorite) => favorite.versionId),
      ...Array.from(presentationFavorites.keys(), (id) => officialByDeck.get(id) ?? null),
    ]),
  )
  const deckVersionById = new Map(deckVersions.map((version) => [version.id, version]))
  // Lesson number → the presentation shown with that lesson.
  const deckByLesson = new Map<number, SlideDeck>(
    shownDecks.map((deck) => {
      const deckVersion = deckVersionById.get(relId(deck.officialVersion) ?? -1)
      const star = presentationFavorites.get(deck.id)
      const favorite = star && favoriteVersions.get(star.versionId)
      const official = favoriteVersions.get(officialByDeck.get(deck.id) ?? -1)
      return [
        deck.lessonNumber,
        {
          ...deck,
          semver: deckVersion?.semver ?? null,
          approved: Boolean(deckVersion?.curationApprovedAt),
          curationApprover: canApprove && deckVersion ? curationApproverName(deckVersion) : null,
          shownIsOfficial: relId(deck.officialVersion) === officialByDeck.get(deck.id),
          madeForTitle: madeFor.get(deck.id) ?? null,
          canFavorite: true,
          canCompare:
            readableDeckVersions.filter((version) => relId(version.deck) === deck.id).length > 1,
          history: {
            versions: deckHistory.get(deck.id) ?? [],
            officialId: officialByDeck.get(deck.id) ?? null,
          },
          favorite: star && favorite ? { ...favorite, favoriteId: star.id } : undefined,
          official,
          officialHref: official
            ? `/lessons/${plan.id}?version=${selectedId}&presentation=${official.id}#lesson-${deck.lessonNumber}`
            : undefined,
        },
      ]
    }),
  )

  // The Share menu's switches, which its email, messaging and forum items share with each lesson's
  // Presentation menu (issue 654).
  const sharing = {
    smtpEnabled: !!process.env.SMTP_HOST?.trim(),
    mode,
    canDiscuss: forumEnabled,
  }
  const details = canEdit
    ? versionDetails
    : {
        updatedAt: selectedVersion.updatedAt,
        lessons: selectedVersion.lessons?.length ?? 0,
        presentations: shownDecks.length,
      }
  const arrivalTargetId = presentationUnavailable
    ? PRESENTATION_NOTICE_ID
    : !canEdit && arrivalDeck
      ? `lesson-${arrivalDeck.lessonNumber}-presentation`
      : null

  return (
    <article className="lesson">
      <PageHeader
        title={title}
        kicker={contextLine ? <p className="lesson-kicker">{contextLine}</p> : null}
        actions={
          <>
            <FavoriteToggle versionId={selectedId} favoriteId={favoriteId} showLabel />
            <PageBackLink href="/" label="Back to lesson plans" showLabel />
          </>
        }
      >
        {(canEdit || selected.curationApprovedAt) && (
          <p className="lesson-context">
            Lesson version {releaseVersionLabel(selected)}
            {selectedId === officialId && <strong className="official-tag"> · Official</strong>}
            {selected.curationApprovedAt && (
              <CurationApprovalLabel
                approver={canApprove ? names.get(relId(selected.curationApprovedBy) ?? 0) : null}
              />
            )}
            {roundNote && <span> · {roundNote}</span>}
          </p>
        )}
        {/* ⚑ "Versions & details" GROUPS the controls; it does not widen their audience. The version
            chip and Compare stay behind the same gate as before (teacher-first lock, DECISIONS
            2026-07-08 §4): someone who can edit, and only when there is a real choice. Everyone else
            sees the metadata only. */}
        {(details || showVersions) && (
          <LessonDetails
            key={selectedId}
            fields={details}
            versions={
              showVersions ? (
                <>
                  <VersionsChip
                    planId={plan.id}
                    officialVersionId={officialId ?? null}
                    versionCount={versions.length}
                    currentVersionId={selectedId}
                    panelLabel={title}
                    planRound={plan.round ?? null}
                  />
                  <Link className="btn" href={`/lessons/${plan.id}/compare`}>
                    Compare
                  </Link>
                </>
              ) : null
            }
          />
        )}
      </PageHeader>

      {planLinkFallsBack || presentationLinkFallsBack ? (
        <p className="disc-notice lesson-release-notice" role="note">
          The link you followed was to a working copy of this lesson plan. This is the current
          version, the one to teach from.
        </p>
      ) : (
        notice && (
          <OfficialUpdateNotice
            changedAt={notice.changedAt}
            previousSemver={notice.previousSemver}
            uploaderName={uploaderName}
          />
        )
      )}
      {combineSuggestion && (
        <NewerAresPrompt
          key={`${combineSuggestion.ownId}-${combineSuggestion.officialId}`}
          {...combineSuggestion}
        />
      )}

      {/* The Documents line + Supporting-documents disclosure were REMOVED here (user, 2026-07-17,
          revising declutter L1) and have NOT come back. What returned on 2026-08-30 is the primary
          Lesson plan's PDF/Word alone, on the action bar — see the ⚑ there. Every document still
          has exactly ONE place on this page: the Lesson plan on the bar, the supporting documents
          in the Share menu, which filters the primary out precisely so this stays true. */}

      {/* Sticky while reading (critique 2026-07-12): the action bar plus the in-page jump nav
          stay reachable through an 8-lesson scroll instead of vanishing after the first screen. */}
      <div className="lesson-toolbar">
        <div className={canEdit ? 'export-bar' : 'export-bar export-bar--simple'}>
          {/* A replaced version (issue 770; only a Site administrator sees one) is the archive's
              read-only view: downloads stay, Edit only continues the viewer's own draft on it, and
              it is never made Official (review of #795, R5). */}
          {canEdit && (!archived || hasDraft) && (
            <EditActions
              versionId={selectedId}
              canMakeOfficial={canMakeOfficial && !archived}
              canApprove={canApprove && !archived}
              imported={isImportedPlanVersion(selected)}
              approved={Boolean(selected.curationApprovedAt)}
              showClassroomNotice={!canApprove && Boolean(classroomManager)}
              officialVersionId={officialId ?? null}
              hasDraft={hasDraft}
            />
          )}
          {!canEdit && <span className="export-bar__plan-label muted">Lesson plan</span>}
          {/* ⚑ THE LESSON PLAN'S OWN PDF / WORD, back on this page (user, 2026-08-30) — this
              PARTLY REVERSES the 2026-07-17 "every download lives in ONE place" consolidation, and
              deliberately. That decision was sound about the FULL per-document strip and it stays
              in the Share menu; what it got wrong is that a teacher who opens a plan from the
              catalogue and then wants the document has to go BACK a page to get it. The one
              document 99% of them want is the primary Lesson plan, so exactly that pair surfaces
              here — same component, same two-phase export, same cache — and the secondary
              documents (Final explanation, Summary table) remain Share-menu-only, which is what
              keeps this from re-cluttering the bar into the pre-declutter Documents line.
              `lessonSequence` is present on every version by construction (`versionDeliverables`),
              so this needs no guard. */}
          <DocButtons versionId={selectedId} tag={PRIMARY_DELIVERABLE} variant="toolbar" />
          {/* Share ▾ (declutter L2): Download-all zips + the SUPPORTING documents' downloads +
              Email + Message fold into one menu — the Lesson plan's own pair sits outside it, above.
              The hairline dividing the output group from the edit group now belongs to that
              pair, which opens the group; `.share-wrap` carries no border of its own any more. */}
          <ShareMenu
            planId={plan.id}
            versionId={selectedId}
            subStrandName={title}
            semver={selected.semver}
            deliverables={deliverables}
            supportingFiles={supportingFiles}
            canDiscuss={sharing.canDiscuss}
            smtpEnabled={sharing.smtpEnabled}
            hasPresentations={shownDecks.length > 0}
            mode={mode}
            simple={!canEdit}
          />
        </div>
        {navItems.length > 0 && (
          <nav className="doc-nav" aria-label="Jump to section">
            {navItems.map((item, i) =>
              item.kind === 'lessons-label' ? (
                <span key={`label-${i}`} className="doc-nav__label">
                  {item.text}
                </span>
              ) : item.kind === 'lesson' ? (
                <a
                  key={item.href}
                  className="doc-nav__lesson"
                  href={item.href}
                  title={item.tooltip}
                  aria-label={item.tooltip}
                >
                  {item.text}
                </a>
              ) : (
                <a key={item.href} href={item.href}>
                  {item.text}
                </a>
              ),
            )}
          </nav>
        )}
      </div>

      {/* Where a presentation link lands when its menu cannot open: the page scrolls here on arrival
          (DisclosureLinks), not to the lesson row its `#lesson-<n>` names, so the reader sees why
          and can follow the recovery link (issue 654 review R8). */}
      {presentationUnavailable &&
        (elsewhere && openElsewhere ? (
          <p id={PRESENTATION_NOTICE_ID} className="muted presentation-notice" role="status">
            The Lesson {elsewhere.lessonNumber} presentation you followed is not part of this
            version of the lesson plan.{' '}
            <OpenElsewhereLink href={openElsewhere}>
              {elsewhere.semver
                ? `Open it in version ${elsewhere.semver}`
                : 'Open the version that has it'}
            </OpenElsewhereLink>
          </p>
        ) : (
          <p id={PRESENTATION_NOTICE_ID} className="muted presentation-notice" role="status">
            The presentation you followed is no longer available on this lesson plan.
          </p>
        ))}
      {!presentationUnavailable && sentWithGone && (
        <p className="muted" role="status">
          The lesson plan version this presentation was sent with is no longer available. Its
          downloads here are made with the version shown, so they may differ from the file that was
          sent.
        </p>
      )}

      {viewError ? (
        <>
          <p className="muted">{viewError}</p>
          {/* The presentations do not depend on the preview, so they stay reachable without it. */}
          <PresentationList
            planVersionId={selectedId}
            decks={[...deckByLesson.values()]}
            subStrandName={title}
            canEdit={canEdit}
            sharing={sharing}
            openDeckId={referencedDeckId}
          />
        </>
      ) : (
        <div className="doc-disclosures">
          {disclosures.map((d) => {
            const deck = d.lessonNumber != null ? deckByLesson.get(d.lessonNumber) : undefined
            const disclosure = (
              <details key={d.id} id={d.id} className="doc-disclosure" data-lesson={d.lessonNumber}>
                <summary className="doc-disclosure__title">
                  {deck ? (
                    <>
                      <span className="presentation-list__title">{d.title}</span>
                      {canEdit ? (
                        <PresentationButtonSpace />
                      ) : (
                        <span
                          className="lesson-presentation-marker muted"
                          role="img"
                          aria-label="Presentation"
                        >
                          <SlidesIcon />
                          <span>Presentation</span>
                        </span>
                      )}
                    </>
                  ) : (
                    d.title
                  )}
                </summary>
                {deck && !canEdit && (
                  <PresentationMenu
                    key={presentationMenuKey(selectedId, deck, deck.id === referencedDeckId)}
                    planVersionId={selectedId}
                    deck={deck}
                    subStrandName={title}
                    inline
                  />
                )}
                {noteIds && d.lessonNumber != null && (
                  <div className="lesson-note">
                    <NoteForLater
                      target={{ refVersion: selectedId, refLesson: d.lessonNumber }}
                      about={`Lesson ${d.lessonNumber}`}
                      waiting={noteIds.get(d.lessonNumber) ?? []}
                    />
                  </div>
                )}
                <div className="doc-preview" dangerouslySetInnerHTML={{ __html: d.html }} />
              </details>
            )
            if (!deck || !canEdit) return disclosure
            // The menu sits beside the summary, not in it, and comes first so that it is next to the
            // summary in tab order even when the lesson is open (see PresentationMenu.tsx).
            return (
              <div key={d.id} className="doc-disclosure-row">
                <PresentationMenu
                  key={presentationMenuKey(selectedId, deck, deck.id === referencedDeckId)}
                  planVersionId={selectedId}
                  deck={deck}
                  subStrandName={title}
                  canEdit={canEdit}
                  sharing={sharing}
                  initiallyOpen={deck.id === referencedDeckId}
                />
                {disclosure}
              </div>
            )
          })}
        </div>
      )}
      {!canEdit && <RequestEditingButton planId={plan.id} requested={editingRequested} />}
      <DisclosureLinks
        arrivalTargetId={arrivalTargetId}
        presentationLesson={arrivalDeck?.lessonNumber}
        versionId={selectedId}
      />
    </article>
  )
}
