export const MAX_PASSWORD_LENGTH = 1024
export const INITIAL_PASSWORD_ERROR = 'Password must be at least 8 characters.'
export const SAME_PASSWORD_ERROR = 'Choose a password that is different from your current one.'
export const PASSWORDS_DIFFER = 'The two passwords are not the same. Type them again.'

export const CHOOSE_PASSWORD_PATH = '/choose-password'
export const CHOOSE_PASSWORD_ENDPOINT = '/choose-password'

// Only the import and password-change endpoints set this server-side Payload context key.
export const WRITE_PASSWORD_CHANGE_FLAG = 'lesson3:writePasswordChangeFlag'

export function isValidInitialPassword(value: string): boolean {
  return value.length >= 8 && value.length <= MAX_PASSWORD_LENGTH && value.trim() !== ''
}
