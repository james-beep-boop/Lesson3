import type { CollectionBeforeDeleteHook, CollectionConfig } from 'payload'
import { APIError } from 'payload'

import { authenticated, canManageCurriculum, siteAdminOnly, toId } from '../access'
import { deleteSubjectGradeEditingRequests } from '../hooks/editingAccessRequests'
import { takeAdminCountLock } from '../hooks/userRoles'
import { heldItemsRefusal } from '../lib/deletedItems'
import { isGradeLevel, MAX_GRADE, MIN_GRADE } from '../lib/gradeLevels'
import type { User } from '../payload-types'

/**
 * Delete guard (audit 2026-07-04). `lesson_plans.subject_grade_id`, `lesson_bundle_versions.
 * subject_grade_id` and `users_assignments.subject_grade_id` are all NOT NULL with ON DELETE SET
 * NULL FKs, so deleting a referenced SubjectGrade raised Postgres 23502 — surfaced in the admin as
 * the opaque "An unknown error has occurred" (the same trap the plan/user cascades close).
 *
 *  - CONTENT blocks the delete with an actionable message: removing lesson plans as a taxonomy
 *    side effect would be far too destructive to cascade.
 *  - HELD ITEMS block too: Recently deleted restores them under this same subject-grade ID.
 *  - ROLE ASSIGNMENTS cascade: a grant scoped to a subject-grade that is going away is meaningless,
 *    so the rows are removed from their holders (same fan-out shape as autoDemotePriorSubjectAdmins;
 *    `skipAutoDemote` because removing rows can never grant anything).
 *
 * Runs on every path incl. system/overrideAccess — same posture as `enforceOfficialNotDeletable`;
 * callers that legitimately clear a subject-grade (fixture teardown) delete its content and its held
 * items first.
 */
const guardSubjectGradeDelete: CollectionBeforeDeleteHook = async ({ id, req }) => {
  // Role changes and request writes use this same lock before locking user or curriculum rows.
  await takeAdminCountLock(req)
  const plans = await req.payload.count({
    collection: 'lesson-plans',
    where: { subjectGrade: { equals: id } },
    overrideAccess: true,
    req,
  })
  if (plans.totalDocs > 0) {
    throw new APIError(
      `${plans.totalDocs} lesson plan(s) still use this subject grade — delete them first (Manage → Lesson plans → Delete a plan (all versions)).`,
      409,
    )
  }
  // Versions normally go with their plan, but check directly too — an orphaned row would 23502 the
  // same way, and this message beats that one.
  const versions = await req.payload.count({
    collection: 'lesson-bundle-versions',
    where: { subjectGrade: { equals: id } },
    overrideAccess: true,
    req,
  })
  if (versions.totalDocs > 0) {
    throw new APIError(
      `${versions.totalDocs} lesson plan version(s) still reference this subject grade — delete them first.`,
      409,
    )
  }
  // After the counts above, not before: a plan delete commits its hold with it, so one that commits
  // while this runs is seen either as a plan or as a held item. A restore waits for the lock above.
  const refusal = await heldItemsRefusal(req, Number(id))
  if (refusal) throw new APIError(refusal, 409)

  // Collect EVERY holder before writing (paginated, mirroring autoDemotePriorSubjectAdmins): the
  // old single find silently capped at 1000, and leftovers past the cap would hit the very
  // FK/not-null failure this guard exists to prevent. Collect-then-write, not walk-and-write —
  // each update removes the holder from the match set, which would skip rows mid-walk.
  const holders: User[] = []
  let page = 1
  for (;;) {
    const res = await req.payload.find({
      collection: 'users',
      where: { 'assignments.subjectGrade': { equals: id } },
      depth: 0,
      limit: 200,
      page,
      sort: 'id',
      overrideAccess: true,
      req,
    })
    holders.push(...res.docs)
    if (!res.hasNextPage) break
    page += 1
  }
  for (const holder of holders) {
    await req.payload.update({
      collection: 'users',
      id: holder.id,
      data: {
        assignments: (holder.assignments ?? []).filter((a) => toId(a.subjectGrade) !== Number(id)),
      },
      overrideAccess: true,
      req,
      // `systemAssignmentWrite`: this cascade maintains an invariant, it is not the requesting user
      // exercising authority — see `enforceAssignmentScope`.
      context: { skipAutoDemote: true, systemAssignmentWrite: true },
    })
  }
}

/**
 * SubjectGrade = subject + integer grade (SPEC §8). The assignable unit roles
 * attach to. Displayed as "<Subject> — Grade N". "Math Grade 4" and "Math Grade 5"
 * are independent. `class` is a reserved word — the entity is always SubjectGrade.
 */
