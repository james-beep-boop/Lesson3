export const CURATION_APPROVAL_LABEL = 'Approved by the curation committee'
export const CURATION_DECISION_MAX_LENGTH = 120

type Approval = {
  curationApprovedAt?: string | null
  curationApprovedBy?: number | { name?: string | null } | null
}

/** The caller's read access controls whether the relationship can be populated. */
export function curationApproverName(version: Approval): string | null {
  const approver = version.curationApprovedBy
  return version.curationApprovedAt && approver && typeof approver === 'object'
    ? (approver.name ?? null)
    : null
}
