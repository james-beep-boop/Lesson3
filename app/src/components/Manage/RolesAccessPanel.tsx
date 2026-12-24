'use client'

/**
 * Manage → Roles & Access: the shared subject × grade table (issue 1141). Each cell says who
 * administers that subject-grade and how many people can edit it; choosing one opens a single panel
 * under the table with the controls to change both. On a phone the table is read-only.
 *
 * Writes go through the narrow assignment endpoints (`POST /api/users/:id/{assign,unassign}-{editor,
 * subject-admin}`) with the REQUIRED `expectedUpdatedAt` freshness token — the server rejects a stale
 * page (409) and applies a one-row delta to the FRESH user row, so a concurrent administrator's role
 * change can never be silently overwritten.
 *
 * ⚑ AUTHORIZATION IS ENTIRELY SERVER-SIDE and this panel adds none of it. `subjectAdminControl`
 * decides what is DRAWN, never what is permitted. D6a as AMENDED 2026-08-19 is asymmetric:
 * `unassign-subject-admin` asserts Site Admin on the route, `assign-subject-admin` permits an
 * administrator of that subject-grade to hand it over, and `enforceAssignmentScope` enforces the whole
 * rule — including "the successor must already hold editing access here" — on every write path
 * including the generic PATCH that bypasses these routes. The hook is the authority; this file only
 * declines to invite a click the server would refuse.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from '@/components/Notices'

import { API_BASE } from '../../lib/apiBase'
import { assignmentAction } from '../../lib/assignmentRoles'
import { shortName } from '../../lib/initials'
import { grantRoleLabel } from '../../lib/userSearchContract'
import { personLabel, type WidgetUser } from '../../lib/widgetUser'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import type { RolesAccess, RolesAccessGroup, RolesAccessSummary } from '../../lib/editorGroups'
import { TeachingGridTable } from '../TeachingGrid'
import { useJumpTarget } from './Accordion'
import { ComputerOnlyNote } from './ComputerOnlyNote'
import { personAnchor, subjectGradeAnchor } from './panelState'
import { PersonIdentity } from './PersonIdentity'

/**
 * ⚑ `subjectAdminControl` IS A PROP, not a field of `access`, and THE HYPOTHETICAL CAME TRUE. The
 * capability first rode inside `RolesAccess`, the return type of `lib/editorGroups.ts` — the projection
 * whose whole docblock is that its role gate, trusted query and client projection must not be
 * separable, and whose privacy predicate is deliberately named rather than reusing a general `isAdmin`
 * so that widening it for a PRESENTATIONAL reason cannot silently widen an email disclosure. The
 * warning written here said the first person wanting "Subject Admins may vacate but not appoint" would
 * end up editing a boolean inside the carve-out function. Four days later the operator asked for the
 * mirror image — appoint but not vacate — and because this is a prop, that change is this file plus
 * one render site, and touches nothing that decides who sees an address.
 *
 * ⚑ THREE STATES WOULD BE TWO BOOLEANS, so it is a union. `canSetSubjectAdmin` became one of
 * `'full'` (a Site Administrator: appoint anyone, vacate anyone) or `'handover'` (an administrator of
 * this subject-grade: hand it to one of its existing editors, and vacate nobody). A pair of booleans
 * would have had a fourth combination meaning nothing, and the render site would have had to keep them
 * consistent — which is where a "may vacate" flag left true by accident would live.
 */
/**
 * ⚑ ONE SPELLING, from `grantRoleLabel`. The panel hand-wrote "Subject Administrator" in a label, four
 * aria-labels, two confirmations and a toast, while the Users panel rendered the same grant through
 * `grantRoleLabel` — so Manage showed two spellings of one role on one page. That helper's docblock
 * already says the wording lives there rather than inline "because a third hand-written copy on a
 * third surface is exactly what the vocabulary sweep was cleaning up".
 */
const UPDATE_FAILED = "Couldn't save that change. Please try again."

const SUBJECT_ADMIN = grantRoleLabel('subjectAdmin')

