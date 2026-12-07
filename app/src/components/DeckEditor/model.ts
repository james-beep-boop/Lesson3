import type { FormState } from 'payload'

import { deckFieldAccess, deckSchemaPath, mayEditDeckField } from '../../decks/fieldShape'

/** `'deck'` is the Deck-wide entry; a number is a slide's index. */
export type DeckEntry = 'deck' | number

export type DeckLeaf = {
  path: string
  label: string
  /** Whether this caller may change it; otherwise it shows as a locked value. */
  editable: boolean
  value: unknown
}

export type DeckSection = { heading: string; fields: DeckLeaf[] }

const LABELS: Record<string, string> = {
  answer_key: 'Answer key',
  art_id: 'Picture',
  before_class: 'Before class',
  big_ideas: 'Big ideas',
  blocks: 'Block',
  cells: 'cell',
  cfu_about: 'Check for understanding: topic',
  check_for_understanding: 'Check for understanding',
  do: 'Do',
  do_not_show: 'Do not show',
  glance: 'At a glance',
  goals_minutes: 'Goals: minutes',
  goals_notes: 'Goals: speaker notes',
  hero: 'Cover',
  if_then: 'If… then',
  is_practical: 'Practical lesson',
  items: 'Item',
  key_words: 'Key words',
  lesson_oneliner: 'One-liner',
  lesson_title_short: 'Title',
  look_for: 'Look for',
  notes: 'Speaker notes',
  quiz_links: 'Quiz link',
  rows: 'Row',
  say: 'Say',
  science_note: 'Science note',
  so_far: 'So far',
  student_task: 'Student task',
  time_note: 'Time note',
  unit_map_minutes: 'Unit map: minutes',
  unit_map_notes: 'Unit map: speaker notes',
  unit_map_titles: 'Unit map titles',
  wait_time: 'Wait time',
  why_this_works: 'Why this works',
}

const label = (name: string) => {
  const text = LABELS[name] ?? name.replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A container (group or array) carries rows or opts out of form data; a leaf does neither. */
const isContainer = (state: FormState[string]) =>
  Array.isArray(state.rows) || state.disableFormData === true

const SLIDES = 'slides'

export const slideCount = (fields: FormState, prefix = 'spec'): number =>
  fields[`${prefix}.${SLIDES}`]?.rows?.length ?? 0

export const slideTitle = (fields: FormState, index: number, prefix = 'spec'): string =>
  String(fields[`${prefix}.${SLIDES}.${index}.title`]?.value ?? '').trim()

/** "3 · Root hair cell": the slide list's name for a slide. */
export const slideName = (fields: FormState, index: number, prefix = 'spec'): string =>
  `${index + 1} · ${slideTitle(fields, index, prefix) || 'Untitled slide'}`

/**
 * The label of a field, from its path below the entry: `blocks.1.items.0.value` reads
 * "Block 2 · Item 1". An index is shown only when its list has more than one entry.
 */
function leafLabel(fields: FormState, base: string, relative: string[]): string {
  const parts: string[] = []
  relative.forEach((part, index) => {
    if (/^\d+$/.test(part)) {
      const list = [base, ...relative.slice(0, index)].join('.')
      const owner = relative[index - 1]
      const n = Number(part) + 1
      if (owner === 'cells') parts.push(`cell ${n}`)
      else if ((fields[list]?.rows?.length ?? 0) > 1 || owner === 'rows' || owner === 'blocks') {
        parts[parts.length - 1] = `${parts.at(-1)} ${n}`
      }
    } else if (part !== 'value' && part !== 'cells') parts.push(label(part))
  })
  return parts.join(' · ')
}

/** Every visible field of one list entry, in the form's (schema) order, in its sections. */
export function entrySections(
  fields: FormState,
  entry: DeckEntry,
  admin: boolean,
  prefix = 'spec',
): DeckSection[] {
  const slides = `${prefix}.${SLIDES}.`
  const base = entry === 'deck' ? prefix : `${prefix}.${SLIDES}.${entry}`
  const sections = new Map<string, DeckLeaf[]>()
  for (const [path, state] of Object.entries(fields)) {
    if (!path.startsWith(`${base}.`) || isContainer(state)) continue
    if (entry === 'deck' && path.startsWith(slides)) continue
    const relative = path.slice(base.length + 1).split('.')
    if (relative.at(-1) === 'id') continue
    const schemaPath = deckSchemaPath(path.slice(prefix.length + 1))
    if (deckFieldAccess(schemaPath) === 'hidden') continue
    let heading: string
    let rest = relative
    if (entry === 'deck') {
      heading = label(relative[0]!)
      rest = relative.slice(1)
    } else if (relative[0] === 'notes') {
      heading = 'Speaker notes'
      rest = relative.slice(1)
    } else heading = 'On the slide'
    const restBase = [base, ...relative.slice(0, relative.length - rest.length)].join('.')
    const leaf: DeckLeaf = {
      path,
      editable: mayEditDeckField(schemaPath, admin),
      value: state.value,
      label: rest.length ? leafLabel(fields, restBase, rest) : heading,
    }
    sections.set(heading, [...(sections.get(heading) ?? []), leaf])
  }
  return [...sections].map(([heading, leaves]) => ({ heading, fields: leaves }))
}

export type PreviewBlock = { type: string; text: string; items: string[]; rows: string[][] }
export type SlidePreview = { title: string; subtitle: string; blocks: PreviewBlock[] }

// Builder text may start with an icon name ("microscope :: Look closely"); the preview shows words.
const words = (value: unknown) => String(value ?? '').replace(/^\s*[a-z0-9_]+\s*::\s*/i, '')

const count = (fields: FormState, path: string) => fields[path]?.rows?.length ?? 0

/** What the quick preview draws for an entry: the title slide for Deck-wide. */
export function slidePreview(fields: FormState, entry: DeckEntry, prefix = 'spec'): SlidePreview {
  if (entry === 'deck') {
    return {
      title: words(fields[`${prefix}.lesson_title_short`]?.value),
      subtitle: words(fields[`${prefix}.lesson_oneliner`]?.value),
      blocks: [],
    }
  }
  const slide = `${prefix}.${SLIDES}.${entry}`
  const blocks: PreviewBlock[] = []
  for (let b = 0; b < count(fields, `${slide}.blocks`); b++) {
    const block = `${slide}.blocks.${b}`
    const items: string[] = []
    for (let i = 0; i < count(fields, `${block}.items`); i++) {
      items.push(words(fields[`${block}.items.${i}.value`]?.value))
    }
    const rows: string[][] = []
    for (let r = 0; r < count(fields, `${block}.rows`); r++) {
      const cells: string[] = []
      for (let c = 0; c < count(fields, `${block}.rows.${r}.cells`); c++) {
        cells.push(words(fields[`${block}.rows.${r}.cells.${c}.value`]?.value))
      }
      rows.push(cells)
    }
    blocks.push({
      type: String(fields[`${block}.type`]?.value ?? 'text'),
      text: words(fields[`${block}.text`]?.value),
      items,
      rows,
    })
  }
  return {
    title: words(fields[`${slide}.title`]?.value),
    subtitle: words(fields[`${slide}.subtitle`]?.value),
    blocks,
  }
}
