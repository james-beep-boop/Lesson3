/** The three steps of an upload. `done` means all three are finished: the import report is shown. */
export type UploadStep = 'upload' | 'review' | 'import' | 'done'

export type UploadState = {
  /** Files are going to the server, or sending them is paused. */
  sending?: boolean
  /** The server has the files and is checking them. */
  checking?: boolean
  /** The report on the page: the check's, or the import's. */
  report?: 'check' | 'import'
  /** An import is running. */
  importing?: boolean
  /** The step that last failed: the check of files already sent, or an import. */
  failedAt?: 'review' | 'import'
  /** Files are chosen for a new batch, under the last import's report. */
  filesPicked?: boolean
}

/** Which step the step bar marks as current. A paused or failed upload stays on its step. */
export function uploadStep(state: UploadState): UploadStep {
  if (state.importing) return 'import'
  if (state.report === 'import' && !state.filesPicked) return 'done'
  if (state.sending) return 'upload'
  // A failed import keeps its check report to try again. Without one, the files go again.
  if (state.failedAt === 'import' && state.report === 'check') return 'import'
  if (state.report === 'check' || state.checking || state.failedAt === 'review') return 'review'
  return 'upload'
}
