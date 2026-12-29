import type { FormState } from 'payload'

import {
  entryLabel,
  fieldLabel,
  isWholeMinutes,
  minutesRefusal,
  orderedNoteName,
  phases,
  plainValue,
  type Phase,
} from '../../decks/fieldLabels'
import {
  blockFieldTakesIcon,
  deckField,
  deckFieldAccess,
  deckSchemaPath,
  iconPrefix,
  isAnswerKeyRow,
  mayEditDeckField,
} from '../../decks/fieldShape'
import { numberedSlide } from './slideNames'

/** `'deck'` is the About this lesson entry; a number is a slide's index. */
export type DeckEntry = 'deck' | number

export type DeckLeaf = {
  path: string
  label: string
  /** Whether this caller may change it; otherwise it shows as a locked value. */
  editable: boolean
  value: unknown
  /** The value in plain words, for a person to read: "Use later" for "use_later". */
  shown: string
  /** A line of help under the field. */
  hint?: string
  /** Why the value cannot be saved, for a field this caller may change. */
  error?: string
  /** A number in the schema (minutes): edited in a number box whatever it holds now. */
  numeric: boolean
  /** Builder text whose catalogued icon name the box hides and keeps. */
  takesIcon: boolean
  tab: DeckTab
  /** The list or table the field is an entry of, or its own path. */
  group: string
  /** The name shown once above every field of the group. */
  groupHeading: string
}

export type DeckSection = { heading: string; fields: DeckLeaf[] }

/** Teacher notes, Words on the slide, Details. */
export type DeckTab = 'notes' | 'words' | 'details'

export const TAB_LABELS: Record<DeckTab, string> = {
  notes: 'Teacher notes',
  words: 'Words on the slide',
  details: 'Details',
}

/** Fields under one heading: a single field, a list ("Do", three boxes) or a table's cells. */
export type DeckGroup = {
  path: string
  heading: string
  /** The stored label the heading shows (`notes.ordered`), itself one of the entry's fields. */
  headingField?: DeckLeaf
  fields: DeckLeaf[]
}

export type DeckTabSection = { heading: string; groups: DeckGroup[] }

// A list's own form entry is not a field, whatever Payload holds for it (an empty list has no rows
// and the value 0), so leaves are told apart by the schema, not by the form state.
const isLeaf = (type: string | undefined) => type != null && type !== 'array' && type !== 'object'

/** Whether a form path is a block's items or text, of a block type the builder reads icons in. */
function takesIcon(fields: FormState, path: string): boolean {
  const match = /^(.*\.blocks\.\d+)\.(?:(items)\.\d+\.value|(text))$/.exec(path)
  if (!match) return false
  return blockFieldTakesIcon(fields[`${match[1]}.type`]?.value, match[2] ? 'items' : 'text')
}

/** Builder text without the catalogued icon name it may start with. */
const withoutIcon = (value: unknown, icon: boolean) => {
  const text = String(value ?? '')
  return icon ? text.slice(iconPrefix(text).length) : text
}

export const SLIDES = 'slides'

export const slideCount = (fields: FormState, prefix = 'spec'): number =>
  fields[`${prefix}.${SLIDES}`]?.rows?.length ?? 0

const slideTitle = (fields: FormState, index: number, prefix = 'spec'): string =>
  String(fields[`${prefix}.${SLIDES}.${index}.title`]?.value ?? '').trim()

/** "3 · Root hair cell": the slide list's name for a slide. */
export const slideName = (fields: FormState, index: number, prefix = 'spec'): string =>
  numberedSlide(slideTitle(fields, index, prefix), index)

/**
 * The label of a field, from its path below the entry: `blocks.1.items.0.value` reads
 * "Block 2 · Item 1". An index is shown only when its list has more than one entry. A list whose
 * name is the section heading (About this lesson's `goals.1.value`) is named again with its
 * number: "Goals 2". Empty when nothing below the heading names the field.
 */
