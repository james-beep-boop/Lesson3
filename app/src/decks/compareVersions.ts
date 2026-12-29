/**
 * Two saved versions of a presentation, compared slide by slide (issue 1302): the text a person can
 * read and change, with no pictures or drawings. The pairing, diff and cache are the lesson plan
 * comparison's (`generator/htmlDiffCache.ts`); this file only turns a version into its areas.
 *
 * ⚑ THE FIELDS ARE THE EDITOR'S OWN (`entryTabs`): everything on its Words on the slide and Teacher
 * notes tabs, under the names it shows there. What is on those tabs depends on who is looking, so the
 * comparison takes an administrator's view: every field that anyone can change is compared, for every
 * reader. Nothing here is hidden from a reader of the version, whose Details tab shows the rest.
 *
 * ⚑ THE HTML IS INJECTED, AND THE WORDS ARE WHAT A TEACHER TYPED. Every value and name goes through
 * `escapeHtml`; the only tags are the ones written here and HtmlDiff's own annotations.
 */
import type { Payload } from 'payload'

import {
  entryTabs,
  groupName,
  proseParts,
  slideCount,
  slideName,
  TAB_LABELS,
  tableRows,
  type DeckEntry,
  type DeckGroup,
  type DeckLeaf,
  type DeckTabSection,
} from '../components/DeckEditor/model'
import { storedFormState } from '../components/DeckEditor/storedFormState'
import {
  COMPARE_DIFF_FORMAT_VERSION,
  diffAreasCached,
  type CompareGroup,
} from '../generator/htmlDiffCache'
import type { DocumentAreas } from '../lib/compareGroups'
import { window } from '../lib/domWindow'
import { escapeHtml } from '../lib/escapeHtml'
import type { DeckVersion } from '../payload-types'
import { ABOUT_ENTRY } from './fieldLabels'

/**
 * Bump in the same commit as any change to the text below: which fields are compared, their names
 * (`fieldLabels.ts`, `DeckEditor/model.ts`) or the HTML.
 */
export const DECK_COMPARE_FORMAT_VERSION = 3

/** The one "document" of a presentation: the heading above its rows. */
const PRESENTATION = 'Presentation'

const isBlank = ({ value }: DeckLeaf): boolean => value == null || String(value).trim() === ''

/** A blank entry of a list or table, as the editor shows a locked one. */
const BLANK = '—'

const list = (items: string[]): string =>
  `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`

/** A field's words as the editor shows them, without a hidden icon name: paragraphs and bullets. */
const prose = (leaf: DeckLeaf): string =>
  proseParts(isBlank(leaf) ? BLANK : leaf.shown)
    .map((part) =>
      part.list ? list(part.items.map(escapeHtml)) : `<p>${escapeHtml(part.text)}</p>`,
    )
    .join('')

/**
 * A group's entries. ⚑ A blank one keeps its place, so text that moves from item 1 to item 2 is a
 * change, and one the diff can mark.
 */
function groupHtml(group: DeckGroup): string {
  const rows = tableRows(group)
  if (rows) {
    const cells = (row: DeckLeaf[]) => row.map((leaf) => `<td>${prose(leaf)}</td>`).join('')
    return `<table><tbody>${rows.map((row) => `<tr>${cells(row)}</tr>`).join('')}</tbody></table>`
  }
  return group.fields.length === 1 ? prose(group.fields[0]!) : list(group.fields.map(prose))
}

/** One tab's fields, each under its name. About this lesson's sections are named, as in the editor. */
function tabHtml(label: string, sections: DeckTabSection[], entry: DeckEntry): string {
  const fields = sections.flatMap(({ heading, groups }) =>
    groups.map((group) => {
      // A blank field is left out, but not a check slide's notes row: two rows can share a name, so
      // without it nothing would say which of them holds the text.
      if (!group.headingField && group.fields.every(isBlank)) return ''
      const name = groupName(group)
      const full = entry !== 'deck' || name.startsWith(heading) ? name : `${heading} · ${name}`
      return (
        `<div data-compare-field="${encodeURIComponent(group.path)}">` +
        `<h6>${escapeHtml(full)}</h6>${groupHtml(group)}</div>`
      )
    }),
  )
  const html = fields.join('')
  return html && `<div data-compare-tab=""><h5>${escapeHtml(label)}</h5>${html}</div>`
}

