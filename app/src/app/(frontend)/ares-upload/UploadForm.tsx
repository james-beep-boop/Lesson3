'use client'

import { useRestoreAfterDelete } from '@/components/Manage/DeletedItemsRetention'
import { ImportCleanupWarnings } from '@/components/Manage/ImportCleanupWarnings'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
  type SyntheticEvent,
} from 'react'

import {
  aresDirectTooLarge,
  MAX_ARES_DIRECT_BYTES,
  MAX_ARES_ZIP_BYTES,
} from '@/ingest/aresUpload/limits'
import { count as countOf } from '@/ingest/aresUpload/reviewGroups'
import type { UploadChoices, UploadReport } from '@/ingest/aresUpload/types'
import type { TaxonomyKey } from '@/ingest/taxonomy'
import {
  changedUnanswered,
  includesReplacement,
  selectedRows,
  versionUnanswered,
} from '@/ingest/aresUpload/selection'
import { holdScreenOn } from '@/lib/screenWakeLock'
import { caughtErrorMessage } from '@/lib/wireError'
import { droppedFolder, FOLDER_READ_FAILED, TooManyFilesError } from './droppedFolder'
import {
  backgroundProgress,
  backgroundUploadStatus,
  findAresZip,
  postAresUpload as post,
  requireZipResponse,
  stageAresZip,
  waitForBackgroundUpload,
  zipAction,
  zipPercent,
  type BackgroundStatus,
  type ZipProgress,
} from '@/lib/client/resumableZip/sendZip'
import { PasswordAndImport } from './PasswordAndImport'
import { importSummary, notImportedEither, theirs } from './reportWording'
import { pendingTaxonomy, postBackgroundCheck, send } from './uploadRequests'
import { useReportLists } from './useReportLists'
import { uploadStep } from './uploadStep'
import { ProgressLine, StepBar } from './UploadSteps'

// The changed-files question starts unanswered (`replaceAll` undefined).
const initialChoices: UploadChoices = { destinations: {}, replace: [] }

type PausedZip = ZipProgress & { offer?: boolean; choices?: UploadChoices }

type DestinationChoice = UploadChoices['destinations'][string]

