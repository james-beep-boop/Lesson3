import { CURATION_APPROVAL_LABEL } from '../lib/curationApproval'

export default function CurationApprovalLabel({ approver }: { approver?: string | null }) {
  return (
    <span className="curation-approval-label">
      {CURATION_APPROVAL_LABEL}
      {approver && <> · {approver}</>}
    </span>
  )
}
