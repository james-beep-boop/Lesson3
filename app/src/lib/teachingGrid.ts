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
