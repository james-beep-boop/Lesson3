'use client'

/**
 * Manage — Site-Admin "Delete a plan (all versions)" panel (browse/search → select → confirm → delete).
 *
 * ORGANISATION (2026-08-04, operator request): the same subject-grade → strand → sub-strand tree the
 * library catalogue renders, via the SAME `groupLessons` (lib/substrand.ts) — so the two views can
 * never drift on ordering or on what a group is called. Rows stay one simple line: checkbox,
 * sub-strand number, name. The scope no longer rides on the right of each row; it is the heading.
 * Group checkboxes SELECT PLANS — see the ⚑ in lib/planSelection.ts on why deleting a "strand" or a
 * "subject grade" here means deleting its plans and leaving the taxonomy alone.
 *
 * FOLDING (2026-12-22, issue 1144): each strand is a grey open/close row (`StrandFold`) and starts
 * closed, as on the Lessons page: a closed strand is one row, and its plans render only when opened.
 * Opening state lives here, not in the strand, so a search that flattens the list and then clears does
 * not close what the administrator had opened.
 * The selection bar is the shared one from ListTable.tsx (`SelectionBar`).
 *
 * While a search is active the list goes FLAT (curriculum-ordered, with the scope inline) and the
 * group checkboxes disappear. That is deliberate: a group checkbox beside filtered results reads
 * ambiguously as either "all 12 plans in this strand" or "the 2 you can see", and both readings are
 * dangerous on a delete control. Group selection belongs to the unfiltered tree.
 *
 * The delete semantics are carried over VERBATIM from AdminLessonCatalogue: one plan at a time via the
 * by-ID endpoint, fail-fast. Each by-ID delete is its OWN transaction, so the cascade
 * (`cascadeDeleteLessonPlanVersions` beforeDelete → child versions, then the plan) is atomic per plan
 * and rolls back fully on failure. Payload's BULK delete is unusable here: with
 * `bulkOperationsSingleTransaction=false` (the Postgres default) all docs share one transaction that is
 * committed even when a per-doc error is swallowed into `errors` — so a failed plan delete could still
 * commit its already-removed child versions. Server access (`lessonPlanDelete`, Site-Admin only)
 * remains the authority. The consequence of per-plan transactions is that a GROUP delete can partially
 * complete, which is why the control reports "Deleting 7 of 24…" rather than a static "Deleting…".
 */
import React, {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useRouter } from 'next/navigation'
import { toast } from '@/components/Notices'

import Modal from '../Modal'
import { SelectionBar } from '../ListTable'
import { useRestoreAfterDelete } from '../Manage/DeletedItemsRetention'
import { API_BASE } from '../../lib/apiBase'
import {
  curriculumContextLabel,
  filterRows,
  groupLessons,
  orderLessons,
  type StrandGroup,
} from '../../lib/substrand'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import {
  deleteScope,
  deleteScopeSentence,
  groupState,
  hiddenSelectedCount,
  planCount,
  strandIds,
  subjectGradeIds,
  toggleGroup,
  type DeleteScope,
  type SelectableRow,
} from '../../lib/planSelection'

/** One deletable lesson plan: its id plus the curriculum coordinates the tree groups it by. */
export type PlanRow = SelectableRow

/** The word the confirmation asks for above one plan. Compared case-insensitively, trimmed. */
const CONFIRM_WORD = 'DELETE'

