'use client'

/**
 * The presentation editor (issues 655 and 1258): a slide list, the selected slide drawn large, and
 * its fields in three tabs. It replaces Payload's long nested form for a deck version's `spec` group
 * and edits the same form state, so Save as new version, drafts and restoring a draft are unchanged.
 *
 * Only words (and, for administrators, answer keys and minutes) are editable; everything else is
 * shown as a locked value, a CFU slide's question, options and answer included (issue 718), and nothing can be added, removed or moved. That is the hint. The rule
 * is `deckFieldSplit` (decks/storage.ts) on the server.
 */
import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { FormState, GroupFieldClientProps } from 'payload'
import {
  useAllFormFields,
  useAuth,
  useDocumentInfo,
  useField,
  useForm,
  useFormInitializing,
  useWatchForm,
} from '@payloadcms/ui'
import { useSearchParams } from 'next/navigation'

import { isEditorFor, isSubjectAdminFor, toId } from '../../access'
import type { User } from '../../payload-types'
import { OTHER_NOTES, type BuilderNote } from '../../decks/buildMessages'
import { iconPrefix } from '../../decks/fieldShape'
import { relId } from '../../lib/relId'
import { caughtErrorMessage, failureMessage } from '../../lib/wireError'
import NoteForLater from '../Discussions/NoteForLater'
import {
  ABOUT_ENTRY,
  entryTabs,
  slideCount,
  slideName,
  slidePreview,
  type DeckEntry,
  type DeckGroup,
  type DeckLeaf,
  type DeckTab,
  type DeckTabSection,
  type SlidePreview,
} from './model'

const PREVIEW_DELAY_MS = 250

const fieldId = (path: string) => `field-${path.replaceAll('.', '__')}`

/**
 * One line for an empty box, and enough for the text otherwise: for browsers without
 * `field-sizing: content`, which fits the box to its text itself.
 */
const rowsFor = (text: string, columns: number) =>
  text.split('\n').reduce((sum, line) => sum + 1 + Math.floor(line.length / columns), 0)

/** A field's box. `named` when a visible label or heading does not already name it. */
function FieldBox({
  leaf,
  named = false,
  columns = 42,
}: {
  leaf: DeckLeaf
  named?: boolean
  /** About how many letters fit on a line of the box. */
  columns?: number
}) {
  const { value, setValue, disabled } = useField<string | number | null>({ path: leaf.path })
  const id = fieldId(leaf.path)
  const name = named ? leaf.label : undefined
  const stored = value == null ? '' : String(value)
  if (leaf.numeric) {
    return (
      <input
        id={id}
        type="number"
        min={0}
        step={1}
        value={stored}
        disabled={disabled}
        aria-label={name}
        onChange={(event) =>
          setValue(event.target.value === '' ? null : Number(event.target.value))
        }
      />
    )
  }
  // Builder text may start with a catalogued icon name ("people :: Turn to your partner"). The box
  // shows the words; the icon name is written back in front of them (the server keeps it anyway).
  const icon = leaf.takesIcon ? iconPrefix(stored) : ''
  const text = stored.slice(icon.length)
  return (
    <textarea
      id={id}
      value={text}
      rows={rowsFor(text, columns)}
      disabled={disabled}
      aria-label={name}
      onChange={(event) => setValue(icon + event.target.value)}
    />
  )
}

const shown = (value: unknown) =>
  value === true
    ? 'Yes'
    : value === false
      ? 'No'
      : value == null || value === ''
        ? '—'
        : String(value)

const lockedText = (leaf: DeckLeaf) =>
  shown(leaf.takesIcon ? String(leaf.value ?? '').slice(iconPrefix(leaf.value).length) : leaf.value)

