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
 * a replacement and an import are not edits and leave them all empty. `changed` holds what differs:
 * {@link changedSlideFields} for a presentation, {@link changedPlanPartFields} for a lesson plan.
 */
export const savedChangeFields = (changed: Field[]): Field[] => [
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
  ...changed,
  // The id of the imported version this one descends from (`lib/savedChange.ts` `findReleaseBase`).
  // ⚑ A NUMBER, NOT A RELATIONSHIP. Deleting that import would clear a relationship, and the edits of
  // two releases, whose numbers can mean different slides, would then be counted as one.
  { name: 'releaseBase', type: 'number', index: true, ...written },
]

export const changedSlideFields: Field[] = [
  // 1-based places in this version's own list, the numbers forum posts use (`refSlide`).
  { name: 'changedSlides', type: 'number', hasMany: true, index: true, ...written },
  // The version and the one it was saved from have lists of different lengths, so nothing was compared.
  { name: 'changeCountUnknown', type: 'checkbox', ...written },
]

/**
 * Issue 1296 (`lib/planChange.ts`). A row for each changed part: a phase of a lesson, another field of
 * a lesson, a whole lesson, or a part of the plan itself, which has no lesson.
 */
export const changedPlanPartFields: Field[] = [
  {
    name: 'changedParts',
    type: 'array',
    ...written,
    fields: [
      { name: 'lessonKey', type: 'text' },
      // Its number when this was saved, for the row's name. The key says which lesson it is.
      { name: 'lessonNumber', type: 'number' },
      { name: 'part', type: 'text', required: true },
    ],
  },
  // The key each lesson's changes are counted under, in the lessons' order. A save from this version
  // carries them on, so one lesson keeps one key however often its title or place changes.
  // ⚑ NOT `lessonKeys`: a version from before those has none, and its documents may be attached by the
  // key its own titles give. Filling `lessonKeys` in later would detach them.
  { name: 'changeLessonKeys', type: 'text', hasMany: true, ...written },
]
