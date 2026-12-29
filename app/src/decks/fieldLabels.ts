/**
 * The names people read for a presentation's fields and stored codes: one map for the editor, the
 * draft comparison and the messages. Client-safe, and apart from `fieldShape.ts`, which says who may change what.
 */

/** The editor's first list entry, for the parts of a presentation that are not on one slide. */
export const ABOUT_ENTRY = 'About this lesson'

const LABELS: Record<string, string> = {
  answer: 'Correct answer',
  answer_explain: 'Answer key: explain',
  answer_key: 'Answer key',
  answer_learn: 'Answer key: learn',
  answer_observe: 'Answer key: observe',
  art_id: 'Picture',
  before_class: 'Before class',
  big_ideas: 'Big ideas',
  blocks: 'Block',
  cfu: 'Check for understanding',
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
  materials_cue: 'Where the task is printed',
  notes: 'Speaker notes',
  options: 'Option',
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
  // The stored name of a list entry's own text. The editor names the entry instead.
  value: 'Text',
  vectors: 'Column vector',
  wait_time: 'Wait time',
  why_this_works: 'Why this works',
}

/** "use_later" → "Use later". */
const plainWords = (code: string): string => {
  const text = code.replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export const fieldLabel = (name: string): string => LABELS[name] ?? plainWords(name)

/**
 * The name of one entry of a list: "Block 2", "Column 3". It is numbered when the list has more than
 * one entry; blocks, rows and columns always are. A check's options are lettered, as on the slide.
 */
export function entryLabel(list: string, index: number, count: number): string {
  if (list === 'cells') return `Column ${index + 1}`
  if (count < 2 && list !== 'rows' && list !== 'blocks') return fieldLabel(list)
  return `${fieldLabel(list)} ${list === 'options' ? 'ABCD'.charAt(index) : index + 1}`
}

/**
 * An ordered note's name: its row's label, numbered when the slide has more than one item under that
 * label, in one row or in several. "SAY 1" and "SAY 2" may be in two rows both headed "SAY".
 */
export function orderedNoteName(
  rows: { label: string; items: number }[],
  row: number,
  item: number,
): string {
  const { label } = rows[row]!
  const items = (list: typeof rows) =>
    list.reduce((sum, other) => sum + (other.label === label ? other.items : 0), 0)
  return items(rows) > 1 ? `${label} ${items(rows.slice(0, row)) + item + 1}` : label
}

export type Phase = { label: string; hex: string }

// The builder's phases in vendor/config/deck_generation.yaml, in its order.
export const phases = new Map<string, Phase>([
  ['predict', { label: 'Predict', hex: '#47C6E4' }],
  ['observe', { label: 'Observe', hex: '#D7DF23' }],
  ['explain', { label: 'Explain', hex: '#CF128C' }],
  ['dqb', { label: 'Driving Question Board', hex: '#FCBA63' }],
  ['model', { label: 'Model Building', hex: '#E44145' }],
])

/** The kinds of figure the builder draws (`FAMILIES` in its `lib/figures.js`). */
const figureKinds = new Map([
  ['apparatus', 'Apparatus drawing'],
  ['atoms', 'Atom diagram'],
  ['circuit', 'Circuit diagram'],
  ['drawing', 'Line drawing'],
  ['flow', 'Flow chart'],
  ['forces', 'Force diagram'],
  ['geometry', 'Geometry drawing'],
  ['graph', 'Graph'],
  ['grid', 'Drawing on a grid'],
  ['machines', 'Machine diagram'],
  ['mammal_skulls', 'Drawing of mammal skulls'],
  ['molecule', 'Molecule diagram'],
  ['numberline', 'Number line'],
  ['periodic', 'Periodic table'],
  ['rays', 'Ray diagram'],
  ['sankey', 'Energy flow diagram'],
  ['sets', 'Venn diagram'],
  ['tree', 'Tree diagram'],
  ['waves', 'Wave diagram'],
])

/** What kind of figure a block's stored JSON draws, never the JSON itself. */
function figureKind(json: string): string {
  let family: unknown
  try {
    family = (JSON.parse(json) as { family?: unknown } | null)?.family
  } catch {
    // Not a figure the builder can read either.
  }
  return typeof family === 'string' ? (figureKinds.get(family) ?? family) : 'Figure'
}

/** Names ARES makes from words, such as a picture's: "amina_healing_finger". */
const madeOfWords = new Set(['hero.art_id', 'hero.icon', 'slides.blocks.art_id'])
/** A lesson resource's name: its phase and what it is, such as "predict.video". */
const resourceNames = new Set(['glance.resource_notes.key', 'slides.resources.value'])
const resourceKinds = new Set(['reading', 'video'])

/** A stored value in plain words. A code nobody has named yet shows as stored. */
export function plainValue(path: string, value: unknown, codes: unknown[] | undefined): string {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  const text = String(value)
  if (codes) return codes.includes(value) ? (phases.get(text)?.label ?? plainWords(text)) : text
  if (path === 'slides.blocks.figure') return figureKind(text)
  if (madeOfWords.has(path)) return /^[a-z0-9_]+$/.test(text) ? plainWords(text) : text
  if (resourceNames.has(path)) {
    const [code, kind, ...rest] = text.split('.')
    const phase = phases.get(code!)
    return phase && resourceKinds.has(kind!) && !rest.length ? `${phase.label}: ${kind}` : text
  }
  return text
}

/** Whether a presentation's minutes can be saved. */
export const isWholeMinutes = (value: unknown): boolean =>
  Number.isInteger(value) && (value as number) >= 0

/** Why minutes are refused, naming the slide, for a minutes field's path inside `spec`. */
export function minutesRefusal(path: string): string {
  const slide = /^slides\.(\d+)\./.exec(path)
  const place = slide
    ? `Slide ${Number(slide[1]) + 1}`
    : plainWords(path.replace(/[._]minutes$/, ''))
  return `${place}: Minutes must be a whole number, 0 or more.`
}

/** The editor's running total of the slides' minutes (the slides inside a presentation). */
export const minutesTotalText = (sum: number, lesson: number): string =>
  `Slides: ${sum} of ${lesson} minutes`

/** Why slides whose minutes add up to `sum` are refused for a lesson of `lesson` minutes. */
export const minutesTotalRefusal = (sum: number | string, lesson: number | string): string =>
  `The slides' minutes add up to ${sum}, but the lesson is ${lesson} minutes. Make them match.`