/** A table block's cells as a table, one box (or locked text) per cell. */
function FieldTable({ group, lockedForm }: { group: DeckGroup; lockedForm: boolean }) {
  const rows: DeckLeaf[][] = []
  for (const leaf of group.fields) {
    const [row, column] = leaf.path.match(/\d+/g)!.slice(-2).map(Number)
    ;(rows[row!] ??= [])[column!] = leaf
  }
  const width = Math.max(...rows.map((row) => row.length))
  return (
    // Focusable, so a keyboard can scroll a wide table that has no box in it.
    <div
      className="slide-editor__table"
      role="group"
      aria-label={group.heading}
      tabIndex={lockedForm ? 0 : undefined}
    >
      <table>
        <thead>
          <tr>
            <td />
            {Array.from({ length: width }, (_, column) => (
              <th key={column} scope="col">
                Column {column + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              <th scope="row">Row {index + 1}</th>
              {row.map((leaf) => (
                <td key={leaf.path}>
                  {lockedForm || !leaf.editable ? (
                    lockedText(leaf)
                  ) : (
                    <FieldBox leaf={leaf} named columns={14} />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Fields that share a name: the name once, then a box or locked text for each. */
function FieldGroup({
  group,
  sectionHeading,
  lockedForm,
}: {
  group: DeckGroup
  /** The heading already shown above the section, which a group of the same name does not repeat. */
  sectionHeading: string
  lockedForm: boolean
}) {
  const [first] = group.fields
  const alone = group.fields.length === 1 && !group.headingField
  const heading = alone ? first!.label : group.heading
  const headed = heading !== sectionHeading
  const isTable = first?.path.includes('.cells.')
  // In Teacher notes and on a slide's minutes, only administrators change what a teacher cannot.
  const locked = group.fields.filter((leaf) => lockedForm || !leaf.editable)
  const box = group.fields.length === 1 && !locked.length
  return (
    <div className="slide-editor__field">
      {headed &&
        (box ? (
          <label className="field-label" htmlFor={fieldId(first!.path)}>
            {heading}
          </label>
        ) : (
          <p className="field-label">{heading}</p>
        ))}
      {!lockedForm && locked.length > 0 && (
        <p className="slide-editor__hint">Locked. Only administrators can change this.</p>
      )}
      {isTable ? (
        <FieldTable group={group} lockedForm={lockedForm} />
      ) : (
        group.fields.map((leaf) =>
          locked.includes(leaf) ? (
            <p key={leaf.path} className="slide-editor__locked-text">
              {lockedText(leaf)}
            </p>
          ) : (
            <FieldBox key={leaf.path} leaf={leaf} named={!(box && headed)} />
          ),
        )
      )}
    </div>
  )
}

const TABS: { id: DeckTab; label: string }[] = [
  { id: 'notes', label: 'Teacher notes' },
  { id: 'words', label: 'Words on the slide' },
  { id: 'details', label: 'Details' },
]

function TabContent({
  tab,
  sections,
  entry,
  lockedForm,
}: {
  tab: DeckTab
  sections: DeckTabSection[]
  entry: DeckEntry
  lockedForm: boolean
}) {
  if (!sections.length) {
    return <p>There is nothing here for this {entry === 'deck' ? 'lesson' : 'slide'}.</p>
  }
  return sections.map(({ heading, groups }) => {
    // The tab itself already names a slide's only section.
    const named = entry === 'deck' || tab === 'details'
    return (
      <fieldset
        key={heading}
        className={`slide-editor__section${named ? '' : ' slide-editor__section--plain'}`}
      >
        <legend className={named ? undefined : 'visually-hidden'}>{heading}</legend>
        {tab === 'details' ? (
          <dl
            className="slide-editor__locked-list"
            aria-label={lockedForm ? undefined : 'Fixed by ARES'}
          >
            {groups
              .flatMap(({ fields }) => fields)
              .map((leaf) => (
                <div key={leaf.path} className="slide-editor__locked">
                  <dt>{leaf.label}</dt>
                  <dd>{lockedText(leaf)}</dd>
                </div>
              ))}
          </dl>
        ) : (
          groups.map((group) => (
            <FieldGroup
              key={group.path}
              group={group}
              sectionHeading={named ? heading : ''}
              lockedForm={lockedForm}
            />
          ))
        )}
      </fieldset>
    )
  })
}

/** The entry's fields in three tabs: the WAI-ARIA pattern of the sign-in box (`AuthPanel`). */
function FieldTabs({
  tabs,
  entry,
  lockedForm,
}: {
  tabs: Record<DeckTab, DeckTabSection[]>
  entry: DeckEntry
  lockedForm: boolean
}) {
  const [tab, setTab] = useState<DeckTab>('notes')
  const buttons = useRef<Partial<Record<DeckTab, HTMLButtonElement | null>>>({})
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const step = event.key === 'ArrowRight' ? 1 : -1
    const at = TABS.findIndex(({ id }) => id === tab)
    const target = TABS[(at + step + TABS.length) % TABS.length]!.id
    setTab(target)
    buttons.current[target]?.focus()
  }
  return (
    <div className="slide-editor__fields">
      <div className="slide-editor__tabs" role="tablist" aria-label="Parts of the slide">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            ref={(element) => {
              buttons.current[id] = element
            }}
            type="button"
            role="tab"
            id={`slide-tab-${id}`}
            className="slide-editor__tab"
            aria-selected={tab === id}
            aria-controls={`slide-tabpanel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={onKeyDown}
          >
            {label}
          </button>
        ))}
      </div>
      {TABS.map(({ id }) => (
        // Keyed by the entry too, so another slide's fields start at the top.
        <div
          key={`${id}-${entry}`}
          role="tabpanel"
          id={`slide-tabpanel-${id}`}
          className="slide-editor__panel"
          aria-labelledby={`slide-tab-${id}`}
          tabIndex={0}
          hidden={tab !== id}
        >
          {tab === id && (
            <TabContent tab={id} sections={tabs[id]} entry={entry} lockedForm={lockedForm} />
          )}
        </div>
      ))}
    </div>
  )
}

/** The quick drawing of a slide. Its text scales with its width, so every size looks the same. */
function QuickSlide({ slide }: { slide: SlidePreview }) {
  return (
    <div className="slide-editor__drawing" style={{ borderTopColor: slide.phaseColour }}>
      {slide.title && <h3 className="slide-editor__slide-title">{slide.title}</h3>}
      {slide.isCheck && <span className="slide-editor__slide-stop">STOP</span>}
      {slide.subtitle && <p className="slide-editor__slide-subtitle">{slide.subtitle}</p>}
      {slide.check && (
        <div className="slide-editor__slide-block">
          <p>{slide.check.question}</p>
          {slide.check.options.length > 0 && (
            <ol type="A">
              {slide.check.options.map((option, i) => (
                <li key={i}>{option}</li>
              ))}
            </ol>
          )}
        </div>
      )}
      {slide.blocks.map((block, index) => (
        <div key={index} className="slide-editor__slide-block">
          {block.text.map((part, i) =>
            part.list ? (
              <ul key={i}>
                {part.items.map((item, j) => (
                  <li key={j}>{item}</li>
                ))}
              </ul>
            ) : (
              <p key={i}>{part.text}</p>
            ),
          )}
          {block.items.length > 0 &&
            (block.type === 'numbered' ? (
              <ol>
                {block.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ol>
            ) : (
              <ul>
                {block.items.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            ))}
          {block.rows.length > 0 && (
            <table>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {['illustration', 'diagram', 'figure'].includes(block.type) && (
            <p className="slide-editor__slide-picture">Picture</p>
          )}
        </div>
      ))}
    </div>
  )
}

/** A slide's drawing in the list. It takes text, so only a slide whose drawing changed redraws. */
const SlideThumbnail = memo(function SlideThumbnail({ drawing }: { drawing: string }) {
  return (
    <span className="slide-editor__thumb" aria-hidden="true">
      <QuickSlide slide={JSON.parse(drawing) as SlidePreview} />
    </span>
  )
})

const REAL_FAILED = 'Could not build the real slide. Try again.'

type RealSlide =
  | { state: 'building' }
  | { state: 'failed'; message: string }
  | { state: 'built'; url: string | null; errors: BuilderNote[]; warnings: BuilderNote[] }

function NoteList({ notes }: { notes: BuilderNote[] }) {
  return (
    <ul>
      {notes.map(({ text }, index) => (
        <li key={index}>{text}</li>
      ))}
    </ul>
  )
}

/** The builder's messages for the whole presentation, in plain words where they are known. */
function BuilderMessages({ errors, warnings }: { errors: BuilderNote[]; warnings: BuilderNote[] }) {
  const plainErrors = errors.filter(({ plain }) => plain)
  const plainWarnings = warnings.filter(({ plain }) => plain)
  const other = [...errors, ...warnings].filter(({ plain }) => !plain)
  if (!errors.length && !warnings.length) {
    return <p className="slide-editor__real-ok">Everything fits. Nothing to fix.</p>
  }
  return (
    <div className="slide-editor__real-notes" data-testid="builder-messages">
      {plainErrors.length > 0 && (
        <div role="alert">
          <p>Fix these before saving, or the presentation can&apos;t be downloaded:</p>
          <NoteList notes={plainErrors} />
        </div>
      )}
      {plainWarnings.length > 0 && (
        <div>
          <p>Worth checking:</p>
          <NoteList notes={plainWarnings} />
        </div>
      )}
      {other.length > 0 && (
        <div>
          <p>{OTHER_NOTES}</p>
          <NoteList notes={other} />
        </div>
      )}
    </div>
  )
}

/**
 * The quick preview, or the real slide (issue 656): the unsaved presentation built by the real
 * builder, the chosen slide's page of its PDF, and the builder's messages.
 */
function Preview({
  fields,
  entry,
  path,
  canBuild,
  canNote,
}: {
  fields: FormState
  entry: DeckEntry
  path: string
  /** Whether the caller may edit this version, which the real slide requires. */
  canBuild: boolean
  /** Whether notes for later are on, as the forum is. */
  canNote: boolean
}) {
  const { id } = useDocumentInfo()
  const { getData } = useForm()
  const planVersion = relId(useSearchParams().get('planVersion'))
  const [real, setReal] = useState<RealSlide | null>(null)
  // The editor gives each entry its own Preview (`key`). An answer that arrives after "Back to quick
  // preview", a newer request or leaving the entry is dropped.
  const request = useRef(0)
  useEffect(() => {
    const current = request
    return () => {
      current.current++
    }
  }, [])
  // The real slide is of the content it was built from. Once the form holds other content (typing,
  // Discard changes, Save as draft, a draft restored), it and any build still running are dropped, so
  // what shows as the real slide is never content no longer on screen. `fields` follows the form
  // after a short pause.
  const builtFrom = useRef<string | null>(null)
  useEffect(() => {
    if (builtFrom.current === null || JSON.stringify(getData()) === builtFrom.current) return
    builtFrom.current = null
    request.current++
    setReal(null)
  }, [fields, getData])
  const url = real?.state === 'built' ? real.url : null
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url])

  const showReal = async () => {
    const mine = ++request.current
    setReal({ state: 'building' })
    const query = new URLSearchParams()
    if (entry !== 'deck') query.set('slide', String(entry))
    if (planVersion != null) query.set('planVersion', String(planVersion))
    const data = JSON.stringify(getData())
    builtFrom.current = data
    const body = new FormData()
    body.set('data', data)
    let next: RealSlide
    try {
      const res = await fetch(`/api/deck-versions/${id}/real-slide?${query}`, {
        method: 'POST',
        body,
        credentials: 'same-origin',
      })
      const out: unknown = await res.json().catch(() => undefined)
      if (!res.ok) {
        next = { state: 'failed', message: failureMessage(res.status, out, REAL_FAILED) }
      } else {
        const built = out as { pdf: string | null; errors: BuilderNote[]; warnings: BuilderNote[] }
        const bytes = built.pdf ? Uint8Array.from(atob(built.pdf), (c) => c.charCodeAt(0)) : null
        next = {
          state: 'built',
          url: bytes ? URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })) : null,
          errors: built.errors,
          warnings: built.warnings,
        }
      }
    } catch (error) {
      next = { state: 'failed', message: caughtErrorMessage(error, REAL_FAILED) }
    }
    if (mine !== request.current) {
      if (next.state === 'built' && next.url) URL.revokeObjectURL(next.url)
      return
    }
    setReal(next)
  }

  return (
    <section
      className="slide-editor__preview"
      aria-label={real ? 'Real slide' : 'Quick preview'}
      aria-busy={real?.state === 'building'}
    >
      <div className="slide-editor__canvas">
        {/* Focusable, so a keyboard can scroll a slide that holds more than the box shows. */}
        {!real && (
          <div className="slide-editor__slide" data-testid="quick-preview" tabIndex={0}>
            <QuickSlide slide={slidePreview(fields, entry, path)} />
          </div>
        )}
        {real?.state === 'building' && (
          <div className="slide-editor__slide slide-editor__slide--real" role="status">
            <p>Building the real slide…</p>
          </div>
        )}
        {real?.state === 'failed' && (
          <div className="slide-editor__slide slide-editor__slide--real">
            <p role="alert">{real.message}</p>
          </div>
        )}
        {/* The page's security policy lets no PDF show inside it (object-src 'none'), so the
            slide's page opens in the browser's own viewer, in a new tab (DECISIONS 2026-12-08). */}
        {real?.state === 'built' && (
          <div className="slide-editor__slide slide-editor__slide--real" data-testid="real-slide">
            {real.url ? (
              <p>
                {/* NewTabLink's look and name, without its `noopener`: like exportClient's PDF tabs,
                    the tab must reach this page's blob, which an unrelated Safari tab cannot. */}
                <a
                  className="btn"
                  href={real.url}
                  target="_blank"
                  aria-label="Open the real slide, opens in a new tab"
                >
                  Open the real slide <span aria-hidden="true">↗</span>
                </a>
              </p>
            ) : (
              <p>The builder could not draw this presentation. See below.</p>
            )}
          </div>
        )}
      </div>
      <div className="slide-editor__preview-bar">
        {real && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              builtFrom.current = null
              request.current++
              setReal(null)
            }}
          >
            Back to quick preview
          </button>
        )}
        {canBuild && (
          <button
            type="button"
            className="btn"
            disabled={real?.state === 'building'}
            onClick={showReal}
          >
            {real?.state === 'built' ? 'Build again' : 'Show real slide'}
          </button>
        )}
        {canNote && id != null && entry !== 'deck' && (
          // Slides are never added, removed or moved here, so the list's order is the saved version's.
          <NoteForLater
            target={{ refDeckVersion: Number(id), refSlide: entry + 1 }}
            about={`Slide ${entry + 1}`}
          />
        )}
        {canBuild && !real && (
          <p className="slide-editor__hint">Takes a few seconds. Opens in a new tab.</p>
        )}
        <p className="slide-editor__preview-label">{real ? 'Real slide' : 'Quick preview'}</p>
      </div>
      {real?.state === 'built' && <BuilderMessages errors={real.errors} warnings={real.warnings} />}
    </section>
  )
}

export default function DeckEditor({ path, readOnly = false }: GroupFieldClientProps) {
  const [fields] = useAllFormFields()
  const { disabled } = useWatchForm()
  const initializing = useFormInitializing()
  const { user } = useAuth()
  const { savedDocumentData } = useDocumentInfo()
  const subjectGrade = toId((savedDocumentData?.subjectGrade ?? null) as never)
  const admin = isSubjectAdminFor(user as User | null, subjectGrade)
  const editor = isEditorFor(user as User | null, subjectGrade)
  const lockedForm = readOnly || initializing || disabled || !editor
  const [entry, setEntry] = useState<DeckEntry>('deck')
  // The quick preview and thumbnails follow typing after the same short pause.
  const [previewFields, setPreviewFields] = useState(fields)
  useEffect(() => {
    const timer = window.setTimeout(() => setPreviewFields(fields), PREVIEW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [fields])

  // Notes for later are off when the forum is. No answer means no button, never a broken editor.
  const [canNote, setCanNote] = useState(false)
  useEffect(() => {
    fetch('/api/discussion-topics/nav-state', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((state: { forumEnabled?: boolean } | null) => setCanNote(!!state?.forumEnabled))
      .catch(() => {})
  }, [])

  // The three columns fill the window below the control bar, whatever its height, so the page itself
  // need not scroll. The narrow layout's sticky list and slide sit below the bar.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = document.querySelector('.doc-controls')
    if (!bar) return
    const observer = new ResizeObserver(() => {
      const sticky = getComputedStyle(bar).position === 'sticky'
      const top = sticky ? bar.getBoundingClientRect().height : 0
      const start = (root.current?.getBoundingClientRect().top ?? 0) + window.scrollY
      root.current?.style.setProperty('--slide-editor-bar', `${top}px`)
      root.current?.style.setProperty('--slide-editor-start', `${start}px`)
    })
    observer.observe(bar)
    // The header above the bar wraps on a narrower window.
    observer.observe(document.body)
    return () => observer.disconnect()
  }, [])

  const slides = slideCount(fields, path)
  const selected = entry !== 'deck' && entry >= slides ? 'deck' : entry
  const entries: { key: DeckEntry; name: string }[] = [
    { key: 'deck', name: ABOUT_ENTRY },
    ...Array.from({ length: slides }, (_, index) => ({
      key: index,
      name: slideName(fields, index, path),
    })),
  ]
  const drawings = useMemo(
    () =>
      (['deck', ...Array(slideCount(previewFields, path)).keys()] as DeckEntry[]).map((key) =>
        JSON.stringify(slidePreview(previewFields, key, path)),
      ),
    [previewFields, path],
  )
  const position = selected === 'deck' ? 0 : selected + 1

  // Keeps the chosen slide in view by scrolling the list alone: `scrollIntoView` also moves the page.
  const list = useRef<HTMLElement>(null)
  useEffect(() => {
    const chosen = list.current?.querySelector('[aria-current]')?.getBoundingClientRect()
    if (!list.current || !chosen) return
    const box = list.current.getBoundingClientRect()
    list.current.scrollTop +=
      Math.min(0, chosen.top - box.top) + Math.max(0, chosen.bottom - box.bottom)
    list.current.scrollLeft +=
      Math.min(0, chosen.left - box.left) + Math.max(0, chosen.right - box.right)
  }, [selected])

  return (
    <div className="slide-editor" ref={root}>
      <div className="slide-editor__columns">
        <nav className="slide-editor__list" aria-label="Slide list" ref={list}>
          <ol>
            {entries.map(({ key, name }, index) => (
              <li key={key}>
                <button
                  type="button"
                  className="slide-editor__entry"
                  aria-current={key === selected ? 'true' : undefined}
                  onClick={() => setEntry(key)}
                >
                  {drawings[index] && <SlideThumbnail drawing={drawings[index]} />}
                  <span>{name}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <div className="slide-editor__main">
          <div className="slide-editor__stage">
            <div className="slide-editor__steps">
              <button
                type="button"
                className="btn"
                aria-label="Previous slide"
                disabled={position === 0}
                onClick={() => setEntry(entries[position - 1]!.key)}
              >
                Previous
              </button>
              <h2 className="slide-editor__heading" aria-live="polite">
                {selected === 'deck' ? ABOUT_ENTRY : `Slide ${position} of ${slides}`}
              </h2>
              <button
                type="button"
                className="btn"
                aria-label="Next slide"
                disabled={position === slides}
                onClick={() => setEntry(entries[position + 1]!.key)}
              >
                Next
              </button>
            </div>
            <Preview
              key={String(selected)}
              fields={previewFields}
              entry={selected}
              path={path}
              canBuild={editor}
              canNote={canNote}
            />
          </div>
          <FieldTabs
            tabs={entryTabs(fields, selected, admin, path)}
            entry={selected}
            lockedForm={lockedForm}
          />
        </div>
      </div>
    </div>
  )
}
