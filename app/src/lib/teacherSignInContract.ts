export const MAX_TEACHER_ROWS = 500
export const MAX_TEACHER_CSV_BYTES = 1024 * 1024
export const MAX_TEACHER_NAME_LENGTH = 200

export const FIRST_SIGN_IN_PATH = '/first-sign-in'
export const FIRST_SIGN_IN_FAILURE =
  'That email and code do not match a current sign-in code. Ask your Site administrator for a new code.'

/**
 * The sign-in page's answer to an email and a valid sign-in code (issue 982): no session yet, only
 * the name on the account for the "Choose your password" step, which redeems the code through
 * `POST /api/users/first-sign-in`.
 */
export interface CodeSignInAnswer {
  firstSignIn: { name: string }
}

export interface TeacherCode {
  id: number
  name: string
  email: string
  code: string
}

export interface TeacherCodeSheet {
  codes: TeacherCode[]
  expiresAt: string
  /** The saved school address for teachers when the sheet was made (issue 979); null: none. */
  schoolAddress: string | null
}

export interface RejectedTeacherRow {
  line: number
  reason: string
}

export interface TeacherImportReport extends TeacherCodeSheet {
  added: number
  notAdded: number
  rejected: RejectedTeacherRow[]
}
