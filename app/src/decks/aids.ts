import { isObject } from '../ingest/resourceLinks'
import { schemaDrift, type Schema } from '../ingest/contract'
import { deckDocumentIds, deckIdFields, documentIdNode, duplicateDocumentIds } from './spec'

const text = { type: 'string', maxLength: 20_000 }
const stringList = (maxItems: number) => ({ type: 'array', items: text, maxItems })
const cellRow = { type: 'array', items: text, minItems: 1, maxItems: 12 }

// JSON Schema includes upper bounds for consumers such as Ajv. schemaDrift checks the shared
// contract keywords; deckAidsErrors below checks these additional upper bounds as well.
export const deckAidsSchema = {
  type: 'object',
  properties: {
    ...deckIdFields,
    // P2's note on why a lesson has no aids (issue 712); empty when it has some.
    no_aid_reason: text,
    aids: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        properties: {
          kind: { ...text, pattern: '^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$' },
          title: text,
          slide: text,
          intro: text,
          sections: {
            type: 'array',
            maxItems: 30,
            items: {
              type: 'object',
              properties: {
                heading: text,
                text,
                table: { type: 'array', maxItems: 60, items: cellRow },
                cards: stringList(60),
                lines: { type: 'integer', minimum: 0, maximum: 60 },
              },
              additionalProperties: false,
            },
          },
          answers: stringList(60),
          // The handout's permanent ID (issue 1201), the only thing that says which handout it is.
          documentId: documentIdNode,
        },
        required: ['kind', 'title', 'slide', 'intro', 'sections'],
        additionalProperties: false,
      },
    },
  },
  required: ['aids'],
  additionalProperties: false,
} as unknown as Schema

/**
 * Validate the schema and its practical size limits. Text is deliberately plain text stored as
 * given: build_aids.js passes every value to docx TextRun, which writes literal text and escapes it
 * for XML. ⚑ Do not add markup or other content checks here; markup simply prints as typed.
 */
export function deckAidsErrors(value: unknown): string[] {
  const errors = schemaDrift(value, deckAidsSchema)
  if (!isObject(value) || !Array.isArray(value.aids)) return errors

  const aids = value.aids as unknown[]
  tooMany(errors, 'aids', aids, 10)
  errors.push(...duplicateDocumentIds(deckDocumentIds(undefined, value)))
  aids.forEach((rawAid, aidIndex) => {
    if (!isObject(rawAid)) return
    const aidPath = `aids[${aidIndex}]`
    for (const key of ['kind', 'title', 'slide', 'intro'] as const) {
      checkTextLength(errors, `${aidPath}.${key}`, rawAid[key])
    }
    if (Array.isArray(rawAid.sections)) {
      const sections = rawAid.sections as unknown[]
      tooMany(errors, `${aidPath}.sections`, sections, 30)
      sections.forEach((rawSection, sectionIndex) => {
        if (!isObject(rawSection)) return
        const sectionPath = `${aidPath}.sections[${sectionIndex}]`
        for (const key of ['heading', 'text'] as const) {
          if (Object.hasOwn(rawSection, key))
            checkTextLength(errors, `${sectionPath}.${key}`, rawSection[key])
        }
        if (typeof rawSection.lines === 'number' && rawSection.lines > 60) {
          errors.push(`${sectionPath}.lines: ${rawSection.lines} exceeds maximum 60`)
        }
        if (Array.isArray(rawSection.cards)) {
          tooMany(errors, `${sectionPath}.cards`, rawSection.cards, 60)
          rawSection.cards.forEach((item, index) =>
            checkTextLength(errors, `${sectionPath}.cards[${index}]`, item),
          )
        }
        if (Array.isArray(rawSection.table)) {
          const rows = rawSection.table as unknown[]
          tooMany(errors, `${sectionPath}.table`, rows, 60)
          rows.forEach((row, rowIndex) => {
            if (!Array.isArray(row)) return
            tooMany(errors, `${sectionPath}.table[${rowIndex}]`, row, 12)
            row.forEach((cell, cellIndex) =>
              checkTextLength(errors, `${sectionPath}.table[${rowIndex}][${cellIndex}]`, cell),
            )
          })
        }
      })
    }
    if (Array.isArray(rawAid.answers)) {
      tooMany(errors, `${aidPath}.answers`, rawAid.answers, 60)
      rawAid.answers.forEach((item, index) =>
        checkTextLength(errors, `${aidPath}.answers[${index}]`, item),
      )
    }
  })
  return errors
}

function tooMany(errors: string[], path: string, values: unknown[], maximum: number): void {
  if (values.length > maximum)
    errors.push(`${path}: has ${values.length} item(s), maximum is ${maximum}`)
}

function checkTextLength(errors: string[], path: string, value: unknown): void {
  if (typeof value === 'string' && value.length > 20_000) {
    errors.push(`${path}: exceeds the maximum length of 20000 characters`)
  }
}

export function deckAidsWarnings(aids: unknown, spec: unknown): string[] {
  if (
    !isObject(aids) ||
    !Array.isArray(aids.aids) ||
    !isObject(spec) ||
    !Array.isArray(spec.slides)
  ) {
    return []
  }
  const titles = new Set(
    spec.slides
      .filter(isObject)
      .map((slide) => slide.title)
      .filter((title): title is string => typeof title === 'string'),
  )
  return aids.aids.flatMap((aid, index) =>
    isObject(aid) && typeof aid.slide === 'string' && !titles.has(aid.slide)
      ? [`aids[${index}].slide: "${aid.slide}" is not a slide title in the presentation file`]
      : [],
  )
}
