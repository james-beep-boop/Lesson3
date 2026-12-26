import type { Schema } from '../ingest/contract'
import { deckSchemaNode, deckSpecSchema } from './spec'
import icons from './vendor/generators/presentations/assets/emoji/catalogue.json'

type Visibility = 'prose' | 'structure' | 'system'

export const blocksPath = 'slides.blocks'
const prose = new Set([
  'lesson_title_short',
  'lesson_oneliner',
  'purpose.value',
  'before_class.value',
  'do_not_show.value',
  'so_far',
  'unit_map_titles.value',
  'goals.value',
  'goals_caption',
  'key_words.word',
  'key_words.definition',
  'hero.alt',
  'slides.title',
  'slides.subtitle',
  'slides.cfu_about',
  'slides.time_note',
  'slides.blocks.text',
  'slides.blocks.items.value',
  'slides.blocks.rows.cells.value',
  'safety.title',
  'safety.rules.value',
  'glance.rows.what',
  'glance.big_ideas.value',
  'glance.materials.value',
  'glance.fallback',
  'glance.resource_notes.note',
  'summary.observe_prompt',
  'summary.learn_prompt',
  'summary.explain_prompt',
  'summary.next_lesson',
  'summary.reflection.value',
])
const notesProse = new Set([
  'do.value',
  'say.value',
  'wait_time',
  'look_for.value',
  'if_then.value',
  'why_this_works',
  'science_note',
  'ordered.items.value',
])
/** A system field's whole subtree is system too (`slides.cfu.question`). */
const systemFields = new Set([
  'unitId',
  'lessonId',
  'documents',
  'cfu_expected',
  'cfu_expected_listed',
  'cfu_held',
  'exit_ticket',
  'slides.cfu_id',
  'slides.cfu',
  'build_log',
  'figure_coverage',
  'hero.prompt',
  'slides.blocks.art_prompt',
  'slides.blocks.vectors_listed',
  'summary.teacher_only',
])

/**
 * The parts of a CFU slide's check the editor reads (issue 718): the question, options and answer it
 * shows as locked values, and the part, which decides how the quick preview draws the slide and
 * which notes rows hold the answer key. They are still system fields, fixed for every role: a save
 * that changes one is refused (`aresOwnedField`). The rest of `slides.cfu` stays out of the form.
 */
const cfuShown = ['slides.cfu.question', 'slides.cfu.options', 'slides.cfu.answer']
const cfuRead = [...cfuShown, 'slides.cfu.part']
const within = (path: string, fields: string[]) =>
  fields.some((field) => path === field || path.startsWith(`${field}.`))

/** Whether the editor's form holds this system field, or a group holding one (`slides.cfu`). */
export const editorReads = (path: string): boolean =>
  within(path, cfuRead) || cfuRead.some((field) => field.startsWith(`${path}.`))

/**
 * The rows of a CFU part-1 slide's ordered notes that hold its answer key (issue 718): LOOK FOR has
 * the correct answer and WHAT EACH WRONG ANSWER MEANS the reading of each wrong one. Only an
 * administrator changes them, as with every other answer key. Told by the row's fixed label, which
 * no role can change, and the slide's part; part 2's rows stay everyone's.
 */
const answerKeyLabels = new Set(['LOOK FOR', 'WHAT EACH WRONG ANSWER MEANS'])
export const isAnswerKeyRow = (part: unknown, label: unknown): boolean =>
  Number(part) === 1 &&
  answerKeyLabels.has(
    String(label ?? '')
      .trim()
      .toUpperCase(),
  )

const notesLeaf = (path: string) => /(?:^|\.)(?:notes|\w+_notes)\.(.+)$/.exec(path)?.[1]

export function visibility(path: string): Visibility {
  for (let at = path; at; at = at.slice(0, Math.max(0, at.lastIndexOf('.')))) {
    if (systemFields.has(at)) return 'system'
  }
  const leaf = notesLeaf(path)
  return prose.has(path) || (leaf != null && notesProse.has(leaf)) ? 'prose' : 'structure'
}

/**
 * The structure values an administrator may still change (owner decision 2026-12-07), beside every
 * notes group's answer key. The Summary's answer key is `answer_observe`, `answer_learn` and
 * `answer_explain`: the builder writes those into the Summary's notes in place of
 * `summary.notes.answer_key`, which it never shows and so is hidden here.
 */
const adminFields = new Set([
  'slides.minutes',
  'unit_map_minutes',
  'goals_minutes',
  'safety.minutes',
  'summary.answer_observe',
  'summary.answer_learn',
  'summary.answer_explain',
])
const unusedFields = new Set(['summary.notes.answer_key.value'])

/**
 * Who may change a presentation field (SPEC §5, owner decision 2026-12-07). Words are for everyone
 * with editing access; answer keys and the listed minutes are for administrators; everything else
 * is fixed for every role, because structure only arrives from ARES. System fields are hidden, apart
 * from a CFU slide's question, options and answer, shown fixed (issue 718). No role may add, remove
 * or reorder an array entry. A CFU part-1 slide's answer-key notes rows are for administrators too
 * ({@link isAnswerKeyRow}): that depends on the row, so it is not in this path rule. Lesson plans do
 * not use this.
 */
