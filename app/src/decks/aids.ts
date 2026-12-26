import { isObject } from '../ingest/resourceLinks'
import { schemaDrift, type Schema } from '../ingest/contract'
import { deckDocumentIds, deckIdFields, documentIdNode, duplicateDocumentIds } from './spec'
import upstream from './vendor/config/aids.schema.json'

const text = { type: 'string', maxLength: 20_000 }
const stringList = (maxItems: number) => ({ type: 'array', items: text, maxItems })
const { namedFigure: named, shapeFigure: shaped } = upstream.definitions
const namedFigure = {
  ...named,
  properties: {
    ...named.properties,
    family: { type: 'string', ...named.properties.family },
  },
}
const shapes = shaped.properties.shapes
const shapeFigure = {
  ...shaped,
  properties: {
    ...shaped.properties,
    shapes: {
      ...shapes,
      items: {
        ...shapes.items,
        properties: { t: { type: 'string', ...shapes.items.properties.t } },
      },
    },
  },
}
const figure = { anyOf: [namedFigure, shapeFigure] }
const figureCell = { ...upstream.definitions.figureCell, properties: { figure } }
const figureCard = { ...upstream.definitions.figureCard, properties: { text, figure } }
const cellRow = { type: 'array', items: { anyOf: [text, figureCell] }, minItems: 1, maxItems: 12 }

// JSON Schema includes upper bounds for consumers such as Ajv. schemaDrift checks the shared
// contract keywords; deckAidsErrors below checks these additional upper bounds as well.
const handoutFile = {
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
                cards: { type: 'array', maxItems: 60, items: { anyOf: [text, figureCard] } },
                lines: { type: 'integer', minimum: 0, maximum: 60 },
                figure,
                after_figure: text,
              },
              additionalProperties: false,
            },
          },
          answers: stringList(60),
          // The handout's permanent ID (issue 1201), the only thing that says which handout it is.
          documentId: documentIdNode,
        },
        required: ['kind', 'title', 'sections'],
        additionalProperties: false,
      },
    },
  },
  required: ['aids'],
  additionalProperties: false,
}
export const deckAidsSchema = handoutFile as unknown as Schema

// Keep the existing value column for strings and add a column for the figure's ordered JSON.
const drawingRow = { type: 'object', properties: { value: text, figure: text } }
const { aids: aidList } = handoutFile.properties
const { sections } = aidList.items.properties
const storedSections = {
  ...sections,
  items: {
    ...sections.items,
    properties: {
      ...sections.items.properties,
      figure: text,
      table: { ...sections.items.properties.table, items: { ...cellRow, items: drawingRow } },
      cards: { ...sections.items.properties.cards, items: drawingRow },
    },
  },
}
export const deckAidsStorageSchema = {
  ...handoutFile,
  properties: {
    ...handoutFile.properties,
    aids: {
      ...aidList,
      items: {
        ...aidList.items,
        properties: { ...aidList.items.properties, sections: storedSections },
        // Before uploads recorded layout, both of these fields read back as strings.
        // The saved layout removes the defaults for a new file that omitted them.
        required: [...aidList.items.required, 'slide', 'intro'],
      },
    },
  },
} as unknown as Schema

/**
 * Validate the schema and its practical size limits. Text is deliberately plain text stored as
 * given: build_aids.js passes every value to docx TextRun, which writes literal text and escapes it
 * for XML. ⚑ Markup in prose simply prints as typed. DrawingML is written separately and needs
 * its own checks. schemaDrift does not check anyOf, so check every drawing and drawing item.
 */