const present = <T,>(value: T | undefined): value is T => value !== undefined

const panelId = (subjectGradeId: number) => `roles-group-${subjectGradeId}`

/**
 * Move to the open panel. It follows the whole table in tab order, so with focus left on the cell a
 * keyboard user would have to pass every remaining cell to reach the controls.
 */
const focusPanel = (panel: HTMLElement) => {
  panel.scrollIntoView({ block: 'nearest' })
  panel.focus({ preventScroll: true })
}

/** The two lines of a cell: who runs this subject-grade, and how many people can edit it. */
function CellSummary({
  summary: { administrators, canEdit },
  name = (full) => full,
}: {
  summary: RolesAccessSummary
  name?: (full: string) => string
}) {
  return (
    <>
      {administrators.length > 0 ? (
        <span>{administrators.map(name).join(', ')}</span>
      ) : (
        <span className="lp-roles__none">No administrator</span>
      )}
      <span className="lp-roles__count">{canEdit} can edit</span>
    </>
  )
}

export function RolesAccessPanel({
  access,
  subjectAdminControl,
}: {
  access: RolesAccess
  subjectAdminControl: 'full' | 'handover'
}) {
  const [selected, setSelected] = useState<number | null>(null)
  const { target: jumpTarget, consume: consumeJumpTarget } = useJumpTarget()
  const { rows = [], columns = [], summaries = {} } = access.table ?? {}

  // Who may open a cell: `groups` holds exactly the subject-grades this caller administers (all of
  // them for a Site Administrator), so a cell outside it is drawn greyed and is not a button.
  const groupById = useMemo(() => new Map(access.groups.map((g) => [g.sgId, g])), [access.groups])

  // ⚑ RENDER-TIME ADJUSTMENT, not an effect (react-hooks/set-state-in-effect). When the jump target
  // arrives, open its cell's panel during render, so it is there by the time the focus effect fires.
  // Same pattern as useOpenPanels.ts, which documents why an effect version is wrong here.
  const [seenJumpTarget, setSeenJumpTarget] = useState<string | null>(null)
  if (jumpTarget !== seenJumpTarget) {
    setSeenJumpTarget(jumpTarget)
    const group = access.groups.find((g) => subjectGradeAnchor(g.sgId) === jumpTarget)
    if (group) setSelected(group.sgId)
  }
  useEffect(() => {
    // Only a subject-grade this caller may open. Its panel may already be open, so this moves there
    // itself rather than rely on the panel doing so when it first appears.
    const group = access.groups.find((g) => subjectGradeAnchor(g.sgId) === jumpTarget)
    const panel = group && document.getElementById(panelId(group.sgId))
    if (!jumpTarget || !panel) return
    focusPanel(panel)
    if (document.activeElement === panel) consumeJumpTarget(jumpTarget)
  }, [access.groups, consumeJumpTarget, jumpTarget])

  const open = rows
    .flatMap((row) => columns.map(({ grade }) => ({ row, grade, id: row.cells[grade]?.id })))
    .find(({ id }) => id !== undefined && id === selected)
  const openGroup = open?.id === undefined ? undefined : groupById.get(open.id)

  return (
    <div className="lp-roles">
      <p className="lp-roles__key">
        <span className="lp-roles__none">No administrator</span> = nobody runs it yet
      </p>
      <TeachingGridTable
        label="Roles and access"
        className="lp-roles__grid"
        rows={rows}
        columns={columns}
        readOnly="phone"
        renderCell={({ name, cells }, grade) => {
          const id = cells[grade]?.id
          if (id === undefined) return null
          const summary = <CellSummary summary={summaries[id]} />
          if (!groupById.has(id)) {
            return <div className="lp-roles__cell lp-roles__cell--locked">{summary}</div>
          }
          return (
            <button
              type="button"
              id={subjectGradeAnchor(id)}
              className="lp-roles__cell"
              aria-expanded={id === selected}
              aria-controls={id === selected ? panelId(id) : undefined}
              onClick={() => setSelected(id === selected ? null : id)}
            >
              <span className="visually-hidden">
                {name}, Grade {grade}:{' '}
              </span>
              {summary}
            </button>
          )
        }}
        renderReadOnlyCell={({ cells }, grade) => {
          const id = cells[grade]?.id
          return id === undefined ? null : (
            <span className="lp-roles__phone-cell">
              <CellSummary summary={summaries[id]} name={shortName} />
            </span>
          )
        }}
      />
      {/* Issue 958: only the open cell's pickers are built; each lists every grantable person. */}
      {open && openGroup && (
        <SubjectGradePanel
          key={openGroup.sgId}
          title={`${open.row.name} · Grade ${open.grade}`}
          access={access}
          group={openGroup}
          subjectAdminControl={subjectAdminControl}
        />
      )}
      <ComputerOnlyNote />
    </div>
  )
}

