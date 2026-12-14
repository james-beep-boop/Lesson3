import type { Field, FieldHook } from 'payload'
import { systemOnly } from '../access/bundle'
import { relId } from '../lib/relId'

/** Set on ingest's system request. A null value denotes an import without an uploader. */
export const OFFICIAL_UPLOAD_CONTEXT = 'officialUploadActor'

/** Field beforeChange runs for overrideAccess too (Payload 3.92). Submitted audit values are ignored.
 * Native pointer updates and ingest both hold the plan lock before reading the previous Official.
 * FK SET NULL on deletion clears the references without inventing another pointer change.
 */
const stamp =
  (
    name:
      'officialChangedAt' | 'officialChangedFrom' | 'officialChangedBy' | 'officialChangeSource',
  ): FieldHook =>
  ({ data, originalDoc, req, operation, previousValue }) => {
    const from = relId(originalDoc?.officialVersion)
    const to = data && 'officialVersion' in data ? relId(data.officialVersion) : from
    if (from === to) return operation === 'create' ? null : (previousValue ?? null)
    if (name === 'officialChangedAt') return new Date().toISOString()
    if (name === 'officialChangedFrom') return from
    const uploaded = !req.user && OFFICIAL_UPLOAD_CONTEXT in req.context
    if (name === 'officialChangeSource') return uploaded ? 'upload' : 'manual'
    return uploaded ? relId(req.context[OFFICIAL_UPLOAD_CONTEXT]) : (req.user?.id ?? null)
  }
export const officialChangeFields: Field[] = [
  { name: 'officialChangedAt', type: 'date' },
  { name: 'officialChangedFrom', type: 'relationship', relationTo: 'lesson-bundle-versions' },
  { name: 'officialChangedBy', type: 'relationship', relationTo: 'users' },
  { name: 'officialChangeSource', type: 'select', options: ['upload', 'manual'] },
].map((field) => ({
  ...field,
  access: { create: systemOnly, update: systemOnly },
  admin: { hidden: true, readOnly: true },
  hooks: { beforeChange: [stamp(field.name as Parameters<typeof stamp>[0])] },
})) as Field[]