/** A version's areas: About this lesson, then one per slide. Slides pair by position. */
export function deckVersionAreas(spec: DeckVersion['spec']): [DocumentAreas[number]] {
  const fields = storedFormState((spec ?? {}) as Record<string, unknown>)
  const entries: DeckEntry[] = ['deck', ...Array(slideCount(fields)).keys()]
  return [
    {
      doc: PRESENTATION,
      areas: entries.map((entry) => {
        const { words, notes } = entryTabs(fields, entry, true)
        return {
          key: entry === 'deck' ? 'about' : `slide:${entry + 1}`,
          label: entry === 'deck' ? ABOUT_ENTRY : `Slide ${slideName(fields, entry)}`,
          lesson: null,
          html: tabHtml(TAB_LABELS.words, words, entry) + tabHtml(TAB_LABELS.notes, notes, entry),
        }
      }),
    },
  ]
}

/** Mark the same fields in both panes before HtmlDiff adds its one-sided annotations. */
function markUnchangedFields(from: DocumentAreas[number], to: DocumentAreas[number]) {
  const fromByKey = new Map(from.areas.map((area) => [area.key, area]))
  const before = window.document.createElement('template')
  const after = window.document.createElement('template')
  const fieldSelector = '[data-compare-field]'
  for (const next of to.areas) {
    const previous = fromByKey.get(next.key)
    if (!previous || previous.html === next.html) continue
    before.innerHTML = previous.html
    after.innerHTML = next.html
    const newFields = new Map(
      [...after.content.querySelectorAll(fieldSelector)].map((field) => [
        field.getAttribute('data-compare-field'),
        field,
      ]),
    )
    for (const oldField of before.content.querySelectorAll(fieldSelector)) {
      const newField = newFields.get(oldField.getAttribute('data-compare-field'))
      if (newField?.outerHTML === oldField.outerHTML) {
        oldField.setAttribute('data-changed', 'false')
        newField.setAttribute('data-changed', 'false')
      }
    }
    for (const pane of [before, after]) {
      for (const tab of pane.content.querySelectorAll('[data-compare-tab]')) {
        if (!tab.querySelector(`${fieldSelector}:not([data-changed="false"])`)) {
          tab.setAttribute('data-changed', 'false')
        }
      }
    }
    previous.html = before.innerHTML
    next.html = after.innerHTML
  }
}

/**
 * Slide-by-slide diff of two presentation versions, cached by the (from, to) pair.
 *
 * NOT an authorization boundary, like `diffVersionGroupsCached`: the versions are read with
 * overrideAccess on a miss, so the caller MUST have proven READ on both.
 */
export function diffDeckVersionsCached(
  payload: Payload,
  fromId: number,
  toId: number,
): Promise<CompareGroup[]> {
  const read = async (id: number) => {
    const { spec } = await payload.findByID({
      collection: 'deck-versions',
      id,
      depth: 0,
      overrideAccess: true,
      select: { spec: true },
    })
    return deckVersionAreas(spec)
  }
  return diffAreasCached(
    payload,
    `deck-text-diff::c${COMPARE_DIFF_FORMAT_VERSION}::f${DECK_COMPARE_FORMAT_VERSION}::from:${fromId}::to:${toId}`,
    async () => {
      const [from, to] = await Promise.all([read(fromId), read(toId)])
      markUnchangedFields(from[0], to[0])
      return [from, to]
    },
    { wholeSymbols: true },
  )
}
