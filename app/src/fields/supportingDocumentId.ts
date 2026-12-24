import type { TextField } from 'payload'

import { systemOnly } from '../access/bundle'

/** Request context for one import create, supplied by writeImportAttachment. */
export const SUPPORTING_DOCUMENT_ID = 'lesson3:supportingDocumentId'

/**
 * The permanent ARES document ID (issue 1215), shared by the Word file and its PDF. Field access does
 * not apply to a trusted write, so the hook drops any ID that did not come from the import.
 */
export const documentIdField: TextField = {
  name: 'documentId',
  type: 'text',
  access: { create: systemOnly, update: systemOnly },
  admin: { hidden: true, readOnly: true },
  hooks: {
    beforeChange: [
      ({ operation, previousValue, req }) =>
        (operation === 'create' ? req.context[SUPPORTING_DOCUMENT_ID] : previousValue) ?? null,
    ],
  },
}