export function DeletePlansPanel({
  rows,
  collection = 'lesson-plans',
}: {
  rows: PlanRow[]
  collection?: 'lesson-plans' | 'decks'
}) {
  const presentations = collection === 'decks'
  const documents = presentations ? 'presentations' : 'lesson plans'
  const countLabel = presentations
    ? (n: number) => `${n} presentation${n === 1 ? '' : 's'}`
    : planCount
  const deleteFailed = `Couldn't delete the selected ${documents}. Please try again.`
  const router = useRouter()
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  /** 1-based index of the plan currently in flight, so the control can name its progress through a
   *  24-plan group. Stored in-flight rather than as a completed count: "Deleting 7 of 24…" then reads
   *  straight off it, with no +1 and no clamp to stop the last tick claiming "25 of 24". */
  const [attempt, setAttempt] = useState(0)
  const [confirming, setConfirming] = useState(false)
  /** Open strands, keyed by subject-grade AND strand: a strand key ("n3", "other") repeats across
   *  subject-grades, so the strand's own key alone would open every "Other" at once. Empty = all closed. */
  const [openStrands, setOpenStrands] = useState<ReadonlySet<string>>(() => new Set())
  const toggleStrand = useCallback(
    (key: string) =>
      setOpenStrands((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      }),
    [],
  )

  // Issue 958: the box shows each keystroke at once; filtering and redrawing thousands of rows
  // follows when React has time, so typing does not wait for the list.
  const query = useDeferredValue(q).trim()
  const searching = query !== ''
  // Grouped ALWAYS (not just when unfiltered): the tree is what `deleteScope` matches a selection
  // against to name it, and a selection made before typing is still a whole-strand selection.
  const groups = useMemo(() => groupLessons(rows), [rows])
  // Search reuses the catalogue's own filter + order, so a match here means what it means there
  // (token-AND over sub-strand id, name, strand, subject and "grade N").
  const visible = useMemo(
    () => (searching ? orderLessons(filterRows(rows, { q: query })) : rows),
    [rows, query, searching],
  )
  // Only a search can hide a selected row: unfiltered, `visible` IS `rows`, so the answer is
  // definitionally 0 and the id Set behind it need never be built.
  const hidden = searching ? hiddenSelectedCount(selected, visible) : 0

  // Stable, so a click redraws only the rows whose `checked` changed (`PlanLine` is memoised).
  const toggle = useCallback(
    (id: number) =>
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      }),
    [],
  )

  const onDelete = async () => {
    setConfirming(false)
    setBusy(true)
    const apiBase = API_BASE
    // The ids actually removed, recorded as it happens. The previous version re-derived them from the
    // selection's iteration order (`slice(deleted)`), which quietly made "`toggleGroup` appends" a
    // cross-module invariant of a pure set-arithmetic library — one that group selection turned
    // load-bearing, since a click can now push 200 ids in at once. Recording the truth where it is
    // known costs one array and owes lib/planSelection.ts nothing.
    const removed: number[] = []
    try {
      let n = 0
      for (const id of selected) {
        setAttempt(++n)
        const res = await fetch(`${apiBase}/${collection}/${id}`, {
          method: 'DELETE',
          credentials: 'include',
        })
        if (!res.ok) {
          const msg = await responseErrorMessage(res, deleteFailed)
          throw new Error(removed.length > 0 ? `${msg} (after deleting ${removed.length})` : msg)
        }
        removed.push(id)
      }
      toast.success(`Deleted ${countLabel(removed.length)}.`)
    } catch (e) {
      toast.error(caughtErrorMessage(e, deleteFailed))
    } finally {
      // Refresh regardless — some may have committed before a mid-batch failure, so the list must
      // reflect reality. Drop exactly the deleted ids from the selection (full success → clears it;
      // partial → leaves the not-yet-tried ids so a re-click retries only those).
      if (removed.length > 0) {
        const gone = new Set(removed)
        setSelected((prev) => new Set([...prev].filter((id) => !gone.has(id))))
      }
      router.refresh()
      setBusy(false)
    }
  }

  const total = selected.size
  // The bar names what it holds, not only how much: the first two selected plans in curriculum order.
  // Selection survives a search, so these can be rows the current search hides; that is what the
  // "not shown by this search" line below is for.
  const picked = total > 0 ? orderLessons(rows.filter(({ id }) => selected.has(id))) : []
  const names = picked
    .slice(0, 2)
    .map((r) => r.substrandName)
    .join(', ')
  const selectionSummary = `${countLabel(total)} selected · ${names}${total > 2 ? '…' : ''}`

  return (
    <div>
      <div className="lp-admin-list__bar">
        <input
          className="lp-admin-list__search"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${documents}`}
          aria-label={`Search ${documents} to delete`}
        />
      </div>
      {total > 0 && (
        <SelectionBar
          summary={selectionSummary}
          busy={busy ? `Deleting ${attempt} of ${total}…` : null}
          actionLabel={`Delete selected (${total})`}
          danger
          onClear={() => setSelected(new Set())}
          onAction={() => setConfirming(true)}
        />
      )}

      {hidden > 0 && (
        <p className="lp-delete-plans__hidden">
          {countLabel(hidden)} selected but not shown by this search.
        </p>
      )}

      {visible.length === 0 ? (
        <p className="muted">
          {searching ? `No ${documents} match “${query}”.` : `No ${documents}.`}
        </p>
      ) : searching ? (
        <ul className="lp-manage__list">
          {visible.map((r) => (
            <PlanLine
              key={r.id}
              row={r}
              checked={selected.has(r.id)}
              onToggle={toggle}
              disabled={busy}
              showScope
            />
          ))}
        </ul>
      ) : (
        groups.map((sg) => {
          const sgIds = subjectGradeIds(sg)
          return (
            <section key={sg.key} className="lp-delete-plans__group">
              {/* h5/h6 under the section's h4 "Delete a plan (all versions)": the group's checkbox is the
                  affordance, but the outline still has to read as an outline. */}
              <h5 className="lp-delete-plans__group-head">
                <GroupPick
                  label={sg.label}
                  ids={sgIds}
                  selected={selected}
                  disabled={busy}
                  onChange={setSelected}
                />
              </h5>
              {sg.strands.map((st) => (
                <StrandFold
                  key={st.key}
                  strand={st}
                  context={sg.label}
                  open={openStrands.has(`${sg.key}|${st.key}`)}
                  onToggleOpen={() => toggleStrand(`${sg.key}|${st.key}`)}
                  selected={selected}
                  disabled={busy}
                  onChange={setSelected}
                  onToggle={toggle}
                  countLabel={countLabel}
                />
              ))}
            </section>
          )
        })
      )}

      {/* `deleteScope` is computed HERE, not at the top of the component: it is read only by the
          dialog, and hoisted it walked every group on every keystroke and every checkbox click. */}
      {confirming && (
        <ConfirmDelete
          scope={deleteScope(groups, selected)}
          documents={documents}
          selectedPresentations={
            presentations ? rows.filter(({ id }) => selected.has(id)) : undefined
          }
          hidden={hidden}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void onDelete()}
        />
      )}
    </div>
  )
}

/**
 * A group heading's checkbox + label. The checkbox is a `GroupBox` (its tri-state and toggle); this adds
 * the visible label and the visually-hidden context, so the two call sites pass ids and text only.
 *
 * Naming: the checkbox takes its accessible name from THIS LABEL'S TEXT, with `context` supplied as
 * visually-hidden text — no `aria-label`. That is what keeps two same-named strands ("Other" appears
 * under every subject-grade holding a pointerless plan) distinguishable to a screen-reader user before
 * they trigger a destructive control, while sighted users read the context off the enclosing heading.
 *
 * ⚑ An `aria-label` here would be WRONG, not merely different: the control sits inside the <h5>/<h6>,
 * and a heading's accessible name is computed from its contents — so the label text and the aria-label
 * BOTH landed in it, and the heading announced "Select all plans in Biology · Grade 10 Biology ·
 * Grade 10". One source of text means the heading announces its own name exactly once.
 */
function GroupPick({
  label,
  context,
  ids,
  selected,
  disabled,
  onChange,
}: {
  label: string
  /** Disambiguator appended to the accessible name — the subject-grade, for strand groups. */
  context?: string
  ids: readonly number[]
  selected: ReadonlySet<number>
  disabled: boolean
  onChange: (next: (prev: Set<number>) => Set<number>) => void
}) {
  return (
    <label className="lp-manage__pick">
      <GroupBox ids={ids} selected={selected} disabled={disabled} onChange={onChange} />
      <span>{label}</span>
      {/* Reads as a phrase, not punctuation: name computation joins sibling text with a SPACE, so a
          leading comma here announced "…Biodiversity , Biology · Grade 10". "in <subject-grade>"
          needs no leading punctuation and says the relationship out loud. */}
      {context && <span className="visually-hidden">in {context}</span>}
    </label>
  )
}

/**
 * The tri-state checkbox over a group's plan ids, with no text of its own. `indeterminate` has no React
 * prop, so it is set on the node. `ariaLabel` is for a box that stands OUTSIDE a heading (the strand
 * row); a box inside one takes its name from the label text, as `GroupPick` explains.
 */
function GroupBox({
  ids,
  selected,
  disabled,
  onChange,
  ariaLabel,
}: {
  ids: readonly number[]
  selected: ReadonlySet<number>
  disabled: boolean
  onChange: (next: (prev: Set<number>) => Set<number>) => void
  ariaLabel?: string
}) {
  const state = groupState(ids, selected)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some'
  }, [state])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="lp-admin-list__check"
      aria-label={ariaLabel}
      checked={state === 'all'}
      disabled={disabled}
      onChange={() => onChange((prev) => toggleGroup(prev, ids))}
    />
  )
}

/**
 * One strand on the unfiltered tree: a grey open/close row (tick box, name, plan count) over its plans.
 * Closed until opened, as on the Lessons page. Ticking the row selects every plan in it WITHOUT opening
 * it, and the box shows the mixed state when only some are ticked.
 *
 * The tick box sits beside the disclosure button, not inside it: a control cannot nest in a button.
 * Its name is "<strand> in <subject-grade>" (the same words `GroupPick` gives a heading's box), set as
 * `aria-label` because this box is outside the heading.
 */
function StrandFold({
  strand,
  context,
  open,
  onToggleOpen,
  selected,
  disabled,
  onChange,
  onToggle,
  countLabel,
}: {
  strand: StrandGroup<PlanRow>
  /** The subject-grade. Strand labels repeat across subject-grades, so it disambiguates each name. */
  context: string
  open: boolean
  onToggleOpen: () => void
  selected: ReadonlySet<number>
  disabled: boolean
  onChange: (next: (prev: Set<number>) => Set<number>) => void
  onToggle: (id: number) => void
  countLabel: (n: number) => string
}) {
  const listId = useId()
  const ids = strandIds(strand)
  return (
    <div className="lp-delete-plans__strand">
      <div className="lp-delete-plans__strand-row">
        <label className="lp-manage__pick">
          <GroupBox
            ids={ids}
            selected={selected}
            disabled={disabled}
            onChange={onChange}
            ariaLabel={`${strand.label} in ${context}`}
          />
        </label>
        <h6 className="lp-delete-plans__strand-head">
          <button
            type="button"
            className="lp-delete-plans__strand-toggle"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={onToggleOpen}
          >
            <span className="lp-delete-plans__chevron" aria-hidden="true">
              {open ? '▾' : '▸'}
            </span>
            {strand.label}
            <span className="lp-delete-plans__count">
              {' · '}
              {countLabel(ids.length)}
            </span>
            <span className="visually-hidden">in {context}</span>
          </button>
        </h6>
      </div>
      {open && (
        <ul id={listId} className="lp-manage__list">
          {strand.rows.map((r) => (
            <PlanLine
              key={r.id}
              row={r}
              checked={selected.has(r.id)}
              onToggle={onToggle}
              disabled={disabled}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * One plan: checkbox, sub-strand number, name — plus its scope only in the flat search view.
 *
 * Locked while a delete runs, like the group checkboxes. Not for correctness — the loop iterates the
 * selection captured at confirm time and the recovery filters exactly the ids it removed, so a
 * mid-flight change is handled either way — but because a run is already committed to its list, and
 * boxes that still moved would imply the operator could change its mind halfway through.
 */
const PlanLine = memo(function PlanLine({
  row,
  checked,
  onToggle,
  disabled,
  showScope = false,
}: {
  row: PlanRow
  checked: boolean
  onToggle: (id: number) => void
  disabled: boolean
  showScope?: boolean
}) {
  // Only the flat search view shows the scope, and that is the minority of rendered rows — computing
  // it unconditionally ran `cleanStrandName`'s regex over the WHOLE corpus to throw the result away.
  const scope = showScope ? curriculumContextLabel(row) : ''
  return (
    <li className="lp-manage__row lp-manage__row--tight">
      <label className="lp-manage__pick">
        <input
          type="checkbox"
          className="lp-admin-list__check"
          checked={checked}
          disabled={disabled}
          onChange={() => onToggle(row.id)}
          aria-label={`Select ${row.substrandName}`}
        />
        {/* Always rendered, even when a plan has no Official version to take a number from, so the
            names stay in one column rather than stepping in and out by 2.6rem. */}
        <span className="lp-delete-plans__num">{row.substrandId}</span>
        <span>{row.substrandName}</span>
      </label>
      {scope && <span className="lp-manage__meta">{scope}</span>}
    </li>
  )
})

/**
 * The confirmation names what is being deleted and where to restore it. Above one
 * plan it also requires the word DELETE to be typed.
 *
 * Typing a WORD rather than transcribing the target's name is deliberate (2026-08-04): the group
 * labels here contain "·" (Option+Shift+9 on a Mac), so a transcription gate would in practice be a
 * copy-and-paste gate — less deliberate than typing, not more. Verification comes from the dialog
 * naming the target in prose; the typed word supplies the intent.
 */
function ConfirmDelete({
  scope,
  documents,
  selectedPresentations,
  hidden,
  onCancel,
  onConfirm,
}: {
  scope: DeleteScope
  documents: string
  selectedPresentations?: PlanRow[]
  hidden: number
  onCancel: () => void
  onConfirm: () => void
}) {
  const restoreAfterDelete = useRestoreAfterDelete()
  // Owned here, not by the panel: this component unmounts on cancel and on confirm, so the field
  // resets by construction rather than by a `setTyped('')` the next caller has to remember.
  const [typed, setTyped] = useState('')
  const needsTyped = scope.count > 1
  const ready = !needsTyped || typed.trim().toUpperCase() === CONFIRM_WORD
  return (
    <Modal title={`Delete ${documents}`} onClose={onCancel} className="lp-confirm modal--plain">
      {selectedPresentations ? (
        <>
          <p>Delete the selected presentations and all their saved versions and drafts.</p>
          <ul>
            {selectedPresentations.map(({ id, substrandName }) => (
              <li key={id}>{substrandName}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>{deleteScopeSentence(scope)}</p>
      )}
      {hidden > 0 && (
        <p className="modal__body">
          {hidden} of them {hidden === 1 ? 'is' : 'are'} not shown by the current search.
        </p>
      )}
      {!selectedPresentations && scope.kind === 'subjectGrade' && (
        <p className="modal__body">
          The subject grade itself stays. You can delete it from Subjects and grades once Recently
          deleted no longer holds its items.
        </p>
      )}
      <p>{restoreAfterDelete} Drafts are deleted for good.</p>
      {needsTyped && (
        <label className="modal__field">
          <span>
            Type <code>{CONFIRM_WORD}</code> to confirm
          </span>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            aria-label={`Type ${CONFIRM_WORD} to confirm`}
          />
        </label>
      )}
      <div className="modal__actions modal__actions--pair">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn--danger" disabled={!ready} onClick={onConfirm}>
          Delete
        </button>
      </div>
    </Modal>
  )
}
