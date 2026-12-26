import type { Field } from 'payload'

import { systemOnly } from '../access/bundle'
import { validateTags } from '../lib/discussions'
import { MAX_NOTE_LENGTH, POST_TAGS } from '../lib/discussionText'

const written = {
  access: { create: systemOnly, update: systemOnly },
  admin: { hidden: true, readOnly: true },
}

/**
 * What one saved version changed, and why (issue 1295). Most edited counts these (`lib/mostEdited.ts`).
 *
 * Only `save-as-new` (`endpoints/versionEdit.ts`) writes them, in the version's own create. An upload,
 * a replacement and an import are not edits and leave them all empty. `changedParts` names the list:
 * `changedSlides` for a presentation.
 */
export const savedChangeFields = (changedParts: string): Field[] => [
  // The teacher's optional reason. The same tags, limits and validators as a forum post and a note.
  {
    name: 'changeTags',
    type: 'select',
    hasMany: true,
    options: [...POST_TAGS],
    validate: validateTags,
    ...written,
  },
  { name: 'changeNote', type: 'textarea', maxLength: MAX_NOTE_LENGTH, ...written },
  // 1-based places in this version's own list, the numbers forum posts use (`refSlide`).
  { name: changedParts, type: 'number', hasMany: true, index: true, ...written },
  // The version and the one it was saved from have lists of different lengths, so nothing was compared.
  { name: 'changeCountUnknown', type: 'checkbox', ...written },
  // The id of the imported version this one descends from (`lib/savedChange.ts` `findReleaseBase`).
  // ⚑ A NUMBER, NOT A RELATIONSHIP. Deleting that import would clear a relationship, and the edits of
  // two releases, whose numbers can mean different slides, would then be counted as one.
  { name: 'releaseBase', type: 'number', index: true, ...written },
]
