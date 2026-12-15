import type { CollectionConfig } from 'payload'

import { isSiteAdmin, isSubjectAdminForAny, staffUser } from '../access'
import { USAGE_ACTIONS, USAGE_NUMBERS, USAGE_PERIODS } from '../lib/usageCounts'

/**
 * Usage counts (SPEC "Usage counts", issue 877): one row per week × action × scope. Written only by
 * server code (`lib/usageCounts.ts`, raw SQL for the atomic increment); nobody creates, changes or
 * deletes a row through the API. Site and Subject Administrators may read every row (the screen,
 * a later issue, decides what to show); Teachers read none.
 *
 * ⚑ NO USER, DAY OR TIME. `timestamps: false` drops Payload's createdAt/updatedAt, and no field names
 * a person. The week (its Monday, Africa/Nairobi) is the finest grain anywhere.
 *
 * `subjectGrade` is a plain number, not a relationship: a count is kept for good, so it must survive
 * the subject-grade's deletion, and with no foreign key a count never waits on a lock the caller's
 * transaction holds.
 */
export const UsageCounts: CollectionConfig = {
  slug: 'usage-counts',
  admin: { hidden: true },
  lockDocuments: false,
  timestamps: false,
  access: {
    read: ({ req }) => {
      const user = staffUser(req.user)
      return isSiteAdmin(user) || isSubjectAdminForAny(user)
    },
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    // Every column below that tells two rows apart, JSON-encoded: the target of the upsert's
    // ON CONFLICT (`countKey`).
    { name: 'key', type: 'text', required: true, unique: true },
    // The Monday of the week (YYYY-MM-DD). For unique users: the last week the number covers.
    { name: 'week', type: 'text', required: true, index: true },
    {
      name: 'action',
      type: 'select',
      required: true,
      options: [...USAGE_ACTIONS, ...USAGE_NUMBERS],
    },
    // Unique users only: the period the number is for.
    { name: 'periodKind', type: 'select', options: [...USAGE_PERIODS] },
    { name: 'periodStart', type: 'text' },
    // The scope. School-wide rows leave all three empty. A plan is `ares:<unitId>`, else
    // `plan:<id>`; a lesson is its lesson key (`ares:<lessonId>`, else its local key): `planKeyOf`
    // and `lessonKeyAt` in lib/usageCounts.ts.
    { name: 'subjectGrade', type: 'number' },
    { name: 'planKey', type: 'text' },
    { name: 'lessonKey', type: 'text' },
    { name: 'count', type: 'number', required: true },
  ],
}

/**
 * Who was active in a period that is still running, and from which week (issue 877): the seen list
 * behind unique users. It holds user ids, so nobody reads, writes or deletes it through the API. The
 * nightly job deletes a period's rows when it writes the period's final numbers, so a closed period
 * keeps only numbers.
 */
export const UsageSeen: CollectionConfig = {
  slug: 'usage-seen',
  admin: { hidden: true },
  lockDocuments: false,
  timestamps: false,
  access: {
    read: () => false,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'key', type: 'text', required: true, unique: true },
    { name: 'periodKind', type: 'select', required: true, options: [...USAGE_PERIODS] },
    { name: 'periodStart', type: 'text', required: true },
    // Empty for the school.
    { name: 'subjectGrade', type: 'number' },
    // A plain number for the same reasons as `subjectGrade` above.
    { name: 'user', type: 'number', required: true },
    // The week (its Monday) the user was first active in the period, so every weekly "so far"
    // number can be worked out exactly, however late the nightly job runs.
    { name: 'firstWeek', type: 'text', required: true },
  ],
  indexes: [{ fields: ['periodKind', 'periodStart'] }],
}
