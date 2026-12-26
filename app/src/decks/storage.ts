import type { Field } from 'payload'

import { canEditProse, canEditStructure, systemOnly } from '../access/bundle'
import {
  guardRowOrder,
  submittedGroup,
  type FieldSplitDoc,
  type FieldSplitPolicy,
} from '../hooks/fieldSplit'
import type { Schema } from '../ingest/contract'
import { isObject } from '../ingest/resourceLinks'
import { canonicalJson } from '../lib/canonicalJson'
import type { DeckVersion } from '../payload-types'
import { deckAidsStorageSchema } from './aids'
import { aresOwnedField, deckLinkChangeMessage, storedValueChanged } from './linkCheck'
import { deckSchemaNode, deckSpecErrors, deckSpecSchema, withoutDeckIds } from './spec'
import { isWholeMinutes, minutesRefusal } from './fieldLabels'
import {
  blockFieldTakesIcon,
  blocksPath,
  cfuListedKey,
  deckFieldAccess,
  describeDeckPath,
  editorReads,
  iconPrefix,
  isAnswerKeyRow,
  mayEditDeckField,
  nativeName,
  nativeProperties,
  orderedNotesPath,
  orderedNotesRows,
  rowSchema,
  vectorsListedKey,
  visibility,
} from './fieldShape'

type Doc = FieldSplitDoc

function nativeFields(schema: Schema, parent = '', system = false): Field[] {
  return Object.entries(nativeProperties(schema, parent)).map(([key, unresolved]): Field => {
    const name = nativeName(key)
    const path = parent ? `${parent}.${key}` : key
    const node = deckSchemaNode(unresolved)
    const role = system ? 'system' : visibility(path)
    const hidden =
      role === 'system' && (system || !editorReads(path))
        ? {
            // Payload otherwise puts an empty array back after denying read access.
            hidden: true,
            admin: { hidden: true },
            access: { read: systemOnly, create: systemOnly, update: systemOnly },
          }
        : {}
    if (node.type === 'array') {
      return {
        name,
        type: 'array',
        ...(path === 'slides' ? { labels: { singular: 'Slide', plural: 'Slides' } } : {}),
        admin: { initCollapsed: true },
        fields: nativeFields(rowSchema(node.items!).schema, path, system),
        ...hidden,
      }
    }
    if (node.type === 'object') {
      return { name, type: 'group', fields: nativeFields(node, path, system), ...hidden }
    }
    const access = deckFieldAccess(path)
    const field = {
      name,
      // The editor's hint only: saves go through `deckFieldSplit`, which is the rule.
      access: {
        update:
          access === 'everyone' ? canEditProse : access === 'admin' ? canEditStructure : systemOnly,
      },
      ...hidden,
    }
    if (node.enum) return { ...field, type: 'select', options: node.enum.map(String) }
    if (node.type === 'integer') return { ...field, type: 'number' }
    if (node.type === 'boolean') return { ...field, type: 'checkbox' }
    if (node.type !== 'string') throw new Error(`Cannot store deck field ${path}: ${node.type}`)
    if (role === 'structure') return { ...field, type: 'text' }
    return { ...field, type: 'textarea' }
  })
}

export const deckSpecFields = nativeFields(deckSpecSchema)
export const deckAidsFields = nativeFields(
  {
    properties: {
      aids: deckAidsStorageSchema.properties!.aids,
      aidsUnitId: deckAidsStorageSchema.properties!.unitId,
      aidsLessonId: deckAidsStorageSchema.properties!.lessonId,
      aidsNoAidReason: deckAidsStorageSchema.properties!.no_aid_reason,
      aidsLayout: { type: 'string' },
    },
  },
  '',
  true,
)

