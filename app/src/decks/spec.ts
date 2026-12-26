import { resolveNode, schemaDrift, type Schema } from '../ingest/contract'
import { isObject, isSafeHttpUrl } from '../ingest/resourceLinks'
import schema from './vendor/config/deck_spec.schema.json'

const a = schema.authoring_call_A
const b = schema.authoring_call_B
const slide = a.properties.slides.items
const block = slide.properties.blocks.items
const notes = { $ref: '#/$defs/notes' }
const strings = { type: 'array', items: { type: 'string' } }
const timedWithNotes = (
  section: typeof b.properties.safety | typeof b.properties.summary,
  minutes: typeof a.properties.safety_minutes,
) => ({
  ...section,
  properties: { ...section.properties, minutes, notes },
  required: [...section.required, 'minutes', 'notes'],
})

// Upstream publishes the two authoring calls. The merged spec moves times, notes and big
// ideas to their sections. Figure coverage may be omitted, and figure blocks need a figure id.
const {
  big_ideas: bigIdeas,
  safety_minutes: safetyMinutes,
  summary_minutes: summaryMinutes,
  ...partA
} = a.properties
const { fixed_notes: _fixedNotes, ...partB } = b.properties
const glance = b.properties.glance

export const deckIdFields = {
  unitId: { type: 'string', pattern: '^ARES-U-[A-Z0-9]{8}$' },
  lessonId: { type: 'string', pattern: '^ARES-L-[A-Z0-9]{8}$' },
}

/** The documents made from a spec that have a permanent ID in its `documents` (issue 1201). */
export const DECK_DOCUMENT_KINDS = ['Presentation', 'TeacherNotes', 'ReferenceFigures'] as const
export type DeckDocuments = Partial<Record<(typeof DECK_DOCUMENT_KINDS)[number], string>>
export const documentIdNode = { type: 'string', pattern: '^ARES-D-[0-9A-HJKMNP-TV-Z]{8}$' }

const text = { type: 'string' }

/**
 * P2's pilot check-for-understanding fields (issue 712), taken from the pilot package's Biology
 * SS2.1 specs: a CFU slide carries its question from P1 in `cfu`, in two parts (answer, then reason),
 * and its notes in the fixed order of the approved template (`notes.ordered`, pairs of a label and
 * its lines). The deck lists the CFU ids it expects and those it holds back. All are optional, so
 * stored specs from before stay valid.
 */
const cfu = {
  type: 'object',
  properties: {
    id: text,
    question: text,
    options: { type: 'array', items: text, minItems: 4 },
    answer: text,
    module: text,
    lesson_id: deckIdFields.lessonId,
    part: { type: 'integer', minimum: 1 },
    returned: {
      type: 'object',
      properties: { side: text, title: text },
      required: ['side', 'title'],
      additionalProperties: false,
    },
  },
  required: ['id', 'question', 'options', 'answer', 'module', 'lesson_id', 'part'],
  additionalProperties: false,
}
/** `[label, lines]` pairs; {@link deckSpecErrors} checks each pair's shape. */
const orderedNotes = { type: 'array', items: { type: 'array', minItems: 2 } }
const cfuFields = { cfu_expected: strings, cfu_held: strings, exit_ticket: text }

/** A spec or an aids file without its document IDs. */
export function withoutDocumentIds({
  documents: _documents,
  ...content
}: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(content.aids)) return content
  const aids = (content.aids as unknown[]).map((aid) => {
    if (!isObject(aid)) return aid
    const { documentId: _documentId, ...rest } = aid
    return rest
  })
  return { ...content, aids }
}

/** A spec's or an aids file's content: the unit, lesson and document IDs are identity (issue 1201). */
export function withoutDeckIds(json: Record<string, unknown>): Record<string, unknown> {
  const { unitId: _unitId, lessonId: _lessonId, ...content } = withoutDocumentIds(json)
  return content
}

/** A document ID in a spec or aids file. Every handout has the kind `Handout`. */
type DeckDocumentId = { id: string; kind: string; place: string }

export function deckDocumentIds(
  spec: Record<string, unknown> | undefined,
  aids?: Record<string, unknown>,
): DeckDocumentId[] {
  const rows = Array.isArray(aids?.aids) ? (aids.aids as unknown[]) : []
  return [
    ...Object.entries(isObject(spec?.documents) ? spec.documents : {}).map(([kind, id]) => ({
      id,
      kind,
      place: `documents.${kind}`,
    })),
    ...rows.map((aid, index) => ({
      id: isObject(aid) ? aid.documentId : undefined,
      kind: 'Handout',
      place: `aids[${index}].documentId`,
    })),
  ].filter((entry): entry is DeckDocumentId => typeof entry.id === 'string')
}

