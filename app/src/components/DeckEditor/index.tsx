'use client'

/**
 * The presentation editor (issue 655): a slide list, the selected entry's fields, and a quick
 * preview of that slide. It replaces Payload's long nested form for a deck version's `spec` group
 * and edits the same form state, so Save as new version, drafts and restoring a draft are unchanged.
 *
 * Only words (and, for administrators, answer keys and minutes) are editable; everything else is
 * shown as a locked value, a CFU slide's question, options and answer included (issue 718), and nothing can be added, removed or moved. That is the hint. The rule
 * is `deckFieldSplit` (decks/storage.ts) on the server.
 */
import React, { useEffect, useRef, useState } from 'react'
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
  entrySections,
  slideCount,
  slideHeading,
  slideName,
  slidePreview,
  type DeckEntry,
  type DeckLeaf,
} from './model'

const PREVIEW_DELAY_MS = 250

const fieldId = (path: string) => `field-${path.replaceAll('.', '__')}`

/** Enough rows for the text, so long speaker notes need no inner scrolling. */
const rowsFor = (text: string) =>
  Math.max(
    2,
    text.split('\n').reduce((sum, line) => sum + 1 + Math.floor(line.length / 80), 0),
  )

function EditableText({ leaf }: { leaf: DeckLeaf }) {
  const { value, setValue, disabled } = useField<string | number | null>({ path: leaf.path })
  const id = fieldId(leaf.path)
  const stored = value == null ? '' : String(value)
  // Builder text may start with a catalogued icon name ("people :: Turn to your partner"). The box
  // shows the words; the icon name is written back in front of them (the server keeps it anyway).
  const icon = leaf.takesIcon ? iconPrefix(stored) : ''
  const text = stored.slice(icon.length)
  return (
    <div className="slide-editor__field">
      <label className="field-label" htmlFor={id}>
        {leaf.label}
      </label>
      {leaf.numeric ? (
        <input
          id={id}
          type="number"
          min={0}
          step={1}
          value={stored}
          disabled={disabled}
          onChange={(event) =>
            setValue(event.target.value === '' ? null : Number(event.target.value))
          }
        />
      ) : (
        <textarea
          id={id}
          value={text}
          rows={rowsFor(text)}
          disabled={disabled}
          onChange={(event) => setValue(icon + event.target.value)}
        />
      )}
    </div>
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

function LockedValue({ leaf }: { leaf: DeckLeaf }) {
  const value = leaf.takesIcon
    ? String(leaf.value ?? '').slice(iconPrefix(leaf.value).length)
    : leaf.value
  return (
    <div className="slide-editor__locked">
      <dt>{leaf.label}</dt>
      <dd>{shown(value)}</dd>
    </div>
  )
}

function SlideThumbnail({
  fields,
  entry,
  path,
}: {
  fields: FormState
  entry: DeckEntry
  path: string
}) {
  if (entry === 'deck') return <span className="slide-editor__thumb" aria-hidden="true" />
  const { title, phaseColour, isCheck } = slideHeading(fields, entry, path)
  return (
    <span
      className="slide-editor__thumb slide-editor__thumb--slide"
      style={{ borderTopColor: phaseColour }}
      aria-hidden="true"
    >
      <span className="slide-editor__thumb-title">{title || entry + 1}</span>
      {isCheck && <span className="slide-editor__thumb-stop">STOP</span>}
    </span>
  )
}

function QuickSlide({
  fields,
  entry,
  path,
}: {
  fields: FormState
  entry: DeckEntry
  path: string
}) {
  const slide = slidePreview(fields, entry, path)
  return (
    <>
      {/* Focusable, so a keyboard can scroll a slide that holds more than the box shows. */}
      <div
        className="slide-editor__slide"
        style={{ borderTop: slide.phaseColour && `4px solid ${slide.phaseColour}` }}
        data-testid="quick-preview"
        tabIndex={0}
      >
        {slide.title && <h3 className="slide-editor__slide-title">{slide.title}</h3>}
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
    </>
  )
}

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
      <div className="slide-editor__preview-bar">
        <p className="slide-editor__preview-label">
          {real ? (
            <>
              Real slide <span>(as it will download)</span>
            </>
          ) : (
            <>
              Quick preview <span>(an approximation of the slide)</span>
            </>
          )}
        </p>
        {real && (
          <button
            type="button"
            className="btn lp-btn--quiet lp-btn--compact"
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
            className="btn lp-btn--quiet lp-btn--compact"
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
      </div>
      {!real && <QuickSlide fields={fields} entry={entry} path={path} />}
      {real?.state === 'building' && (
        <div className="slide-editor__slide slide-editor__slide--real" role="status">
          <p>Building the real slide…</p>
        </div>
      )}
      {real?.state === 'failed' && (
        <p className="slide-editor__real-failed" role="alert">
          {real.message}
        </p>
      )}
      {real?.state === 'built' && (
        <>
          {/* The page's security policy lets no PDF show inside it (object-src 'none'), so the
              slide's page opens in the browser's own viewer, in a new tab (DECISIONS 2026-12-08). */}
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
          <BuilderMessages errors={real.errors} warnings={real.warnings} />
        </>
      )}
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

  // The sticky list and preview sit below the sticky control bar, whatever its height.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = document.querySelector('.doc-controls')
    if (!bar) return
    const observer = new ResizeObserver(() => {
      const sticky = getComputedStyle(bar).position === 'sticky'
      const top = sticky ? bar.getBoundingClientRect().height : 0
      root.current?.style.setProperty('--slide-editor-top', `${top}px`)
    })
    observer.observe(bar)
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
  const heading = entries.find(({ key }) => key === selected)?.name ?? ABOUT_ENTRY

  return (
    <div className="slide-editor" ref={root}>
      <nav className="slide-editor__list" aria-label="Slide list">
        <ol>
          {entries.map(({ key, name }) => (
            <li key={key}>
              <button
                type="button"
                className="slide-editor__entry"
                aria-current={key === selected ? 'true' : undefined}
                onClick={() => setEntry(key)}
              >
                <SlideThumbnail fields={previewFields} entry={key} path={path} />
                <span>{name}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="slide-editor__main">
        <Preview
          key={String(selected)}
          fields={previewFields}
          entry={selected}
          path={path}
          canBuild={editor}
          canNote={canNote}
        />
        <div className="slide-editor__fields">
          <h2 className="slide-editor__heading">
            {selected === 'deck' ? ABOUT_ENTRY : `Slide ${heading}`}
          </h2>
          {entrySections(fields, selected, admin, path).map((section) => {
            const editable = lockedForm ? [] : section.fields.filter((leaf) => leaf.editable)
            const locked = lockedForm
              ? section.fields
              : section.fields.filter((leaf) => !leaf.editable)
            return (
              <fieldset key={section.heading} className="slide-editor__section">
                <legend>{section.heading}</legend>
                {editable.map((leaf) => (
                  <EditableText key={leaf.path} leaf={leaf} />
                ))}
                {locked.length > 0 && (
                  <dl
                    className="slide-editor__locked-list"
                    aria-label={lockedForm ? undefined : 'Fixed by ARES'}
                  >
                    {locked.map((leaf) => (
                      <LockedValue key={leaf.path} leaf={leaf} />
                    ))}
                  </dl>
                )}
              </fieldset>
            )
          })}
        </div>
      </div>
    </div>
  )
}