// `headingLevel` ranks the receipt's headings under the page's own heading: h2 on the direct upload
// page, h3 inside the Manage row, whose title is already an h2.
// `earlierUpload`: the server is checking or importing this user's ZIP, or holds its result.
export function UploadForm({
  headingLevel: Heading = 'h2',
  earlierUpload = false,
}: {
  headingLevel?: 'h2' | 'h3'
  earlierUpload?: boolean
}) {
  const restoreAfterDelete = useRestoreAfterDelete()
  const filesInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const previousSelection = useRef<FileList | null>(null)
  const uploadInFlight = useRef(false)
  const [files, setFiles] = useState<File[]>([])
  const [paths, setPaths] = useState<string[]>()
  const [choices, setChoices] = useState<UploadChoices>(initialChoices)
  const [report, setReport] = useState<UploadReport>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // True from Upload and review (or Check these choices) until the report or an error shows.
  const [checking, setChecking] = useState(false)
  const [importing, setImporting] = useState(false)
  // The step that last failed, so the step bar stays on it: the check of files already sent, or an
  // import, whose report waits for a retry.
  const [failedAt, setFailedAt] = useState<'review' | 'import'>()
  const [sendingZip, setSendingZip] = useState(false)
  const [sentPercent, setSentPercent] = useState<number>()
  const [lookingUpZip, setLookingUpZip] = useState(false)
  const [pausedZip, setPausedZip] = useState<PausedZip>()
  // True while files go to the server and it checks or imports them, with the screen held on.
  const [keepingOpen, setKeepingOpen] = useState(false)
  const [pendingDestinations, setPendingDestinations] = useState<UploadChoices['destinations']>({})
  const [taxonomy, setTaxonomy] = useState<TaxonomyKey[]>([])
  const [reviewNeeded, setReviewNeeded] = useState(false)
  // A ZIP sent in parts is checked and imported on the server, which carries on if the page closes.
  const [job, setJob] = useState<BackgroundStatus>()
  // The choices an import used, for the receipt's wording.
  const [importedWith, setImportedWith] = useState<UploadChoices>()
  const unmounted = useRef(false)

  // Empties both pickers and forgets the choices made for the files they held.
  function clearPicker(source?: HTMLInputElement) {
    previousSelection.current = null
    for (const input of [filesInput.current, folderInput.current]) {
      if (input && input !== source) input.value = ''
    }
    setChoices(initialChoices)
    setPendingDestinations({})
    setTaxonomy([])
    setReviewNeeded(false)
  }

  function cancelCheckedUpload() {
    if (!report?.uploadId || report.imported) return
    const form = new FormData()
    form.set('action', 'cancel')
    form.set('uploadId', report.uploadId)
    void post(form).catch(() => {})
  }

  function choose(next: File[], source?: HTMLInputElement, folderPaths?: string[]) {
    cancelCheckedUpload()
    clearPicker(source)
    setFiles(next)
    setFailedAt(undefined)
    const nextPaths =
      folderPaths ??
      (next[0]?.webkitRelativePath ? next.map((file) => file.webkitRelativePath) : undefined)
    setPaths(nextPaths)
    // An import's receipt stays until the next check starts.
    if (!report?.imported) setReport(undefined)
    setError('')
    setPausedZip(undefined)
    const [file] = next
    if (
      next.length === 1 &&
      !nextPaths &&
      /\.zip$/i.test(file.name) &&
      file.size > MAX_ARES_DIRECT_BYTES &&
      file.size <= MAX_ARES_ZIP_BYTES
    ) {
      setLookingUpZip(true)
      void findAresZip(file)
        .then((progress) => {
          if (progress) setPausedZip({ ...progress, offer: true })
        })
        .catch(() => {})
        .finally(() => setLookingUpZip(false))
    }
  }

  function chooseFromInput(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    choose(Array.from(input.files ?? []), input)
  }

  function openPicker(event: MouseEvent<HTMLInputElement>) {
    const input = event.currentTarget
    if (!input.files?.length) return
    // Let choosing the same file again fire change, and keep the selection if the picker is closed.
    const previous = new DataTransfer()
    for (const file of input.files) previous.items.add(file)
    previousSelection.current = previous.files
    input.value = ''
  }

  function cancelPicker(event: SyntheticEvent<HTMLInputElement>) {
    if (previousSelection.current) event.currentTarget.files = previousSelection.current
    previousSelection.current = null
  }

  const pickerHandlers = {
    onChange: chooseFromInput,
    onClick: openPicker,
    onCancelCapture: cancelPicker,
  }

  async function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    if (busy || lookingUpZip) return
    const { items, files } = event.dataTransfer
    const entries = Array.from(items).map((item) => item.webkitGetAsEntry?.())
    const folder = entries.find((entry) => entry?.isDirectory)
    if (!folder) {
      if (files.length) choose(Array.from(files))
      return
    }
    if (entries.length > 1) {
      setError('Drop one folder at a time.')
      return
    }
    setBusy(true)
    try {
      const result = await droppedFolder(folder as FileSystemDirectoryEntry)
      choose(result.files, undefined, result.paths)
    } catch (error) {
      setError(error instanceof TooManyFilesError ? error.message : FOLDER_READ_FAILED)
    } finally {
      setBusy(false)
    }
  }

  function onStale() {
    cancelCheckedUpload()
    setReport(undefined)
  }

  // Holds the screen on, and asks to keep the page open, while files are sent and checked or
  // imported: a phone that sleeps or leaves the page stops the upload (#791).
  function keepOpen() {
    setKeepingOpen(true)
    const letScreenSleep = holdScreenOn()
    let released = false
    return () => {
      if (released) return
      released = true
      letScreenSleep()
      setKeepingOpen(false)
    }
  }

  function showCheck(result: UploadReport, used: UploadChoices, background = false) {
    setReport(result)
    // A resumed background check restores its destinations and waits for new version choices.
    if (background) {
      setChoices({ ...used, replaceAll: undefined, replace: [], planUpdate: undefined })
      setPendingDestinations(used.destinations)
    } else {
      setChoices(used)
    }
    if (!result.taxonomyDecided) {
      setTaxonomy(pendingTaxonomy(result))
    } else if (background) {
      setTaxonomy([])
    }
    setReviewNeeded(false)
  }

  function showReceipt(result: UploadReport, used: UploadChoices | undefined) {
    setImportedWith(used)
    setReport(result)
    clearPicker()
    setFiles([])
    setPaths(undefined)
  }

  function showFinished(status: BackgroundStatus) {
    setJob(undefined)
    // The server had the ZIP, so a failed job failed at its review or its import.
    if (status.state === 'failed') setFailedAt(status.action === 'import' ? 'import' : 'review')
    const result = status.report
    if (status.error) setError(status.error)
    if (!result) return
    if (result.imported) showReceipt(result, status.choices)
    else showCheck(result, status.choices ?? initialChoices, true)
  }

  async function waitForJob(uploadId: string) {
    const status = await waitForBackgroundUpload(uploadId, setJob, () => unmounted.current)
    if (status) showFinished(status)
  }

  // Reopening the page shows an upload that is still being checked or imported, or its result.
  const showEarlierUpload = useEffectEvent(async (status: BackgroundStatus | undefined) => {
    if (!status || unmounted.current) return
    if (status.state === 'done' || status.state === 'failed') {
      showFinished(status)
      return
    }
    setJob(status)
    setBusy(true)
    setImporting(status.action === 'import')
    try {
      await waitForJob(status.uploadId)
    } catch (error) {
      setError(caughtErrorMessage(error, "Couldn't check the files. Please try again."))
    } finally {
      setJob(undefined)
      setBusy(false)
      setImporting(false)
    }
  })
  useEffect(() => {
    unmounted.current = false
    if (earlierUpload)
      backgroundUploadStatus().then(
        (status) => void showEarlierUpload(status),
        () => undefined,
      )
    return () => {
      unmounted.current = true
    }
  }, [earlierUpload])

  // `recheck` checks a ZIP already on the server again, with new choices.
  async function check(resume?: PausedZip, recheck?: string) {
    if (uploadInFlight.current) return
    uploadInFlight.current = true
    setBusy(true)
    setChecking(true)
    setFailedAt(undefined)
    const letScreenSleep = keepOpen()
    setError('')
    setReport(undefined)
    setPausedZip(undefined)
    const next: UploadChoices = resume?.choices ?? {
      destinations: Object.fromEntries(
        Object.entries(pendingDestinations).filter(([, value]) => value.plan && value.lesson),
      ),
      taxonomy: report && !report.taxonomyDecided ? taxonomy : choices.taxonomy,
      replace: [],
    }
    // Once the server has the files, a failure is a failed review, not a failed upload.
    let sent = Boolean(recheck)
    try {
      let stagedZip: string | undefined
      if (!recheck && files.reduce((total, file) => total + file.size, 0) > MAX_ARES_DIRECT_BYTES) {
        const [file] = files
        if (files.length !== 1 || paths || !/\.zip$/i.test(file.name))
          throw new Error(aresDirectTooLarge)
        setSendingZip(true)
        const { id, received, paused } = await stageAresZip(file, setSentPercent, resume)
        if (paused) {
          setPausedZip({ id, received, choices: next })
          return
        }
        stagedZip = id
        sent = true
        setSendingZip(false)
      }
      if (stagedZip || recheck) {
        const response = await postBackgroundCheck(next, stagedZip, recheck)
        // The server has the ZIP. The page may now close or sleep.
        letScreenSleep()
        const { uploadId } = (await response.json()) as { uploadId: string }
        await waitForJob(uploadId)
        return
      }
      setSentPercent(0)
      showCheck(
        await send(
          {
            report,
            files,
            paths,
            onStale,
            onProgress: (percent) => {
              setSentPercent(percent)
              if (percent >= 100) sent = true
            },
          },
          'check',
          next,
        ),
        next,
      )
    } catch (error) {
      if (sent) setFailedAt('review')
      setError(caughtErrorMessage(error, "Couldn't check the files. Please try again."))
    } finally {
      letScreenSleep()
      setJob(undefined)
      setSendingZip(false)
      setSentPercent(undefined)
      setBusy(false)
      setChecking(false)
      uploadInFlight.current = false
    }
  }

  const resumeOnVisible = useEffectEvent(() => {
    if (document.visibilityState === 'visible' && pausedZip && !pausedZip.offer && !busy)
      void check(pausedZip)
  })
  useEffect(() => {
    const onVisible = () => resumeOnVisible()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  async function cancelPausedZip(id: string) {
    if (uploadInFlight.current) return
    uploadInFlight.current = true
    setBusy(true)
    setError('')
    try {
      const response = await post(zipAction('cancel-zip', id))
      if (response.status !== 404) await requireZipResponse(response)
      setPausedZip(undefined)
    } catch (error) {
      setError(caughtErrorMessage(error, "Couldn't cancel the upload. Please try again."))
    } finally {
      setBusy(false)
      uploadInFlight.current = false
    }
  }

  // The password comes from the box only when the import is sent, and is not kept.
  async function importFiles(password?: string) {
    setBusy(true)
    setImporting(true)
    setFailedAt(undefined)
    const letScreenSleep = keepOpen()
    setError('')
    try {
      const { confirmToken } = await send({ report, files, paths, onStale }, 'select', choices)
      const result = await send(
        { report, files, paths, onStale },
        'import',
        choices,
        confirmToken,
        password,
      )
      if (report?.background) {
        letScreenSleep()
        await waitForJob(report.uploadId!)
        return
      }
      showReceipt(result, choices)
    } catch (error) {
      setFailedAt('import')
      setError(caughtErrorMessage(error, "Couldn't import the files. Please try again."))
    } finally {
      letScreenSleep()
      setJob(undefined)
      setBusy(false)
      setImporting(false)
    }
  }

  const { selected, unanswered, versionOpen } = useMemo(() => {
    const selected = report ? selectedRows(report.rows, choices) : new Set<string>()
    return {
      selected,
      unanswered: Boolean(report && !report.imported && changedUnanswered(report.rows, choices)),
      versionOpen: Boolean(
        report && !report.imported && versionUnanswered(report.rows, choices, selected),
      ),
    }
  }, [report, choices])
  const needsPassword = useMemo(
    () => Boolean(report && includesReplacement(report.rows, selected)),
    [report, selected],
  )
  // Replacing a plan or presentation deletes nothing (issue 772); an older picture still goes.
  const deletesItems = useMemo(
    () =>
      report?.rows.some(
        (row) =>
          selected.has(row.id) &&
          row.status === 'replace' &&
          row.kind !== 'lesson-plan' &&
          !row.planUpdate,
      ),
    [report, selected],
  )
  // What to send again once the missing lesson plans are here.
  const sameUpload =
    report?.background || (files.length === 1 && !paths && /\.zip$/i.test(files[0].name))
      ? 'this ZIP'
      : 'these files'

  const onReplace = useCallback((id: string, checked: boolean) => {
    setChoices((previous) => ({
      ...previous,
      replace: checked ? [...previous.replace, id] : previous.replace.filter((row) => row !== id),
    }))
  }, [])
  const onDestination = useCallback((id: string, choice: DestinationChoice) => {
    setPendingDestinations((previous) => ({ ...previous, [id]: choice }))
    setReviewNeeded(true)
  }, [])

  const {
    changed,
    imported,
    importedRows,
    versionRows,
    nextVersion,
    lists,
    changedList,
    decisionList,
  } = useReportLists({
    report,
    choices,
    importedWith,
    pendingDestinations,
    onReplace,
    onDestination,
    sameUpload,
    Heading,
  })
  const updated = new Set(versionRows.map((row) => (row.kind === 'lesson-plan' ? 'plan' : 'deck')))
  const both = updated.size > 1
  const noun = both ? 'plan or presentation' : updated.has('deck') ? 'presentation' : 'plan'
  const olderLabel = both
    ? "'Based on an older plan' or 'Based on an older presentation'"
    : `'Based on an older ${noun}'`

  const choicesNeedCheck = report && (!report.taxonomyDecided || reviewNeeded)
  const changedHasVersion = Boolean(
    report?.planUpdateCheckTokens && changed?.rows.some(({ planUpdate }) => planUpdate),
  )
  // Rows ticked on their own that take over an Official ask Replace or Add in their own question,
  // unless the changed files' answer already says which.
  const askVersion =
    Boolean(report?.planUpdateCheckTokens) &&
    versionRows.some(({ individual }) => individual) &&
    !(changedHasVersion && choices.replaceAll === true)
  const importBlockedReason = choicesNeedCheck
    ? 'Check these choices first'
    : unanswered || versionOpen
      ? 'Choose what to do first'
      : !selected.size
        ? 'Nothing to import'
        : undefined
  const changedCount = changed?.rows.length ?? 0
  // One answer for the changed files. Replace and Add apply to plans and presentations that take
  // over from an ARES Official; other changed files are updated or kept.
  const answer = (
    id: string,
    label: string,
    picked: boolean,
    next: Pick<UploadChoices, 'replaceAll' | 'planUpdate'>,
    description: string,
    name = 'changedFiles',
  ) => (
    <div>
      <label className="ares-upload__choice">
        <input
          type="radio"
          name={name}
          checked={picked}
          onChange={() => setChoices({ ...choices, ...next })}
          aria-describedby={id}
        />
        {label}
      </label>
      <p id={id}>{description}</p>
    </div>
  )
  // Files sent in one request show their percentage until all of it has gone, then the review.
  const uploading = sendingZip || (checking && sentPercent !== undefined && sentPercent < 100)
  const step = uploadStep({
    sending: uploading || Boolean(pausedZip),
    checking: checking || job?.action === 'check',
    report: report ? (report.imported ? 'import' : 'check') : undefined,
    importing,
    failedAt,
    filesPicked: files.length > 0,
  })
  // Something always moves while the server works: a count where it gives one, else a moving bar.
  const progressText = uploading
    ? `Uploading… ${sentPercent ?? 0}%`
    : job
      ? backgroundProgress(job)
      : importing
        ? 'Importing… This can take several minutes for many files.'
        : busy && !pausedZip
          ? checking
            ? 'Reviewing files…'
            : 'Reading the folder…'
          : undefined
  const progressPercent = uploading
    ? (sentPercent ?? 0)
    : job && job.state !== 'queued' && job.total
      ? (job.done / job.total) * 100
      : undefined
  const progress = progressText && (
    <ProgressLine text={progressText} percent={progressPercent}>
      {keepingOpen && <p>Keep this page open and the screen on until it finishes.</p>}
      {job && (
        <p>
          You can close this page. The {job.action === 'import' ? 'import' : 'check'} carries on,
          and this page shows it when you come back.
        </p>
      )}
    </ProgressLine>
  )
  const checkShown = Boolean(report && !imported)
  // An import's progress sits beside the Import button, where the person pressed it (#983).
  const progressByImport = importing && checkShown
  return (
    <div className="ares-upload__form">
      <StepBar step={step} />
      {progress && !progressByImport ? (
        progress
      ) : step === 'upload' && !pausedZip ? (
        <p>
          Nothing is added to the library until you press <strong>Import</strong> in step 3.
        </p>
      ) : (
        checkShown &&
        !busy && (
          <p>
            Read the report below, answer any questions, then press <strong>Import</strong> at the
            bottom.
          </p>
        )
      )}
      {(!report || step === 'upload') && (
        <p className="ares-upload__notice">
          <strong>Large uploads take time.</strong> Choosing a big folder can take a while before
          the files appear. The page may look stuck or be slow to respond. That is normal: watch the
          counter.
        </p>
      )}
      <fieldset disabled={busy || lookingUpZip} className="ares-upload__fields">
        <legend>Choose what to upload</legend>
        <label>
          Files
          <input type="file" multiple ref={filesInput} {...pickerHandlers} />
        </label>
        {/* Phone browsers can't pick a folder or take a dropped file, so phones hide both. */}
        <label className="ares-upload__folder">
          Folder
          <input
            type="file"
            multiple
            ref={(input) => {
              folderInput.current = input
              input?.setAttribute('webkitdirectory', '')
            }}
            {...pickerHandlers}
          />
        </label>
        <div
          className="ares-upload__drop"
          onDragOver={(event) => event.preventDefault()}
          onDrop={drop}
        >
          {files.length ? (
            <span role="status">
              {files.length} {files.length === 1 ? 'file' : 'files'} selected.
            </span>
          ) : (
            'You can also drop a ZIP or folder here.'
          )}
        </div>
        {pausedZip && (
          <div>
            <p role="status">
              {pausedZip.offer
                ? `Resume the earlier upload (${zipPercent(pausedZip.received, files[0].size)}%)?`
                : `Upload paused at ${zipPercent(pausedZip.received, files[0].size)}%. Check the WiFi, then press Resume.`}
            </p>
            <button
              type="button"
              className="btn btn--primary lp-btn btn--style-primary"
              onClick={() => void check(pausedZip)}
            >
              Resume
            </button>
            <button
              type="button"
              className="btn lp-btn"
              onClick={() => void cancelPausedZip(pausedZip.id)}
            >
              Cancel upload
            </button>
          </div>
        )}
        {!pausedZip && (!report || imported) && (
          // `lp-btn` and `btn--style-primary` opt these buttons into Manage's button system
          // (custom.scss). The frontend page ignores both, and styles them with `btn--primary`.
          <button
            type="button"
            className="btn btn--primary lp-btn btn--style-primary"
            disabled={!files.length}
            onClick={() => void check()}
          >
            Upload and review
          </button>
        )}
      </fieldset>
      {(error || report?.error) && <p role="alert">{error || report?.error}</p>}
      {report?.background && !busy && (error || report.error) && (
        <button
          type="button"
          className="btn lp-btn"
          onClick={() => void check(undefined, report.uploadId)}
        >
          Check the files again
        </button>
      )}

      {report && (
        // Keyed so the receipt starts with its own, closed disclosures.
        <fieldset
          key={imported ? 'receipt' : 'check'}
          disabled={busy}
          className="ares-upload__fields"
        >
          {/* After an import there is no legend: the box's border runs above the heading inside it. */}
          {imported ? <Heading>Import report:</Heading> : <legend>Check the files</legend>}
          {imported && (
            <p role="status" className="ares-upload__summary">
              {importSummary(importedRows)}
            </p>
          )}
          {report.created && report.created.length > 0 && (
            <ul aria-label="Created subjects and grades">
              {report.created.map(({ subject, grade }) => (
                <li key={JSON.stringify([subject, grade])}>
                  Created {subject} Grade {grade}.
                </li>
              ))}
            </ul>
          )}
          {report.messageWarnings?.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
          <ImportCleanupWarnings warnings={report.cleanupWarnings} />
          {!imported && (
            <p>
              Found {report.rows.length.toLocaleString('en')}{' '}
              {report.rows.length === 1 ? 'file' : 'files'}.
            </p>
          )}
          {!imported && (
            // Every question, then the password and the Import button: nothing to decide is below.
            <section className="ares-upload__decide" aria-label="Decide before importing">
              <Heading>Decide before importing</Heading>
              {changed && (
                <fieldset className="ares-upload__fields">
                  <legend>
                    {countOf(changedCount, changed.noun, changed.noun)}{' '}
                    {changedCount === 1 ? 'has' : 'have'} changed
                  </legend>
                  {changedHasVersion ? (
                    <>
                      {answer(
                        'changed-replace',
                        'Replace (start again at 1.0.0)',
                        choices.replaceAll === true && choices.planUpdate === 'replace',
                        { replaceAll: true, planUpdate: 'replace' },
                        `The new ${noun} becomes version 1.0.0. The old Official is kept out of sight for a year. Saved versions stay, marked ${olderLabel}.`,
                      )}
                      {answer(
                        'changed-add',
                        'Add as a new version',
                        choices.replaceAll === true && choices.planUpdate === 'add-version',
                        { replaceAll: true, planUpdate: 'add-version' },
                        `${
                          nextVersion
                            ? `The new ${noun} becomes version ${nextVersion}.`
                            : `Each new ${noun} gets the next whole version.`
                        } Everything stays in the history.`,
                      )}
                    </>
                  ) : (
                    answer(
                      'changed-update',
                      'Update them',
                      choices.replaceAll === true,
                      { replaceAll: true },
                      'Each one takes the place of the copy already here.',
                    )
                  )}
                  {answer(
                    'changed-keep',
                    "Don't update these",
                    choices.replaceAll === false,
                    changedHasVersion
                      ? { replaceAll: false, planUpdate: undefined }
                      : { replaceAll: false },
                    `Keep the ones already on the site.${theirs(changed.followers, ...notImportedEither)}`,
                  )}
                  <details>
                    <summary>
                      Show the {changedCount.toLocaleString('en')} {changed.noun}
                    </summary>
                    {changedList}
                  </details>
                </fieldset>
              )}
              {askVersion && (
                <fieldset className="ares-upload__fields">
                  <legend>For each {noun} you tick below</legend>
                  {answer(
                    'version-replace',
                    'Replace (start again at 1.0.0)',
                    choices.planUpdate === 'replace',
                    { planUpdate: 'replace' },
                    `The new ${noun} becomes version 1.0.0. The old Official is kept out of sight for a year. Saved versions stay, marked ${olderLabel}.`,
                    'versionMode',
                  )}
                  {answer(
                    'version-add',
                    'Add as a new version',
                    choices.planUpdate === 'add-version',
                    { planUpdate: 'add-version' },
                    `${
                      nextVersion
                        ? `The new ${noun} becomes version ${nextVersion}.`
                        : `Each new ${noun} gets the next whole version.`
                    } Everything stays in the history.`,
                    'versionMode',
                  )}
                </fieldset>
              )}
              {decisionList}
              {!report.taxonomyDecided && (
                <div>
                  <p>Tick the subjects and grades to create with these lesson plans.</p>
                  {report.missing.map(({ subject, grade, similarTo }) => (
                    <label className="ares-upload__choice" key={JSON.stringify([subject, grade])}>
                      <input
                        type="checkbox"
                        checked={taxonomy.some(
                          (item) => item.subject === subject && item.grade === grade,
                        )}
                        onChange={(event) =>
                          setTaxonomy(
                            event.target.checked
                              ? [...taxonomy, { subject, grade }]
                              : taxonomy.filter(
                                  (item) => item.subject !== subject || item.grade !== grade,
                                ),
                          )
                        }
                      />
                      Create {subject} Grade {grade}
                      {similarTo.length > 0 &&
                        ` only if it is different from ${similarTo.join(' or ')}`}
                    </label>
                  ))}
                </div>
              )}
              {choicesNeedCheck && (
                <button
                  type="button"
                  className="btn lp-btn"
                  onClick={() =>
                    void check(undefined, report.background ? report.uploadId : undefined)
                  }
                >
                  Check these choices
                </button>
              )}
              {unanswered && changed && (
                <p className="ares-upload__replace">
                  Choose what to do with the {countOf(changedCount, 'changed', 'changed')}{' '}
                  {changed.noun} to continue.
                </p>
              )}
              {!unanswered && versionOpen && (
                <p className="ares-upload__replace">
                  Choose Replace or Add as a new version to continue.
                </p>
              )}
              {deletesItems && <p>{restoreAfterDelete}</p>}
              <PasswordAndImport
                needsPassword={needsPassword}
                blockedReason={importBlockedReason}
                importing={importing}
                count={selected.size}
                onImport={importFiles}
              />
              {progressByImport && progress}
              <button type="button" className="btn lp-btn" onClick={() => choose([])}>
                Cancel
              </button>
            </section>
          )}
          {lists}
        </fieldset>
      )}
    </div>
  )
}