/** Translate primitive arrays and packed illustration fields to and from native rows. */
function translate(
  value: unknown,
  schema: Schema,
  direction: 'store' | 'read',
  path = '',
): unknown {
  const node = deckSchemaNode(schema)
  if (node.type === 'array' && Array.isArray(value)) {
    const { name, schema: row } = rowSchema(node.items!)
    return value.map((item) => {
      if (direction === 'store') {
        return translate(name ? { [name]: item } : item, row, direction, path)
      }
      const decoded = translate(item, row, direction, path)
      return name && isObject(decoded) ? decoded[name] : decoded
    })
  }
  if (node.type !== 'object' || !isObject(value)) return value

  // A title slide without a picture reads back as `omit_art` alone, not with four empty fields.
  const omitsArt = direction === 'read' && path === 'hero' && value.omit_art === true
  const out: Doc = {}
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    const storedKey = nativeName(key)
    const required = node.required?.includes(key)
    const childPath = path ? `${path}.${key}` : key
    const childNode = deckSchemaNode(child)
    let raw = value[direction === 'store' ? key : storedKey]
    if (omitsArt && blank(raw) === null) continue
    if (direction === 'read') {
      if (childNode.type === 'array' && (raw === 0 || raw == null)) raw = []
      if (!required && (raw == null || (Array.isArray(raw) && !raw.length))) continue
      if (required && childNode.type === 'string' && !childNode.enum && raw == null) raw = ''
      // A stored group always comes back, its fields empty when the spec had no such group.
      if (!required && childNode.type === 'object' && !hasStoredValue(raw)) continue
    }
    if (raw !== undefined) {
      out[direction === 'store' ? storedKey : key] =
        childPath === orderedNotesPath && Array.isArray(raw)
          ? translateOrderedNotes(raw, direction)
          : translate(raw, child, direction, childPath)
    }
  }

  if (path === blocksPath) {
    if (direction === 'store') {
      if (Array.isArray(value.vectors)) out[vectorsListedKey] = true
    } else if (value[vectorsListedKey] === true) out.vectors ??= []
  }
  if (path === blocksPath && value.type === 'illustration') {
    if (direction === 'store') {
      const [artId, prompt] = value.items as string[]
      out.items = []
      out.art_id = artId
      if (prompt !== undefined) out.art_prompt = prompt
    } else {
      out.items = value.art_prompt == null ? [value.art_id] : [value.art_id, value.art_prompt]
    }
  }
  return out
}

const hasStoredValue = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.length > 0
    : isObject(value)
      ? Object.entries(value).some(([key, child]) => key !== 'id' && hasStoredValue(child))
      : value != null

/** `[label, lines]` pairs in a spec; `{ label, items }` rows when stored. */
function translateOrderedNotes(value: unknown[], direction: 'store' | 'read'): unknown {
  if (direction === 'store') {
    const rows = value.map((pair) => {
      const [label, items] = pair as [unknown, unknown]
      return { label, items }
    })
    return translate(rows, orderedNotesRows, 'store', orderedNotesPath)
  }
  const rows = translate(value, orderedNotesRows, 'read', orderedNotesPath) as Doc[]
  return rows.map((row) => [row.label, row.items])
}

export function storeDeckSpec(spec: Record<string, unknown>): Doc {
  const stored = translate(spec, deckSpecSchema, 'store') as Doc
  return Array.isArray(spec.cfu_expected) ? { ...stored, [cfuListedKey]: true } : stored
}

export function readDeckSpec(spec: unknown): unknown {
  const read = translate(spec, deckSpecSchema, 'read')
  // An empty `cfu_expected` still turns the deck's quiz links off (`cfuListedKey`).
  if (isObject(spec) && spec[cfuListedKey] === true && isObject(read) && !read.cfu_expected) {
    return { ...read, cfu_expected: [] }
  }
  return read
}

export function storeDeckAids(aids: Doc): Doc {
  const {
    unitId,
    lessonId,
    no_aid_reason: noAidReason,
    ...content
  } = translate(mapAidSections(aids, packDrawings), deckAidsStorageSchema, 'store') as Doc
  return {
    ...content,
    ...(unitId === undefined ? {} : { aidsUnitId: unitId }),
    ...(lessonId === undefined ? {} : { aidsLessonId: lessonId }),
    ...(noAidReason === undefined ? {} : { aidsNoAidReason: noAidReason }),
    // Only keys and array layout. Native rows supply the values, and figure JSON keeps its own keys.
    aidsLayout: JSON.stringify(aids, (key, value: unknown) =>
      key !== 'figure' && (isObject(value) || Array.isArray(value)) ? value : null,
    ),
  }
}