export function deckFieldAccess(path: string): 'everyone' | 'admin' | 'nobody' | 'hidden' {
  const role = visibility(path)
  if (role === 'system') return within(path, cfuShown) ? 'nobody' : 'hidden'
  if (unusedFields.has(path)) return 'hidden'
  if (role === 'prose') return 'everyone'
  return adminFields.has(path) || notesLeaf(path) === 'answer_key.value' ? 'admin' : 'nobody'
}

export const mayEditDeckField = (path: string, admin: boolean): boolean => {
  const access = deckFieldAccess(path)
  return access === 'everyone' || (admin && access === 'admin')
}

/** `slides.notes.say.value` for `slides.2.notes.say.0.value` (a path inside `spec`). */
export const deckSchemaPath = (path: string): string =>
  path
    .split('.')
    .filter((part) => !/^\d+$/.test(part))
    .join('.')

/** "Slide 3 › blocks 2 › type" for `slides.2.blocks.1.type`, for messages people read. */
export function describeDeckPath(path: string): string {
  const parts = path.split('.')
  const out: string[] = []
  parts.forEach((part, index) => {
    if (/^\d+$/.test(part)) {
      const owner = parts[index - 1]
      const n = Number(part) + 1
      if (owner === 'cells') out.push(`cell ${n}`)
      else out[out.length - 1] = owner === 'slides' ? `Slide ${n}` : `${out.at(-1)} ${n}`
    } else if (part !== 'value' && part !== 'cells') out.push(part.replace(/_/g, ' '))
  })
  return out.join(' › ')
}

export function rowSchema(items: Schema): { name?: string; schema: Schema } {
  const node = deckSchemaNode(items)
  if (node.type === 'object') return { schema: node }
  const name = node.type === 'array' ? 'cells' : 'value'
  return { name, schema: { type: 'object', properties: { [name]: node }, required: [name] } }
}

/** Payload reserves `id` for its own array row identity. */
export const nativeName = (key: string) => (key === 'id' ? 'figure_id' : key)
const stringNode: Schema = { type: 'string' }

/** A CFU slide's notes in their fixed order: `[label, lines]` pairs in the spec (`spec.ts`). */
export const orderedNotesPath = 'slides.notes.ordered'
/** The same pairs as stored rows, `{ label, items }`, since a stored row cannot be a pair. */
export const orderedNotesRows: Schema = {
  type: 'array',
  items: {
    type: 'object',
    properties: { label: stringNode, items: { type: 'array', items: stringNode } },
    required: ['label', 'items'],
    additionalProperties: false,
  },
}

/**
 * Stored only, beside the spec's fields: whether the spec listed `cfu_expected`, even empty. The
 * builder turns quiz links off for a spec that lists it, and stored rows cannot tell an empty list
 * from none (issue 712).
 */
export const cfuListedKey = 'cfu_expected_listed'
/** The same for a block's `vectors` (issue 1277), so a list ARES sent empty reads back empty. */
export const vectorsListedKey = 'vectors_listed'

export function nativeProperties(schema: Schema, path: string): Record<string, Schema> {
  const properties = deckSchemaNode(schema).properties ?? {}
  if (schema === deckSpecSchema) return { ...properties, [cfuListedKey]: { type: 'boolean' } }
  if (path === blocksPath) {
    return {
      ...properties,
      art_id: stringNode,
      art_prompt: stringNode,
      [vectorsListedKey]: { type: 'boolean' },
    }
  }
  if (`${path}.ordered` === orderedNotesPath && properties.ordered) {
    return { ...properties, ordered: orderedNotesRows }
  }
  return properties
}

/**
 * A stored field inside `spec`, from its schema path: its type (`slides.minutes` → `integer`,
 * `slides.notes.answer_key` → `array`) and, for a field that holds one of a fixed list of codes, the
 * list. Empty for a path the schema does not have.
 */
export function deckField(path: string): { type?: string; codes?: unknown[] } {
  let node: Schema = deckSpecSchema
  let at = ''
  for (const part of path.split('.')) {
    let parent = deckSchemaNode(node)
    if (parent.type === 'array') parent = rowSchema(parent.items!).schema
    const entry = Object.entries(nativeProperties(parent, at)).find(
      ([key]) => nativeName(key) === part,
    )
    if (!entry) return {}
    at = at ? `${at}.${entry[0]}` : entry[0]
    node = entry[1]
  }
  const { type, enum: codes } = deckSchemaNode(node)
  return { type: Array.isArray(type) ? type.find((name) => name !== 'null') : type, codes }
}

/**
 * The icon name in front of builder text ("people :: Turn to your partner" → "people :: "), or ''.
 * Only a catalogued name counts, as in the builder's `parseIcon` (vendor `lib/icons.js`); anything
 * else before `::` is words, such as a column heading ("Claim :: Which cell is it?").
 */
export function iconPrefix(value: unknown): string {
  if (typeof value !== 'string') return ''
  const match = /^\s*([a-z0-9_]+)\s*::\s*/.exec(value)
  return match && Object.hasOwn(icons, match[1]!) ? match[0] : ''
}

/** The block fields the builder reads an icon from: list items of these types, a callout's text. */
const iconItemBlocks = new Set(['bullets', 'numbered', 'tiles', 'columns'])
export const blockFieldTakesIcon = (blockType: unknown, field: 'items' | 'text'): boolean =>
  field === 'items' ? iconItemBlocks.has(String(blockType)) : blockType === 'callout'
