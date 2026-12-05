'use client'

import {
  Fragment,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
  type SyntheticEvent,
} from 'react'

import {
  ARES_PART_BYTES,
  aresDirectTooLarge,
  aresZipTooLarge,
  MAX_ARES_DIRECT_BYTES,
  MAX_ARES_ZIP_BYTES,
} from '@/ingest/aresUpload/limits'
import type { UploadChoices, UploadReport, UploadRow } from '@/ingest/aresUpload/types'
import type { TaxonomyKey } from '@/ingest/taxonomy'
import { includesReplacement, selectedRows } from '@/ingest/aresUpload/selection'
import { droppedFolder } from './droppedFolder'

const initialChoices: UploadChoices = { destinations: {}, replaceAll: false, replace: [] }

function post(form: FormData) {
  return fetch('/api/ares-upload', { method: 'POST', body: form })
}

function zipAction(action: string, id?: string) {
  const form = new FormData()
  form.set('action', action)
  if (id) form.set('stagedZip', id)
  return form
}

async function requireZipResponse(response: Response) {
  if (response.ok) return
  const result = await response.json().catch(() => null)
  throw new Error(result?.errors?.[0]?.message || 'The ZIP could not be sent. Try again.')
}

const labels: Record<UploadRow['status'], string> = {
  new: 'New',
  unchanged: 'Already here, identical',
  replace: 'Replaces existing',
  check: 'Check this',
  unrecognised: 'Not recognised',
  refused: 'Refused',
  waiting: 'Waiting for a program update',
  info: 'For information',
}

const summaryLabels = [
  ['new', 'new'],
  ['unchanged', 'already here and identical'],
  ['replace', 'replace existing', 'replaces existing'],
  ['older', 'older and skipped'],
  ['check', 'to check'],
  ['waiting', 'waiting for a program update'],
  ['info', 'for information'],
] as const

const groupLabels = [
  ['lesson-plan', 'Lesson plans'],
  ['lesson-deck', 'Presentations'],
  ['teacher-aids', 'Teacher aids'],
  ['deck-art', 'Presentation pictures'],
  ['supporting-file', 'Other files'],
] as const

function groupRows(rows: UploadRow[]) {
  const groups = new Map<string, UploadRow[]>(groupLabels.map(([kind]) => [kind, []]))
  const unmatched: UploadRow[] = []
  for (const row of rows) {
    const kind = row.status === 'refused' ? undefined : row.kind
    const key =
      kind === 'deck-spec'
        ? 'lesson-deck'
        : (kind ?? (row.status === 'info' ? 'supporting-file' : ''))
    const group = groups.get(key) ?? unmatched
    group.push(row)
  }
  return [
    ...groupLabels.map(([key, heading]) => ({ heading, rows: groups.get(key)! })),
    {
      heading: unmatched.some(({ status }) => status === 'refused')
        ? 'Not recognised or refused'
        : 'Not recognised',
      rows: unmatched,
    },
  ].filter(({ rows }) => rows.length)
}

function GroupSummary({ heading, rows }: { heading: string; rows: UploadRow[] }) {
  const formats = [
    ...new Set(
      rows.flatMap(({ format, status }) => (format && status !== 'refused' ? [format] : [])),
    ),
  ].sort()
  const statusCounts = new Map<string, number>()
  for (const row of rows) {
    const status = row.olderRelease ? 'older' : row.status
    statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1)
  }
  const summary = summaryLabels.filter(([status]) => statusCounts.has(status))
  return (
    <li>
      {heading}: {rows.length}
      {formats.length > 0 && ` (format${formats.length === 1 ? '' : 's'} ${formats.join(', ')})`}
      {summary.length > 0 && ': '}
      {summary.map(([status, label, singular = label], index) => {
        const count = statusCounts.get(status)
        return (
          <Fragment key={status}>
            {index > 0 && ', '}
            <span className={status === 'replace' ? 'ares-upload__replace' : undefined}>
              {count} {count === 1 ? singular : label}
            </span>
          </Fragment>
        )
      })}
    </li>
  )
}