/** The native rows in their comparison form, including rows saved before uploads recorded layout. */
export const readDeckAids = (rows: unknown): Doc =>
  mapAidSections(translate({ aids: rows }, deckAidsStorageSchema, 'read') as Doc, unpackDrawings)

/** The full ARES handout file. Old versions have no layout and read in native field order. */
export function readDeckAidsFile(
  content:
    | Doc
    | Pick<DeckVersion, 'aids' | 'aidsUnitId' | 'aidsLessonId' | 'aidsNoAidReason' | 'aidsLayout'>,
): Doc {
  const file = {
    ...readDeckAids(content.aids),
    ...(content.aidsUnitId == null ? {} : { unitId: content.aidsUnitId }),
    ...(content.aidsLessonId == null ? {} : { lessonId: content.aidsLessonId }),
    ...(content.aidsNoAidReason == null ? {} : { no_aid_reason: content.aidsNoAidReason }),
  }
  return typeof content.aidsLayout === 'string'
    ? (restoreAidsLayout(file, JSON.parse(content.aidsLayout)) as Doc)
    : file
}

function restoreAidsLayout(value: unknown, layout: unknown): unknown {
  if (Array.isArray(layout)) {
    return Array.isArray(value)
      ? value.map((item, index) => restoreAidsLayout(item, layout[index]))
      : []
  }
  if (isObject(layout) && isObject(value)) {
    const ordered = Object.fromEntries(
      Object.entries(layout).map(([key, child]) => [key, restoreAidsLayout(value[key], child)]),
    )
    // A later upload can add the ID to an existing row without changing its handout content.
    if (Object.hasOwn(value, 'documentId') && !Object.hasOwn(ordered, 'documentId')) {
      ordered.documentId = value.documentId
    }
    return ordered
  }
  return value
}

type AidSection = Doc & { table?: unknown[][]; cards?: unknown[] }

function mapAidSections(file: Doc, convert: (section: AidSection) => Doc): Doc {
  const rows = file.aids as (Doc & { sections: AidSection[] })[] | undefined
  if (!Array.isArray(rows)) return file
  return { ...file, aids: rows.map((aid) => ({ ...aid, sections: aid.sections.map(convert) })) }
}

function packDrawings(section: AidSection): Doc {
  const pack = (item: unknown) =>
    isObject(item) ? { value: item.text, figure: JSON.stringify(item.figure) } : { value: item }
  return {
    ...section,
    ...(section.figure === undefined ? {} : { figure: JSON.stringify(section.figure) }),
    ...(section.table ? { table: section.table.map((row) => row.map(pack)) } : {}),
    ...(section.cards ? { cards: section.cards.map(pack) } : {}),
  }
}

function unpackDrawings(section: AidSection): Doc {
  const cell = (item: unknown) => {
    const { value, figure } = item as Doc
    return typeof figure === 'string' ? { figure: JSON.parse(figure) } : (value ?? '')
  }
  const card = (item: unknown) => {
    const { value, figure } = item as Doc
    return typeof figure === 'string'
      ? { text: value ?? '', figure: JSON.parse(figure) }
      : (value ?? '')
  }
  return {
    ...section,
    ...(typeof section.figure === 'string' ? { figure: JSON.parse(section.figure) } : {}),
    ...(section.table ? { table: section.table.map((row) => row.map(cell)) } : {}),
    ...(section.cards ? { cards: section.cards.map(card) } : {}),
  }
}

export function comparableDeckContent(content: Doc): string {
  const spec = readDeckSpec(content.spec)
  return canonicalJson({
    spec: isObject(spec) ? withoutDeckIds(spec) : spec,
    ...withoutDeckIds(readDeckAids(content.aids)),
  })
}