function leafLabel(fields: FormState, base: string, relative: string[]): string {
  const parts: string[] = []
  relative.forEach((part, index) => {
    if (/^\d+$/.test(part)) {
      const list = [base, ...relative.slice(0, index)].join('.')
      const owner = index ? relative[index - 1]! : base.split('.').at(-1)!
      const name = entryLabel(owner, Number(part), count(fields, list))
      if (index && owner !== 'cells') parts[parts.length - 1] = name
      else if (name !== fieldLabel(owner)) parts.push(name)
    } else if (part !== 'value' && part !== 'cells') parts.push(fieldLabel(part))
  })
  return parts.join(' · ')
}

/**
 * Whether the slide has a check: its part, which the spec check requires to be 1 or 2. Not the
 * question text, which may be empty in a valid spec and would hide the options and answer.
 */
const hasCheck = (fields: FormState, slide: string) =>
  [1, 2].includes(Number(fields[`${slide}.cfu.part`]?.value))

/** Whether the builder draws the slide as a check: its flag alone, with or without a stored check. */
const isCheckSlide = (fields: FormState, slide: string) =>
  fields[`${slide}.check_for_understanding`]?.value === true

export const PHASES = [...phases.values()]

/** The builder's other slide colours: its title slide (`lib/theme.js`) and check band (`build_deck.js`). */
export const TITLE_SLIDE_COLOUR = '#16202B'
export const CHECK_COLOUR = '#1F3B8C'

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
const mixed = (hex: string, target: number, share: number) =>
  `#${channels(hex)
    .map((c) => Math.round(c + (target - c) * share))
    .map((c) => c.toString(16).padStart(2, '0'))
    .join('')}`
/** The builder's own `tint` (toward white) and `shade` (toward black), `lib/theme.js`. */
const tint = (hex: string, share: number) => mixed(hex, 255, share)
const shade = (hex: string, share: number) => mixed(hex, 0, share)

