import { OFFERED_GRADES } from './substrand'

export const TEACHING_GRADES = OFFERED_GRADES
export const TEACHING_PATH = '/what-i-teach'

export type GridCell = { id: number }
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

/** "Grade 10", "Grade 10 and Grade 11", "Grade 10, Grade 11 and Grade 12". */
export function listGrades(grades: number[]): string {
  const names = grades.map((grade) => `Grade ${grade}`)
  if (names.length < 2) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
