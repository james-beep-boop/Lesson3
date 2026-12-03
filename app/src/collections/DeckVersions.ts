import { ValidationError, type CollectionConfig } from 'payload'

import { systemOnly } from '../access/bundle'
import {
  enforceVersionImmutable,
  versionUpdateGrantForFormRenderOnly,
} from '../access/versionImmutability'
import {
  lessonBundleVersionCreate,
  lessonBundleVersionDelete,
  lessonBundleVersionRead,
} from '../access/versioning'
import { recordPlanLessonTitle } from '../decks/planLessonTitle'
import {
  comparableDeckContent,
  deckAidsFields,
  deckFieldErrors,
  deckFieldSplit,
  deckSpecFields,
} from '../decks/storage'
import { deckReleaseFingerprintField, stampDeckAncestry } from '../decks/versionIdentity'
import { deckRecoveryEndpoints } from '../endpoints/recovery'
import { promoteVersionEndpoint, saveVersionEndpoint } from '../endpoints/versionEdit'
import { ancestryKeyFields, originInstallationField, worldwideIdField } from '../fields/identity'
import { versionAuthorField, versionNumberField } from '../fields/versionMetadata'
import { refreshMutationAuthority } from '../hooks/mutationAuthority'
import { guardOfficialDeletion, guardVersionSubjectGrade } from '../hooks/versionSeries'
import { deckSeries } from '../lib/versionSeries'
import { cascadeDeleteDeckVersionRecovery } from './EditRecovery'

const fixed = { create: systemOnly, update: systemOnly }

export const DeckVersions: CollectionConfig = {
  slug: deckSeries.versions,
  labels: { singular: 'Presentation version', plural: 'Presentation versions' },
  lockDocuments: false,
  disableDuplicate: true,
  indexes: [{ fields: [deckSeries.parentKey, 'semver'], unique: true }],
  admin: {
    group: false,
    useAsTitle: 'semver',
    defaultColumns: ['deck', 'semver', 'author', 'updatedAt'],
    components: {
      edit: {
        beforeDocumentControls: [
          {
            path: '@/components/LessonControls/server#default',
            serverProps: { versionCollection: deckSeries.versions },
          },
        ],
      },
    },
  },
  access: {
    read: lessonBundleVersionRead,
    create: lessonBundleVersionCreate,
    update: versionUpdateGrantForFormRenderOnly,
    delete: lessonBundleVersionDelete,
  },
  hooks: {
    beforeOperation: [refreshMutationAuthority],
    beforeValidate: [
      guardVersionSubjectGrade(deckSeries),
      ({ data, operation, req }) => {
        if (operation !== 'create' || !data) return data
        const errors = deckFieldErrors(data)
        if (errors.length) {
          throw new ValidationError({ collection: deckSeries.versions, errors }, req.t)
        }
        return data
      },
    ],
    beforeChange: [enforceVersionImmutable, recordPlanLessonTitle, stampDeckAncestry],
    // ⚑ The same delete race as plans (`decks.official_version_id` is ON DELETE SET NULL). The lock and
    // its reasoning are the ⚑ on `guardOfficialDeletion` in hooks/versionSeries.ts; no deck test pins it yet.
    beforeDelete: [guardOfficialDeletion(deckSeries), cascadeDeleteDeckVersionRecovery],
  },
  endpoints: [
    ...deckRecoveryEndpoints,
    saveVersionEndpoint(deckSeries, {
      policy: deckFieldSplit,
      validate: deckFieldErrors,
      compare: comparableDeckContent,
    }),
    promoteVersionEndpoint(deckSeries),
  ],
  fields: [
    worldwideIdField(),
    originInstallationField(),
    deckReleaseFingerprintField,
    ...ancestryKeyFields.filter(({ name }) => name !== 'mergedFromKey'),
    {
      name: deckSeries.parentKey,
      label: 'Presentation',
      type: 'relationship',
      relationTo: deckSeries.parent,
      required: true,
      access: fixed,
      admin: { hidden: true },
    },
    {
      name: 'subjectGrade',
      type: 'relationship',
      relationTo: 'subject-grades',
      required: true,
      access: fixed,
      admin: { hidden: true },
    },
    {
      name: 'sourceVersion',
      type: 'relationship',
      relationTo: deckSeries.versions,
      access: fixed,
      label: 'Based on version',
      admin: { position: 'sidebar', readOnly: true },
    },
    versionAuthorField,
    versionNumberField,
    { name: 'spec', type: 'group', label: 'Presentation', fields: deckSpecFields },
    ...deckAidsFields,
    // Written by `recordPlanLessonTitle` (decks/planLessonTitle.ts) on create. Null for a deck made
    // before this field existed.
    {
      name: 'planLessonTitle',
      type: 'text',
      label: 'Lesson title when made',
      access: { ...fixed, read: systemOnly },
      admin: { hidden: true },
    },
  ],
}