/** White where it has WCAG AA contrast (4.5:1) on the colour, else black, which then always has. */
function textOn(hex: string): string {
  const [r, g, b] = channels(hex)
    .map((c) => c / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  return 1.05 / (luminance + 0.05) >= 4.5 ? '#ffffff' : '#000000'
}

/** What a phase colour gives the quick preview, mixed as the builder mixes it (`lib/blocks.js`). */
export const slideColours = (hex: string) => ({
  phase: hex,
  onPhase: textOn(hex),
  box: tint(hex, 0.8),
  line: tint(hex, 0.4),
  heading: shade(hex, 0.5),
  tableHead: shade(hex, 0.62),
})

/** Whether a field is in a CFU part-1 slide's answer-key notes row, which administrators edit. */
function inAnswerKeyRow(fields: FormState, slide: string, relative: string[]): boolean {
  if (relative[0] !== 'notes' || relative[1] !== 'ordered') return false
  const row = `${slide}.notes.ordered.${relative[2]}`
  return isAnswerKeyRow(fields[`${slide}.cfu.part`]?.value, fields[`${row}.label`]?.value)
}

/** The parts of About this lesson that are notes for the teacher, not words students see. */
const LESSON_NOTES = new Set(['goals_notes', 'unit_map_notes', 'before_class', 'do_not_show'])

/**
 * The one tab a field is in. Notes stay together, a row the person may not edit included, and so
 * does a slide's minutes with its words; any other value they may not edit is a detail.
 */
function leafTab(entry: DeckEntry, name: string, editable: boolean): DeckTab {
  if (entry === 'deck' ? LESSON_NOTES.has(name) : name === 'notes') return 'notes'
  return editable || (entry !== 'deck' && name === 'minutes') ? 'words' : 'details'
}

/** Whether a field holds text, or did when it was opened: a box being cleared stays in its place. */
const hasText = (state: FormState[string] | undefined) =>
  Boolean(state?.value || state?.initialValue)

const TIMER_HINT =
  'Minutes and the time note appear in the teacher notes. The timer on the slide is fixed by ARES.'

/**
 * Whether the builder draws a timer on the slide. It gives every check slide one, and leaves out the
 * timers of a slide whose first picture is a large one across the slide.
 */
function hasTimer(fields: FormState, slide: string): boolean {
  if (isCheckSlide(fields, slide)) return true
  for (let b = 0; b < count(fields, `${slide}.blocks`); b++) {
    const block = `${slide}.blocks.${b}`
    if (fields[`${block}.type`]?.value !== 'illustration') continue
    if (fields[`${block}.style`]?.value === 'emphasis') return false
    break
  }
  return count(fields, `${slide}.timers`) > 0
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
  const omitsArt = fields[`${prefix}.hero.omit_art`]?.value === true
  const sections = new Map<string, DeckLeaf[]>()
  for (const [path, state] of Object.entries(fields)) {
    if (!path.startsWith(`${base}.`)) continue
    if (entry === 'deck' && path.startsWith(slides)) continue
    const relative = path.slice(base.length + 1).split('.')
    const schemaPath = deckSchemaPath(path.slice(prefix.length + 1))
    const { type, codes } = deckField(schemaPath)
    if (!isLeaf(type) || deckFieldAccess(schemaPath) === 'hidden') continue
    // A title slide without a picture has no cover fields to show or fill in (issue 1277).
    if (entry === 'deck' && relative[0] === 'hero' && (omitsArt || relative[1] === 'omit_art'))
      continue
    // Most slides have no cue.
    if (relative[0] === 'materials_cue' && !state.value) continue
    // Only a check has a topic, though every slide has the field.
    if (relative[0] === 'cfu_about' && !hasText(state) && !isCheckSlide(fields, base)) continue
    // The builder draws a table's rows, not its text.
    if (
      relative[0] === 'blocks' &&
      relative[2] === 'text' &&
      !hasText(state) &&
      fields[path.replace(/text$/, 'type')]?.value === 'table'
    )
      continue
    // Every slide has the group; only a CFU slide has a check in it.
    if (relative[0] === 'cfu' && !hasCheck(fields, base)) continue
    // A CFU slide's notes in their fixed order are the only notes the builders read (issue 712).
    if (
      relative[0] === 'notes' &&
      relative[1] !== 'ordered' &&
      count(fields, `${base}.notes.ordered`)
    )
      continue
    let heading: string
    let rest = relative
    if (entry === 'deck' && relative[0] === 'goals_caption') {
      heading = 'Goals'
    } else if (entry === 'deck') {
      heading = fieldLabel(relative[0]!)
      rest = relative.slice(1)
    } else if (relative[0] === 'notes') {
      heading = fieldLabel('notes')
      rest = relative.slice(1)
    } else if (relative[0] === 'cfu') {
      heading = fieldLabel('cfu')
      rest = relative.slice(1)
    } else heading = 'On the slide'
    const restBase = [base, ...relative.slice(0, relative.length - rest.length)].join('.')
    const nameOf = (parts: string[]) =>
      (parts.length && leafLabel(fields, restBase, parts)) || heading
    let name = nameOf(rest)
    let group = path
    let groupHeading = name
    const ordered = /^(.*\.notes\.ordered\.\d+)\.(?:label$|items\.(\d+)\.)/.exec(path)
    const table = /^(.*\.blocks\.\d+)\.rows\.\d+\.cells\.\d+\.value$/.exec(path)
    if (ordered) {
      // A check slide's notes are named by their row's own label, such as "LOOK FOR".
      group = ordered[1]!
      groupHeading = String(fields[`${group}.label`]?.value ?? '').trim() || name
      if (ordered[2]) {
        const rows = Array.from({ length: count(fields, `${base}.notes.ordered`) }, (_, r) => {
          const row = `${base}.notes.ordered.${r}`
          return {
            label: String(fields[`${row}.label`]?.value ?? '').trim(),
            items: count(fields, `${row}.items`),
          }
        })
        name = orderedNoteName(rows, Number(relative[2]), Number(ordered[2])) || name
      }
    } else if (table) {
      group = `${table[1]}.rows`
      groupHeading = `${nameOf(rest.slice(0, -5))} · Table`
    } else if (/\.\d+\.value$/.test(path)) {
      group = path.replace(/\.\d+\.value$/, '')
      groupHeading = nameOf(rest.slice(0, -2))
      if (count(fields, group) > 1) groupHeading = groupHeading.replace(/ Item$/, ' Items')
    }
    const editable =
      mayEditDeckField(schemaPath, admin) && (admin || !inAnswerKeyRow(fields, base, relative))
    const numeric = type === 'integer' || type === 'number'
    const icon = takesIcon(fields, path)
    const leaf: DeckLeaf = {
      path,
      editable,
      value: state.value,
      shown: plainValue(schemaPath, icon ? withoutIcon(state.value, icon) : state.value, codes),
      ...(relative[0] === 'minutes' && hasTimer(fields, base) ? { hint: TIMER_HINT } : {}),
      ...(numeric && editable && !isWholeMinutes(state.value)
        ? { error: minutesRefusal(path.slice(prefix.length + 1)) }
        : {}),
      numeric,
      takesIcon: icon,
      label: name,
      tab: leafTab(entry, relative[0]!, editable),
      group,
      groupHeading,
    }
    sections.set(heading, [...(sections.get(heading) ?? []), leaf])
  }
  return [...sections].map(([heading, leaves]) => ({ heading, fields: leaves }))
}

/** An entry's fields in the editor's three tabs, those of one list, table or notes row together. */
export function entryTabs(
  fields: FormState,
  entry: DeckEntry,
  admin: boolean,
  prefix = 'spec',
): Record<DeckTab, DeckTabSection[]> {
  const tabs: Record<DeckTab, DeckTabSection[]> = { notes: [], words: [], details: [] }
  for (const { heading, fields: leaves } of entrySections(fields, entry, admin, prefix)) {
    for (const leaf of leaves) {
      const sections = tabs[leaf.tab]
      let section = sections.find((other) => other.heading === heading)
      if (!section) sections.push((section = { heading, groups: [] }))
      let group = section.groups.find(({ path }) => path === leaf.group)
      if (!group) {
        section.groups.push((group = { path: leaf.group, heading: leaf.groupHeading, fields: [] }))
      }
      if (leaf.path === `${leaf.group}.label`) group.headingField = leaf
      else group.fields.push(leaf)
    }
  }
  return tabs
}

/** The name above a group's fields: a single field's own name, or the list's or notes row's. */
export const groupName = ({ fields, heading, headingField }: DeckGroup): string =>
  fields.length === 1 && !headingField ? fields[0]!.label : heading

/** A table block's cells by row and column; null when the group is not a table. */
export function tableRows({ fields }: DeckGroup): DeckLeaf[][] | null {
  if (!fields[0]?.path.includes('.cells.')) return null
  const sparse: DeckLeaf[][] = []
  for (const leaf of fields) {
    const [row, column] = leaf.path.match(/\d+/g)!.slice(-2).map(Number)
    ;(sparse[row!] ??= [])[column!] = leaf
  }
  // A row without cells has no fields. It keeps its place, so the other rows keep their numbers.
  return Array.from(sparse, (row) => row ?? [])
}

/** A paragraph, or a run of `- ` lines drawn as one bulleted list (the prose grammar). */
export type ProsePart = { list: false; text: string } | { list: true; items: string[] }

export function proseParts(text: string): ProsePart[] {
  const parts: ProsePart[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const bullet = /^\s*- (.*)$/.exec(line)
    const last = parts.at(-1)
    if (!bullet) parts.push({ list: false, text: line })
    else if (last?.list) last.items.push(bullet[1]!)
    else parts.push({ list: true, items: [bullet[1]!] })
  }
  return parts
}

type PreviewBlock = {
  type: string
  style: string
  text: ProsePart[]
  items: string[]
  rows: string[][]
  /** The art id of an illustration's picture. */
  artId?: string
}
/** A check slide's question, and its four options on part 1 only, as the builder draws it. */
type PreviewCheck = { part: number; question: string; options: string[] }
export type SlidePreview = {
  /** The title slide, for About this lesson. */
  isTitle: boolean
  title: string
  subtitle: string
  /** Undefined for the title slide. */
  phase?: Phase
  /** On a slide the builder draws with its STOP band, with or without a stored check. */
  check?: PreviewCheck
  /** The title slide's picture; undefined for a slide, and for a title slide without one. */
  hero?: { artId: string; alt: string }
  blocks: PreviewBlock[]
}

const words = (value: unknown) => String(value ?? '')

const count = (fields: FormState, path: string) => fields[path]?.rows?.length ?? 0

/** The check as the builder's `cfuSlide` reads it: anything but part 2 has the four options. */
function previewCheck(fields: FormState, slide: string, blocks: PreviewBlock[]): PreviewCheck {
  const question = words(fields[`${slide}.cfu.question`]?.value)
  if (Number(fields[`${slide}.cfu.part`]?.value) === 2) return { part: 2, question, options: [] }
  // A check still to be written says so in its first text block.
  const first = blocks.find(({ type }) => type === 'text')?.text[0]
  const unwritten = !question && first?.list === false && /^PLACEHOLDER CFU/i.test(first.text)
  const options = [0, 1, 2, 3].map((o) =>
    unwritten ? '[answer option]' : words(fields[`${slide}.cfu.options.${o}.value`]?.value),
  )
  return { part: 1, question, options }
}

/**
 * What the quick preview and the thumbnails draw for an entry: the title slide for About this
 * lesson.
 */
export function slidePreview(fields: FormState, entry: DeckEntry, prefix = 'spec'): SlidePreview {
  if (entry === 'deck') {
    return {
      isTitle: true,
      title: words(fields[`${prefix}.lesson_title_short`]?.value),
      subtitle: words(fields[`${prefix}.lesson_oneliner`]?.value),
      ...(fields[`${prefix}.hero.omit_art`]?.value === true
        ? {}
        : {
            hero: {
              artId: words(fields[`${prefix}.hero.art_id`]?.value),
              alt: words(fields[`${prefix}.hero.alt`]?.value),
            },
          }),
      blocks: [],
    }
  }
  const slide = `${prefix}.${SLIDES}.${entry}`
  const blocks: PreviewBlock[] = []
  for (let b = 0; b < count(fields, `${slide}.blocks`); b++) {
    const block = `${slide}.blocks.${b}`
    const type = String(fields[`${block}.type`]?.value ?? 'text')
    const items: string[] = []
    for (let i = 0; i < count(fields, `${block}.items`); i++) {
      const item = fields[`${block}.items.${i}.value`]?.value
      items.push(withoutIcon(item, blockFieldTakesIcon(type, 'items')))
    }
    const rows: string[][] = []
    for (let r = 0; r < count(fields, `${block}.rows`); r++) {
      const cells: string[] = []
      for (let c = 0; c < count(fields, `${block}.rows.${r}.cells`); c++) {
        cells.push(words(fields[`${block}.rows.${r}.cells.${c}.value`]?.value))
      }
      rows.push(cells)
    }
    const artId = fields[`${block}.art_id`]?.value
    blocks.push({
      type,
      style: String(fields[`${block}.style`]?.value ?? 'normal'),
      ...(artId ? { artId: String(artId) } : {}),
      text: proseParts(
        withoutIcon(fields[`${block}.text`]?.value, blockFieldTakesIcon(type, 'text')),
      ),
      items,
      rows,
    })
  }
  return {
    isTitle: false,
    title: slideTitle(fields, entry, prefix),
    subtitle: words(fields[`${slide}.subtitle`]?.value),
    phase: phases.get(String(fields[`${slide}.phase`]?.value ?? '')),
    ...(isCheckSlide(fields, slide) ? { check: previewCheck(fields, slide, blocks) } : {}),
    blocks,
  }
}
