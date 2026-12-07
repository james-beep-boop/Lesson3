import type { Schema } from '../ingest/contract'
import { deckSchemaNode } from './spec'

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
])
const systemFields = new Set([
  'build_log',
  'figure_coverage',
  'hero.prompt',
  'slides.blocks.art_prompt',
])

const notesLeaf = (path: string) => /(?:^|\.)(?:notes|\w+_notes)\.(.+)$/.exec(path)?.[1]

export function visibility(path: string): Visibility {
  if (systemFields.has(path)) return 'system'
  const leaf = notesLeaf(path)
  return prose.has(path) || (leaf != null && notesProse.has(leaf)) ? 'prose' : 'structure'
}

/** The structure values an administrator may still change (owner decision 2026-12-07). */
const adminFields = new Set([
  'slides.minutes',
  'unit_map_minutes',
  'goals_minutes',
  'safety.minutes',
])

/**
 * Who may change a presentation field (SPEC §5, owner decision 2026-12-07). Words are for everyone
 * with editing access; answer keys and the listed minutes are for administrators; everything else
 * is fixed for every role, because structure only arrives from ARES. No role may add, remove or
 * reorder an array entry. Lesson plans do not use this.
 */
export function deckFieldAccess(path: string): 'everyone' | 'admin' | 'nobody' | 'hidden' {
  const role = visibility(path)
  if (role === 'system') return 'hidden'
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

export function nativeProperties(schema: Schema, path: string): Record<string, Schema> {
  const properties = deckSchemaNode(schema).properties ?? {}
  return path === blocksPath
    ? { ...properties, art_id: stringNode, art_prompt: stringNode }
    : properties
}