export function UploadForm() {
  const filesInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const previousSelection = useRef<FileList | null>(null)
  const [files, setFiles] = useState<File[]>([])
  const [paths, setPaths] = useState<string[]>()
  const [choices, setChoices] = useState<UploadChoices>(initialChoices)
  const [report, setReport] = useState<UploadReport>()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sentPercent, setSentPercent] = useState<number>()
  const [pendingDestinations, setPendingDestinations] = useState<UploadChoices['destinations']>({})
  const [taxonomy, setTaxonomy] = useState<TaxonomyKey[]>([])
  const [reviewNeeded, setReviewNeeded] = useState(false)

  function choose(next: File[], source?: HTMLInputElement, folderPaths?: string[]) {
    previousSelection.current = null
    for (const input of [filesInput.current, folderInput.current]) {
      if (input && input !== source) input.value = ''
    }
    setFiles(next)
    setPaths(
      folderPaths ??
        (next[0]?.webkitRelativePath ? next.map((file) => file.webkitRelativePath) : undefined),
    )
    setChoices(initialChoices)
    setPendingDestinations({})
    setTaxonomy([])
    setReport(undefined)
    setPassword('')
    setReviewNeeded(false)
    setError('')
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
    if (busy) return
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
      setError(error instanceof Error ? error.message : 'The folder could not be read.')
    } finally {
      setBusy(false)
    }
  }

  async function send(
    action: 'check' | 'select' | 'import',
    options: UploadChoices,
    token?: string,
  ) {
    const form = new FormData()
    form.set('action', action)
    form.set('choices', JSON.stringify(options))
    if (report?.checkToken) form.set('checkToken', report.checkToken)
    if (token) form.set('confirmToken', token)
    if (action === 'import' && needsPassword) form.set('password', password)
    let staged: string | undefined
    try {
      if (action !== 'select') {
        if (files.reduce((total, file) => total + file.size, 0) > MAX_ARES_DIRECT_BYTES) {
          const [file] = files
          if (files.length !== 1 || paths || !/\.zip$/i.test(file.name))
            throw new Error(aresDirectTooLarge)
          if (file.size > MAX_ARES_ZIP_BYTES) throw new Error(aresZipTooLarge)
          const start = zipAction('start-zip')
          start.set('name', file.name)
          start.set('size', String(file.size))
          setSentPercent(0)
          const started = await post(start)
          await requireZipResponse(started)
          const { id } = (await started.json()) as { id: string }
          staged = id
          for (let offset = 0; offset < file.size; offset += ARES_PART_BYTES) {
            const end = Math.min(offset + ARES_PART_BYTES, file.size)
            const part = zipAction('zip-part', id)
            part.set('offset', String(offset))
            part.set('part', file.slice(offset, end))
            await requireZipResponse(await post(part))
            setSentPercent(Math.floor((end / file.size) * 100))
          }
          form.set('stagedZip', id)
        } else {
          for (const file of files) form.append('files', file)
          if (paths) form.set('paths', JSON.stringify(paths))
        }
      }
      const response = await post(form)
      const result = await response.json().catch(() => null)
      if (action !== 'check' && response.status === 409) setReport(undefined)
      if (!result || (!response.ok && !(action === 'check' && result.rows))) {
        throw new Error(
          result?.errors?.[0]?.message || 'The files could not be checked or imported.',
        )
      }
      return result as UploadReport
    } catch (error) {
      if (staged) void post(zipAction('cancel-zip', staged)).catch(() => {})
      throw error
    } finally {
      setSentPercent(undefined)
    }
  }

  async function check() {
    setBusy(true)
    setError('')
    setReport(undefined)
    setPassword('')
    const next: UploadChoices = {
      destinations: Object.fromEntries(
        Object.entries(pendingDestinations).filter(([, value]) => value.plan && value.lesson),
      ),
      taxonomy: report && !report.taxonomyDecided ? taxonomy : choices.taxonomy,
      replaceAll: false,
      replace: [],
    }
    try {
      const result = await send('check', next)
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
      setError(error instanceof Error ? error.message : 'The files could not be checked.')
    } finally {
      setBusy(false)
    }
  }

  async function importFiles() {
    setBusy(true)
    setError('')
    try {
      const { confirmToken } = await send('select', choices)
      const result = await send('import', choices, confirmToken)
      setReport(result)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The files could not be imported.')
    } finally {
      setPassword('')
      setBusy(false)
    }
  }

  const bulk =
    report?.rows.filter(({ status, individual }) => status === 'replace' && !individual).length ?? 0
  const selected = report ? selectedRows(report.rows, choices) : new Set<string>()
  const needsPassword = report && includesReplacement(report.rows, selected)
  const imported = report?.imported && new Set(report.imported)
  const groups = groupRows(report?.rows ?? [])
  const choicesNeedCheck = report && (!report.taxonomyDecided || reviewNeeded)
  const importDisabledReason = choicesNeedCheck
    ? 'Check these choices first'
    : !selected.size
      ? 'Nothing to import'
      : needsPassword && !password.trim()
        ? 'Enter your password to import'
        : undefined
  return (
    <div className="ares-upload__form">
      <fieldset disabled={busy} className="ares-upload__fields">
        <legend>Choose what to upload</legend>
        <label>
          Files
          <input type="file" multiple ref={filesInput} {...pickerHandlers} />
        </label>
        <label>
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
        {(!report || imported) && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={!files.length}
            onClick={check}
          >
            Check files
          </button>
        )}
      </fieldset>
      {busy && (
        <p role="status">
          {sentPercent === undefined || sentPercent === 100
            ? 'Please wait…'
            : `Sending ZIP file… ${sentPercent}%`}
        </p>
      )}
      {error && <p role="alert">{error}</p>}

      {report && (
        <fieldset disabled={busy} className="ares-upload__fields">
          <legend>{imported ? 'Import report' : 'Check the files'}</legend>
          {imported && (
            <p role="status">
              Imported {imported.size} {imported.size === 1 ? 'file' : 'files'}.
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
            <>
              <p>
                Found {report.rows.length} {report.rows.length === 1 ? 'file' : 'files'}:
              </p>
              <ul aria-label="Files found">
                {groups.map((group) => (
                  <GroupSummary key={group.heading} {...group} />
                ))}
              </ul>
            </>
          )}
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
          {!imported && (
            <>
              {choicesNeedCheck && (
                <button type="button" className="btn" onClick={check}>
                  Check these choices
                </button>
              )}
              {bulk > 0 && (
                <label className="ares-upload__choice ares-upload__replace">
                  <input
                    type="checkbox"
                    checked={choices.replaceAll}
                    onChange={(event) =>
                      setChoices({ ...choices, replaceAll: event.target.checked })
                    }
                  />
                  Replace all {bulk} listed
                </label>
              )}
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
                className="btn btn--primary"
                onClick={importFiles}
                disabled={Boolean(importDisabledReason)}
              >
                {importDisabledReason ??
                  `Import ${selected.size} ${selected.size === 1 ? 'file' : 'files'}`}
              </button>
            </>
          )}
          {groups.map(({ heading, rows }) => (
            <section key={heading}>
              <h2>{heading}</h2>
              <ul className="ares-upload__rows">
                {rows.map((row) => {
                  const choice = pendingDestinations[row.id]
                  const plan = report.plans.find(({ id }) => id === choice?.plan)
                  return (
                    <li
                      key={row.id}
                      className={row.status === 'replace' ? 'ares-upload__replace' : undefined}
                    >
                      <strong>
                        {row.file} ·{' '}
                        {imported?.has(row.id)
                          ? 'Imported'
                          : row.olderRelease
                            ? 'Older release, skipped'
                            : labels[row.status]}
                      </strong>
                      {row.format && ` · format ${row.format}`}
                      <p>{row.sentence}</p>
                      {row.detail && <p>{row.detail}</p>}
                      {row.warnings?.map((warning, index) => (
                        <p key={index}>{warning}</p>
                      ))}
                      {!imported && row.requires?.length && row.status !== 'unchanged' ? (
                        <p>
                          Imports with{' '}
                          {row.requires
                            .map((id) => report.rows.find((other) => other.id === id)?.file)
                            .join(' and ')}
                          .
                        </p>
                      ) : null}
                      {!imported && row.individual && (
                        <label className="ares-upload__choice">
                          <input
                            type="checkbox"
                            checked={choices.replace.includes(row.id)}
                            onChange={(event) =>
                              setChoices({
                                ...choices,
                                replace: event.target.checked
                                  ? [...choices.replace, row.id]
                                  : choices.replace.filter((id) => id !== row.id),
                              })
                            }
                          />
                          Replace the presentation for {row.file}
                        </label>
                      )}
                      {!imported && row.picker && (
                        <div className="ares-upload__destination">
                          <label>
                            Sub-strand
                            <select
                              value={choice?.plan || ''}
                              onChange={(event) => {
                                setPendingDestinations({
                                  ...pendingDestinations,
                                  [row.id]: { plan: Number(event.target.value), lesson: 0 },
                                })
                                setReviewNeeded(true)
                              }}
                            >
                              <option value="">Choose a sub-strand</option>
                              {report.plans.map(({ id, label }) => (
                                <option key={id} value={id}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Lesson
                            <select
                              value={choice?.lesson || ''}
                              disabled={!plan}
                              onChange={(event) => {
                                setPendingDestinations({
                                  ...pendingDestinations,
                                  [row.id]: {
                                    plan: choice.plan,
                                    lesson: Number(event.target.value),
                                  },
                                })
                                setReviewNeeded(true)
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
                })}
              </ul>
            </section>
          ))}
        </fieldset>
      )}
    </div>
  )
}
