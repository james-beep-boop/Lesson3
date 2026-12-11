import { OFFERED_GRADES } from './substrand'

export const TEACHING_GRADES = OFFERED_GRADES
export const TEACHING_PATH = '/what-i-teach'

export type GridCell = { id: number; state: 'available' | 'pending' | 'granted' }
export type GridRow = { id: number; name: string; cells: Partial<Record<number, GridCell>> }
export type GridColumn = { grade: number; comingLater?: boolean }

export type PendingCell = {
  id: number
  subjectGradeId: number
  subjectId: number
  subject: string
  grade: number
}

export type PendingTeacher = {
  id: number
  name: string
  email?: string
  requests: PendingCell[]
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** The Manage banner's heading, naming each kind that is waiting; null when nothing is. */
export function awaitingApprovalHeading(accounts: number, requests: number): string | null {
  const parts = [
    accounts > 0 ? plural(accounts, 'new account', 'new accounts') : null,
    requests > 0 ? plural(requests, 'editing request', 'editing requests') : null,
  ].filter((part) => part !== null)
  if (!parts.length) return null
  const verb = accounts + requests === 1 ? 'is' : 'are'
  return `${parts.join(' and ')} ${verb} waiting for your approval`
}
