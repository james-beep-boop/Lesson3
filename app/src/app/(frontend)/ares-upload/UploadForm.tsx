'use client'

import { useRestoreAfterDelete } from '@/components/Manage/DeletedItemsRetention'
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react'

import {
  aresDirectTooLarge,
  MAX_ARES_DIRECT_BYTES,
  MAX_ARES_ZIP_BYTES,
} from '@/ingest/aresUpload/limits'
import {
  shortFileName,
  type UploadChoices,
  type UploadReport,
  type UploadRow,
} from '@/ingest/aresUpload/types'
import type { TaxonomyKey } from '@/ingest/taxonomy'
import {
  count as countOf,
  filesPhrase,
  reviewGroups,
  skippedPhrase,
  type ProblemGroup,
} from '@/ingest/aresUpload/reviewGroups'
import {
  changedUnanswered,
  includesReplacement,
  selectedRows,
  versionUnanswered,
} from '@/ingest/aresUpload/selection'
import { PRODUCT_NAME } from '@/lib/productName'
import { holdScreenOn } from '@/lib/screenWakeLock'
import { splitTechnicalDetails } from '@/lib/technicalDetails'
import { caughtErrorMessage, passwordFailureMessage, responseErrorMessage } from '@/lib/wireError'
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
} from './sendZip'

// The changed-files question starts unanswered (`replaceAll` undefined).
const initialChoices: UploadChoices = { destinations: {}, replace: [] }

type PausedZip = ZipProgress & { offer?: boolean; choices?: UploadChoices }

const labels: Record<UploadRow['status'], string> = {
  new: 'New',
  unchanged: 'Already here (no change)',
  replace: 'Updates the current copy',
  check: 'Needs your decision',
  unrecognised: 'Not a known file type',
  refused: "Can't be uploaded",
  waiting: 'Needs a newer version of this app',
  info: 'Read only (not kept)',
}

// How a folded group counts its rows, in this order: [key, plural, singular].
const countLabels = [
  ['new', 'new'],
  ['unchanged', 'already here (no change)'],
  ['older', 'older releases, skipped', 'older release, skipped'],
  ['info', 'read only (not kept)'],
] as const

const groupLabels = [
  ['lesson-plan', 'Lesson plans'],
  ['lesson-deck', 'Presentations'],
  ['teacher-aids', 'Teacher aids'],
  ['deck-art', 'Presentation pictures'],
  ['supporting-file', 'Supporting documents'],
] as const

// The singular and plural names the import receipt gives each kind, in groupLabels order.
const kindNouns: Record<string, [singular: string, plural: string]> = {
  'lesson-plan': ['lesson plan', 'lesson plans'],
  'lesson-deck': ['presentation', 'presentations'],
  'teacher-aids': ['teacher aid', 'teacher aids'],
  'deck-art': ['presentation picture', 'presentation pictures'],
  'supporting-file': ['supporting document', 'supporting documents'],
}

function groupKey(row: UploadRow) {
  const kind = row.status === 'refused' ? undefined : row.kind
  if (kind === 'deck-spec' || kind === 'presentation-ids' || kind === 'presentation-layout')
    return 'lesson-deck'
  if (kind === 'quick-check-list') return 'supporting-file'
  return kind ?? (row.status === 'info' ? 'supporting-file' : '')
}

// The receipt's summary counts the files the import confirmed, by kind.
function importSummary(rows: UploadRow[]) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = groupKey(row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const parts = Object.entries(kindNouns).flatMap(([key, [singular, plural]]) => {
    const count = counts.get(key)
    return count ? [`${count} ${count === 1 ? singular : plural}`] : []
  })
  if (parts.length < 2) return `Imported ${parts[0] ?? '0 files'}.`
  return `Imported ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}.`
}

// A row that needs nothing from the reader folds into its kind's line under Everything else. Rows
// that carry a warning or need checking stay under Needs your attention.
function needsNothing(row: UploadRow) {
  if (row.warnings?.length) return false
  return (
    !row.review &&
    !row.picker &&
    (row.status === 'new' || row.status === 'unchanged' || row.status === 'info')
  )
}