/**
 * The document IDs these files leave out although they give others. The builders stop with an error
 * then (issue 1212): with any ID, the presentation, its teacher notes and every handout need one.
 * `ReferenceFigures` is optional, since a presentation may have no figures.
 */
export function missingDocumentIds(
  spec: Record<string, unknown>,
  aids?: Record<string, unknown>,
): string[] {
  const given = new Set(deckDocumentIds(spec, aids).map(({ place }) => place))
  if (!given.size) return []
  const handouts = Array.isArray(aids?.aids) ? (aids.aids as unknown[]) : []
  return [
    'documents.Presentation',
    'documents.TeacherNotes',
    ...handouts.map((_, index) => `aids[${index}].documentId`),
  ].filter((place) => !given.has(place))
}

/** One message for each ID already given to another document, as for a lesson plan (issue 1176). */
export function duplicateDocumentIds(ids: DeckDocumentId[]): string[] {
  const first = new Map<string, string>()
  return ids.flatMap(({ id, place }) => {
    const previous = first.get(id)
    if (previous !== undefined) return [`${place}: duplicate ${id} (also ${previous})`]
    first.set(id, place)
    return []
  })
}

const timedSummary = timedWithNotes(b.properties.summary, summaryMinutes)
/**
 * Mark's `ce144e4` (issue 870): an assessment lesson's spec may carry `summary.teacher_only: true`,
 * which hides the Summary Table slide for the teacher's review after collection. Upstream's schema
 * does not list it. It comes only from ARES (`fieldShape.ts` keeps it as a system field).
 */
const summary = {
  ...timedSummary,
  properties: { ...timedSummary.properties, teacher_only: { type: 'boolean' } },
}

/**
 * Three optional fields that come only from ARES (issue 1277); upstream's schema does not list them
 * yet. `hero.omit_art: true` alone means a title slide with no picture ({@link deckSpecErrors} checks
 * that nothing stands beside it), `materials_cue` says where a slide's task is printed, and `vectors`
 * are a block's column vectors.
 */
const hero = {
  ...a.properties.hero,
  properties: { ...a.properties.hero.properties, omit_art: { type: 'boolean' } },
}
const vectors = {
  type: 'array',
  items: {
    type: 'object',
    properties: { name: text, rows: strings },
    required: ['name', 'rows'],
    additionalProperties: false,
  },
}

export const deckSpecSchema: Schema = {
  type: 'object',
  $defs: a.$defs,
  properties: {
    ...deckIdFields,
    documents: {
      type: 'object',
      properties: Object.fromEntries(DECK_DOCUMENT_KINDS.map((kind) => [kind, documentIdNode])),
      additionalProperties: false,
    },
    ...cfuFields,
    ...partA,
    ...partB,
    hero,
    goals_caption: text,
    slides: {
      ...a.properties.slides,
      items: {
        ...slide,
        // The merged upstream samples include this field only on CFU stops.
        required: slide.required.filter((key) => key !== 'cfu_about'),
        properties: {
          ...slide.properties,
          materials_cue: text,
          quiz_links: strings,
          cfu_id: text,
          cfu,
          notes: {
            ...a.$defs.notes,
            properties: { ...a.$defs.notes.properties, ordered: orderedNotes },
          },
          blocks: {
            ...slide.properties.blocks,
            items: {
              ...block,
              required: block.required.filter((key) => key !== 'figure'),
              properties: { ...block.properties, vectors },
            },
          },
        },
      },
    },
    safety: timedWithNotes(b.properties.safety, safetyMinutes),
    glance: {
      ...glance,
      properties: { ...glance.properties, big_ideas: bigIdeas },
      required: [...glance.required, 'big_ideas'],
    },
    summary,
    unit_map_notes: notes,
    goals_notes: notes,
  },
  required: [
    ...new Set([
      ...a.required.filter(
        (key) =>
          !['big_ideas', 'safety_minutes', 'summary_minutes', 'figure_coverage'].includes(key),
      ),
      ...b.required.filter((key) => key !== 'fixed_notes'),
      'unit_map_notes',
      'goals_notes',
    ]),
  ],
  additionalProperties: false,
}