export function deckAidsErrors(value: unknown): string[] {
  const errors = schemaDrift(value, deckAidsSchema)
  if (!isObject(value) || !Array.isArray(value.aids)) return errors

  const aids = value.aids as unknown[]
  tooMany(errors, 'aids', aids, 10)
  checkTextLength(errors, 'no_aid_reason', value.no_aid_reason)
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
        for (const key of ['heading', 'text', 'after_figure'] as const) {
          if (Object.hasOwn(rawSection, key))
            checkTextLength(errors, `${sectionPath}.${key}`, rawSection[key])
        }
        if (Object.hasOwn(rawSection, 'figure'))
          checkFigure(errors, `${sectionPath}.figure`, rawSection.figure)
        if (typeof rawSection.lines === 'number' && rawSection.lines > 60) {
          errors.push(`${sectionPath}.lines: ${rawSection.lines} exceeds maximum 60`)
        }
        if (Array.isArray(rawSection.cards)) {
          tooMany(errors, `${sectionPath}.cards`, rawSection.cards, 60)
          rawSection.cards.forEach((item, index) =>
            checkDrawingItem(errors, `${sectionPath}.cards[${index}]`, item, figureCard),
          )
        }
        if (Array.isArray(rawSection.table)) {
          const rows = rawSection.table as unknown[]
          tooMany(errors, `${sectionPath}.table`, rows, 60)
          rows.forEach((row, rowIndex) => {
            if (!Array.isArray(row)) return
            tooMany(errors, `${sectionPath}.table[${rowIndex}]`, row, 12)
            row.forEach((cell, cellIndex) =>
              checkDrawingItem(
                errors,
                `${sectionPath}.table[${rowIndex}][${cellIndex}]`,
                cell,
                figureCell,
              ),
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

function checkDrawingItem(
  errors: string[],
  path: string,
  value: unknown,
  schema: typeof figureCard | typeof figureCell,
) {
  if (typeof value === 'string') {
    checkTextLength(errors, path, value)
    return
  }
  errors.push(
    ...schemaDrift(value, schema as unknown as Schema).map((error) => prefix(path, error)),
  )
  if (!isObject(value)) return
  checkTextLength(errors, `${path}.text`, value.text)
  if (Object.hasOwn(value, 'figure')) checkFigure(errors, `${path}.figure`, value.figure)
}

const prefix = (path: string, error: string) => path + (error.startsWith(':') ? '' : '.') + error

const requiredShapeNumbers = {
  rect: ['x', 'y', 'w', 'h'],
  text: ['x', 'y'],
  line: ['x1', 'y1', 'x2', 'y2'],
  ell: ['cx', 'cy', 'rx', 'ry'],
}
const shapePositions = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy'])
const shapeNumbers = [...shapePositions, 'w', 'h', 'rx', 'ry', 'pt', 'wu', 'w_']
const maxShapeUnits = 100_000
const hex = /^[0-9a-f]{6}$/i

function checkFigure(errors: string[], path: string, value: unknown) {
  if (!isObject(value)) {
    errors.push(`${path}: expected a drawing object`)
    return
  }
  const schema = Object.hasOwn(value, 'family') ? namedFigure : shapeFigure
  errors.push(...schemaDrift(value, schema as Schema).map((error) => prefix(path, error)))
  checkTextLength(errors, `${path}.alt`, value.alt)
  for (const key of ['width', 'tall', 'w', 'h']) {
    const number = value[key]
    if (typeof number === 'number' && !(number > 0 && Number.isFinite(number))) {
      errors.push(`${path}.${key}: needs a positive, finite number`)
    } else if (
      schema === shapeFigure &&
      typeof number === 'number' &&
      (number < 0.001 || number > maxShapeUnits)
    ) {
      errors.push(`${path}.${key}: needs a number between 0.001 and ${maxShapeUnits}`)
    }
  }
  if (Array.isArray(value.shapes)) {
    tooMany(errors, `${path}.shapes`, value.shapes, 1000)
    if (!value.shapes.length) errors.push(`${path}.shapes: needs at least one shape`)
    value.shapes.forEach((shape: unknown, index) => {
      // schemaDrift has already reported invalid types. Only look up coordinates for known shapes.
      if (
        !isObject(shape) ||
        typeof shape.t !== 'string' ||
        !Object.hasOwn(requiredShapeNumbers, shape.t)
      )
        return
      const at = `${path}.shapes[${index}]`
      const required = requiredShapeNumbers[shape.t as keyof typeof requiredShapeNumbers]
      for (const key of shapeNumbers) {
        if (!Object.hasOwn(shape, key) && !required.includes(key)) continue
        const number = shape[key]
        const min = shapePositions.has(key) ? -maxShapeUnits : 0
        // Word receives pen widths and font sizes in points without the drawing's page scaling.
        let max = maxShapeUnits
        if (key === 'w_' || (key === 'w' && shape.t !== 'rect')) max = 1584
        if (key === 'pt') max = 819
        if (typeof number !== 'number' || !Number.isFinite(number) || number < min || number > max)
          errors.push(`${at}.${key}: needs a number between ${min} and ${max}`)
      }
      for (const key of ['color', 'fill', 'line']) {
        const color = shape[key]
        if (Object.hasOwn(shape, key) && (typeof color !== 'string' || !hex.test(color))) {
          errors.push(`${at}.${key}: needs six hexadecimal digits`)
        }
      }
      if (shape.t === 'text' && typeof shape.text !== 'string')
        errors.push(`${at}.text: needs text`)
      checkTextLength(errors, `${at}.text`, shape.text)
    })
  }

  // Bound the free-form spec before serialising, and reject numbers JSON would turn into null.
  const detail = figureDetailError(value, path)
  if (detail) errors.push(detail)
  else if (JSON.stringify(value).length > 100_000) {
    errors.push(`${path}: the drawing exceeds 100000 characters`)
  }
  if (isObject(value.spec)) checkRepeatedMarks(errors, `${path}.spec`, value.family, value.spec)
}

/** Bound the number of marks made by loops whose step or count comes from the spec. */
function checkRepeatedMarks(
  errors: string[],
  path: string,
  family: unknown,
  spec: Record<string, unknown>,
) {
  if (family === 'geometry' && Array.isArray(spec.lines)) {
    spec.lines.forEach((line: unknown, index) => {
      if (
        isObject(line) &&
        line.tick != null &&
        typeof line.tick !== 'boolean' &&
        (typeof line.tick !== 'number' || line.tick > 1000)
      ) {
        errors.push(`${path}.lines[${index}].tick: needs at most 1000 marks`)
      }
    })
  }
  if (family === 'grid') {
    for (const axis of [spec.x, spec.y]) {
      if (!Array.isArray(axis) || axis.length !== 2) continue
      const [min, max] = axis
      const step = spec.step || 1
      if (spec.grid !== false && !boundedSteps(min, max, step)) {
        errors.push(`${path}.step: needs a positive step with at most 1000 grid marks`)
        break
      }
      if (spec.axes !== false && !boundedSteps(min, max, spec.labels_every || step)) {
        errors.push(`${path}.labels_every: needs a positive step with at most 1000 labels`)
        break
      }
    }
  }
  if (family === 'graph') {
    for (const key of spec.kind === 'bar' ? ['y'] : ['x', 'y']) {
      const axis = spec[key]
      if (
        isObject(axis) &&
        Object.hasOwn(axis, 'step') &&
        !boundedSteps(axis.min, axis.max, axis.step)
      ) {
        errors.push(`${path}.${key}.step: needs a positive step that fits the axis`)
      }
    }
  }
}

function boundedSteps(min: unknown, max: unknown, step: unknown): boolean {
  return (
    typeof min === 'number' &&
    typeof max === 'number' &&
    typeof step === 'number' &&
    step > 0 &&
    max + step > max &&
    (max - min + 1e-9) / step <= 1000
  )
}

function figureDetailError(value: unknown, path: string, depth = 0): string | undefined {
  if (depth > 32) return `${path}: the drawing is nested more than 32 levels deep`
  if (typeof value === 'number' && !Number.isFinite(value)) return `${path}: needs a finite number`
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const detail = figureDetailError(
        child,
        Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`,
        depth + 1,
      )
      if (detail) return detail
    }
  }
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
