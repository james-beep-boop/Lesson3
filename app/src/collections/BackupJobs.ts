import type { CollectionConfig } from 'payload'
import { backupJobNames, backupJobResults } from '../lib/backupJobProtocol'

export const BackupJobs: CollectionConfig = {
  slug: 'backup-jobs',
  admin: { hidden: true },
  lockDocuments: false,
  access: {
    create: () => false,
    read: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    // Keep the name and ID even if the account is later deleted.
    { name: 'actor', type: 'text', required: true },
    { name: 'actorId', type: 'number', required: true },
    { name: 'job', type: 'select', required: true, options: [...backupJobNames] },
    { name: 'result', type: 'select', required: true, options: [...backupJobResults] },
  ],
}
