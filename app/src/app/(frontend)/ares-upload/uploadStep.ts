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
  /** The last import failed, and its check report is still shown to try again. */
  importFailed?: boolean
}

/** Which step the step bar marks as current. A paused or failed upload stays on its step. */
export function uploadStep(state: UploadState): UploadStep {
  if (state.importing) return 'import'
  if (state.report === 'import') return 'done'
  if (state.sending) return 'upload'
  if (state.report === 'check') return state.importFailed ? 'import' : 'review'
  if (state.checking) return 'review'
  return 'upload'
}
