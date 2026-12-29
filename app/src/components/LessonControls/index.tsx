'use client'

/**
 * Shared lesson plan and presentation controls. Viewing shows Edit when permitted.
 * Editing offers both saves, the lesson plan Preview menu, More and Back.
 * With a draft, the view-mode bar offers Continue editing and Save as new version.
 *
 * Read-only by default through the collection's edit-mode styling; "Edit" unlocks it.
 * "Save" writes the current form content as a NEW candidate version (POST …/save-as-new — never moves
 * the Official pointer) and opens it. It first opens the save box (`SaveBox.tsx`).
 * "Save as draft" confirms the draft (edit recovery) holds what is on screen, then re-locks without
 * saving a version (SPEC §5). "Discard changes" deletes the draft after a confirmation, reverts and
 * re-locks. "Quick preview" (fast mammoth HTML, structure only) and "Formatted PDF" (the accurate
 * DOCX→PDF rendering — cached export PDF when pristine, generated from the live form when there are
 * unsaved edits) both act on the current form state. The old Download button + kind checkboxes were
 * removed 2026-07-15: they exported the SAVED version — identical to the lesson page's downloads.
 *
 * Injected via `admin.components.edit.beforeDocumentControls`; the native Save button and the Edit/API
 * tabs are hidden in custom.scss so this bar is the only control surface.
 */
import { derivedDocumentLabel, type DerivedEffect } from '@/lib/derivedLessonEffects'
import { LINKABLE_FIELD_LIST } from '../../lib/frameworkProse'
import React, {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { flushSync } from 'react-dom'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Button,
  toast,
  useAllFormFields,
  useAuth,
  useDocumentInfo,
  useForm,
  useFormInitializing,
  useFormModified,
} from '@payloadcms/ui'

import { isEditorFor, isSiteAdmin, isSubjectAdminFor, staffUser, toId } from '../../access'
import FavoriteToggle from '../FavoriteToggle'
import { useRestoreAfterDelete } from '../Manage/DeletedItemsRetention'
import { canDeleteVersionDoc } from '../../access/versioning'
import { displayTitle } from '../../lib/displayTitle'
import { PRODUCT_NAME } from '../../lib/productName'
import {
  editingAvailableAtWidth,
  EDITING_WIDER_SCREEN_BODY,
  EDITING_WIDER_SCREEN_TITLE,
} from '../../lib/editingViewport'
import { DELIVERABLE_LABELS } from '../../generator/deliverables'
import { versionDeliverables } from '../../generator/adapter'
import type { DeliverableTag } from '../../generator/exportArtifacts'
import type { SystemFlags } from '../../lib/systemFlags'
import { caughtErrorMessage, documentLockedMessage, failureMessage } from '../../lib/wireError'
import type { User } from '../../payload-types'
import { downloadDirect, openGeneratedPdfInNewTab, openPreparedPdfInNewTab } from '../exportClient'
import { EditRecoveryIndicator } from '../EditRecovery/Indicator'
import { draftWarning } from './draftWarning'
import { relId } from '../../lib/relId'
import { editVersionHref } from '../../lib/editVersionHref'
import { deckSeries, planSeries, type VersionSeries } from '../../lib/versionSeries'
import type { DraftCombineSuggestion } from '../../lib/editRecovery/draftCombineSuggestion'
import { EditRecoveryRestorePrompt } from '../EditRecovery/RestorePrompt'
import { applyCapture, projectCapture } from '../../lib/editRecovery/projection'
import { useEditRecoveryFlushRegistry } from '../EditRecovery/flushRegistry'
import { useEditRecovery, type KeepResult } from '../EditRecovery/useEditRecovery'
import { withUnsavedWarning } from '../EditRecovery/unsavedWarning'
import { captureKeptUntil } from '../../lib/editRecovery/ttl'
import { formatDay } from '../../lib/formatDate'
// The wire contract, not a re-description of it — see the note on `RecoveryToken` in `protocol.ts`.
import type { RecoveryToken } from '../EditRecovery/protocol'
import Modal from '../Modal'
import CombineVersions, { choiceLabels, loadComparison, type Comparison } from '../CombineVersions'
import { combineFieldUpdates } from '../CombineVersions/applyOverlay'
import { resolveMode, showsAction } from '../../lib/advancedTools'
import { MoreMenu } from './MoreMenu'
import SaveBox, { changedPlanText, changedSlidesText, type SaveReason } from './SaveBox'
import VersionHistory, { type HistoryVersion } from './VersionHistory'
import { changedInForm } from '../../lib/planChange'
import { changedParts } from '../../lib/savedChange'
import {
  ComparisonError,
  DRAFT_COMPARISON_FAILED,
  PARENT_GONE,
} from '../CombineVersions/comparisonError'
import { conflictKey, type CombineContext } from '../../lib/combine/draft'
import type { CombineConflict } from '../../lib/combine/engine'
import {
  clearActiveLinkTarget,
  hasActiveLinkTarget,
  openActiveLinkTarget,
  subscribeToActiveLinkTarget,
} from '../LinkedTextarea/activeTarget'
import { checkMinutes, slidesTotal, useLessonMinutes } from '../DeckEditor/minutes'
import EditJumpNav from './EditJumpNav'
import { useConflictPaths } from './formStructure'
import { beginEntryPhase, endEntryPhaseOnFirstInput, isEntryPhaseOpen } from './entryPhase'
import { initialCollapseActions } from './initialCollapse'
import { ComputerOnlyNote } from '../Manage/ComputerOnlyNote'
import CompareToOfficialLink, { compareToOfficialHref } from '../CompareToOfficialLink'
import CurationApprovalLabel from '../CurationApprovalLabel'
import { CURATION_APPROVAL_LABEL } from '../../lib/curationApproval'
import { useMakeOfficial } from '../useMakeOfficial'
import {
  focusField,
  invalidFields,
  phaseValidationUpdates,
  requestErrorMessage,
  rowsToReveal,
} from './validation'

const NEVER_CHANGES = () => () => {}

/** The plain message for a failed Payload REST response (`failureMessage`), keeping every field
 *  reason of a 400 validation error rather than only the first. Shared by the Save (save-as-new) and
 *  Delete flows so their `!res.ok` branches stay in step. */
async function errorMessage(res: Response, fallback: string): Promise<string> {
  const body: unknown = await res.json().catch(() => undefined)
  const message = failureMessage(res.status, body, fallback)
  // Field reasons only when the helper accepted the server's own message: a status label it set
  // aside ("400 Bad Request") must not come back through the formatter.
  return res.status === 400 && message !== fallback ? requestErrorMessage(body, message) : message
}

const SAVE_FAILED = "Couldn't save your changes. Please try again."
const DELETE_FAILED = "Couldn't delete this version. Please try again."
const DRAFT_OUT_OF_DATE =
  'Your draft is out of date. Reload before saving, so newer changes are not lost.'

/** The presentation version's downloads, in button order (`/api/decks/:id/download?as=`). */
type DeckDownloadKind = 'pptx' | 'pdf' | 'aids'
const DECK_DOWNLOADS: { kind: DeckDownloadKind; label: string }[] = [
  { kind: 'pptx', label: 'Download PowerPoint' },
  { kind: 'pdf', label: 'Download PDF' },
  { kind: 'aids', label: 'Teacher aids (.zip)' },
]
/** Used only if the server's reply names no file; it always does. */
const DECK_FALLBACK_NAMES: Record<DeckDownloadKind, string> = {
  pptx: 'presentation.pptx',
  pdf: 'presentation.pdf',
  aids: 'teacher-aids.zip',
}

// The save navigates client-side. The destination supplies the confirmed version number.
let pendingSave: { collection: VersionSeries['versions']; id: number } | undefined

/** Why "Save as draft" stayed in the editor. Each names what the teacher can do next. */
const DRAFT_FAILED: Record<Extract<KeepResult, { kind: 'notKept' }>['reason'], string> = {
  unavailable:
    'Your draft could not be saved because drafts are not available right now. Save your changes as a new version instead, or keep this page open.',
  conflict:
    'Your draft changed in another tab. Reload before continuing, so newer changes are not lost.',
  failed:
    'Your draft could not be saved just now, so your changes are still on screen. Try again in a moment, or save them as a new version.',
}

