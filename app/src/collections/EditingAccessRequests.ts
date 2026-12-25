import type { CollectionConfig } from 'payload'

import { editingAccessEndpoints } from '../endpoints/editingAccessRequests'

export const EditingAccessRequests: CollectionConfig = {
  slug: 'editing-access-requests',
  admin: { hidden: true },
  lockDocuments: false,
  endpoints: editingAccessEndpoints,
  // The custom endpoints expose the caller's own submission and the scoped approval queue.
  access: { read: () => false, create: () => false, update: () => false, delete: () => false },
  indexes: [{ fields: ['requester', 'subjectGrade'], unique: true }],
  fields: [
    { name: 'requester', type: 'relationship', relationTo: 'users', required: true, index: true },
    {
      name: 'subjectGrade',
      type: 'relationship',
      relationTo: 'subject-grades',
      required: true,
      index: true,
    },
    {
      name: 'status',
      type: 'select',
      options: ['pending', 'approved', 'refused'],
      defaultValue: 'pending',
      required: true,
      index: true,
    },
    { name: 'decidedBy', type: 'relationship', relationTo: 'users' },
    { name: 'decidedAt', type: 'date' },
  ],
}
