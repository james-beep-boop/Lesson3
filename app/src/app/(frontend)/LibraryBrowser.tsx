'use client'

/**
 * Client-side library browsing (perf fix 2026-07-09). The server page loads the WHOLE catalogue
 * once (it always did); this component owns search + subject/grade filtering IN MEMORY. Search
 * defers the results render so the text input can update first.
 *
 * `?q=&subject=&grade=&view=` round-trips (multiple grades are comma-separated) — written via
 * `history.replaceState` (no RSC re-fetch), read back on popstate (back/forward) and as the
 * initial SSR state (a shared filtered URL renders filtered on first paint).
 */
import React, {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import Link from 'next/link'

import FavoriteToggle from '@/components/FavoriteToggle'
import DocButtons from '@/components/DocButtons'
import DocStrip from '@/components/DocStrip'
import VersionsChip from '@/components/VersionsChip'
import { PRIMARY_DELIVERABLE } from '@/generator/deliverables'
import { TEACHING_PATH } from '@/lib/teachingGrid'
import { catalogueViewCookieName, parseCatalogueView, type CatalogueView } from './catalogueView'
import {
  curriculumContextLabel,
  filterRows,
  gradeChoices,
  groupLessons,
  orderLessons,
  parseGradeParam,
  presentationKey,
  unavailableMessage,
  type LessonRow,
  type StrandGroup,
  type SubjectGradeGroup,
} from '@/lib/substrand'

/** version id → the caller's favorite row id (sparse: only favorited versions appear). */
type FavoriteKey = number | string
type FavByVersion = Map<FavoriteKey, number>

const favoriteKey = (row: LessonRow, id: number) => (row.presentation ? presentationKey(id) : id)

type OnFavorite = (versionId: FavoriteKey, favoriteId: number | null) => void

interface Criteria {
  q: string
  subject: string
  grade: string
  view?: CatalogueView
}

type InitialCriteria = Omit<Criteria, 'view'> & { view?: string }

function explicitView(
  criteria: InitialCriteria,
  hasTeachingTab: boolean,
): CatalogueView | undefined {
  const view = parseCatalogueView(criteria.view)
  if (view && (hasTeachingTab || view !== 'subjects')) return view
  // Old shared search and filter links used the whole catalogue without a view parameter.
  if (criteria.q || criteria.subject || criteria.grade) return 'all'
}

const criteriaFromLocation = (): InitialCriteria => {
  const p = new URLSearchParams(window.location.search)
  return {
    q: p.get('q') ?? '',
    subject: p.get('subject') ?? '',
    grade: p.get('grade') ?? '',
    view: p.get('view') ?? undefined,
  }
}

/** The newest unsaved work the caller can return to, resolved on the server (`listUnsavedWork`). */
interface ResumeLink {
  label: string
  href: string
  /** False: the source moved on, so the editor offers copy-out only ("Open to copy"). */
  restorable: boolean
}

export default function LibraryBrowser({
  rows,
  pinnedRows,
  presentationRows,
  favPairs,
  initial,
  resume = null,
  teaching,
}: {
  rows: LessonRow[]
  /** "My favorites" pseudo-rows for PINNED non-Official favorites (PR ②). */
  pinnedRows: LessonRow[]
  presentationRows?: LessonRow[]
  /** [versionId, favoriteRowId] pairs (a Map doesn't serialize across the RSC boundary). */
  favPairs: [FavoriteKey, number][]
  initial: InitialCriteria
  resume?: ResumeLink | null
  teaching?: {
    userId: number
    subjects: { id: number; label: string }[]
    savedView?: CatalogueView
  }
}) {
  const hasTeachingTab = teaching != null
  const hasTeachingSubjects = !!teaching?.subjects.length
  const taughtIds = useMemo(
    () => new Set(teaching?.subjects.map(({ id }) => id)),
    [teaching?.subjects],
  )
  const hasTeachingPlans = rows.some(
    (row) => row.subjectGradeId != null && taughtIds.has(row.subjectGradeId),
  )
  const defaultView = hasTeachingSubjects && hasTeachingPlans ? 'subjects' : 'all'
  const [criteria, setCriteria] = useState<Criteria>({
    ...initial,
    view: explicitView(initial, hasTeachingTab),
  })
  const [chosenView, setChosenView] = useState<CatalogueView>()
  const rememberedView = chosenView ?? teaching?.savedView
  const savedView = rememberedView === 'subjects' && !hasTeachingPlans ? 'all' : rememberedView
  const view = criteria.view ?? savedView ?? defaultView
  const urlTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // ⚑ Stars are kept here as well as on the server. The star's `router.refresh()` is lost when the URL
  // write in `apply` runs before it lands (Next treats `replaceState` as a newer navigation), which
  // left "My favorites" empty after starring a search result. Each saved change stays on top of the
  // server's pairs until they show it: pairs read before the save must not undo it.
  const [favChanges, setFavChanges] = useState<Map<FavoriteKey, number | null>>(() => new Map())
  const [syncedFrom, setSyncedFrom] = useState(favPairs)
  if (favPairs !== syncedFrom) {
    setSyncedFrom(favPairs)
    const saved = new Map(favPairs)
    setFavChanges(
      (current) => new Map([...current].filter(([id, fav]) => (saved.get(id) ?? null) !== fav)),
    )
  }
  const favByVersion = useMemo<FavByVersion>(() => {
    const merged = new Map(favPairs)
    for (const [versionId, favoriteId] of favChanges) {
      if (favoriteId == null) merged.delete(versionId)
      else merged.set(versionId, favoriteId)
    }
    return merged
  }, [favPairs, favChanges])
  const onFavorite = useCallback<OnFavorite>((versionId, favoriteId) => {
    setFavChanges((current) => new Map(current).set(versionId, favoriteId))
  }, [])

  // The URL write is debounced so the current view is shareable and nothing re-fetches from it.
  // `replaceState` keeps filters and view changes from adding a Back step.
  const apply = (next: Partial<Criteria>) => {
    const merged = { ...criteria, ...next, view: next.view ?? view }
    setCriteria(merged)
    clearTimeout(urlTimer.current)
    urlTimer.current = setTimeout(() => {
      const p = new URLSearchParams()
      if (merged.q.trim()) p.set('q', merged.q.trim())
      if (merged.subject) p.set('subject', merged.subject)
      if (merged.grade) p.set('grade', merged.grade)
      if (hasTeachingTab || merged.view === 'favorites') p.set('view', merged.view)
      const qs = p.toString()
      window.history.replaceState(null, '', qs ? `/?${qs}` : '/')
    }, 250)
  }

  const chooseView = (view: CatalogueView) => {
    apply({ view })
    if (!teaching) return
    setChosenView(view)
    try {
      const secure = window.location.protocol === 'https:' ? '; Secure' : ''
      document.cookie = `${catalogueViewCookieName(teaching.userId)}=${view}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`
    } catch {
      // Changing views still works when storage is blocked.
    }
  }

  // Back/forward restores whatever state that history entry carried. A pending debounced URL
  // write must die with the navigation — firing after popstate would overwrite the restored URL
  // with the pre-navigation criteria, desyncing the address bar from the view.
  useEffect(() => {
    const onPop = () => {
      clearTimeout(urlTimer.current)
      const location = criteriaFromLocation()
      setCriteria({ ...location, view: explicitView(location, hasTeachingTab) })
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      clearTimeout(urlTimer.current)
    }
  }, [hasTeachingTab])

  const q = useDeferredValue(criteria.q.trim())
  const mySubjects = view === 'subjects'
  const needsTeachingSubjects = mySubjects && !hasTeachingSubjects
  const subjects = useMemo(
    () => [...new Set(rows.map((r) => r.subjectName))].sort((a, b) => a.localeCompare(b)),
    [rows],
  )
  const subject = subjects.includes(criteria.subject) ? criteria.subject : ''
  // The offered grades plus whatever the corpus holds — the SAME list for the checkboxes and the URL
  // (lib/substrand.ts), so `?grade=12` with no Grade 12 plans stays selected instead of becoming All.
  const grades = useMemo(() => gradeChoices([...rows, ...pinnedRows]), [rows, pinnedRows])
  const selectedGrades = useMemo(
    () => parseGradeParam(criteria.grade, grades),
    [criteria.grade, grades],
  )

  // Keep both the filtered rows and their rendered list stable during the input's urgent update.
  const { count, results } = useMemo(() => {
    const inTeachingList = (row: LessonRow) =>
      row.subjectGradeId != null && taughtIds.has(row.subjectGradeId)
    const filters = mySubjects ? { q } : { q, subject, grade: selectedGrades }
    const filtered = filterRows(mySubjects ? rows.filter(inTeachingList) : rows, filters)
    if (view !== 'favorites' && !q) {
      return {
        count: filtered.length,
        results: filtered.length ? (
          <Catalogue
            groups={groupLessons(filtered)}
            favByVersion={favByVersion}
            onFavorite={onFavorite}
          />
        ) : null,
      }
    }

    // Search also finds pinned favorites, including queries matching only a pinned version.
    const filteredPinned = filterRows(
      mySubjects ? pinnedRows.filter(inTeachingList) : pinnedRows,
      filters,
    )
    const found = [...filtered, ...filteredPinned]
    if (view === 'favorites' && presentationRows) {
      found.push(...filterRows(presentationRows, filters))
    }
    const shown = orderLessons(
      view === 'favorites'
        ? found.filter((r) => r.versionId != null && favByVersion.has(favoriteKey(r, r.versionId)))
        : found,
    )
    return {
      count: shown.length,
      results: shown.length ? (
        <ul className="substrand-list">
          {shown.map((r) => (
            <SubstrandRow
              key={r.versionId == null ? r.id : favoriteKey(r, r.versionId)}
              row={r}
              favByVersion={favByVersion}
              onFavorite={onFavorite}
              showContext
            />
          ))}
        </ul>
      ) : null,
    }
  }, [
    q,
    subject,
    selectedGrades,
    view,
    mySubjects,
    rows,
    pinnedRows,
    presentationRows,
    taughtIds,
    favByVersion,
    onFavorite,
  ])
  const hasFavorites = favByVersion.size > 0
  const includesPresentations = view === 'favorites' && !!presentationRows?.length
  const countLabel = includesPresentations ? 'favourite' : 'plan'

  // Why the list is empty decides what to say (plan §4): a grade/subject with no plans at all is
  // "not available yet"; plans that exist but are excluded by search or favorites "don't match".
  const corpusEmpty = useMemo(
    () =>
      !mySubjects &&
      selectedGrades.length > 0 &&
      filterRows([...rows, ...pinnedRows], { subject, grade: selectedGrades }).length === 0,
    [mySubjects, selectedGrades, rows, pinnedRows, subject],
  )
  let empty: React.ReactNode = null
  if (count === 0) {
    if (needsTeachingSubjects)
      empty = (
        <p className="muted">
          <Link href={TEACHING_PATH}>Tell us what you teach</Link> to see your subjects first.
        </p>
      )
    else if (rows.length === 0 && pinnedRows.length === 0)
      empty = <p className="muted">No lesson plans yet.</p>
    else if (corpusEmpty)
      empty = (
        <div className="lp-empty">
          <p className="muted">{unavailableMessage(selectedGrades, subject)}</p>
          <button
            type="button"
            className="btn btn--quiet btn--compact"
            onClick={() => apply({ grade: '' })}
          >
            Show all grades
          </button>
        </div>
      )
    else if (view === 'favorites' && !hasFavorites)
      empty = (
        <p className="muted">
          No favourites yet. Use the ☆ star on a lesson plan or a presentation to keep it here.
        </p>
      )
    else if (includesPresentations)
      empty = <p className="muted">No favourites match these filters.</p>
    else if (mySubjects)
      empty = (
        <div className="lp-empty">
          <p className="muted">
            {q
              ? `No lesson plans match “${q}” in your subjects.`
              : 'No lesson plans in your subjects yet.'}
          </p>
          <p className="muted">
            <button type="button" className="link-button" onClick={() => chooseView('all')}>
              {q ? 'Search all lesson plans' : 'See all lesson plans'}
            </button>
          </p>
        </div>
      )
    else if (q) empty = <p className="muted">No lesson plans match “{q}” with these filters.</p>
    else empty = <p className="muted">No lesson plans match these filters.</p>
  }

  return (
    <>
      {!needsTeachingSubjects && (
        <div className="lp-controls">
          <form
            className="lp-search"
            role="search"
            onSubmit={(e) => e.preventDefault() /* filtering is already live; don't GET-navigate */}
          >
            <input
              type="search"
              value={criteria.q}
              onChange={(e) => apply({ q: e.target.value })}
              placeholder="Search lesson plans"
              aria-label="Search lesson plans"
            />
            {/* Explicit clear (D4): type="search" only gives a native ✕ in WebKit/Blink. */}
            {criteria.q !== '' && (
              <button
                type="button"
                className="lp-search__clear"
                aria-label="Clear search"
                onClick={() => apply({ q: '' })}
              >
                ×
              </button>
            )}
          </form>

          {!mySubjects && (
            <FilterBar
              subjects={subjects}
              grades={grades}
              subject={subject}
              selectedGrades={selectedGrades}
              onSubject={(subject) => apply({ subject })}
              onGrades={(selected) => apply({ grade: selected.join(',') })}
            />
          )}
        </div>
      )}

      {/* ONE row, only when there is unsaved work to return to (plan §4). Opening it changes nothing:
          the editor's own recovery prompt decides what happens next, and its phone guard still applies. */}
      {resume && (
        <p className="lp-resume">
          <span className="muted">Pick up where you left off:</span>{' '}
          <Link href={resume.href}>
            {resume.restorable ? 'Continue editing' : 'Open to copy'} {resume.label}
          </Link>
        </p>
      )}

      <div className={hasTeachingTab ? 'lp-views lp-views--teaching' : 'lp-views'}>
        <div className="lp-views__switch" role="group" aria-label="Show">
          {hasTeachingTab && (
            <button
              type="button"
              className="lp-views__option"
              aria-pressed={mySubjects}
              onClick={() => chooseView('subjects')}
            >
              My subjects
            </button>
          )}
          <button
            type="button"
            className="lp-views__option"
            aria-pressed={view === 'all'}
            aria-label={hasTeachingTab ? 'All subjects' : undefined}
            onClick={() => chooseView('all')}
          >
            {hasTeachingTab ? (
              <>
                All<span className="lp-views__wide"> subjects</span>
              </>
            ) : (
              'All lesson plans'
            )}
          </button>
          <button
            type="button"
            className="lp-views__option"
            aria-pressed={view === 'favorites'}
            onClick={() => chooseView('favorites')}
            aria-label={hasTeachingTab ? 'My favourites' : undefined}
          >
            {hasTeachingTab ? (
              <>
                <span className="lp-views__wide">My favourites</span>
                <span className="lp-views__phone">Favourites</span>
              </>
            ) : (
              'My favourites'
            )}
          </button>
        </div>
        <span className="lp-views__count muted" aria-live="polite">
          {count} {countLabel}
          {count === 1 ? '' : 's'}
        </span>
      </div>

      {mySubjects && hasTeachingSubjects && (
        <p className="lp-teaching muted">
          Your subjects: {teaching.subjects.map(({ label }) => label).join(', ')} ·{' '}
          <Link href={TEACHING_PATH}>Change</Link>
        </p>
      )}

      {empty ?? results}
    </>
  )
}

/** Compact controls with multiple grades and one subject; empty grades means All. */
function FilterBar({
  subjects,
  grades,
  subject,
  selectedGrades,
  onSubject,
  onGrades,
}: {
  subjects: string[]
  grades: number[]
  subject: string
  selectedGrades: number[]
  onSubject: (s: string) => void
  onGrades: (g: number[]) => void
}) {
  return (
    <div className="filter-bar">
      <label className="filter-group filter-group--subject">
        <span className="filter-label">Subject</span>
        <select value={subject} onChange={(e) => onSubject(e.target.value)}>
          <option value="">All subjects</option>
          {subjects.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <div className="filter-group" role="group" aria-labelledby="filter-grades-label">
        <span className="filter-label" id="filter-grades-label">
          Grades
        </span>
        <div className="filter-grades">
          <label className="filter-grade">
            <input
              type="checkbox"
              checked={selectedGrades.length === 0}
              onChange={() => onGrades([])}
            />
            All
          </label>
          {grades.map((g) => (
            <label key={g} className="filter-grade">
              <input
                type="checkbox"
                checked={selectedGrades.includes(g)}
                onChange={() =>
                  onGrades(
                    selectedGrades.includes(g)
                      ? selectedGrades.filter((selected) => selected !== g)
                      : [...selectedGrades, g].sort((a, b) => a - b),
                  )
                }
              />
              {g}
            </label>
          ))}
        </div>
      </div>
    </div>
  )
}

/** Full catalogue: subject-grade → strand → numbered sub-strands, in curriculum order. */
function Catalogue({
  groups,
  favByVersion,
  onFavorite,
}: {
  groups: SubjectGradeGroup<LessonRow>[]
  favByVersion: FavByVersion
  onFavorite: OnFavorite
}) {
  return (
    <>
      {groups.map((sg) => (
        <div key={sg.key} className="sg-section">
          {/* Text stays "Biology · Grade 10" (subjectGradeLabel); only the grade half is grey. */}
          <h2 className="sg-head">
            {sg.grade != null ? (
              <>
                {sg.subjectName}
                <span className="sg-head__grade"> · Grade {sg.grade}</span>
              </>
            ) : (
              sg.label
            )}
          </h2>
          {sg.strands.map((st) => (
            <CatalogueStrand
              key={st.key}
              subjectGradeKey={sg.key}
              strand={st}
              favByVersion={favByVersion}
              onFavorite={onFavorite}
            />
          ))}
        </div>
      ))}
    </>
  )
}

function CatalogueStrand({
  subjectGradeKey,
  strand,
  favByVersion,
  onFavorite,
}: {
  subjectGradeKey: string
  strand: StrandGroup<LessonRow>
  favByVersion: FavByVersion
  onFavorite: OnFavorite
}) {
  const storageKey = `lesson3:catalogue-strand:${JSON.stringify([subjectGradeKey, strand.key])}`
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const lastOpen = useRef(false)

  // Render closed on the server, then restore before the next paint once the browser is available.
  useLayoutEffect(() => {
    const details = detailsRef.current
    try {
      if (details && localStorage.getItem(storageKey) === '1') {
        lastOpen.current = true
        details.open = true
      }
    } catch {
      // The native disclosure still works when storage is blocked.
    }
  }, [storageKey])

  const count = strand.rows.length
  return (
    <details
      className="strand-section"
      ref={detailsRef}
      onToggle={(event) => {
        const open = event.currentTarget.open
        // Nested supporting documents can also toggle. Restoring an open strand needs no write.
        if (event.target !== event.currentTarget || open === lastOpen.current) return
        lastOpen.current = open
        try {
          if (open) localStorage.setItem(storageKey, '1')
          else localStorage.removeItem(storageKey)
        } catch {
          // The browser may block writes even when reads work.
        }
      }}
    >
      <summary className="strand-head">
        <span>
          {strand.label}
          <span className="strand-head__count muted">
            {' · '}
            {count} {count === 1 ? 'sub-strand' : 'sub-strands'}
          </span>
        </span>
      </summary>
      <ul className="substrand-list">
        {strand.rows.map((r) => (
          <SubstrandRow key={r.id} row={r} favByVersion={favByVersion} onFavorite={onFavorite} />
        ))}
      </ul>
    </details>
  )
}

const SubstrandRow = memo(function SubstrandRow({
  row,
  favByVersion,
  onFavorite,
  showContext = false,
}: {
  row: LessonRow
  favByVersion: FavByVersion
  onFavorite: OnFavorite
  showContext?: boolean
}) {
  // Shared with Manage's delete panel (lib/substrand.ts) so the two can't drift. Output here is
  // BYTE-IDENTICAL to the hand-composed version this replaced — including the raw "Strand 2.0:"
  // ordinal; see the ⚑ on the helper for why it is not cleaned.
  const context = curriculumContextLabel(row)
  const { versionId } = row
  return (
    <li className="substrand-row">
      <div className="substrand-main">
        <Link href={row.href ?? `/lessons/${row.id}`} className="substrand-link">
          {row.substrandId && <span className="substrand-num">{row.substrandId}</span>}
          <span className="substrand-name">
            {row.presentation?.title ?? row.substrandName}
            {row.pinnedSemver && (
              <span className="pinned-tag">
                {` · v${row.pinnedSemver}${row.pinnedNote ? ` · ${row.pinnedNote}` : ''} (pinned)`}
              </span>
            )}
            {showContext && context && (
              <span className="substrand-context">
                {context}
                {row.presentation && ` · ${row.substrandName}`}
              </span>
            )}
          </span>
        </Link>
        <span className="substrand-count">
          {row.presentation ? (
            `Presentation · Lesson ${row.presentation.lessonNumber}`
          ) : (
            <>
              {row.lessonCount} lesson{row.lessonCount === 1 ? '' : 's'}
              {!!row.presentationCount &&
                ` · ${row.presentationCount} presentation${row.presentationCount === 1 ? '' : 's'}`}
            </>
          )}
        </span>
        {/* PR ② (editing-access-and-above only): the versions chip, only when there is a real choice. Pinned rows
            skip it — their plan's main row carries it. The slot span is ALWAYS rendered for
            editor rows (D4): reserving the column keeps the star aligned whether or not a row
            has version history. */}
        {row.canEdit && !row.pinnedSemver && (
          <span className="substrand-versions">
            {(row.versionCount ?? 1) > 1 && row.versionId != null && (
              <VersionsChip
                planId={row.id}
                officialVersionId={row.versionId}
                versionCount={row.versionCount ?? 0}
                panelLabel={row.substrandName}
                planRound={row.planRound ?? null}
                onFavorite={onFavorite}
                compact
              />
            )}
          </span>
        )}
        {/* ⚑ THE STAR AND THE DOWNLOADS WRAP AS ONE UNIT. On a phone the title line wraps, and as
            loose siblings they broke wherever the width ran out: with a versions chip the star fell
            to the start of a third line, out of line with everything above it (reported
            2026-11-10). Grouped, they share one line and move together. */}
        {versionId != null && (
          <span className="substrand-actions">
            <FavoriteToggle
              versionId={versionId}
              target={row.presentation ? 'deckVersion' : 'version'}
              favoriteId={favByVersion.get(favoriteKey(row, versionId)) ?? null}
              onChange={(favoriteId) => onFavorite(favoriteKey(row, versionId), favoriteId)}
              labelOnMobile
            />
            {/* Row redesign (Option B, 2026-07-14): the primary Lesson plan's PDF/Word sit inline on
                the title line — one-click download next to the (now clearly-linked) name. */}
            {row.deliverables?.includes(PRIMARY_DELIVERABLE) && (
              <DocButtons versionId={versionId} tag={PRIMARY_DELIVERABLE} />
            )}
          </span>
        )}
      </div>
      {/* Teachers find these downloads in the lesson page menu. */}
      {row.canEdit && row.versionId != null && row.deliverables && (
        <DocStrip
          versionId={row.versionId}
          tags={row.deliverables}
          supportingFiles={row.supportingFiles}
        />
      )}
    </li>
  )
})