function foldedGroups(rows: UploadRow[]) {
  const groups = new Map<string, UploadRow[]>(groupLabels.map(([kind]) => [kind, []]))
  const other: UploadRow[] = []
  for (const row of rows) (groups.get(groupKey(row)) ?? other).push(row)
  return [
    ...groupLabels.map(([key, heading]) => ({ heading, rows: groups.get(key)! })),
    { heading: 'Other files', rows: other },
  ]
    .filter(({ rows }) => rows.length)
    .map(({ heading, rows }) => {
      const counts = new Map<string, number>()
      for (const row of rows) {
        const key = row.olderRelease ? 'older' : row.status
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const parts = countLabels.flatMap(([key, label, singular = label]) => {
        const count = counts.get(key)
        return count ? [`${count} ${count === 1 ? singular : label}`] : []
      })
      return { heading, rows, line: `${heading}: ${parts.join(', ')}` }
    })
}

function idFilesLine(count: number) {
  return count === 1
    ? '1 ID file was used to match the presentations to their lesson plans. The ID file is not kept.'
    : `${count.toLocaleString('en')} ID files were used to match the presentations to their lesson plans. The ID files are not kept.`
}

// " Their 3 pictures and 1 handout are not imported either." Empty without such files.
function theirs(rows: UploadRow[], singular: string, plural: string) {
  return rows.length ? ` Their ${filesPhrase(rows)} ${rows.length === 1 ? singular : plural}` : ''
}

const notImportedEither = ['is not imported either.', 'are not imported either.'] as const
const notImportedPast = ['was not imported either.', 'were not imported either.'] as const

// On the receipt, a file that could have been added but was not says which choice or file kept it out.
function skippedReason(
  row: UploadRow,
  imported: ReadonlySet<string>,
  fileName: (id: string) => string,
) {
  const missing = row.requires?.filter((id) => !imported.has(id)) ?? []
  if (missing.length)
    return `Not added, because it goes with ${missing.map(fileName).join(' and ')}, which ${missing.length === 1 ? 'was' : 'were'} not added.`
  if (row.status === 'replace')
    return row.retirement
      ? 'Not added, because the lesson retirement was not accepted.'
      : row.individual
        ? 'Not added, because it was not ticked to replace the current copy.'
        : 'Not added, because you chose to keep the copy already here.'
  return 'Not added.'
}

type DestinationChoice = UploadChoices['destinations'][string]

const ReportRow = memo(function ReportRow({
  row,
  choice,
  checked,
  plan,
  planOptions,
  planUpdate,
  imported,
  followers,
  fileName,
  onReplace,
  onDestination,
}: {
  row: UploadRow
  choice: DestinationChoice | undefined
  checked: boolean
  plan: UploadReport['plans'][number] | undefined
  planOptions: ReactNode
  planUpdate: UploadChoices['planUpdate']
  imported: ReadonlySet<string> | undefined
  followers: UploadRow[] | undefined
  fileName: (id: string) => string
  onReplace: (id: string, checked: boolean) => void
  onDestination: (id: string, choice: DestinationChoice) => void
}) {
  const skipped =
    imported && !imported.has(row.id) && (row.status === 'new' || row.status === 'replace')
  const rowDetail = (!imported && planUpdate && row.planUpdate?.details[planUpdate]) || row.detail
  const detail: { plain: string; technical?: string } | undefined = skipped
    ? { plain: skippedReason(row, imported, fileName) }
    : rowDetail
      ? splitTechnicalDetails(rowDetail)
      : undefined
  return (
    <li className={row.status === 'replace' && !imported ? 'ares-upload__replace' : undefined}>
      <strong>{row.sentence}</strong>{' '}
      <span className="ares-upload__status">
        {imported?.has(row.id)
          ? 'Added'
          : skipped
            ? 'Not added'
            : row.olderRelease
              ? 'Older release, skipped'
              : labels[row.status]}
      </span>
      <span className="ares-upload__file" title={row.file}>
        {shortFileName(row.file)}
      </span>
      {row.format && <p>This lesson plan uses an older format ({row.format}). It still works.</p>}
      {detail?.plain && <p>{detail.plain}</p>}
      {detail?.technical && (
        <details>
          <summary>Show details</summary>
          <p>{detail.technical}</p>
        </details>
      )}
      {row.warnings?.map((warning, index) => (
        <p key={index}>{warning}</p>
      ))}
      {/* Count the pictures and handouts that go with this presentation. */}
      {followers && (
        <p>
          {filesPhrase(followers)} {followers.length === 1 ? 'goes' : 'go'} with this presentation.
        </p>
      )}
      {!imported && row.requires?.length && row.status !== 'unchanged' ? (
        <p>Imports with {row.requires.map(fileName).join(' and ')}.</p>
      ) : null}
      {!imported && row.individual && (
        <label className="ares-upload__choice">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => onReplace(row.id, event.target.checked)}
          />
          {row.retirement
            ? `Accept the lesson retirement in ${shortFileName(row.file)}`
            : `Replace the presentation for ${shortFileName(row.file)}`}
        </label>
      )}
      {!imported && row.picker && (
        <div className="ares-upload__destination">
          <label>
            Sub-strand
            <select
              value={choice?.plan || ''}
              onChange={(event) =>
                onDestination(row.id, { plan: Number(event.target.value), lesson: 0 })
              }
            >
              <option value="">Choose a sub-strand</option>
              {planOptions}
            </select>
          </label>
          <label>
            Lesson
            <select
              value={choice?.lesson || ''}
              disabled={!plan}
              onChange={(event) => {
                if (choice)
                  onDestination(row.id, { plan: choice.plan, lesson: Number(event.target.value) })
              }}
            >
              <option value="">Choose a lesson</option>
              {plan?.lessons.map(({ number, title }) => (
                <option key={number} value={number}>
                  {number}. {title}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </li>
  )
})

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
  const [importing, setImporting] = useState(false)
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

  async function send(
    action: 'check' | 'select' | 'import',
    options: UploadChoices,
    token?: string,
    stagedZip?: string,
    password?: string,
  ) {
    const form = new FormData()
    form.set('action', action)
    form.set('choices', JSON.stringify(options))
    if (action !== 'check' && report) {
      if (report.uploadId) form.set('uploadId', report.uploadId)
      // Without an answer to Replace or Add, the server checks as for Add.
      const checked = report.planUpdateCheckTokens?.[options.planUpdate ?? 'add-version']
      form.set('checkToken', checked ?? report.checkToken)
    }
    if (token) form.set('confirmToken', token)
    if (action === 'import' && password !== undefined) form.set('password', password)
    if (action === 'check') {
      if (stagedZip) form.set('stagedZip', stagedZip)
      else {
        for (const file of files) form.append('files', file)
        if (paths) form.set('paths', JSON.stringify(paths))
      }
    }
    const response = await post(form)
    const result = await response.json().catch(() => undefined)
    // A ZIP on the server stays there, so it can be checked again without sending it again.
    if (action !== 'check' && response.status === 409 && !report?.background) {
      cancelCheckedUpload()
      setReport(undefined)
    }
    if (!result || (!response.ok && !(action === 'check' && result.rows))) {
      throw new Error(
        // The import step asks for the password, so a wrong one is named as such.
        passwordFailureMessage(
          response.status,
          result,
          "Couldn't check or import the files. Please try again.",
        ),
      )
    }
    return result as UploadReport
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

  // Shows a finished background check (its report, with the choices it used) or import (receipt).
  function showFinished(status: BackgroundStatus) {
    setJob(undefined)
    const result = status.report
    if (status.error) setError(status.error)
    if (!result) return
    setReport(result)
    if (result.imported) {
      setImportedWith(status.choices)
      clearPicker()
      setFiles([])
      setPaths(undefined)
      return
    }
    const used = status.choices ?? initialChoices
    // Nothing is picked for the changed files until the reader answers.
    setChoices({ ...used, replaceAll: undefined, replace: [], planUpdate: undefined })
    setPendingDestinations(used.destinations)
    setTaxonomy(
      result.taxonomyDecided
        ? []
        : result.missing
            .filter((item) => !item.similarTo.length)
            .map(({ subject, grade }) => ({ subject, grade })),
    )
    setReviewNeeded(false)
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
        setSendingZip(false)
      }
      if (stagedZip || recheck) {
        const form = new FormData()
        form.set('action', 'check')
        form.set('background', '1')
        form.set('choices', JSON.stringify(next))
        if (stagedZip) form.set('stagedZip', stagedZip)
        else form.set('uploadId', recheck!)
        const response = await post(form)
        if (response.status !== 202)
          throw new Error(
            await responseErrorMessage(response, "Couldn't check the files. Please try again."),
          )
        // The server has the ZIP. The page may now close or sleep.
        letScreenSleep()
        const { uploadId } = (await response.json()) as { uploadId: string }
        await waitForJob(uploadId)
        return
      }
      const result = await send('check', next, undefined, stagedZip)
      setReport(result)
      setChoices(next)
      if (!result.taxonomyDecided)
        setTaxonomy(
          result.missing
            .filter((item) => !item.similarTo.length)
            .map(({ subject, grade }) => ({ subject, grade })),
        )
      setReviewNeeded(false)
    } catch (error) {
      setError(caughtErrorMessage(error, "Couldn't check the files. Please try again."))
    } finally {
      letScreenSleep()
      setJob(undefined)
      setSendingZip(false)
      setSentPercent(undefined)
      setBusy(false)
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
    const letScreenSleep = keepOpen()
    setError('')
    try {
      const { confirmToken } = await send('select', choices)
      const result = await send('import', choices, confirmToken, undefined, password)
      if (report?.background) {
        letScreenSleep()
        await waitForJob(report.uploadId!)
        return
      }
      setImportedWith(choices)
      setReport(result)
      // The import happened, so the selection is spent. A failed import keeps it for a retry.
      clearPicker()
      setFiles([])
      setPaths(undefined)
    } catch (error) {
      setError(caughtErrorMessage(error, "Couldn't import the files. Please try again."))
    } finally {
      letScreenSleep()
      setJob(undefined)
      setBusy(false)
      setImporting(false)
    }
  }

  // Everything worked out from the whole report is computed once per report, not again on every
  // render (#888: a report can list about 1,000 files; issue 908: 5,126).
  const {
    groups,
    imported,
    importedRows,
    versionRows,
    nextVersion,
    fileName,
    decisions,
    plansById,
    planOptions,
    attention,
    folded,
  } = useMemo(() => {
    const allRows = report?.rows ?? []
    const imported = report?.imported ? new Set(report.imported) : undefined
    const groups = reviewGroups(allRows)
    // Lesson plans and presentations that take over an Official ask Replace or Add.
    const versionRows = allRows.filter(({ planUpdate }) => planUpdate)
    const nextVersions = new Set(versionRows.map((row) => row.planUpdate!.nextVersion))
    const files = new Map(allRows.map((row) => [row.id, row.file]))
    // Before an import, a row with its own choice goes in the box at the top, a problem under
    // Needs your attention, and a file that needs nothing folds by kind under Everything else.
    const question = (row: UploadRow) => Boolean(row.individual || row.picker)
    const rest = imported ? [] : groups.others.filter((row) => !question(row))
    return {
      groups,
      imported,
      importedRows: imported ? allRows.filter(({ id }) => imported.has(id)) : [],
      versionRows,
      nextVersion: nextVersions.size === 1 ? [...nextVersions][0] : undefined,
      fileName: (id: string) => {
        const file = files.get(id)
        return file === undefined ? id : shortFileName(file)
      },
      plansById: new Map(report?.plans.map((plan) => [plan.id, plan])),
      planOptions: report?.plans.map(({ id, label }) => (
        <option key={id} value={id}>
          {label}
        </option>
      )),
      decisions: imported ? [] : groups.others.filter(question),
      attention: rest.filter((row) => !needsNothing(row)),
      folded: foldedGroups(rest.filter(needsNothing)),
    }
  }, [report])
  const changed = groups.changed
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
  const updated = new Set(versionRows.map((row) => (row.kind === 'lesson-plan' ? 'plan' : 'deck')))
  const both = updated.size > 1
  const noun = both ? 'plan or presentation' : updated.has('deck') ? 'presentation' : 'plan'
  const olderLabel = both
    ? "'Based on an older plan' or 'Based on an older presentation'"
    : `'Based on an older ${noun}'`
  // What to send again once the missing lesson plans are here.
  const sameUpload =
    report?.background || (files.length === 1 && !paths && /\.zip$/i.test(files[0].name))
      ? 'this ZIP'
      : 'these files'

  const checkedRows = useMemo(() => new Set(choices.replace), [choices.replace])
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

  // Reuse the lists during job polls (#888). When choices change, only rows with new props render.
  const renderRow = useCallback(
    (row: UploadRow) => {
      const choice = pendingDestinations[row.id]
      return (
        <ReportRow
          key={row.id}
          row={row}
          choice={choice}
          checked={checkedRows.has(row.id)}
          plan={choice && plansById.get(choice.plan)}
          planOptions={planOptions}
          planUpdate={row.planUpdate && choices.planUpdate}
          imported={imported}
          followers={groups.following.get(row.id)}
          fileName={fileName}
          onReplace={onReplace}
          onDestination={onDestination}
        />
      )
    },
    [
      checkedRows,
      choices.planUpdate,
      fileName,
      groups,
      imported,
      onDestination,
      onReplace,
      pendingDestinations,
      planOptions,
      plansById,
    ],
  )

  // The lists are drawn again only when the report or the choices change (#888).
  const lists = useMemo(() => {
    const rowList = (rows: UploadRow[]) => (
      <ul className="ares-upload__rows">{rows.map(renderRow)}</ul>
    )
    // One line, with its files behind a disclosure.
    const line = (key: string, text: ReactNode, rows: UploadRow[], summary = 'Show details') => (
      <li key={key}>
        <span>{text}</span>
        {rows.length > 0 && (
          <details>
            <summary>{summary}</summary>
            {rowList(rows)}
          </details>
        )}
      </li>
    )
    const { waiting, unreadable } = groups
    const waitingHeading = (group: NonNullable<typeof waiting>) =>
      group.rows.length === 1
        ? '1 presentation is waiting for its lesson plan'
        : `${group.rows.length.toLocaleString('en')} presentations are waiting for their lesson plans`
    const places = (group: NonNullable<typeof waiting>) =>
      group.substrands.map(({ name, count }) => `${name} (${count})`).join(', ')
    const unreadableHeading = (group: ProblemGroup) =>
      countOf(group.rows.length, "presentation couldn't be read", "presentations couldn't be read")
    const unreadableNames = (group: ProblemGroup) =>
      group.rows.map(({ unreadable }) => unreadable).join('; ')
    const skippedLine = (rows: UploadRow[], verb: string, macFiles = 0) =>
      (rows.length > 0 || macFiles > 0) &&
      line('skipped', `${skippedPhrase(rows, macFiles)} ${PRODUCT_NAME} ${verb}`, rows)

    if (imported) {
      // The import report: one line per group, each with its files behind Show details.
      const lines: ReactNode[] = []
      // Changed files that were updated, whether by the one answer or ticked on their own.
      const done = [
        ...(changed?.rows ?? []),
        ...groups.others.filter(({ status }) => status === 'replace'),
      ].filter(({ id }) => imported.has(id))
      const came = changed?.followers.filter(({ id }) => imported.has(id)) ?? []
      // Only a lesson plan or presentation that takes over an Official has a version choice; a
      // changed picture or handout is simply updated.
      const versioned = done.filter(({ planUpdate }) => planUpdate)
      const plain = done.filter(({ planUpdate }) => !planUpdate)
      if (versioned.length) {
        const what = filesPhrase(versioned)
        const one = versioned.length === 1
        const how =
          importedWith?.planUpdate === 'replace'
            ? `Replaced ${what}. ${one ? 'It starts' : 'They start'} again at version 1.0.0. The old ${one ? 'Official is' : 'Officials are'} in Manage → Replaced plans and presentations.`
            : `Added ${what} as ${one ? 'a new version' : 'new versions'}.`
        lines.push(
          line('updated', how + theirs(came, 'came with them.', 'came with them.'), [
            ...versioned,
            ...came,
          ]),
        )
      }
      if (plain.length) {
        const followers = versioned.length ? [] : came
        lines.push(
          line(
            'updated-files',
            `Updated ${filesPhrase(plain)}.${theirs(followers, 'came with them.', 'came with them.')}`,
            [...plain, ...followers],
          ),
        )
      }
      if (changed) {
        const kept = changed.rows.filter(({ id }) => !imported.has(id))
        const left = changed.followers.filter(({ id }) => !imported.has(id))
        if (kept.length)
          lines.push(
            line(
              'kept',
              `Not updated: ${filesPhrase(kept)}. The ones already on the site were kept.${theirs(left, ...notImportedPast)}`,
              [...kept, ...left],
            ),
          )
      }
      const added = groups.others.filter(
        ({ id, status }) => imported.has(id) && status !== 'replace',
      )
      if (added.length) lines.push(line('added', `Added new: ${filesPhrase(added)}.`, added))
      if (waiting)
        lines.push(
          line(
            'waiting',
            `Not imported: ${waitingHeading(waiting)} (${places(waiting)}).${theirs(waiting.followers, ...notImportedPast)} Upload the lesson plans, then upload the same files again.`,
            [...waiting.rows, ...waiting.followers],
          ),
        )
      if (unreadable)
        lines.push(
          line(
            'unreadable',
            `Not imported: ${unreadableHeading(unreadable)} (${unreadableNames(unreadable)}).${theirs(unreadable.followers, ...notImportedPast)} Ask Mark for corrected files.`,
            [...unreadable.rows, ...unreadable.followers],
          ),
        )
      const missed = groups.others.filter(
        ({ id, status }) => !imported.has(id) && status !== 'unchanged' && status !== 'info',
      )
      const notImported = [...missed, ...missed.flatMap(({ id }) => groups.following.get(id) ?? [])]
      if (notImported.length)
        lines.push(line('not-imported', `Not imported: ${filesPhrase(notImported)}.`, notImported))
      const same = groups.others.filter(
        ({ status, olderRelease }) => status === 'unchanged' && !olderRelease,
      )
      if (same.length)
        lines.push(line('unchanged', `Already here with no change: ${filesPhrase(same)}.`, same))
      // An older release than the one here is neither imported nor the same as the site's copy.
      const older = groups.others.filter(({ olderRelease }) => olderRelease)
      if (older.length)
        lines.push(
          line(
            'older',
            `Not imported, because the site already has a newer release: ${filesPhrase(older)}.`,
            older,
          ),
        )
      lines.push(
        skippedLine(
          [
            ...groups.skipped,
            ...groups.usedIds,
            ...groups.others.filter(({ status }) => status === 'info'),
          ],
          "doesn't keep them.",
          report?.systemJunkSkipped,
        ),
      )
      return (
        <ul className="ares-upload__groups" aria-label="Import report">
          {lines}
        </ul>
      )
    }

    const problems = (waiting || unreadable) && (
      <ul className="ares-upload__groups" aria-label="Not imported">
        {waiting && (
          <li key="waiting">
            <p>
              <strong>{waitingHeading(waiting)}</strong>
            </p>
            <p>{places(waiting)}.</p>
            {waiting.followers.length > 0 && (
              <p>
                {`Their ${filesPhrase(waiting.followers)} ${waiting.followers.length === 1 ? 'waits' : 'wait'} with them.`}
              </p>
            )}
            <p>
              <strong>What to do:</strong> upload the lesson plans for{' '}
              {waiting.substrands.length === 1
                ? 'this sub-strand'
                : `these ${waiting.substrands.length} sub-strands`}
              , then upload {sameUpload} again. Only these will be added; everything else shows as
              already here.
            </p>
            <details>
              <summary>Show details</summary>
              {rowList([...waiting.rows, ...waiting.followers])}
            </details>
          </li>
        )}
        {unreadable && (
          <li key="unreadable">
            <p>
              <strong>{unreadableHeading(unreadable)}</strong>: {unreadableNames(unreadable)}.
            </p>
            {unreadable.followers.length > 0 && (
              <p>{theirs(unreadable.followers, ...notImportedEither).trim()}</p>
            )}
            <p>
              <strong>What to do:</strong> ask Mark for corrected files.
            </p>
            <details>
              <summary>
                Show the {unreadable.rows.length + unreadable.followers.length} files
              </summary>
              {rowList([...unreadable.rows, ...unreadable.followers])}
            </details>
          </li>
        )}
      </ul>
    )
    const everything = [
      ...folded.map(({ heading, rows, line: text }) => line(heading, text, rows)),
      groups.usedIds.length > 0 && line('ids', idFilesLine(groups.usedIds.length), groups.usedIds),
      skippedLine(groups.skipped, "doesn't need them."),
      report?.systemJunkSkipped ? (
        <li key="mac">
          <span>
            Skipped {report.systemJunkSkipped.toLocaleString('en')} hidden Mac system files. This is
            normal when a folder is zipped on a Mac.
          </span>
        </li>
      ) : null,
    ].filter(Boolean)
    return (
      <>
        {(problems || attention.length > 0) && (
          <section>
            <Heading>Needs your attention</Heading>
            {problems}
            {attention.length > 0 && (
              <ul className="ares-upload__rows" aria-label="Needs your attention">
                {attention.map(renderRow)}
              </ul>
            )}
          </section>
        )}
        {everything.length > 0 && (
          <section>
            <Heading>Everything else</Heading>
            <ul className="ares-upload__groups" aria-label="Everything else">
              {everything}
            </ul>
          </section>
        )}
      </>
    )
  }, [
    attention,
    changed,
    folded,
    groups,
    Heading,
    imported,
    importedWith,
    renderRow,
    report,
    sameUpload,
  ])
  // The rows behind the question and the rows with their own choice, drawn once per change (#888).
  const changedList = useMemo(
    () => changed && <ul className="ares-upload__rows">{changed.rows.map(renderRow)}</ul>,
    [changed, renderRow],
  )
  const decisionList = useMemo(
    () =>
      decisions.length > 0 && (
        <ul className="ares-upload__rows" aria-label="Choose for these files">
          {decisions.map(renderRow)}
        </ul>
      ),
    [decisions, renderRow],
  )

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
  return (
    <div className="ares-upload__form">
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
      {importing && !job && (
        <p role="status" className="visually-hidden">
          Importing…
        </p>
      )}
      {(sendingZip || job || (busy && !importing && !pausedZip)) && (
        <p role="status">
          {sendingZip
            ? `Uploading… ${sentPercent ?? 0}%`
            : job
              ? backgroundProgress(job)
              : 'Reviewing files…'}
        </p>
      )}
      {keepingOpen && <p>Keep this page open and the screen on until it finishes.</p>}
      {job && (
        <p>
          You can close this page. The {job.action === 'import' ? 'import' : 'check'} carries on,
          and this page shows it when you come back.
        </p>
      )}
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

// The password box keeps its own state, so typing in it re-renders only the box and the Import
// button, never the report above them (#888: one letter every few seconds on a big upload). The
// password goes to `onImport` when the button is pressed, and the box empties once that finishes.
function PasswordAndImport({
  needsPassword,
  blockedReason,
  importing,
  count,
  onImport,
}: {
  needsPassword: boolean
  blockedReason?: string
  importing: boolean
  count: number
  onImport: (password?: string) => Promise<void>
}) {
  const [password, setPassword] = useState('')
  const disabledReason =
    blockedReason ??
    (needsPassword && !password.trim() ? 'Enter your password to import' : undefined)
  return (
    <>
      {needsPassword && (
        <label>
          Enter your current password to replace files
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
      )}
      <button
        type="button"
        className="btn btn--primary lp-btn btn--style-primary"
        onClick={() =>
          void onImport(needsPassword ? password : undefined).finally(() => setPassword(''))
        }
        disabled={importing || Boolean(disabledReason)}
      >
        {importing
          ? 'Importing…'
          : (disabledReason ?? `Import ${count} ${count === 1 ? 'file' : 'files'}`)}
      </button>
    </>
  )
}