export function deckFieldErrors(
  content: Record<string, unknown>,
): { message: string; path: string }[] {
  return deckSpecErrors(readDeckSpec(content.spec)).map((message) => ({ path: 'spec', message }))
}

/** Merge a partial submission and retain system fields from the corresponding stored row. */
function prepareGroup(
  data: Doc,
  source: Doc,
  schema: Schema,
  authenticated: boolean,
  path = '',
): Doc {
  const out: Doc = {}
  for (const [key, child] of Object.entries(nativeProperties(schema, path))) {
    const name = nativeName(key)
    const childPath = path ? `${path}.${key}` : key
    const node = deckSchemaNode(child)
    let value = name in data ? data[name] : source[name]
    // The editor holds part of a CFU slide's check (`editorReads`): it is completed from the stored
    // row here, the parts sent kept as sent for `restrict` to compare.
    if (authenticated && visibility(childPath) === 'system' && !editorReads(childPath)) {
      // A sent value of a field only ARES may change is left for `restrict`, which refuses it when
      // it differs; it is never stored. Every other system field keeps its stored value.
      if (!aresOwnedField(childPath)) value = source[name]
    } else if (node.type === 'object' && isObject(value)) {
      value = prepareGroup(value, asDoc(source[name]), node, authenticated, childPath)
    } else if (node.type === 'array') {
      if (value === 0) value = []
      if (Array.isArray(value)) {
        const previous = Array.isArray(source[name]) ? (source[name] as Doc[]) : []
        const byId = new Map(previous.map((row) => [row.id, row]))
        value = value.map((row: unknown) => {
          if (!isObject(row)) return row
          return {
            ...prepareGroup(
              row,
              byId.get(row.id as Doc['id']) ?? {},
              rowSchema(node.items!).schema,
              authenticated,
              childPath,
            ),
            id: row.id,
          }
        })
      }
    }
    if (value !== undefined) out[name] = value
  }
  return out
}

const asDoc = (value: unknown): Doc => (isObject(value) ? value : {})

const blank = (value: unknown) => (value == null || value === '' || value === false ? null : value)

const ROWS_FIXED =
  "can't be added to, removed from or reordered. A presentation's structure comes only from ARES."
const UNUSED_NOTES =
  "isn't used: this slide's speaker notes are in their fixed order. Change the words there."
const MALFORMED = 'This save is not in the form the editor sends. Reload the page and try again.'

/**
 * Where the overlay is: the CFU part of the slide it is in, and the label of the answer-key notes
 * row it is in ({@link isAnswerKeyRow}), whose words only an administrator changes.
 */
type Within = { part?: unknown; answerKey?: string }

/**
 * The source with only the fields this role may change taken from the submission (SPEC §5, owner
 * decision 2026-12-07). Every array keeps its rows, in order, for every role. A changed value the
 * role may not edit is refused by name rather than quietly put back, so a hand-made request cannot
 * believe it saved something. System fields stay as stored, as `prepare` already left them.
 */