export default function LessonControls({
  flags,
  collection = planSeries.versions,
  deckPlanId = null,
  favoriteId,
  hasDraft: hasDraftOnLoad = false,
  versions = [],
  draftCombineSuggestion = null,
  draftFieldLabels,
  roundNote = null,
  imported = false,
}: {
  /** From the server wrapper (`./server.tsx`). Absent means every capability off. */
  flags?: SystemFlags
  collection?: VersionSeries['versions']
  deckPlanId?: number | null
  favoriteId?: number | null
  /** From the server wrapper: the signed-in user has a draft on this version at page load. */
  hasDraft?: boolean
  versions?: HistoryVersion[]
  draftCombineSuggestion?: DraftCombineSuggestion | null
  draftFieldLabels?: Readonly<Record<string, string>>
  /** From the server wrapper: "Based on an older plan" / "… presentation" or "Replaced" (issue 770). */
  roundNote?: string | null
  imported?: boolean
}) {
  const restoreAfterDelete = useRestoreAfterDelete()
  const { id, savedDocumentData } = useDocumentInfo()
  const {
    dispatchFields,
    getData,
    getFields,
    validateForm,
    setSubmitted,
    initializing,
    setDisabled,
    setProcessing,
    reset,
    setModified,
  } = useForm()
  const formInitializing = useFormInitializing()
  // Pristine-form Save gate (user decision 2026-07-17, "disabled" variant): an untouched form has
  // nothing to save, so Save is disabled with a tooltip saying why. Payload's `modified` means
  // "touched", not "different" — type a char and delete it and the form counts as modified — so the
  // save-as-new endpoint's identical-content 400 remains the authoritative backstop.
  const modified = useFormModified()
  const [fields] = useAllFormFields()
  const { user } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const hydrated = useSyncExternalStore(
    NEVER_CHANGES,
    () => true,
    () => false,
  )
  const isDeck = collection === deckSeries.versions
  const series = isDeck ? deckSeries : planSeries
  const deckContext = isDeck ? relId(searchParams.get('planVersion')) : null
  const versionQuery = deckContext == null ? '' : `?planVersion=${deckContext}`
  // The presentation switcher's labels, distinct even for two older versions with one number (R6).
  const versionLabels = useMemo(() => choiceLabels(versions, 'Version '), [versions])

  // Local mirror of edit/view mode — drives our buttons; the effect below drives the form fields.
  // Initial value honours an explicit edit-intent deep link (`?edit=1`, set by the lesson page's
  // Edit button) so a user who clicked "Edit" lands unlocked instead of on a locked form hunting for
  // a second button. Any other entry (e.g. opened to preview) starts read-only.
  // Must come from useSearchParams, NOT window.location: the admin route renders per-request, so
  // the server sees the param too and SSR matches hydration — a window-gated read renders locked
  // HTML on the server and unlocked on the client, a hydration mismatch (React #418) on every
  // ?edit=1 load.
  const [editIntent, setEditIntent] = useState<boolean>(() => searchParams.get('edit') === '1')
  const [editRequest, setEditRequest] = useState(0)
  const [restoredDraftSuggestion, setRestoredDraftSuggestion] = useState<{
    sourceId: number
    target: DraftCombineSuggestion
  } | null>(null)
  const suggestedId = relId(searchParams.get('draftCombineWith'))
  // URL ids are hints only; the current caller-scoped same-plan list supplies their labels.
  const savedDraftSuggestion = versions.find(
    (version) => version.id === suggestedId && version.id !== Number(id),
  )
  const [saving, setSaving] = useState(false)
  const [derivedWarning, setDerivedWarning] = useState<{
    effects: DerivedEffect[]
    answer: (confirmed: boolean) => void
  } | null>(null)
  // The open save box (issue 1295): what the save changes, and the reason once Save is pressed.
  const [saveBox, setSaveBox] = useState<{
    changed: string | null
    nextSemver?: string
    reason?: SaveReason
  } | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  // Any lifecycle action in flight. The guards below also check `saveInFlight`, the synchronous ref
  // that closes the gap before `saving` re-renders.
  const busy = saving || keeping || discarding
  const saveInFlight = useRef(false)
  const draftSave = useRef<
    { id: unknown; token: RecoveryToken } | { id: unknown; restored: true } | null
  >(null)
  useEffect(() => {
    return () => {
      saveInFlight.current = false
      draftSave.current = null
      setProcessing(false)
      setSaving(false)
      setSaveBox(null)
    }
  }, [id, setProcessing])
  const [pdfBusy, setPdfBusy] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [tooNarrow, setTooNarrow] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  // Presentation downloads being prepared, by format (the buttons say "Preparing…" meanwhile).
  const [deckPreparing, setDeckPreparing] = useState<Partial<Record<DeckDownloadKind, boolean>>>({})
  // A GOOD outcome to report — "Save as draft" succeeded, holding the date the draft is kept until.
  // Separate from `msg`, which renders as a red alert: telling a teacher their work is safe in the
  // error colour reads as the opposite.
  const [draftKeptUntil, setDraftKeptUntil] = useState<string | null>(null)
  // Whether a draft exists here, which labels Edit "Continue editing". Starts from the server's
  // answer at load; the actions below that create or delete the draft record their outcome, scoped
  // to the version so a client-side move to another version falls back to that version's own answer.
  const [draftOverride, setDraftOverride] = useState<{
    id: unknown
    exists: boolean
    token?: RecoveryToken
  } | null>(null)

  // Every visit starts compact, even when Payload has an older per-user "Show All" preference.
  // `initCollapsed` remains the no-flash first-render default; this once-per-document form-state
  // correction is what makes the rule authoritative for returning users. Payload applies its saved
  // row preferences shortly after the base form initializes, so wait for the form state to settle
  // before correcting it; changes during that hydration restart the short timer. It deliberately
  // does NOT rewrite the preference: after this effect runs, Show All / Collapse All and individual
  // row toggles work normally for the rest of the visit.
  // Open this visit's entry phase, which is what lets the PANELS' entry rule tell "the document just
  // opened" from "a jump revealed me". Keyed on `id` alone, so it runs once per mount and once per
  // document change — re-entering the same document later in the session is a new visit and gets a
  // new phase. Both panels and the delayed row pass must stop collapsing after deliberate input.
  useEffect(() => {
    if (id == null) return
    const documentId = String(id)
    beginEntryPhase(documentId)
    // The reader's first input ends the phase — see `entryPhase.ts` for why a header click has to
    // close it before React handles the click, and why scrolling deliberately does not.
    return endEntryPhaseOnFirstInput(documentId)
  }, [id])

  const collapsedOnEntryFor = useRef<string | null>(null)
  useEffect(() => {
    if (id == null || initializing) return
    const documentId = String(id)
    if (collapsedOnEntryFor.current === documentId) return

    const timer = window.setTimeout(() => {
      if (!isEntryPhaseOpen(documentId)) {
        collapsedOnEntryFor.current = documentId
        return
      }
      const actions = initialCollapseActions(fields, isDeck ? 'spec.slides' : 'lessons')
      if (actions === null) return

      // Mark before dispatch: each action changes `fields` and re-runs this effect.
      collapsedOnEntryFor.current = documentId
      for (const action of actions) dispatchFields(action)
    }, 300)

    return () => window.clearTimeout(timer)
  }, [dispatchFields, fields, id, initializing, isDeck])

  // The right-hand details sidebar (Lesson Plan / Source Version / Author / Version / timestamps)
  // is useful context but wide; it starts COLLAPSED so the editor opens with the full width for the
  // lesson plan itself (user, 2026-07-17; default inverted 2026-07-28 per
  // docs/archive/DESIGN-editor-usability-2026-07-25.md §4d). Deliberately per-page state, hidden on open —
  // no persistence, so SSR and first paint agree and there's no hydration branch (the ?edit=1
  // lesson). The effect drives a body class because this bar renders inside .doc-controls, not as
  // an ancestor of .document-fields; custom.scss turns the class into Payload's own empty-sidebar
  // collapse recipe.
  //
  // The class marks SHOWN, not hidden: hiding is the CSS default, so the sidebar never paints and
  // then disappears on load the way a state-only default would (the effect runs after first paint).
  const [detailsShown, setDetailsShown] = useState(false)
  // Standard / Advanced tools (2026-10-20, `lib/advancedTools.ts`): display only. Standard hides the
  // ways to START a Combine and the details toggle; nothing that CONTINUES a Combine is gated.
  const mode = resolveMode(flags)
  const offerCombine = !isDeck && showsAction(mode, 'combineVersions')
  const offerDetails = showsAction(mode, 'showDetails')
  const [combineSignal, setCombineSignal] = useState(0)
  useEffect(() => {
    document.body.classList.toggle('lp-details-shown', detailsShown)
    return () => document.body.classList.remove('lp-details-shown')
  }, [detailsShown])

  // Editing is a wider-screen affordance (operator decision 2026-07-28, DECISIONS.md / SPEC §5).
  // At 640px or narrower, drop the `?edit=1` edit intent so a narrow-screen deep link lands in view
  // mode rather than the cramped editor. Two things this deliberately is NOT:
  //   • not a resize handler — it runs ONCE on mount, so an edit session already underway is never
  //     cancelled by a resize (that would discard edits mid-sentence);
  //   • not the lazy initialiser — `window` is undefined during SSR, and reading it on the client's
  //     first render would diverge from the server's `?edit=1` markup (a hydration mismatch).
  // A once-on-mount sync from an external system (the viewport) is exactly what an effect is for, so
  // the set-state-in-effect warning does not apply.
  // A presentation is exempt: its slide editor has a phone layout (issue 655).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!editingAvailableAtWidth(window.innerWidth, isDeck)) setEditIntent(false)
  }, [isDeck])

  // The plan's Official pointer, retained rather than reduced to a boolean: besides deciding whether
  // THIS version is a candidate, it selects the exact baseline for Compare to Official. `null` inside
  // the object means the plan is pointerless; an absent/mismatched object means still unknown.
  const [officialPointer, setOfficialPointer] = useState<{
    planId: number
    versionId: number | null
  } | null>(null)

  // Whether the CALLER may edit THIS version at all — the client mirror of the server's own gate,
  // via the SAME helper the access layer uses (`isEditorFor`, scoped per subject-grade), so the bar
  // cannot offer an action the form will refuse. Same single-source discipline as `canDelete` below,
  // which #102 fixed for exactly this class of drift; the server remains the authority.
  //
  // Without it the bar lied: a Biology editor opening a Chemistry plan got an Edit button that
  // swapped in Save/Cancel while every field stayed locked — measured on the Rock 2026-07-28, 23 of
  // 23 sampled fields still disabled after pressing Edit, with Save reading "No changes to save".
  // Not a security hole (field-level access held) but a dead end, which is worse UI than no button.
  //
  // ⚑ A REPLACED VERSION IS READ-ONLY HERE (issue 770, review of #795, R5). Only a Site administrator
  // sees one, from Manage → Replaced plans and presentations, and that archive is a read-only view:
  // preview and downloads stay, Edit and Make Official do not. The one way in to edit it is the
  // caller's OWN draft on it (an upload replaced the version while they were editing), so their work
  // can still be continued and saved as a new version.
  const localDraft = draftOverride?.id === id ? draftOverride : null
  const draftExists = localDraft?.exists ?? hasDraftOnLoad
  const archived = Boolean(savedDocumentData?.replacedAt)
  const canEdit =
    isEditorFor(user as User | null, toId((savedDocumentData?.subjectGrade ?? null) as never)) &&
    (!archived || draftExists)
  const canEditStructure = isSubjectAdminFor(
    user as User | null,
    toId((savedDocumentData?.subjectGrade ?? null) as never),
  )

  // `editIntent` is what the user (or `?edit=1`) ASKED for; `editing` is what they actually get.
  // Deriving rather than gating the initial state matters because `savedDocumentData` — and so
  // `canEdit` — can resolve after first render; a one-shot initialiser would latch the wrong answer.
  const editing = editIntent && canEdit
  const draftScopeWarning = useMemo(
    () =>
      editing && canEditStructure && modified && savedDocumentData
        ? draftWarning(fields, savedDocumentData, collection, draftFieldLabels ?? {})
        : undefined,
    [editing, canEditStructure, modified, savedDocumentData, fields, collection, draftFieldLabels],
  )
  // A presentation's minutes the server would refuse, said before the save instead of after it (issue 1422).
  const lessonLength = useLessonMinutes(
    isDeck && editing ? id : null,
    deckContext,
    isDeck ? slidesTotal(fields) : 0,
  )
  const minutesRefusal = useMemo(
    () =>
      isDeck && editing && modified
        ? checkMinutes(fields, savedDocumentData?.spec, lessonLength).refusal
        : null,
    [isDeck, editing, modified, fields, savedDocumentData, lessonLength],
  )
  // The title is shared by every version. Use this document's number in the bar and confirmations.
  const semver = typeof savedDocumentData?.semver === 'string' ? savedDocumentData.semver : null
  const savedDocumentId = relId(savedDocumentData?.id)
  useEffect(() => {
    if (
      editing ||
      !semver ||
      pendingSave?.collection !== collection ||
      pendingSave.id !== Number(id) ||
      savedDocumentId !== pendingSave.id
    )
      return
    pendingSave = undefined
    toast.success(`Saved as version ${semver}`)
  }, [collection, editing, id, savedDocumentId, semver])
  const linkTargetReady = useSyncExternalStore(
    subscribeToActiveLinkTarget,
    hasActiveLinkTarget,
    () => false,
  )

  useEffect(() => {
    const clearOtherField = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.prose-link-field textarea, [data-insert-link], .prose-link-dialog'))
        return
      if (
        target.closest(
          'input, textarea, select, button, [role="combobox"], [contenteditable="true"]',
        )
      )
        clearActiveLinkTarget()
    }
    document.addEventListener('focusin', clearOtherField)
    return () => document.removeEventListener('focusin', clearOtherField)
  }, [])

  // Payload reads its current form ref, including from an already-running async handler.
  const currentContent = getData

  const [combineContext, setCombineContext] = useState<CombineContext | null>(null)
  const [comparison, setComparison] = useState<Comparison | null>(null)
  const [combineFailure, setCombineFailure] = useState<'apply' | 'restore' | null>(null)
  const [combineAttempt, setCombineAttempt] = useState(0)
  const [pendingCombine, setPendingCombine] = useState<Comparison | null>(null)
  useEffect(
    () => () => {
      setCombineContext(null)
      setComparison(null)
      setPendingCombine(null)
      setCombineFailure(null)
    },
    [id],
  )
  const recoverySignal = useMemo(() => ({ fields, combineContext }), [fields, combineContext])
  const remainingChoices = useMemo(() => {
    if (!comparison?.plan.ok) return 0
    const resolved = new Set(combineContext?.resolvedKeys)
    return comparison.plan.conflicts.filter((c) => !resolved.has(conflictKey(c))).length
  }, [comparison, combineContext])
  const combineBlocked =
    !!pendingCombine || (!!combineContext && (!comparison?.plan.ok || remainingChoices > 0))
  // Where each conflict's field is in the form, rebuilt only when rows are added, removed or moved
  // (issue 964). `valueFor` reads the VALUES from `fields` at render, so they stay live as you type.
  const combinePaths = useConflictPaths(
    fields,
    comparison?.plan.ok ? comparison.plan.conflicts : null,
  )

  // ── Edit recovery (SPEC §5) ───────────────────────────────────────────────────────────────────
  const { register: registerRecoveryFlush } = useEditRecoveryFlushRegistry()
  const recovery = useEditRecovery({
    versionId: id ?? '',
    collection,
    // ⚑ `editing`, NOT `editIntent`. It is the ACTUAL unlock: at ≤640px Edit opens the
    // narrow-screen dialog without unlocking, and `?edit=1` is neutralised on load. Starting a
    // session on intent would mint rows for people who cannot type into them and spend their
    // per-user active-capture cap doing it.
    active: Boolean(id) && editing,
    modified,
    // ⚑ `fields` is Payload's form state and its identity changes on EVERY edit, which is what makes
    // the capture debounce restart per keystroke. `modified` cannot do that job — it is a boolean
    // that flips once and then never changes again.
    changeSignal: recoverySignal,
    getCombineContext: () => combineContext,
    getDocument: currentContent,
    registerFlush: registerRecoveryFlush,
  })

  // Held while we do not yet know what is waiting, and while the user is deciding about it.
  const recoveryGate = recovery.entry.phase === 'resolving' || recovery.entry.phase === 'offer'
  const waitingMessage =
    !editing || recovery.entry.phase === 'offer'
      ? null
      : formInitializing
        ? 'Opening editor…'
        : recovery.entry.phase === 'resolving'
          ? 'Checking for a draft…'
          : null
  const [shownWaitingMessage, setShownWaitingMessage] = useState<string | null>(null)
  const waitingKey = waitingMessage ? `${editRequest}:${waitingMessage}` : null
  useEffect(() => {
    if (!waitingKey) return
    const key = waitingKey
    const timer = window.setTimeout(() => setShownWaitingMessage(key), 300)
    return () => window.clearTimeout(timer)
  }, [waitingKey])

  // Keep the form's submit state in sync with our edit/view mode (starts from the `?edit=1` intent;
  // the Edit/Discard changes buttons flip it), extended over the recovery entry so a save cannot land while an
  // offer is undecided.
  //
  // DeckEditor reads this lock via useWatchForm. Payload's native useField ignores it and derives
  // its own `disabled` from processing and initialization.
  //
  // What actually protects an unread capture is therefore NOT this line, and must not be assumed to
  // be: the restore prompt covers the page (asserted in `tests/e2e/editRecoveryRestore.e2e.spec.ts`),
  // and `useEditRecovery` refuses to capture at all while an offer is unresolved — so even a teacher
  // who does type cannot overwrite the work they have not been shown yet.
  useLayoutEffect(() => {
    // Payload applies its initial disabled prop on mount. Set our mode once the form is ready.
    if (formInitializing) return
    setDisabled(!editing || recoveryGate)
  }, [editing, formInitializing, recoveryGate, setDisabled])
  const [restoring, setRestoring] = useState(false)

  // An unseen draft always gets its existing restore/discard decision before a Combine overlay.
  useEffect(() => {
    if (
      !pendingCombine ||
      pendingCombine.a.id !== Number(id) ||
      !pendingCombine.plan.ok ||
      recovery.entry.phase !== 'clear'
    )
      return
    let cancelled = false
    const pending = pendingCombine
    setProcessing(true)
    void Promise.resolve()
      .then(() => {
        if (cancelled || !pending.plan.ok) return
        const updates = combineFieldUpdates(getData(), pending.plan.overlay)
        for (const { path, value } of updates) dispatchFields({ type: 'UPDATE', path, value })
        setModified(true)
        setComparison(pending)
        setCombineContext({ mergeParent: pending.b.id, resolvedKeys: [] })
        setPendingCombine(null)
        setCombineFailure(null)
        setMsg(null)
      })
      .catch(() => {
        if (!cancelled) {
          setCombineFailure('apply')
          setMsg(
            'Could not apply the combination. Your text is still on screen. Retry the combination.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setProcessing(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    id,
    pendingCombine,
    combineAttempt,
    recovery.entry.phase,
    dispatchFields,
    getData,
    setModified,
    setProcessing,
  ])

  const resolveConflict = (conflict: CombineConflict, value: string) => {
    if (busy || !combineContext) return
    const path = combinePaths?.get(conflictKey(conflict))
    if (!path) return
    dispatchFields({ type: 'UPDATE', path, value })
    setModified(true)
    const key = conflictKey(conflict)
    setCombineContext((held) =>
      held ? { ...held, resolvedKeys: [...new Set([...held.resolvedKeys, key])] } : null,
    )
  }

  /**
   * Apply the offered capture to the live form.
   *
   * ⚑ `reset(doc)` then `setModified(true)` — browser-verified 2026-08-07, see
   * `docs/DESIGN-working-drafts.md` §5. `reset` hands the whole document to Payload's `getFormState`,
   * which rebuilds every field path server-side; there is deliberately NO client-side key→path
   * mapper, which would make this a second owner of the bundle's structure. `reset` ends with
   * `setModified(false)` internally, hence the explicit re-dirty afterwards: restored work is
   * unsaved work, and a clean form would let the user navigate away and lose it.
   */
  const onRestore = async (saveAfterRestore = false) => {
    if (recovery.entry.phase !== 'offer' || restoring) return
    // ⚑ Re-checked here, not left to the button's absence. "A stale capture is never applied" is a
    // data-integrity invariant — its row ids may no longer mean what they meant, so applying it can
    // land one lesson's prose on another — and an invariant enforced only by which control renders is
    // one refactor away from being enforced by nothing.
    if (recovery.entry.readOnly) {
      recovery.keepOffer()
      return
    }
    setRestoring(true)
    setMsg(null)
    setCombineFailure(null)
    const offer = recovery.entry.capture
    const cancelledCombination = !!pendingCombine && !offer.combineContext
    let proseRestored = false
    try {
      setPendingCombine(null)
      setComparison(null)
      setCombineContext(offer.combineContext ?? null)
      const { doc } = applyCapture(currentContent(), offer.content, collection)
      await reset(doc as never)
      setModified(true)
      proseRestored = true
      setRestoredDraftSuggestion(
        !offer.combineContext && draftCombineSuggestion
          ? { sourceId: Number(id), target: draftCombineSuggestion }
          : null,
      )
      if (offer.combineContext) {
        // Preserve captured prose. The stored second parent is only the owner's own note: the
        // combine-preview call below is the ONE place that authorizes it and computes the current
        // conflict set (resolved keys that no longer match a conflict simply stop counting).
        const fresh = await loadComparison(Number(id), offer.combineContext.mergeParent)
        setComparison(fresh)
        setMsg(
          'The comparison may have changed. Your saved text is preserved; review the remaining choices.',
        )
      } else if (cancelledCombination) {
        setMsg('Your earlier draft has been restored. The new combination was cancelled.')
      }
      if (saveAfterRestore) draftSave.current = { id, restored: true }
      recovery.keepOffer()
    } catch (e) {
      if (proseRestored && offer.combineContext && e instanceof ComparisonError && e.gone) {
        setCombineContext(null)
        setMsg(PARENT_GONE)
      } else if (proseRestored && offer.combineContext) {
        setCombineFailure('restore')
        setMsg(DRAFT_COMPARISON_FAILED)
      } else {
        setMsg(caughtErrorMessage(e, "Couldn't restore those changes. Please try again."))
      }
      recovery.keepOffer()
    } finally {
      setRestoring(false)
      setProcessing(false)
    }
  }

  const retryCombination = async () => {
    if (busy || restoring) return
    if (combineFailure === 'apply') {
      setCombineFailure(null)
      setCombineAttempt((attempt) => attempt + 1)
      return
    }
    if (!combineContext) return
    setRestoring(true)
    try {
      setComparison(await loadComparison(Number(id), combineContext.mergeParent))
      setCombineFailure(null)
      setMsg(null)
    } catch (e) {
      if (e instanceof ComparisonError && e.gone) {
        setCombineContext(null)
        setCombineFailure(null)
        setMsg(PARENT_GONE)
      } else {
        setMsg(DRAFT_COMPARISON_FAILED)
      }
    } finally {
      setRestoring(false)
    }
  }

  // Starting is separate from `active` so the hook never fires a request from its own render path;
  // the effect is the one place that says "this session has begun".
  const { start: startRecovery } = recovery
  useEffect(() => {
    if (Boolean(id) && editing) startRecovery()
  }, [id, editing, startRecovery])

  const parentId = relId(savedDocumentData?.[series.parentKey])
  const planId = isDeck ? deckPlanId : parentId
  const officialVersionId =
    parentId != null && officialPointer?.planId === parentId ? officialPointer.versionId : undefined
  const sourceIsOfficial =
    officialVersionId === undefined ? null : String(officialVersionId) === String(id)

  useEffect(() => {
    if (!id || parentId == null) return // leave the pointer unknown → no Delete or compare offer
    let cancelled = false
    fetch(`/api/${series.parent}/${parentId}?depth=0`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        // Only set a definite value when the plan was actually fetched; on failure leave it unknown
        // so Delete is NOT offered on a transient API error.
        if (!cancelled && p) {
          setOfficialPointer({ planId: parentId, versionId: toId(p.officialVersion) ?? null })
        }
      })
      .catch(() => {
        /* leave unknown — Delete is not offered and Compare won't name a guessed baseline */
      })
    return () => {
      cancelled = true
    }
  }, [id, parentId, series.parent])

  // Make Official for a presentation version (issue 740), the lesson page's own logic for plans.
  // On success the bar's pointer is set here: the effect above does not re-run for the same id, and
  // the refresh brings the server-rendered version picker up to date.
  const canApprove = isSiteAdmin(staffUser(user))
  const sourceApproval = versions.find((version) => version.id === Number(id))
  const promotion = useMakeOfficial({
    series,
    versionId: id ?? '',
    canApprove,
    imported,
    approved: Boolean(sourceApproval?.curationApprovedAt),
    showClassroomNotice: !canApprove && Boolean(flags?.classroomManager),
    onDone: (promoted) => {
      if (promoted && parentId != null)
        setOfficialPointer({ planId: parentId, versionId: Number(id) })
      router.refresh()
    },
  })

  // Projected once per saved document rather than per render — the restore
  // prompt stays open while the user reads it, and this walks every lesson.
  const savedProse = useMemo(
    () => projectCapture(savedDocumentData, collection),
    [collection, savedDocumentData],
  )

  // "← Back to lesson" (IA redesign PR ④): the editor is entered from a lesson page (or Manage) and
  // exits back to it, viewing THIS version — the loop that replaces the hidden breadcrumb trail.
  // Cross-root-layout navigation (admin → frontend) via a full page load — a Payload secondary
  // Button rendered as an anchor (el="anchor"), so it sits with the other toolbar buttons.
  // Chrome casing only (D5): the shouty stored title softens in the bar; the stored value is
  // untouched (it is generator input).
  const rawTitle = isDeck ? savedDocumentData?.spec?.lesson_title_short : savedDocumentData?.title
  const title = typeof rawTitle === 'string' ? displayTitle(rawTitle) : null
  const documentKind = isDeck ? 'Presentation' : 'Lesson plan'
  // Payload's edit-view metadata is static. The controls have the caller's access-checked document.
  useEffect(() => {
    if (!title || savedDocumentId !== Number(id)) return
    const tabTitle = `${title} · ${documentKind} — ${PRODUCT_NAME}`
    let restoreTitle: (() => void) | undefined
    const applyTitle = () => {
      const element = document.head.querySelector('title')
      if (!element || element.text === tabTitle) return
      restoreTitle?.()
      const previousTitle = element.text
      element.text = tabTitle
      restoreTitle = () => {
        if (element.text === tabTitle) element.text = previousTitle
      }
    }
    applyTitle()
    // Next remounts the metadata on router.refresh(), even when the document stays the same.
    const observer = new MutationObserver(applyTitle)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      restoreTitle?.()
    }
  }, [documentKind, id, savedDocumentId, title])
  const backVersion = isDeck ? deckContext : id
  const backQuery = backVersion == null ? '' : `?version=${backVersion}`
  const backHref = planId == null ? '/' : `/lessons/${planId}${backQuery}`
  const versionApi = `/api/${collection}/${id}`
  const deckPlanQuery = deckContext == null ? '' : `&planVersion=${deckContext}`
  const deckDownload =
    isDeck && parentId != null
      ? `/api/decks/${parentId}/download?deckVersion=${id}${deckPlanQuery}`
      : null
  // `versions` is read with the caller's normal access, as the download is. A replaced version opened
  // only to continue a draft (`lib/versionReadAccess.ts`) is not in it, and its download is a 404.
  const canDownloadDeck = versions.some((version) => version.id === Number(id))

  // ⚑ A fetch, never a plain `<a href download>`: Safari's download request carries neither Origin
  // nor Sec-Fetch-Site, so where SERVER_URL turns on strict CSRF (the test site) Payload drops the
  // sign-in cookie and the browser saves the 401 as "download.json". The lesson page's presentation
  // menu has always fetched (`downloadDirect`); this is the same call.
  const onDeckDownload = async (kind: DeckDownloadKind) => {
    if (!deckDownload) return
    setMsg(null)
    setDeckPreparing((current) => ({ ...current, [kind]: true }))
    try {
      await downloadDirect(`${deckDownload}&as=${kind}`, DECK_FALLBACK_NAMES[kind], {
        onState: (state, message) => {
          if (state === 'error')
            setMsg(message ?? 'Could not download this presentation. Try again.')
        },
      })
    } catch {
      // `onState` has already shown the message.
    } finally {
      setDeckPreparing((current) => ({ ...current, [kind]: false }))
    }
  }

  /** For prose: "version 1.2.0", or "this version" when the semver is not known yet. */
  const versionPhrase = semver ? `version ${semver}` : 'this version'

  // Whether the CALLER may delete THIS version — the per-doc form of the server's deletion scope
  // (`canDeleteVersionDoc` == `deletableVersionsWhere`, single source), gated on it being a candidate
  // (non-Official). The server re-checks (delete access + `enforceOfficialNotDeletable`), so this only
  // decides whether to OFFER the action; `sourceIsOfficial === null` (pointer unknown / still loading)
  // → not offered. Drives the explicit Delete button (view mode).
  const canDelete =
    sourceIsOfficial === false &&
    canDeleteVersionDoc(user as User | null, {
      subjectGrade: savedDocumentData?.subjectGrade,
      author: savedDocumentData?.author,
      replacedAt: savedDocumentData?.replacedAt,
    })

  // Press-time width check (not render-time: reading `window` during render breaks SSR and a resize
  // between paint and click would make the answer stale). Below the threshold Edit explains itself
  // instead of unlocking the form. The once-on-mount guard elsewhere in this file still neutralises
  // a hand-typed `?edit=1`, so this is the second half of one rule, not a duplicate of it.
  const onEdit = (draftToken?: RecoveryToken) => {
    if (!editingAvailableAtWidth(window.innerWidth, isDeck)) {
      setTooNarrow(true)
      return
    }
    // Each edit session starts without a target: the toolbar action remains disabled until the
    // teacher deliberately places the cursor in a linkable prose field.
    clearActiveLinkTarget()
    setEditRequest((request) => request + 1)
    draftSave.current = draftToken ? { id, token: draftToken } : null
    setRestoredDraftSuggestion(null)
    setEditIntent(true)
    setMsg(null)
    setDraftKeptUntil(null)
  }

  const onToggleDetails = () => {
    const next = !detailsShown
    setDetailsShown(next)
    if (!next) return
    // After paint, so the sidebar has been revealed and has a position to scroll to. `nearest` keeps
    // a wide window (where it is already beside the fields) completely still.
    requestAnimationFrame(() => {
      document
        .querySelector('.document-fields__sidebar-wrap')
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }

  /** Revert the form to the saved document and re-lock to view mode. */
  const leaveEditMode = () => {
    setProcessing(false)
    const resetting = reset(savedDocumentData ?? {})
    clearActiveLinkTarget()
    draftSave.current = null
    setEditIntent(false)
    setRestoredDraftSuggestion(null)
    setCombineContext(null)
    setComparison(null)
    setPendingCombine(null)
    setCombineFailure(null)
    return resetting
  }

  /**
   * "Discard changes" (replaced Cancel, 2026-10-17). Cancel reverted the screen but left the
   * automatic draft on the server, so it quietly behaved like a less reliable "Save as draft". Now
   * the two differ: this asks, then DELETES the draft, then reverts.
   *
   * A pristine form has nothing to discard, so it simply leaves edit mode — without asking, and
   * without touching an earlier draft that is still on the server.
   */
  const onDiscardChanges = async () => {
    if (busy || saveInFlight.current) return
    setMsg(null)
    if (!modified) {
      leaveEditMode()
      return
    }
    if (!window.confirm('Discard your unsaved changes? This cannot be undone.')) return
    flushSync(() => {
      setDiscarding(true)
      setProcessing(true)
    })
    const deleted = await recovery.discardDraft()
    setProcessing(false)
    setDiscarding(false)
    leaveEditMode()
    setDraftOverride({ id, exists: !deleted })
    if (!deleted) {
      setMsg(
        'Your changes were removed from this screen, but the saved draft could not be deleted. You can discard it in Manage, under Your drafts.',
      )
    }
  }

  /**
   * "Save as draft" (SPEC §5, 2026-10-17): store the work on screen without saving a version, then
   * leave edit mode. Edit recovery already saves a draft as you type; this is the explicit,
   * confirmed version of that, so a teacher knows it is safe to walk away.
   *
   * ⚑ The screen is cleared ONLY after the server confirms this exact content (`keepForLater`
   * resolves `kept` from `isSafe()`). Any other answer leaves the editor open with the work in it —
   * clearing on an unconfirmed backup would delete the only copy.
   *
   * ⚑ Administrators are asked first, because recovery holds prose only (SPEC §5): structural
   * changes and answer keys would be dropped when the form resets, and silently losing them is the
   * outcome the role-aware indicator exists to prevent.
   */
  const onKeepForLater = async () => {
    if (busy || saveInFlight.current || recoveryGate || !editing) return
    if (
      canEditStructure &&
      !window.confirm(
        'Only your wording is saved in a draft. Changes to structure, rubrics and answer keys are not, and will be discarded.\n\nSave your wording as a draft?',
      )
    ) {
      return
    }
    // Locked like Save, for the same reason: a keystroke during the flush would make the confirmed
    // capture older than the screen, and `keepForLater` would rightly refuse — so prevent the race
    // rather than report it.
    flushSync(() => {
      setKeeping(true)
      setProcessing(true)
    })
    setMsg(null)
    setDraftKeptUntil(null)
    const result = await recovery.keepForLater()
    if (result.kind !== 'kept') {
      setProcessing(false)
      setKeeping(false)
      setMsg(DRAFT_FAILED[result.reason])
      return
    }
    try {
      // The shortcut restores over the saved form, so wait for the reset before enabling it.
      await leaveEditMode()
      setDraftOverride({ id, exists: true, token: result.token })
    } catch (e) {
      setDraftOverride({ id, exists: true })
      setMsg(caughtErrorMessage(e, "Couldn't show the saved version. Please reload the page."))
    } finally {
      setDraftKeptUntil(formatDay(captureKeptUntil(result.token.updatedAt)))
      setKeeping(false)
    }
  }

  /**
   * Whether the form can be saved. Custom save bypasses Payload's submit handler, so every save checks
   * this first. An invalid form is unlocked, with the first problem's field open and in focus.
   */
  const formIsValid = async (): Promise<boolean> => {
    if (await validateForm()) return true
    const issues = invalidFields(getFields())
    const invalidPath = issues[0]?.path
    const revealInvalidRows = () => {
      if (!invalidPath) return
      for (const action of rowsToReveal(invalidPath, getFields())) dispatchFields(action)
    }
    // Commit the unlock and row expansion before trying to focus a formerly hidden control.
    flushSync(() => {
      setSubmitted(true)
      setSaving(false)
      setProcessing(false)
      setSaveBox(null)
      setMsg(
        `Fix the following before saving:\n${issues.map(({ message }) => message).join('\n') || 'Check the highlighted fields.'}`,
      )
      revealInvalidRows()
    })
    saveInFlight.current = false
    if (invalidPath) focusField(invalidPath, revealInvalidRows)
    return false
  }

  /** What a save of the form changes, compared as the server will compare it. */
  const changedText = (): string | null => {
    const content = currentContent()
    if (isDeck) {
      return changedSlidesText(changedParts(savedDocumentData?.spec?.slides, content.spec?.slides))
    }
    if (!savedDocumentData) return null
    return changedPlanText(changedInForm(savedDocumentData, content))
  }

  /**
   * "Save as new version" first shows the save box, which asks why (issue 1295). The form is checked
   * before that, so no one writes a reason only to be sent back to a field.
   */
  const onSaveAsNew = async () => {
    if (busy || saveInFlight.current || recoveryGate || combineBlocked || !editing) return
    // A restored draft comes here without the button. The bar already says why.
    if (minutesRefusal !== null) return
    flushSync(() => {
      for (const update of phaseValidationUpdates(fields)) dispatchFields(update)
    })
    setMsg(null)
    if (!(await formIsValid())) return
    setSaveBox({ changed: changedText() })
    // Asked now, because someone else can have saved since this page loaded. No answer, no number.
    const combined = combineContext ? `?mergeParent=${combineContext.mergeParent}` : ''
    const next = (await fetch(`${versionApi}/next-version${combined}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)) as { semver?: string } | null
    if (next?.semver) setSaveBox((box) => box && { ...box, nextSemver: next.semver })
  }

  const onSave = async (reason?: SaveReason) => {
    if (busy || saveInFlight.current || recoveryGate || combineBlocked || !editing) return
    saveInFlight.current = true
    // Unlike setDisabled, processing disables native fields AND array mutation controls.
    // Flush before taking the snapshot or awaiting recovery, so no keystroke can race the lock.
    // ⚑ Also before the unsaved-work lookup below (2026-10-17): that awaits, and the lock is what
    // keeps the form still — and a second click inert — while it does.
    flushSync(() => {
      setSaving(true)
      setProcessing(true)
      for (const update of phaseValidationUpdates(fields)) dispatchFields(update)
    })
    setMsg(null)
    try {
      // Validate before recovery, consent or writes.
      if (!(await formIsValid())) return
      const content = currentContent()
      const snapshot = JSON.stringify({
        ...content,
        updatedAt: content.updatedAt ?? savedDocumentData?.updatedAt,
      })
      // A capture transport failure permits a tokenless save; a 409 stops the save.
      const plan = await recovery.prepareForSave()
      if (!plan.proceed) {
        // ⚑ Deliberately NEUTRAL about the cause: the server returns one undifferentiated 409 for a
        // newer capture, a superseded session or a retired row, because naming which would leak
        // whether another session exists. "Another tab" would invent a certainty it does not carry.
        throw new Error(DRAFT_OUT_OF_DATE)
      }
      // Saving never deletes the version being edited (issue 1052); Delete is its own button.
      const body = new FormData()
      body.set('data', snapshot)
      for (const tag of reason?.tags ?? []) body.append('changeTags', tag)
      if (reason?.note.trim()) body.set('changeNote', reason.note.trim())
      if (combineContext) body.set('mergeParent', String(combineContext.mergeParent))
      // Separate multipart fields, never keys in the document: a Site Admin editing the raw document
      // must not be able to persist recovery metadata as lesson content. Absent when the flush was
      // indeterminate, which takes the server's no-token path deliberately.
      if (plan.token) {
        body.set('recoveryGeneration', String(plan.token.generation))
        body.set('recoveryExpectedRevision', String(plan.token.revision))
      }
      // A presentation's fit check builds with the lesson plan version the editor shows (issue 656).
      const saveQuery = new URLSearchParams()
      if (deckContext != null) saveQuery.set('planVersion', String(deckContext))
      const saveSearch = saveQuery.toString()
      const saveUrl = `${versionApi}/save-as-new${saveSearch ? `?${saveSearch}` : ''}`
      let res: Response
      for (;;) {
        res = await fetch(saveUrl, { method: 'POST', body, credentials: 'same-origin' })
        if (res.status !== 409) break
        const warning = (await res
          .clone()
          .json()
          .catch(() => null)) as {
          effects?: DerivedEffect[]
          derivedConfirmation?: string
        } | null
        if (!warning?.derivedConfirmation || !warning.effects?.length) break
        const effects = warning.effects
        const confirmed = await new Promise<boolean>((answer) =>
          setDerivedWarning({ effects, answer }),
        )
        setDerivedWarning(null)
        if (!confirmed) {
          setSaving(false)
          setProcessing(false)
          saveInFlight.current = false
          return
        }
        body.set('derivedConfirmation', warning.derivedConfirmation)
      }
      if (!res.ok) {
        if (res.status === 404) {
          const failure = (await res
            .clone()
            .json()
            .catch(() => null)) as { unavailable?: unknown } | null
          if (failure?.unavailable === 'source')
            throw new Error(
              'The version you were editing was deleted. Your text is still on screen. Copy it before leaving this page.',
            )
          if (combineContext) {
            if (failure?.unavailable === 'secondParent') {
              setCombineContext(null)
              setComparison(null)
              setCombineFailure(null)
              throw new Error(
                'The other version is no longer available. Your text is still on screen. You can save it as an ordinary version.',
              )
            }
            throw new Error(
              'Could not save this combination. Your text is still on screen. Try again.',
            )
          }
        }
        throw new Error(await errorMessage(res, SAVE_FAILED))
      }
      const out = (await res.json()) as {
        id: number
        adminUrl: string
        recoveryToken?: RecoveryToken
      }
      // Retirement advances the token one last time; adopt it rather than keeping the pair we sent.
      recovery.adoptToken(out.recoveryToken)
      // Navigate CLIENT-SIDE (router.push), not a full-page load. Payload's LeaveWithoutSaving guard
      // only fires its "Leave site?" browser dialog on a real page unload (`beforeunload`) — a client
      // transition triggers neither that nor its anchor-click interceptor, so no prompt, whatever the
      // form's dirty/validity state. (The earlier setModified + setTimeout approach was unreliable: the
      // beforeunload listener is torn down in a passive effect that need not flush before a deferred
      // window.location assignment, and it stays armed while the form is invalid.) setModified(false)
      // stays as correctness hygiene. Keep processing locked until the document changes/unmounts.
      setModified(false)
      const suggestion =
        !combineContext && restoredDraftSuggestion?.sourceId === Number(id)
          ? restoredDraftSuggestion.target
          : null
      const nextQuery = suggestion ? `?draftCombineWith=${suggestion.id}` : versionQuery
      pendingSave = { collection, id: out.id }
      router.push(out.adminUrl + nextQuery)
    } catch (e) {
      setMsg(caughtErrorMessage(e, SAVE_FAILED))
      setSaving(false)
      setProcessing(false)
      saveInFlight.current = false
    }
  }

  const newerDraftVersion =
    offerCombine && draftCombineSuggestion?.semver && semver
      ? { source: semver, newer: draftCombineSuggestion.semver, kind: draftCombineSuggestion.kind }
      : undefined

  const advanceDraftSave = useEffectEvent(() => {
    const requested = draftSave.current
    const { entry } = recovery
    if (!requested || requested.id !== id || !editing || formInitializing || restoring) return
    if (entry.phase === 'idle' || entry.phase === 'resolving') return
    draftSave.current = null

    if ('restored' in requested) {
      if (entry.phase === 'clear' && modified) void onSaveAsNew()
      return
    }
    if (entry.phase === 'clear' && recovery.status.kind !== 'unavailable') {
      setMsg(DRAFT_OUT_OF_DATE)
      return
    }
    if (entry.phase !== 'offer' || entry.readOnly) return
    if (
      entry.token?.generation !== requested.token.generation ||
      entry.token.revision !== requested.token.revision
    ) {
      setMsg(DRAFT_OUT_OF_DATE)
      return
    }
    if (!modified && !combineBlocked && !entry.capture.combineContext && !newerDraftVersion) {
      void onRestore(true)
    }
  })
  useEffect(() => {
    if (!draftSave.current) return
    // Wait for the restored form to commit, then let Save take its synchronous processing lock.
    let cancelled = false
    void Promise.resolve().then(() => {
      if (!cancelled) advanceDraftSave()
    })
    return () => {
      cancelled = true
    }
  }, [editing, id, formInitializing, modified, recovery.entry, restoring])

  if (!id) return null

  const restoreWarning = recovery.entry.phase === 'offer' && msg === DRAFT_OUT_OF_DATE ? msg : null

  // Explicit Delete (edit-view cleanup 2026-07-18) — promoted out of the native document-controls
  // kebab into a prominent button (view mode only; the kebab is hidden in custom.scss). Only rendered
  // when `canDelete`, but the server is the authority: DELETE is gated by `lessonBundleVersionDelete`
  // + `enforceOfficialNotDeletable`, so a raced Official/scope change is rejected there. On success we
  // leave the (now-gone) admin doc and return to the lesson, which still shows its Official version.
  const onDelete = async () => {
    if (saving) return
    if (
      !window.confirm(
        await withUnsavedWarning(
          // Version FIRST, title second: the title is shared by every version of the plan, so
          // leading with it was the least informative thing the dialog could say.
          `Delete ${versionPhrase}${title ? ` of “${title}”` : ''}? ${restoreAfterDelete}`,
          id ?? '',
          { collection },
        ),
      )
    ) {
      return
    }
    setSaving(true)
    setMsg(null)
    try {
      const res = await fetch(versionApi, {
        method: 'DELETE',
        credentials: 'same-origin',
      })
      if (!res.ok)
        throw new Error(documentLockedMessage(res) ?? (await errorMessage(res, DELETE_FAILED)))
      // Cross-root-layout navigation (admin → frontend), so Next gives the shared Back Link a full
      // page load automatically.
      window.location.assign(isDeck ? backHref : planId != null ? `/lessons/${planId}` : '/')
    } catch (e) {
      setMsg(caughtErrorMessage(e, DELETE_FAILED))
      setSaving(false)
    }
  }

  // Same-origin hidden-form POST of the current form state, opening the endpoint's response (its own
  // CSP intact) in a new tab. Shared by Preview (HTML) and the unsaved "View as PDF" — the only
  // difference is the endpoint path.
  const postCurrentContentToNewTab = (path: string) => {
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = `/api/lesson-bundle-versions/${id}/${path}`
    form.target = '_blank'
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = 'data'
    input.value = JSON.stringify(currentContent())
    form.appendChild(input)
    document.body.appendChild(form)
    form.submit()
    form.remove()
  }

  const onPreview = () => postCurrentContentToNewTab('preview')

  // "View as PDF" — the accurate, formatted rendering (the generator's DOCX through Gotenberg) of the
  // chosen deliverable `tag`, opened inline in a new tab. Two paths by whether the form is dirty:
  //   • pristine → reuse the EXISTING export pipeline (cache + make-official pre-warm) via the shared
  //     openPreparedPdfInNewTab, the same dance as the teacher-facing DocButtons.
  //   • unsaved → POST the current form state to /preview-pdf?doc=<tag>, which generates + converts the
  //     working copy on the fly and returns the PDF inline (same mechanism as onPreview).
  // Preview (HTML) stays the fast structural check; this is the one that shows real formatting.
  const onViewPdf = async (tag: DeliverableTag) => {
    if (pdfBusy) return
    setMsg(null)
    setPdfBusy(true)
    try {
      if (modified) {
        // Unsaved working copy — generate + convert on the fly. `openGeneratedPdfInNewTab` FETCHES
        // (rather than the old fire-and-forget form POST), so `pdfBusy` can be held until the
        // request actually settles. That matters: a 12-lesson conversion measures 5.3–6.9 s on the
        // Rock (11.3 s when queued), so the previous fixed 3 s window re-enabled the button
        // mid-conversion on effectively every preview, inviting the re-click that consumed the
        // second conversion slot and opened a raw JSON 503 in a tab.
        const body = new FormData()
        body.set('data', JSON.stringify(currentContent()))
        await openGeneratedPdfInNewTab(
          `/api/lesson-bundle-versions/${id}/preview-pdf?doc=${tag}`,
          body,
        )
      } else {
        // Pristine — reuse the EXISTING export pipeline (cache + make-official pre-warm), the same
        // dance as the teacher-facing DocButtons.
        await openPreparedPdfInNewTab(
          `/api/lesson-bundle-versions/${id}/export?as=pdf`,
          `/api/lesson-bundle-versions/${id}/export/doc?doc=${tag}&as=pdf`,
        )
      }
    } catch (e) {
      // Inline, in the toolbar's existing role="alert" — NOT a raw JSON body rendered as a new tab,
      // which is what every error on this endpoint used to look like.
      setMsg(e instanceof Error ? e.message : 'Could not open the PDF.')
    } finally {
      setPdfBusy(false)
    }
  }

  // The "View as PDF" button press: compute the available deliverables ONCE, now, from the live
  // working copy (so an admin's unsaved add/remove of a Final Explanation / Summary Table is
  // reflected — no stale menu item that would 404, no missing one), then either preview the sole
  // document directly or open the picker. The one full-form scan happens here on click, never on
  // render or per keystroke.
  const pdfChoices = () => {
    setMsg(null)
    return versionDeliverables(currentContent() as never).map((tag) => ({
      key: tag,
      label: DELIVERABLE_LABELS[tag],
      ariaLabel: `${DELIVERABLE_LABELS[tag]}, opens formatted PDF in a new tab`,
      onSelect: () => void onViewPdf(tag),
    }))
  }

  // Offered while editing too, because Manage opens saved versions there. It compares what is saved, and
  // only for a version the reader's own list has, which the page reads with.
  const deckComparison =
    isDeck &&
    parentId != null &&
    officialVersionId != null &&
    sourceIsOfficial === false &&
    versions.some((version) => version.id === Number(id))
      ? { series: deckSeries, parentId, officialVersionId, candidateVersionId: Number(id) }
      : null

  const recoveryWarning =
    draftScopeWarning || ['conflict', 'unavailable', 'notBackedUp'].includes(recovery.status.kind)
  const indicator = editing && canEdit && (
    <EditRecoveryIndicator status={recovery.status} scopeWarning={draftScopeWarning} />
  )

  // CSS signals for mode and role. `--prose-only` is deliberately derived from the SAME permission
  // helpers as the server-side field split: a teacher with editing access may change lesson prose,
  // but only a Subject/Site Administrator may add, remove, duplicate or reorder structural rows.
  // ⚑ Best-effort affordance, not the boundary. `canEdit` can resolve after first render, so there
  // are frames where the marker is absent and the controls are briefly visible; `custom.scss` hides
  // them and `applyEditorFieldSplit` is what actually rejects a structural diff.
  const wrapClass = [
    'lesson-controls-wrap',
    editing && 'lesson-controls-wrap--editing',
    canEdit && !canEditStructure && 'lesson-controls-wrap--prose-only',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={wrapClass}>
      {/* On a phone, say above the form that a computer is needed, or is easier: a presentation, or an
          edit already open when the screen became narrow, can still be edited (issue 1142). */}
      {canEdit && (
        <ComputerOnlyNote>
          {isDeck || editing
            ? 'Editing is easier on a computer.'
            : 'To edit this lesson plan, open this page on a computer.'}
        </ComputerOnlyNote>
      )}
      {offerCombine && canEdit && !editing && savedDraftSuggestion?.semver && (
        <Button
          size="small"
          buttonStyle="secondary"
          onClick={() => {
            if (!editingAvailableAtWidth(window.innerWidth)) {
              setTooNarrow(true)
              return
            }
            // Same full-navigation handoff as Combine's engine-selected version switch.
            window.location.assign(
              editVersionHref({
                versionId: Number(id),
                edit: false,
                combineWith: savedDraftSuggestion.id,
              }),
            )
          }}
        >
          Combine with {savedDraftSuggestion.semver}
        </Button>
      )}
      {!isDeck && (
        <CombineVersions
          key={String(id)}
          id={Number(id)}
          versions={versions}
          document={savedDocumentData ?? {}}
          editing={editing}
          available={canEdit}
          busy={busy || restoring || recoveryGate}
          comparison={comparison}
          context={combineContext}
          remaining={remainingChoices}
          onBegin={(next) => {
            if (modified || editing) {
              setMsg('Save or discard your changes before combining versions.')
              return
            }
            if (!editingAvailableAtWidth(window.innerWidth)) {
              setTooNarrow(true)
              return
            }
            setProcessing(true)
            setCombineFailure(null)
            setPendingCombine(next)
            setEditIntent(true)
            setMsg(null)
          }}
          onResolve={resolveConflict}
          valueFor={(conflict) => {
            const path = combinePaths?.get(conflictKey(conflict))
            return path ? String(fields[path]?.value ?? '') : ''
          }}
          onMessage={setMsg}
          onNarrow={() => setTooNarrow(true)}
          startSignal={combineSignal}
        />
      )}
      {combineFailure && (
        <Button
          size="small"
          buttonStyle="secondary"
          disabled={busy || restoring}
          onClick={() => void retryCombination()}
        >
          Retry combination
        </Button>
      )}
      <div className="lesson-controls">
        <div className="lesson-controls__info">
          <div className="lesson-controls__heading" title={title ?? undefined}>
            {title && (
              <div className="title-accent">
                <span className="lesson-controls__title">
                  {!editing && 'Viewing: '}
                  {title}
                </span>
              </div>
            )}
            {id != null && favoriteId !== undefined && (
              <FavoriteToggle
                key={id}
                target={isDeck ? 'deckVersion' : 'version'}
                versionId={id}
                favoriteId={favoriteId}
              />
            )}
          </div>
          <div className="lesson-controls__meta">
            <span>{documentKind}</span>
            {semver && <span className="lesson-controls__semver">v{semver}</span>}
            {roundNote && <span>{roundNote}</span>}
            {sourceIsOfficial != null && (
              <span
                className={`lesson-controls__official lesson-controls__official--${
                  sourceIsOfficial ? 'is' : 'not'
                }`}
              >
                {sourceIsOfficial ? 'Official version' : 'Not Official'}
              </span>
            )}
            {sourceApproval?.curationApprovedAt && (
              <CurationApprovalLabel approver={sourceApproval.curationApprover} />
            )}
            {!recoveryWarning && indicator}
          </div>
        </div>
        <div className="lesson-controls__group lesson-controls__group--output">
          {/* Nothing here for a viewer who cannot edit THIS version (`canEdit`): no Edit button
              rather than one that unlocks nothing. Preview and PDF stay — they are what a Teacher,
              or a teacher with editing access looking at another subject-grade, actually came for. */}
          {!canEdit ? null : !editing ? (
            <>
              <Button
                buttonStyle="primary"
                size="small"
                onClick={() => onEdit()}
                disabled={keeping}
              >
                {draftExists ? 'Continue editing' : 'Edit'}
              </Button>
              {draftExists && (
                <Button
                  buttonStyle="secondary"
                  size="small"
                  onClick={() => onEdit(localDraft?.token)}
                  disabled={keeping}
                >
                  Save as new version
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                buttonStyle="primary"
                size="small"
                onClick={() => void onSaveAsNew()}
                disabled={busy || !modified || combineBlocked || minutesRefusal !== null}
                tooltip={!saving && !modified ? 'No changes to save' : undefined}
                extraButtonProps={
                  minutesRefusal ? { 'aria-describedby': 'minutes-refusal' } : undefined
                }
              >
                {saving ? 'Saving…' : 'Save as new version'}
              </Button>
              {/* The three ways out of an edit session, in order of how much they keep. Save as
                  draft is disabled on a pristine form like Save — there is nothing to keep. */}
              <Button
                buttonStyle="secondary"
                size="small"
                onClick={() => void onKeepForLater()}
                disabled={busy || !modified || recovery.status.kind === 'unavailable'}
                tooltip={
                  recovery.status.kind === 'unavailable'
                    ? 'Drafts are not available right now'
                    : !modified
                      ? 'No changes to save'
                      : 'Keep your changes privately without saving a new version'
                }
              >
                {keeping ? 'Saving draft…' : 'Save as draft'}
              </Button>
            </>
          )}
          {isDeck && !editing && deckDownload && (
            <>
              {canDownloadDeck &&
                DECK_DOWNLOADS.map(({ kind, label }) => (
                  <Button
                    key={kind}
                    buttonStyle="secondary"
                    size="small"
                    disabled={deckPreparing[kind]}
                    onClick={() => void onDeckDownload(kind)}
                  >
                    {deckPreparing[kind] ? 'Preparing…' : label}
                  </Button>
                ))}
              {versions.length > 1 && (
                <select
                  aria-label="Presentation version"
                  // A selection made before React can handle the change will not navigate.
                  disabled={!hydrated}
                  value={String(id)}
                  onChange={(event) => {
                    const nextVersion = event.target.value
                    router.push(
                      editVersionHref({
                        collection,
                        versionId: Number(nextVersion),
                        edit: false,
                        planVersion: deckContext ?? undefined,
                      }),
                    )
                  }}
                >
                  {versions.map((version) => (
                    <option key={version.id} value={version.id}>
                      {versionLabels.get(version.id)}
                      {version.id === officialVersionId ? ' · Official' : ''}
                      {version.curationApprovedAt ? ` · ${CURATION_APPROVAL_LABEL}` : ''}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
          {/* While editing it is in More: the bar has no room for one more button on a laptop. */}
          {!editing && deckComparison && <CompareToOfficialLink {...deckComparison} />}
          {!isDeck && (
            <MoreMenu
              label="Preview"
              items={[
                {
                  key: 'quick',
                  label: 'Quick preview ↗',
                  ariaLabel: 'Quick preview, opens in a new tab',
                  onSelect: onPreview,
                },
                {
                  key: 'pdf',
                  label: pdfBusy ? 'Preparing document…' : 'Formatted PDF ↗',
                  ariaLabel: 'Formatted PDF, opens in a new tab',
                  disabled: pdfBusy,
                  busy: pdfBusy,
                  choices: pdfChoices,
                },
              ]}
            />
          )}
          <MoreMenu
            items={[
              ...(editing && canEdit
                ? [
                    {
                      key: 'discard',
                      label: discarding ? 'Discarding…' : 'Discard changes',
                      disabled: busy,
                      onSelect: () => void onDiscardChanges(),
                    },
                  ]
                : []),
              ...(editing && deckComparison
                ? [
                    {
                      key: 'compare',
                      label: 'Compare to Official ↗',
                      ariaLabel: 'Compare to Official, opens in a new tab',
                      onSelect: () =>
                        window.open(
                          compareToOfficialHref(deckComparison),
                          '_blank',
                          'noopener,noreferrer',
                        ),
                    },
                  ]
                : []),
              ...(canEdit
                ? [{ key: 'help', label: 'Help', onSelect: () => setHelpOpen(true) }]
                : []),
              ...(isDeck && versions.length > 0
                ? [
                    {
                      key: 'history',
                      label: 'Version history',
                      onSelect: () => setHistoryOpen(true),
                    },
                  ]
                : []),
              ...(offerCombine && canEdit && !editing && versions.length >= 2
                ? [
                    {
                      key: 'combine',
                      label: 'Combine versions',
                      onSelect: () => setCombineSignal((n) => n + 1),
                    },
                  ]
                : []),
              ...(offerDetails
                ? [
                    {
                      key: 'details',
                      label: detailsShown ? 'Hide details' : 'Show details',
                      onSelect: onToggleDetails,
                    },
                  ]
                : []),
            ]}
          />
          {/* "Post about these changes" (discussions §16.1, the after-save entry point): Save lands
              here, on the new version's page, so this is the clean saved-version surface. View mode
              only, and only for the version's own author — it is about THEIR changes. A full
              navigation (`<a>`): /discuss is the frontend app. */}
          {!isDeck &&
            !editing &&
            flags?.forumEnabled &&
            user &&
            toId((savedDocumentData?.author ?? null) as never) === user.id && (
              <a className="btn" href={`/discuss/new?version=${id}`}>
                Post about these changes
              </a>
            )}
          {/* Explicit destructive action (view mode only), replacing the native document-controls
              kebab. Shown only for a version the caller may delete; the server re-gates. */}
          {!isDeck && !editing && canDelete && planId != null && officialVersionId != null && (
            <CompareToOfficialLink
              parentId={planId}
              officialVersionId={officialVersionId}
              candidateVersionId={Number(id)}
            />
          )}
          {/* A subject-grade administrator (or Site administrator) promotes a presentation version
              here. Plans are promoted from the lesson page, so they get no second button. Offered in
              edit mode too, because Manage opens saved versions there; with unsaved changes it would
              promote the saved version, not what is on screen, so it waits until they are dealt with. */}
          {isDeck && canEditStructure && !archived && sourceIsOfficial === false && (
            <Button
              buttonStyle="secondary"
              size="small"
              onClick={() => void promotion.makeOfficial()}
              disabled={promotion.busy || busy || (editing && modified)}
              tooltip={editing && modified ? 'Save or discard your changes first' : undefined}
            >
              {promotion.busy ? 'Updating…' : 'Make Official'}
            </Button>
          )}
          {isDeck && canApprove && !archived && sourceIsOfficial === true && (
            <Button
              buttonStyle="secondary"
              size="small"
              disabled={promotion.busy || busy || (editing && modified)}
              onClick={() => void promotion.changeApproval()}
            >
              {sourceApproval?.curationApprovedAt
                ? 'Remove curation approval'
                : 'Add curation approval'}
            </Button>
          )}
          {!editing && canDelete && (
            <Button buttonStyle="error" size="small" onClick={onDelete} disabled={saving}>
              Delete
            </Button>
          )}
          {planId != null && (
            <div className="lesson-controls__group lesson-controls__group--back">
              {/* Plain <a>, not PageBackLink/next/link: this Back crosses from Payload's admin root to
                  the frontend root, which is a full-document navigation either way — so route it the
                  zero-risk way. Same styling and the same shared tokens as the frontend control; the
                  visible label is the single word "Back", with the destination carried in `aria-label`
                  (DESIGN-button-system-2026-07-30 §2).
                  ⚑ QUIET + COMPACT AND NO `←`, matching `PageBackLink` (2026-08-29) — see its docblock
                  for why weight rather than width was the real complaint, and why an icon-only Back was
                  rejected. The classes are the ADMIN spellings: `.btn--quiet`/`.btn--compact` live in
                  the frontend stylesheet, which this surface never loads, so using them here would
                  resolve to nothing at all. `custom.scss` mirrors both against the same shared tokens,
                  exactly as `lp-btn--compact` already mirrored the frontend's. */}
              <a
                className="btn lp-btn--quiet lp-btn--compact"
                href={backHref}
                aria-label="Back to lesson"
              >
                Back
              </a>
            </div>
          )}
        </div>
        {recoveryWarning && indicator}
        {minutesRefusal && (
          <span id="minutes-refusal" role="status" className="lesson-controls__msg">
            {minutesRefusal}
          </span>
        )}
        {waitingMessage && shownWaitingMessage === waitingKey && (
          <span role="status" className="lesson-controls__status">
            {waitingMessage}
          </span>
        )}
        {pdfBusy && (
          <span role="status" className="lesson-controls__status">
            This opens in a new tab. Close that tab to return to your edits.
          </span>
        )}
        {draftKeptUntil ? (
          <span role="status" className="lesson-controls__status lesson-controls__notice">
            Your draft is saved until {draftKeptUntil}. Find it in <strong>Manage</strong>, under
            Your drafts.
          </span>
        ) : null}
        {msg && !restoreWarning && !saveBox ? (
          <span role="alert" className="lesson-controls__msg">
            {msg}
          </span>
        ) : null}
        {promotion.error ? (
          <span role="alert" className="lesson-controls__msg">
            {promotion.error}
          </span>
        ) : null}
      </div>
      {/* In-form jump nav (2026-07-13): floats with the toolbar (the enclosing .doc-controls is
          already sticky), the edit-page counterpart to the lesson page's .doc-nav. */}
      {!isDeck && (
        <EditJumpNav>
          {editing && !comparison && !pendingCombine && !combineContext && (
            <Button
              buttonStyle="secondary"
              size="small"
              extraButtonProps={{ 'data-insert-link': true }}
              onClick={openActiveLinkTarget}
              disabled={saving || !linkTargetReady}
              tooltip={
                !linkTargetReady ? `Place the cursor in ${LINKABLE_FIELD_LIST} first.` : undefined
              }
            >
              Insert link
            </Button>
          )}
        </EditJumpNav>
      )}
      {/* Out of the way while the save asks about other documents: two open dialogs trap the Tab key. */}
      {saveBox && !derivedWarning && (
        <SaveBox
          changed={saveBox.changed}
          nextSemver={saveBox.nextSemver ?? null}
          reason={saveBox.reason}
          saving={saving}
          error={msg}
          onSave={(reason) => {
            setSaveBox((box) => box && { ...box, reason })
            void onSave(reason)
          }}
          onClose={() => setSaveBox(null)}
        />
      )}
      {isDeck && promotion.confirmation}
      {historyOpen && (
        <VersionHistory
          versions={versions}
          labels={versionLabels}
          currentId={Number(id)}
          officialId={officialVersionId}
          newTab={editing}
          href={(versionId) =>
            editVersionHref({
              collection,
              versionId,
              edit: false,
              planVersion: deckContext ?? undefined,
            })
          }
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {derivedWarning && (
        <Modal
          title="This save affects these documents"
          onClose={() => derivedWarning.answer(false)}
          className="lesson-edit-help modal--plain"
        >
          {derivedWarning.effects.map(({ reason, documents }) => (
            <section key={`${reason}:${documents[0].collection}:${documents[0].id}`}>
              <p>{reason}</p>
              <ul>
                {documents.map((doc) => (
                  <li key={`${doc.collection}:${doc.id}`}>{derivedDocumentLabel(doc)}</li>
                ))}
              </ul>
            </section>
          ))}
          <div className="modal__actions">
            <Button
              buttonStyle="secondary"
              size="small"
              onClick={() => derivedWarning.answer(false)}
            >
              Go back
            </Button>
            <Button buttonStyle="primary" size="small" onClick={() => derivedWarning.answer(true)}>
              Confirm and save version
            </Button>
          </div>
        </Modal>
      )}
      {/* The restore offer. Rendered only in the `offer` phase, which is also the phase that keeps
          the form locked — so the panel is never behind a form the user can already type into. */}
      {recovery.entry.phase === 'offer' && (
        <EditRecoveryRestorePrompt
          capture={recovery.entry.capture}
          exitHref={editVersionHref({
            collection,
            versionId: Number(id),
            edit: false,
            planVersion: deckContext ?? undefined,
          })}
          // Sampled by the hook when the offer opened — resolved against the LIVE form, so a heading
          // says "Lesson 2" only when it really is the teacher's Lesson 2 (the capture's own keys are
          // row UUIDs in JSONB order and cannot). Read rather than recomputed: deriving it here meant
          // rebuilding the whole document on every render for as long as the prompt was open.
          anchors={recovery.entry.anchors}
          // The SAVED prose, so the panel lists only what differs. Projected from
          // `savedDocumentData` — the stored document, deliberately not the live form, whose values
          // are what the capture would be restored OVER.
          saved={savedProse}
          readOnly={recovery.entry.readOnly}
          busy={restoring}
          newerVersion={newerDraftVersion}
          warning={restoreWarning}
          onRestore={() => void onRestore()}
          onExit={leaveEditMode}
          onDiscard={async () => {
            setMsg(null)
            const discarded = await recovery.discardOffer()
            if (discarded) setDraftOverride({ id, exists: false })
            return discarded
          }}
        />
      )}
      {/* Pressing Edit below the width threshold explains itself here instead of unlocking the form.
          Reuses the Editing-help modal's admin styling (Payload's admin root does not load the
          frontend `.modal` rules, so `lesson-edit-help` IS the admin modal skin, not a variant). */}
      {tooNarrow && (
        <Modal
          title={EDITING_WIDER_SCREEN_TITLE}
          onClose={() => setTooNarrow(false)}
          className="lesson-edit-help modal--plain"
        >
          <p>{EDITING_WIDER_SCREEN_BODY}</p>
          <div className="modal__actions">
            <Button buttonStyle="secondary" size="small" onClick={() => setTooNarrow(false)}>
              Got it
            </Button>
          </div>
        </Modal>
      )}
      {helpOpen && (
        <Modal title="Help" onClose={() => setHelpOpen(false)} className="lesson-edit-help">
          <p className="modal__body">Open More for Help or, while editing, Discard changes.</p>
          {/* ⚑ ROWS, NOT BULLETS (operator decision 2026-08-23). Eight bullets of mixed importance
              read as one undifferentiated wall: the rule you need and the aside you do not look
              alike. Each is now a claim you can scan plus the detail underneath, which is also what
              gives the quiet rules something to separate — a rule between plain bullets is a line
              between sentences.
              A description list because that is what this is: term, then description. `<div>`
              wrappers around `dt`/`dd` are valid inside `<dl>` and are what let each pair be one
              bordered row. */}
          <dl className="help-rows">
            <div className="help-rows__row">
              <dt>Saving creates a new version</dt>
              <dd>The original does not change.</dd>
            </div>
            <div className="help-rows__row">
              <dt>Press Enter for a new paragraph</dt>
              <dd>
                Start a line with <code>- </code> to make a bullet.
              </dd>
            </div>
            <div className="help-rows__row">
              <dt>Formatting is plain text</dt>
              <dd>Bold, italics, and underlining are not supported.</dd>
            </div>
            {isDeck && (
              <div className="help-rows__row">
                <dt>What you can change</dt>
                <dd>
                  Pick a slide in the list, then edit the words on it and in its speaker notes.
                  Administrators can also change answer notes (such as LOOK FOR), the summary
                  answers and minutes. A check’s question, options and correct answer are fixed by
                  ARES for everyone. Everything else, such as pictures and links, comes only from
                  ARES.
                </dd>
              </div>
            )}
            {!isDeck && (
              <div className="help-rows__row">
                <dt>Insert a link</dt>
                <dd>
                  Place the cursor in {LINKABLE_FIELD_LIST}, then choose <em>Insert link</em> at the
                  end of the Lessons row. Copy the address from your browser’s address bar on the
                  ARES page (or any web page), paste it, and add an optional label.
                </dd>
              </div>
            )}
            {!isDeck && (
              <div className="help-rows__row">
                <dt>Check your work before saving</dt>
                <dd>
                  Open Preview. Quick preview checks your content. Formatted PDF shows the final
                  layout.
                </dd>
              </div>
            )}
            {!isDeck && canEditStructure && (
              <div className="help-rows__row">
                <dt>Add a lesson by duplicating one</dt>
                <dd>Duplicate an existing lesson, then edit the copy.</dd>
              </div>
            )}
            {/* Moved out of the recovery indicator, which now shows only LIVE status: this is a
                static rule about the feature, so it belongs with the other rules. Still admins
                only — a teacher with editing access cannot make the edits it excludes, and design
                §3 says an administrator who assumed otherwise is the one person the feature would
                actively mislead. */}
            {canEditStructure && (
              <div className="help-rows__row">
                <dt>Only prose is backed up while you type</dt>
                <dd>
                  {isDeck
                    ? 'Save a new version to keep changes to minutes, answer notes and the summary answers.'
                    : 'Structural changes and answer keys are not.'}
                </dd>
              </div>
            )}
          </dl>
          <p className="help-guide-link">
            <a href="/guide?open=adapt&at=adapt.writing" target="_blank" rel="noopener noreferrer">
              Open the full writing guide
            </a>
          </p>
          {/* ⚑ SECONDARY, not primary. Nothing in this dialog is a primary action — it is an
              acknowledgement, and a filled button claimed an emphasis it has not earned. Manage uses
              outline for both of its row controls, so outline is the house style for a dialog's own
              dismissal. Same for "Got it" below. */}
          <div className="modal__actions">
            <Button buttonStyle="secondary" size="small" onClick={() => setHelpOpen(false)}>
              Close
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
