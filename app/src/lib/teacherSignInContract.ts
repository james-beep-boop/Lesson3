export const MAX_TEACHER_ROWS = 500
export const MAX_TEACHER_CSV_BYTES = 1024 * 1024
export const MAX_TEACHER_NAME_LENGTH = 200

export const FIRST_SIGN_IN_PATH = '/first-sign-in'
export const FIRST_SIGN_IN_FAILURE =
  'That email and code do not match a current sign-in code. Ask your Site administrator for a new code.'

/** First sign-in refuses the sign-in code itself as the new password (issue 982). */
export const CODE_AS_PASSWORD =
  'Your new password must be different from your sign-in code. Choose another password.'

/**
 * True when a new password is the sign-in code itself: any case, with or without the dash or spaces,
 * the same forgiveness `normalizeResetCode` gives the code. Saved as the password, the printed code
 * would keep signing in after it was used, so both first sign-in forms and the server refuse it.
 */
export function passwordIsSignInCode(password: string, code: string): boolean {
  const bare = (text: string) => text.toUpperCase().replace(/[\s-]/g, '')
  return bare(code) !== '' && bare(password) === bare(code)
}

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
  ready: number
  withCodes: number
  notAdded: number
  rejected: RejectedTeacherRow[]
}