/** For a spec whose `hero` has `omit_art`, which {@link deckSpecErrors} checks itself. */
const omitArtSchema: Schema = {
  ...deckSpecSchema,
  properties: { ...deckSpecSchema.properties, hero: { type: 'object' } },
}

export const artIdPattern = /^[a-z0-9_]{1,120}$/i

export function deckSpecErrors(raw: unknown): string[] {
  const omitsArt = isObject(raw) && isObject(raw.hero) && Object.hasOwn(raw.hero, 'omit_art')
  const errors = schemaDrift(raw, omitsArt ? omitArtSchema : deckSpecSchema)
  if (omitsArt) {
    const { omit_art: omitArt, ...rest } = raw.hero as Record<string, unknown>
    if (omitArt !== true || Object.keys(rest).length) {
      errors.push('hero.omit_art: must be true, with nothing else in hero')
    }
  }
  if (errors.length || !isObject(raw)) return errors

  if (isObject(raw.documents) && !Object.keys(raw.documents).length) {
    errors.push('documents: give at least one document ID, or leave out documents')
  }
  errors.push(...duplicateDocumentIds(deckDocumentIds(raw)))

  const slides = raw.slides as Record<string, unknown>[]
  const hero = raw.hero as Record<string, unknown>
  if (!/^[a-z0-9_]*$/i.test(String(hero.icon ?? ''))) errors.push('hero.icon: invalid icon name')
  if (hero.art_id && !artIdPattern.test(String(hero.art_id))) {
    errors.push('hero.art_id: invalid art name')
  }
  if (!(raw.lesson_title_short as string).trim()) errors.push('lesson_title_short: enter a title')
  if (!slides.length) errors.push('slides: include at least one slide')
  slides.forEach((slide, index) => {
    const path = `slides[${index}]`
    if (slide.check_for_understanding && !Object.hasOwn(slide, 'cfu_about')) {
      errors.push(`${path}.cfu_about: required field missing`)
    }
    if (/[\n\v\f\r\u0085\u2028\u2029]/.test(String(slide.materials_cue ?? ''))) {
      errors.push(`${path}.materials_cue: use one line of text, with no line breaks`)
    }
    if ((slide.quiz_links as string[] | undefined)?.some((url) => !isSafeHttpUrl(url))) {
      errors.push(`${path}.quiz_links: use only HTTP or HTTPS links`)
    }
    const check = slide.cfu as Record<string, unknown> | undefined
    if (check) {
      if ((check.options as string[]).length !== 4) {
        errors.push(`${path}.cfu.options: give exactly 4 options`)
      }
      if (!/^[A-D]$/.test(String(check.answer))) errors.push(`${path}.cfu.answer: use A, B, C or D`)
      if (check.part !== 1 && check.part !== 2) errors.push(`${path}.cfu.part: use 1 or 2`)
    }
    const ordered = (slide.notes as { ordered?: unknown[] }).ordered ?? []
    ordered.forEach((pair, pairIndex) => {
      const [label, lines, ...extra] = pair as unknown[]
      if (
        typeof label !== 'string' ||
        !Array.isArray(lines) ||
        lines.some((line) => typeof line !== 'string') ||
        extra.length
      ) {
        errors.push(`${path}.notes.ordered[${pairIndex}]: give a label and a list of lines`)
      }
    })
    const blocks = slide.blocks as Record<string, unknown>[]
    blocks.forEach((block, blockIndex) => {
      const pathToBlock = `${path}.blocks[${blockIndex}]`
      if (block.type === 'figure' && !block.figure) {
        errors.push(`${pathToBlock}.figure: enter a figure definition`)
      }
      if (block.type === 'illustration') {
        const [id, , ...extra] = block.items as string[]
        if (!id || !artIdPattern.test(id) || extra.length) {
          errors.push(`${pathToBlock}.items: enter an art name and optionally its authoring prompt`)
        }
      }
    })
  })
  return errors
}

export function deckArtIds(raw: Record<string, unknown>): Set<string> {
  const hero = raw.hero as { art_id: string } | { omit_art: true }
  const ids = new Set('art_id' in hero ? [hero.art_id] : [])
  for (const slide of raw.slides as { blocks: { type: string; items: string[] }[] }[]) {
    for (const block of slide.blocks) if (block.type === 'illustration') ids.add(block.items[0]!)
  }
  return ids
}

export const deckSchemaNode = (node: Schema): Schema => resolveNode(node, deckSpecSchema)