function overlayDeckEdits(
  source: Doc,
  data: Doc,
  schema: Schema,
  admin: boolean,
  reject: (message: string) => never,
  path = '',
  place = '',
  within: Within = {},
): Doc {
  const out = { ...source }
  // A CFU slide's notes in their fixed order are the only notes both builders read (issue 712).
  const ordered =
    `${path}.ordered` === orderedNotesPath &&
    Array.isArray(source.ordered) &&
    source.ordered.length > 0
  for (const [key, child] of Object.entries(nativeProperties(schema, path))) {
    const name = nativeName(key)
    const childPath = path ? `${path}.${key}` : key
    const childPlace = place ? `${place}.${key}` : key
    const node = deckSchemaNode(child)
    if (!(name in data)) continue
    if (ordered && key !== 'ordered') {
      if (storedValueChanged(data[name], source[name])) {
        reject(`${capitalise(describeDeckPath(childPlace))} ${UNUSED_NOTES}`)
      }
      continue
    }
    if (visibility(childPath) === 'system') {
      const owned = aresOwnedField(childPath, childPlace)
      if (owned && storedValueChanged(data[name], source[name])) {
        reject(deckLinkChangeMessage([owned]))
      }
      continue
    }
    if (node.type === 'object') {
      out[name] = overlayDeckEdits(
        asDoc(source[name]),
        submittedGroup(data[name], () => reject(MALFORMED)),
        node,
        admin,
        reject,
        childPath,
        childPlace,
        within,
      )
    } else if (node.type === 'array') {
      const rows = guardRowOrder(source[name], data[name], () =>
        reject(`${capitalise(describeDeckPath(childPlace))} ${ROWS_FIXED}`),
      )
      const before = source[name] as Doc[]
      const row = rowSchema(node.items!).schema
      out[name] = rows.map((submitted, index) =>
        overlayDeckEdits(
          before[index]!,
          submitted,
          row,
          admin,
          reject,
          childPath,
          `${childPlace}.${index}`,
          childPath === 'slides'
            ? { part: asDoc(before[index]!.cfu).part }
            : childPath === orderedNotesPath
              ? { ...within, answerKey: answerKeyLabel(within.part, before[index]!.label) }
              : within,
        ),
      )
    } else if (mayEditDeckField(childPath, admin) && (admin || within.answerKey == null)) {
      // The numbers a role may change are minutes. A bad one already stored stays until corrected.
      if (node.type === 'integer' && data[name] !== source[name] && !isWholeMinutes(data[name])) {
        reject(minutesRefusal(childPlace))
      }
      out[name] = data[name]
    } else if (blank(data[name]) !== blank(source[name])) {
      const field = describeDeckPath(childPlace)
      reject(
        mayEditDeckField(childPath, admin)
          ? `Only an administrator can change the answer key in ${field.split(' › ')[0]}'s speaker notes (${within.answerKey}).`
          : deckFieldAccess(childPath) === 'admin'
            ? `Only an administrator can change ${field}.`
            : `${capitalise(field)} can't be changed. A presentation's structure comes only from ARES; you can change its words.`,
      )
    }
  }

  // Some builder text starts with an icon name. Preserve the artwork when editing that text.
  if (
    path === blocksPath &&
    blockFieldTakesIcon(source.type, 'items') &&
    Array.isArray(out.items)
  ) {
    const previous = source.items as Doc[]
    out.items = (out.items as Doc[]).map((row, index) => ({
      ...row,
      value: preserveIcon(previous[index]?.value, row.value),
    }))
  }
  if (path === blocksPath && blockFieldTakesIcon(source.type, 'text')) {
    out.text = preserveIcon(source.text, out.text)
  }
  return out
}

const answerKeyLabel = (part: unknown, label: unknown) =>
  isAnswerKeyRow(part, label) ? String(label) : undefined

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

function preserveIcon(before: unknown, edited: unknown): unknown {
  if (typeof before !== 'string' || typeof edited !== 'string' || before === edited) return edited
  return iconPrefix(before) + edited.slice(iconPrefix(edited).length)
}

export const deckFieldSplit: FieldSplitPolicy = {
  prepare(data, source, authenticated) {
    const spec = data.spec === undefined ? source.spec : data.spec
    return {
      spec: isObject(spec)
        ? prepareGroup(spec, asDoc(source.spec), deckSpecSchema, authenticated)
        : spec,
      aids: source.aids,
      aidsUnitId: source.aidsUnitId,
      aidsLessonId: source.aidsLessonId,
      aidsNoAidReason: source.aidsNoAidReason,
      aidsLayout: source.aidsLayout,
      updatedAt: data.updatedAt,
    }
  },
  restrict(data, source, admin, reject) {
    return {
      spec: overlayDeckEdits(
        asDoc(source.spec),
        submittedGroup(data.spec, () => reject(MALFORMED)),
        deckSpecSchema,
        admin,
        reject,
      ),
      aids: source.aids,
      aidsUnitId: source.aidsUnitId,
      aidsLessonId: source.aidsLessonId,
      aidsNoAidReason: source.aidsNoAidReason,
      aidsLayout: source.aidsLayout,
      updatedAt: data.updatedAt,
    }
  },
}
