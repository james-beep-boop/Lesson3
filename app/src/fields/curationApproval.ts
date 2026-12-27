import type { CollectionBeforeChangeHook, Field } from 'payload'

import { isSiteAdmin, staffUser } from '../access'
import { CURATION_DECISION_MAX_LENGTH } from '../lib/curationApproval'

export const curationApprovalSelect = {
  curationApprovedAt: true,
  curationApprovedBy: true,
} as const

const locked = { create: () => false, update: () => false }
const admin = { hidden: true, readOnly: true }

export const curationApprovalFields: Field[] = [
  { name: 'curationApprovedAt', type: 'date', admin, access: locked },
  {
    name: 'curationApprovedBy',
    type: 'relationship',
    relationTo: 'users',
    admin,
    access: { ...locked, read: ({ req }) => isSiteAdmin(staffUser(req.user)) },
  },
  {
    name: 'curationDecision',
    type: 'text',
    maxLength: CURATION_DECISION_MAX_LENGTH,
    admin,
    access: locked,
  },
]

// Field access is skipped by overrideAccess. Drop these keys from the data Payload is about
// to persist, even on a trusted copy or import. An ordinary update leaves the columns alone.
export const protectCurationApproval: CollectionBeforeChangeHook = ({ data }) => {
  delete data.curationApprovedAt
  delete data.curationApprovedBy
  delete data.curationDecision
  return data
}
