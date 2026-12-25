/**
 * The browser-storage key that records the teacher tour as seen in this browser. Since issue 730 the
 * account remembers it too (`tourSeenAt`); this key is still written, and a browser that has it saves it
 * to an account that does not.
 *
 * Its own import-free module so the dialog and the browser-test sign-in helper share ONE spelling:
 * the tests pre-dismiss the dialog for the pages they exercise, and a key that drifted would leave
 * the modal covering every page again with nothing to say why (2026-10-17: 28 browser tests failed
 * exactly that way after the dialog arrived).
 */
export const welcomeDismissedKey = (userId: number | string): string =>
  `welcome-dismissed-${userId}`

/**
 * The browser-storage key that records the editing-access tour as seen, per account and per
 * subject-grade (issue 634). Kept here beside `welcomeDismissedKey` for the same reason: the browser-test
 * sign-in helper pre-dismisses it with this exact spelling.
 */
export const editingTourSeenKey = (
  userId: number | string,
  subjectGradeId: number | string,
): string => `editing-tour-seen-${userId}-${subjectGradeId}`
