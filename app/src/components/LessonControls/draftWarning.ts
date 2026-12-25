import type { FormState } from 'payload'
import { reduceFieldsToValues } from 'payload/shared'

import { mayEditDeckField } from '../../decks/fieldShape'
import { canonicalJson } from '../../lib/canonicalJson'
import { asRows, capturedFormPaths } from '../../lib/editRecovery/projection'
import { deckSeries, type VersionSeries } from '../../lib/versionSeries'
import { entrySections } from '../DeckEditor/model'

type Doc = Record<string, unknown>
const newRow = Symbol('new row')

function savedValue(doc: Doc, fields: FormState, path: string): unknown {
  let value: unknown = doc
  let prefix = ''
  for (const part of path.split('.')) {
    prefix = prefix ? `${prefix}.${part}` : part
    if (/^\d+$/.test(part)) {
      // Rows keep their identity when moved, and a new row is already covered by the array change.
      value = asRows(value).find((row) => row.id === fields[`${prefix}.id`]?.value)
      if (!value) return newRow
    } else {
      value = (value as Doc | undefined)?.[part]
    }
  }
  return value
}

const schemaPath = (path: string) => path.replace(/\.\d+(?=\.|$)/g, '')

export function draftWarning(
  fields: FormState,
  saved: Doc,
  collection: VersionSeries['versions'],
  labels: Readonly<Record<string, string>>,
): string | undefined {
  const isDeck = collection === deckSeries.versions
  const changed = Object.entries(fields).filter(([path, field]) => {
    const name = schemaPath(path)
    const editable = isDeck
      ? name.startsWith('spec.') && mayEditDeckField(name.slice('spec.'.length), true)
      : Object.hasOwn(labels, name)
    if (!editable) return false
    const before = savedValue(saved, fields, path)
    if (before === newRow) return false
    if (field.rows) {
      // Payload's array value is a row count. Compare row IDs to also catch a reorder.
      return (
        canonicalJson(field.rows.map((row) => row.id)) !==
        canonicalJson(asRows(before).map((row) => row.id))
      )
    }
    if (field.disableFormData) return false
    // Payload's empty text input can report an empty string for a null or absent saved value.
    return canonicalJson(field.value ?? '') !== canonicalJson(before ?? '')
  })
  if (!changed.length) return

  const captured = capturedFormPaths(reduceFieldsToValues(fields, true), collection)
  const outsideDraft = changed.filter(([path]) => !captured.has(path))
  if (!outsideDraft.length) return

  const path = outsideDraft.length === 1 ? outsideDraft[0][0] : undefined
  const slide = path && /^spec\.slides\.(\d+)\./.exec(path)
  const label =
    path &&
    (isDeck
      ? entrySections(fields, slide ? Number(slide[1]) : 'deck', true)
          .flatMap((section) => section.fields)
          .find((field) => field.path === path)?.label
      : labels[schemaPath(path)])
  const change = label ? `your change to ${label}` : 'your other changes'
  return `Drafts keep text only. Use Save as new version to keep ${change}.`
}
