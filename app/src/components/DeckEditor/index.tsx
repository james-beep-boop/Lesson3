'use client'

/**
 * The presentation editor (issue 655): a slide list, the selected entry's fields, and a quick
 * preview of that slide. It replaces Payload's long nested form for a deck version's `spec` group
 * and edits the same form state, so Save as new version, drafts and restoring a draft are unchanged.
 *
 * Only words (and, for administrators, answer keys and minutes) are editable; everything else is
 * shown as a locked value, and nothing can be added, removed or moved. That is the hint. The rule
 * is `deckFieldSplit` (decks/storage.ts) on the server.
 */
import React, { useEffect, useRef, useState } from 'react'
import type { FormState, GroupFieldClientProps } from 'payload'
import { useAllFormFields, useAuth, useDocumentInfo, useField } from '@payloadcms/ui'

import { isSubjectAdminFor, toId } from '../../access'
import type { User } from '../../payload-types'
import { iconPrefix } from '../../decks/fieldShape'
import {
  ABOUT_ENTRY,
  entrySections,
  slideCount,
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

function EditableText({ leaf, readOnly }: { leaf: DeckLeaf; readOnly: boolean }) {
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
          disabled={readOnly || disabled}
          onChange={(event) =>
            setValue(event.target.value === '' ? null : Number(event.target.value))
          }
        />
      ) : (
        <textarea
          id={id}
          value={text}
          rows={rowsFor(text)}
          disabled={readOnly || disabled}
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
  return (
    <div className="slide-editor__locked">
      <dt>{leaf.label}</dt>
      <dd>{shown(leaf.value)}</dd>
    </div>
  )
}

function Preview({ fields, entry }: { fields: FormState; entry: DeckEntry }) {
  const slide = slidePreview(fields, entry)
  return (
    <section className="slide-editor__preview" aria-label="Quick preview">
      <p className="slide-editor__preview-label">
        Quick preview <span>(an approximation of the slide)</span>
      </p>
      {/* Focusable, so a keyboard can scroll a slide that holds more than the box shows. */}
      <div className="slide-editor__slide" data-testid="quick-preview" tabIndex={0}>
        {slide.title && <h3 className="slide-editor__slide-title">{slide.title}</h3>}
        {slide.subtitle && <p className="slide-editor__slide-subtitle">{slide.subtitle}</p>}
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
    </section>
  )
}

export default function DeckEditor({ path, readOnly = false }: GroupFieldClientProps) {
  const [fields] = useAllFormFields()
  const { user } = useAuth()
  const { savedDocumentData } = useDocumentInfo()
  const admin = isSubjectAdminFor(
    user as User | null,
    toId((savedDocumentData?.subjectGrade ?? null) as never),
  )
  const [entry, setEntry] = useState<DeckEntry>('deck')
  // The preview follows typing after a short pause rather than on every key.
  const [previewFields, setPreviewFields] = useState(fields)
  useEffect(() => {
    const timer = window.setTimeout(() => setPreviewFields(fields), PREVIEW_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [fields])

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
                <span className="slide-editor__thumb" aria-hidden="true" />
                <span>{name}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="slide-editor__main">
        <Preview fields={previewFields} entry={selected} />
        <div className="slide-editor__fields">
          <h2 className="slide-editor__heading">
            {selected === 'deck' ? ABOUT_ENTRY : `Slide ${heading}`}
          </h2>
          {entrySections(fields, selected, admin, path).map((section) => {
            const editable = section.fields.filter((leaf) => leaf.editable)
            const locked = section.fields.filter((leaf) => !leaf.editable)
            return (
              <fieldset key={section.heading} className="slide-editor__section">
                <legend>{section.heading}</legend>
                {editable.map((leaf) => (
                  <EditableText key={leaf.path} leaf={leaf} readOnly={readOnly} />
                ))}
                {locked.length > 0 && (
                  <dl className="slide-editor__locked-list" aria-label="Fixed by ARES">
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