/** The one panel under the table: who administers this subject-grade, and who can edit it. */
function SubjectGradePanel({
  title,
  access,
  group,
  subjectAdminControl,
}: {
  title: string
  access: RolesAccess
  group: RolesAccessGroup
  subjectAdminControl: 'full' | 'handover'
}) {
  const full = subjectAdminControl === 'full'
  const router = useRouter()
  const headingId = useId()
  const peopleListId = useId()
  const panelRef = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)
  /**
   * ⚑ THE REFUSAL STAYS ON SCREEN, beside the toast: a 409 here must not vanish on a timer.
   */
  const [error, setError] = useState<string | null>(null)
  const [choosingAdmin, setChoosingAdmin] = useState(false)
  const [adminPick, setAdminPick] = useState('')
  const [personSearch, setPersonSearch] = useState('')

  useEffect(() => {
    if (panelRef.current) focusPanel(panelRef.current)
  }, [])

  /**
   * ⚑ TWO POOLS, NOT ONE. The server sends `grantableIds` (everyone grantable anywhere) and the group's
   * current holders; eligibility differs by picker and is derived here:
   *   - editing access → people with NO role here (granting to the administrator would silently
   *     demote them, which is not what the gentler-sounding action should do);
   *   - administrator, for a Site Administrator → those PLUS the people who can already edit, because
   *     promoting one of them is the common case;
   *   - administrator, for a handover → ONLY the people who can already edit, the set
   *     `enforceAssignmentScope` accepts (operator decision 2026-08-19). The hook is the boundary;
   *     this only declines to offer a name the server will refuse.
   *
   * Ids resolve against the one roster (D11a), dropping any it does not carry.
   */
  const { admins, editors, addable, appointable } = useMemo(() => {
    const byId = new Map(access.roster.map((u) => [u.id, u]))
    const people = (ids: number[]) => ids.map((id) => byId.get(id)).filter(present)
    const held = new Set([...group.editorIds, ...group.subjectAdminIds])
    // ⚑ MINUS ANYONE WHO ALREADY ADMINISTERS HERE. A person can hold both rows for one subject-grade
    // (`access/index.ts`; D6a is forward-only), and the endpoint answers their appointment with a 409.
    const editors = people(group.editorIds.filter((id) => !group.subjectAdminIds.includes(id)))
    const addable = people(access.grantableIds.filter((id) => !held.has(id)))
    // ⚑ A LEGACY EDITOR WHO HAS NOT SIGNED IN still holds editing access, so the list above keeps
    // them and they can be removed. They cannot be made administrator: the server refuses it.
    const awaiting = new Set(access.awaitingSignInIds)
    const appointableEditors = editors.filter((u) => !awaiting.has(u.id))
    return {
      // A LIST: ≤1 is the policy, not a database constraint, so legacy data can hold two.
      admins: people(group.subjectAdminIds),
      editors,
      addable,
      appointable: full ? [...addable, ...appointableEditors] : appointableEditors,
    }
  }, [access.awaitingSignInIds, access.grantableIds, access.roster, full, group])

  /** Resolves true once the change is saved. */
  const act = async (action: string, user: WidgetUser, okMsg: string): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/users/${user.id}/${action}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subjectGradeId: group.sgId, expectedUpdatedAt: user.updatedAt }),
        // ⚑ Both siblings time out; this did not. A hung role write left `busy` true forever, with
        // every control in the panel disabled and no way out but a reload.
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error(await responseErrorMessage(res, UPDATE_FAILED))
      toast.success(okMsg)
      router.refresh()
      return true
    } catch (e) {
      const message = caughtErrorMessage(e, UPDATE_FAILED)
      setError(message)
      toast.error(message)
      return false
    } finally {
      setBusy(false)
    }
  }

  /**
   * ⚑ `personLabel` in every confirmation. Revoking access is the same kind of authorization decision
   * as granting it, and a name-only dialog reads identically for two people who share a display name.
   */
  const removeEditor = (u: WidgetUser) => {
    if (!window.confirm(`Remove editing access for ${personLabel(u)} in ${group.sgLabel}?`)) return
    void act(
      'unassign-editor',
      u,
      `${personLabel(u)} no longer has editing access for ${group.sgLabel}.`,
    )
  }

  // Only a choice from the list, or a whole email address, counts, so a half-typed name can never add
  // the wrong person.
  const search = personSearch.trim()
  const personToAdd =
    addable.find((u) => personLabel(u) === search) ??
    addable.find((u) => u.email !== undefined && u.email === search.toLowerCase())
  const addEditor = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || !personToAdd) return
    const saved = await act(
      'assign-editor',
      personToAdd,
      `${personLabel(personToAdd)} now has editing access for ${group.sgLabel}.`,
    )
    if (saved) setPersonSearch('')
  }

  const appointAdmin = async (u: WidgetUser) => {
    // ⚑ EVERY incumbent, not "the" incumbent. The cascade demotes ALL other holders of this
    // subject-grade, and legacy rows can leave more than one (`userRoles.ts`: "legacy rows that
    // violate ≤1 exist by design"). Naming only the first would have understated what the click does
    // in exactly the case where the warning matters most.
    //
    // ⚑ NAME THE DEMOTION. Appointing a successor demotes the incumbent to editing access through
    // `autoDemotePriorSubjectAdmins` — a consequence of the gentler-sounding action, and exactly the
    // kind of thing D6a's rejected alternative would have made someone do to themselves in one click.
    const warning =
      admins.length > 0
        ? `Make ${personLabel(u)} the ${SUBJECT_ADMIN} of ${group.sgLabel}? ${admins
            .map(personLabel)
            .join(', ')} ${admins.length > 1 ? 'are' : 'is'} demoted to editing access.`
        : `Make ${personLabel(u)} the ${SUBJECT_ADMIN} of ${group.sgLabel}?`
    if (!window.confirm(warning)) return false
    return act(
      assignmentAction('assign', 'subjectAdmin'),
      u,
      `${personLabel(u)} now administers ${group.sgLabel}.`,
    )
  }

  /**
   * The HANDOVER — the same endpoint as `appointAdmin`, a different dialog, and the reason D6a was
   * amended (operator decision 2026-08-19).
   *
   * ⚑ WHAT DIFFERS IS WHAT THE CLICK COSTS THE PERSON CLICKING. A Site Administrator appointing
   * somebody spends nothing and can undo it. An administrator handing over is demoted to editing
   * access in the same transaction by `autoDemotePriorSubjectAdmins`, loses this panel on the next
   * request, and CANNOT undo it — only a Site Administrator can appoint them back. "Make X the Subject
   * Administrator?" would be a true sentence that omits the only part they cannot reverse, which is why
   * this is a separate dialog rather than the same one behind a different flag.
   */
  const handOverAdmin = async (u: WidgetUser) => {
    // "you included", without naming WHICH incumbent is the viewer: this panel has no viewer id, and
    // in handover mode it does not need one — `buildRolesAccess` rules 1–2 hand a non-Site-Admin only
    // the subject-grades they administer, so the viewer is necessarily one of the holders named here.
    // That invariant is pinned in `tests/int/editorGroupsAccess.int.spec.ts`, not assumed. The plural
    // branch is legacy data: ≤1 is policy (`autoDemotePriorSubjectAdmins`), not a DB constraint.
    const consequence =
      admins.length > 1
        ? `All ${admins.length} current administrators — you included — are demoted to editing access.`
        : 'You are demoted to editing access in the same step.'
    if (
      !window.confirm(
        `Hand administration of ${group.sgLabel} to ${personLabel(u)}? ${consequence} Only a Site Administrator can give it back.`,
      )
    ) {
      return false
    }
    return act(
      assignmentAction('assign', 'subjectAdmin'),
      u,
      // Says what happened to the ACTOR too, because the panel is about to vanish from their page:
      // `router.refresh()` re-renders Manage without Roles & Access, and a toast reading only
      // "X now administers Y" would leave them wondering what else the click removed.
      `${personLabel(u)} now administers ${group.sgLabel}. You have editing access there.`,
    )
  }

  /**
   * ⚑ THE CONSEQUENCE DEPENDS ON WHO IS LEFT, and it stopped being constant the moment this block
   * became a LIST (2026-08-19). The sentence was unconditional: "It will have no administrator until
   * you appoint one." Remove one of two holders and that is simply false — and it is the half of the
   * dialog the person is actually deciding on. ≤1 is POLICY, enforced by
   * `autoDemotePriorSubjectAdmins`, not a database constraint, so legacy rows can leave two; this
   * panel renders them rather than hiding one, which is what made the warning reachable and wrong.
   * (CodeRabbit, post-merge review of PR #257.)
   */
  const vacateAdmin = (u: WidgetUser) => {
    const others = admins.filter((a) => a.id !== u.id)
    const consequence =
      others.length === 0
        ? 'It will have no administrator until you appoint one — only Site Administrators can mark its versions Official in the meantime.'
        : `${others.map(personLabel).join(', ')} ${
            others.length > 1 ? 'remain' : 'remains'
          } its ${SUBJECT_ADMIN}${others.length > 1 ? 's' : ''}.`
    // A Site Administrator can edit everywhere whatever rows they hold, so they lose nothing. Everyone
    // else in the roster is either grantable or awaiting a first sign-in (see `awaitingSignInIds`).
    const losesEditing =
      (access.grantableIds.includes(u.id) || access.awaitingSignInIds.includes(u.id)) &&
      !group.editorIds.includes(u.id)
    if (
      !window.confirm(
        `Remove ${personLabel(u)} as ${SUBJECT_ADMIN} of ${group.sgLabel}? ${consequence}${
          losesEditing ? ' They also lose editing access here.' : ''
        }`,
      )
    ) {
      return
    }
    void act(
      assignmentAction('unassign', 'subjectAdmin'),
      u,
      `${personLabel(u)} no longer administers ${group.sgLabel}.`,
    )
  }

  const chooseAdmin = async (event: React.FormEvent) => {
    event.preventDefault()
    const u = appointable.find(({ id }) => id === Number(adminPick))
    if (busy || !u) return
    if (await (full ? appointAdmin(u) : handOverAdmin(u))) {
      setChoosingAdmin(false)
      setAdminPick('')
    }
  }

  // People is a Site Administrator's panel, so nobody else gets a link to it.
  const identity = (u: WidgetUser) => (
    <PersonIdentity
      name={
        full ? (
          <Link
            className="lp-users__jump"
            href={`/manage?open=users.accounts,users.access&at=${personAnchor(u.id)}`}
            prefetch={false}
            scroll={false}
          >
            {u.name}
          </Link>
        ) : (
          u.name
        )
      }
      email={u.email}
    />
  )

  return (
    <section
      ref={panelRef}
      id={panelId(group.sgId)}
      tabIndex={-1}
      className="lp-roles__panel computer-only"
      aria-labelledby={headingId}
    >
      <h4 id={headingId} className="lp-manage__editors-head">
        {title}
      </h4>
      {error && (
        <p className="lp-manage__error" role="alert">
          {error}
        </p>
      )}

      <h5 className="lp-manage__roles-label">
        {admins.length > 1 ? `Administrators (${admins.length})` : 'Administrator'}
      </h5>
      <ul className="lp-manage__list" aria-label="Administrator">
        {admins.map((u) => (
          <li key={u.id} className="lp-manage__row lp-manage__row--tight">
            {identity(u)}
          </li>
        ))}
        {admins.length === 0 && (
          <li className="lp-manage__row lp-manage__row--tight">
            <span className="lp-roles__none">No administrator</span>
          </li>
        )}
      </ul>
      {appointable.length > 0 &&
        (choosingAdmin ? (
          <form className="lp-manage__roles-admin" onSubmit={(e) => void chooseAdmin(e)}>
            <select
              className="lp-manage__select"
              aria-label={`New administrator of ${title}`}
              autoFocus
              value={adminPick}
              disabled={busy}
              onChange={(e) => setAdminPick(e.target.value)}
            >
              <option value="">Choose a person…</option>
              {appointable.map((u) => (
                <option key={u.id} value={u.id}>
                  {personLabel(u)}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn--primary" disabled={busy || !adminPick}>
              {full ? 'Make administrator' : 'Hand over'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setChoosingAdmin(false)
                setAdminPick('')
              }}
            >
              Cancel
            </button>
          </form>
        ) : (
          <div className="lp-manage__roles-admin">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setChoosingAdmin(true)}
            >
              {admins.length > 0 ? 'Change administrator' : 'Choose administrator'}
            </button>
          </div>
        ))}
      <p className="lp-roles__hint">
        {full
          ? 'You can choose anyone. The new administrator also gets editing access here.'
          : 'You can hand this over to someone who already has editing access here. You will stop being the administrator.'}
        {!full && appointable.length === 0 && ' First give someone editing access below.'}
      </p>

      <h5 className="lp-manage__roles-label">Can edit</h5>
      <ul className="lp-manage__list" aria-label="Can edit">
        {admins.map((u) => (
          <li key={u.id} className="lp-manage__row lp-manage__row--tight">
            <span className="lp-roles__person">
              {identity(u)}
              <span className="lp-admin-list__badge">administrator</span>
            </span>
            {full && (
              <button
                type="button"
                className="btn btn--danger btn--compact"
                disabled={busy}
                aria-label={`Remove ${personLabel(u)} as ${SUBJECT_ADMIN} of ${group.sgLabel}`}
                onClick={() => vacateAdmin(u)}
              >
                Remove
              </button>
            )}
          </li>
        ))}
        {editors.map((u) => (
          <li key={u.id} className="lp-manage__row lp-manage__row--tight">
            {identity(u)}
            <button
              type="button"
              className="btn btn--danger btn--compact"
              disabled={busy}
              aria-label={`Remove editing access for ${personLabel(u)} in ${group.sgLabel}`}
              onClick={() => removeEditor(u)}
            >
              Remove
            </button>
          </li>
        ))}
        {admins.length + editors.length === 0 && (
          <li className="lp-manage__row lp-manage__row--tight">
            <span className="muted">Nobody can edit here yet.</span>
          </li>
        )}
      </ul>
      {addable.length > 0 && (
        <form className="lp-roles__add" onSubmit={(e) => void addEditor(e)}>
          <label className="lp-users__field">
            <span>Give editing access to</span>
            <input
              className="lp-users__input"
              type="search"
              list={peopleListId}
              autoComplete="off"
              placeholder="Search name or email, then choose the person"
              value={personSearch}
              disabled={busy}
              onChange={(e) => setPersonSearch(e.target.value)}
            />
          </label>
          <datalist id={peopleListId}>
            {addable.map((u) => (
              <option key={u.id} value={personLabel(u)} />
            ))}
          </datalist>
          <button type="submit" className="btn btn--primary" disabled={busy || !personToAdd}>
            Add
          </button>
        </form>
      )}
      {full && admins.length + editors.length > 0 && (
        <p className="lp-roles__hint">Click a name to see everything that person can do.</p>
      )}
    </section>
  )
}