export const SubjectGrade: CollectionConfig = {
  slug: 'subject-grades',
  admin: {
    useAsTitle: 'displayName',
    defaultColumns: ['displayName', 'subject', 'grade'],
    group: 'Curriculum',
    // Subject grades are managed in Manage → Subject grades (PR 3); the native table is replaced, not
    // hidden — see components/RedirectToManage for why the collection stays visible.
    components: {
      views: {
        list: { Component: '@/components/RedirectToManage#RedirectSubjectGradesToManage' },
      },
    },
    hidden: ({ user }) => !canManageCurriculum(user as User),
  },
  // DB-level guarantee that (subject, grade) is unique — Payload's native compound index
  // (verified in installed source: collections/config/types `indexes`). The beforeValidate
  // check below is kept for a friendly error message (a raw unique-constraint violation is
  // opaque); together = defense in depth (hard DB constraint + good UX). See
  // docs/DECISIONS.md 2026-06-09.
  indexes: [{ unique: true, fields: ['subject', 'grade'] }],
  access: {
    read: authenticated,
    create: siteAdminOnly,
    update: siteAdminOnly,
    delete: siteAdminOnly,
  },
  hooks: {
    // Actionable block on referenced content + assignment-row cascade (see guardSubjectGradeDelete).
    beforeDelete: [guardSubjectGradeDelete, deleteSubjectGradeEditingRequests],
    beforeValidate: [
      // Friendly duplicate check (the hard guarantee is the compound unique index above).
      //
      // ⚑ `APIError`, NOT a bare `Error` — and this is the whole point of the hook. A plain `throw new
      // Error(...)` from a Payload hook is treated as an unexpected fault: Payload logs it at error
      // level and returns a generic **500 "Something went wrong."**, so the message below never
      // reached the user. This hook exists *only* to replace an opaque failure with a readable one,
      // and for its whole life it produced an opaque failure of its own — worse than the raw
      // unique-constraint violation it was meant to improve on, because a 500 also reads as "the app
      // is broken" rather than "fix this field". `APIError(msg, 400)` is what surfaces the string, and
      // it is the pattern `guardSubjectGradeDelete` above already uses correctly.
      //
      // Found 2026-08-03 while chasing an operator report of a "stale subject" on this form. Not the
      // reported bug (still unreproduced), but very likely what was actually seen: the save fails with
      // an unexplained error, Payload keeps the submitted values in the form, and a form that will not
      // save while showing the old values reads exactly like a value that is stuck.
      async ({ data, req, originalDoc }) => {
        if (!data) return data
        const subjectValue = 'subject' in data ? data.subject : originalDoc?.subject
        const gradeValue = 'grade' in data ? data.grade : originalDoc?.grade
        if (!subjectValue || gradeValue == null) return data
        const subjectId = typeof subjectValue === 'object' ? subjectValue.id : subjectValue
        const existing = await req.payload.find({
          collection: 'subject-grades',
          depth: 0,
          limit: 1,
          req,
          where: {
            and: [{ subject: { equals: subjectId } }, { grade: { equals: gradeValue } }],
          },
        })
        const clash = existing.docs[0]
        if (clash && clash.id !== originalDoc?.id) {
          throw new APIError(`Grade ${gradeValue} already exists for that subject.`, 400)
        }
        return data
      },
    ],
    beforeChange: [
      // Maintain the stored "<Subject> — Grade N" title (a virtual field can't be
      // useAsTitle unless it maps to a single relationship field).
      async ({ data, req, originalDoc }) => {
        if (!data) return data
        const subjectValue = 'subject' in data ? data.subject : originalDoc?.subject
        const gradeValue = 'grade' in data ? data.grade : originalDoc?.grade
        if (!subjectValue || gradeValue == null) return data
        const subjectId = typeof subjectValue === 'object' ? subjectValue.id : subjectValue
        const subject = await req.payload.findByID({
          collection: 'subjects',
          id: subjectId,
          depth: 0,
          req,
        })
        data.displayName = `${subject.name} — Grade ${gradeValue}`
        return data
      },
    ],
  },
  fields: [
    {
      name: 'subject',
      type: 'relationship',
      relationTo: 'subjects',
      required: true,
    },
    {
      name: 'grade',
      type: 'number',
      required: true,
      min: MIN_GRADE,
      max: MAX_GRADE,
      admin: { step: 1, description: 'Grades 1–12.' },
      validate: (value: number | null | undefined) =>
        isGradeLevel(value) || `Grade must be a whole number from ${MIN_GRADE} to ${MAX_GRADE}.`,
    },
    {
      // Stored "<Subject> — Grade N" title, kept current by the beforeChange hook.
      name: 'displayName',
      type: 'text',
      admin: { readOnly: true },
      access: { update: () => false },
    },
  ],
}
