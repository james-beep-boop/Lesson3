'use client'

import { toast } from '@/components/Notices'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useState, useSyncExternalStore, useTransition } from 'react'

import { API_BASE } from '@/lib/apiBase'
import { newestFirst, type CleanupDocument, type DuplicateDocuments } from '@/lib/documentCleanup'
import { deletedItemsPeriod } from '@/lib/deletedItemsCopy'
import { MOBILE_EDIT_MAX_WIDTH } from '@/lib/editingViewport'
import { formatDay } from '@/lib/formatDate'
import { manageStepHref } from '@/lib/gettingStarted'
import { sizeLabel } from '@/lib/publishedVersions'
import { matchesTokenAnd, tokenise } from '@/lib/substrand'
import { SUPPORTING_FILE_KINDS, supportingDownloadName } from '@/lib/supportingFiles'
import { caughtErrorMessage, responseErrorMessage } from '@/lib/wireError'
import { useFileDownload } from '../useFileDownload'
import { AccordionPanel } from './Accordion'
import { ComputerOnlyNote } from './ComputerOnlyNote'
import { useDeletedItemsRetention } from './DeletedItemsRetention'
import { CLEANUP_DOCUMENT_PARAM } from './panelState'
import RemovedDocuments, { type RemovedDocument } from './RemovedDocuments'
import { usePanelRows } from './usePanelRows'

const kinds = SUPPORTING_FILE_KINDS.filter(({ value }) => value !== 'deck-art')
const kindName = (file: CleanupDocument) => kinds.find(({ value }) => value === file.kind)?.label
const location = (file: CleanupDocument) =>
  file.unlinked
    ? 'Not linked to a lesson'
    : file.lesson == null
      ? 'Whole sub-strand'
      : `Lesson ${file.lesson}`

type DeleteFiles = (files: CleanupDocument[], keep?: CleanupDocument) => Promise<void>

export function DocumentCleanup({
  renderKey,
  siteAdmin,
  unlinked,
  duplicates,
  documents,
}: {
  renderKey: string
  siteAdmin: boolean
  unlinked?: RemovedDocument[]
  duplicates?: DuplicateDocuments[]
  documents?: CleanupDocument[]
}) {
  const removed = usePanelRows({
    panel: 'other-files.unlinked',
    path: '/manage/removed-documents?collection=all',
    renderKey,
    initial: unlinked,
  })
  const grouped = usePanelRows({
    panel: 'other-files.duplicates',
    path: '/manage/document-cleanup?view=duplicates',
    renderKey,
    initial: duplicates,
  })
  const searchable = usePanelRows({
    panel: 'other-files.find',
    path: '/manage/document-cleanup?view=find',
    renderKey,
    initial: documents,
  })
  const api = API_BASE
  const router = useRouter()
  const selectedId = useSearchParams().get(CLEANUP_DOCUMENT_PARAM)
  const days = useDeletedItemsRetention()
  const [deleting, setDeleting] = useState(false)
  const [refreshing, startRefresh] = useTransition()
  const [recentDeletes, setRecentDeletes] = useState({ renderKey, ids: [] as number[] })
  const refreshed = recentDeletes.renderKey !== renderKey
  // Closed panels can keep pre-delete rows even after Manage refreshes. Hide those copies until
  // each list receives fresh rows, which may include a document restored from Recently deleted.
  const deletedIdsFor = (current: boolean) => (refreshed && current ? [] : recentDeletes.ids)
  if (
    refreshed &&
    recentDeletes.ids.length &&
    [removed, grouped, searchable].every((list) => !list.rows || list.current)
  ) {
    setRecentDeletes({ renderKey, ids: [] })
  }
  const busy = deleting || refreshing

  const deleteFiles: DeleteFiles = async (files, keep) => {
    if (busy) return
    const count = files.length
    const question = keep
      ? `Keep “${keep.title}” and delete ${count} ${count === 1 ? 'file' : 'files'}?`
      : `Delete “${files[0].title}”?`
    const retention = deletedItemsPeriod(days)
    const notice =
      count === 1
        ? `The file goes to Recently deleted for ${retention}.`
        : `The files go to Recently deleted for ${retention}.`
    const removesOtherLocations =
      keep &&
      files.some(
        (file) =>
          !file.unlinked &&
          (keep.unlinked || file.planId !== keep.planId || file.lesson !== keep.lesson),
      )
    const locationsNotice = removesOtherLocations
      ? ' Other lessons or sub-strands will lose their copy.'
      : ''
    if (!window.confirm(`${question} ${notice}${locationsNotice}`)) return
    const failed = "Couldn't delete the document. Please try again."
    const deleted: number[] = []
    setDeleting(true)
    try {
      // Use Payload's single-file delete for each confirmed id so every file uses the existing
      // access check and Recently deleted hook. Stop and report the count if one fails.
      for (const file of files) {
        const response = await fetch(`${api}/supporting-files/${file.id}`, {
          method: 'DELETE',
          credentials: 'include',
        })
        if (!response.ok) throw new Error(await responseErrorMessage(response, failed))
        deleted.push(file.id)
      }
      toast.success(count === 1 ? 'Document deleted.' : `${count} documents deleted.`)
    } catch (error) {
      const message = caughtErrorMessage(error, failed)
      toast.error(
        deleted.length ? `Deleted ${deleted.length} of ${count} files. ${message}` : message,
      )
    } finally {
      setRecentDeletes(({ ids }) => ({ renderKey, ids: [...ids, ...deleted] }))
      startRefresh(() => router.refresh())
      setDeleting(false)
    }
  }

  const searchDeletes = deletedIdsFor(searchable.current)
  const findRows = searchable.rows?.filter(({ id }) => !searchDeletes.includes(id))
  const selectedFile = selectedId && findRows?.find(({ id }) => String(id) === selectedId)
  const findActions = { deleteFiles, busy: busy || !searchable.current, api }

  return (
    <>
      <p className="lp-manage__desc">
        Find documents that are old, duplicated or no longer linked to a lesson, and delete them. To
        add documents, use Upload.
      </p>
      <ComputerOnlyNote />
      <AccordionPanel id="other-files.unlinked" title="Not linked to a lesson">
        {removed.status}
        {removed.rows && (
          <RemovedDocuments
            rows={removed.rows.filter(
              (row) =>
                row.collection === 'decks' || !deletedIdsFor(removed.current).includes(row.id),
            )}
            canDeletePresentations={siteAdmin}
          />
        )}
      </AccordionPanel>
      <AccordionPanel id="other-files.duplicates" title="Possible duplicates">
        <p className="lp-manage__desc">
          Review files stored for the same lesson or sub-strand. Identical files may be linked to
          different lessons. Check where each file is used before deleting it.
        </p>
        {grouped.status}
        {grouped.rows && (
          <DuplicateList
            groups={grouped.rows}
            deletedIds={deletedIdsFor(grouped.current)}
            deleteFiles={deleteFiles}
            busy={busy || !grouped.current}
            api={api}
          />
        )}
      </AccordionPanel>
      <AccordionPanel id="other-files.find" title="Find and delete a document">
        {selectedId ? (
          <p className="lp-manage__desc">
            <Link href={manageStepHref('other-files.find')}>Show all documents</Link>
          </p>
        ) : (
          <p className="lp-manage__desc computer-only">Search by file name or sub-strand title.</p>
        )}
        {searchable.status}
        {findRows && !selectedId && <FindDocuments rows={findRows} {...findActions} />}
        {findRows &&
          selectedId &&
          (selectedFile ? (
            <ul className="lp-manage__list">
              <DocumentRow file={selectedFile} {...findActions} />
            </ul>
          ) : (
            <p className="lp-manage__empty">This document is no longer available.</p>
          ))}
      </AccordionPanel>
    </>
  )
}

type FileActions = { api: string; busy: boolean; deleteFiles: DeleteFiles }

function DocumentRow({
  file,
  newest,
  api,
  busy,
  deleteFiles,
}: FileActions & {
  file: CleanupDocument
  newest?: boolean
}) {
  const filename = file.filename ?? ''
  const { preparing, error, download } = useFileDownload(
    `${api}/supporting-files/file/${encodeURIComponent(filename)}`,
    supportingDownloadName(file.title, filename),
  )
  const meta = [
    kindName(file),
    file.substrand,
    file.grade,
    location(file),
    formatDay(file.uploaded),
    newest !== undefined && (file.size == null ? 'Size unknown' : sizeLabel(file.size)),
    newest && 'Newest',
  ].filter(Boolean)
  return (
    <li className="lp-manage__row">
      <div className="lp-manage__row-main">
        <strong className="lp-document-cleanup__name">{file.title}</strong>
        <p className="lp-manage__meta">{meta.join(' · ')}</p>
        {error && (
          <p role="alert" className="inline-error">
            Could not download {file.title}. {error}
          </p>
        )}
      </div>
      <div className="lp-manage__row-actions computer-only">
        {filename && (
          <button type="button" className="btn" disabled={preparing} onClick={download}>
            {preparing ? 'Preparing…' : 'Download'}
          </button>
        )}
        <button
          type="button"
          className="btn btn--danger"
          disabled={busy}
          onClick={() => void deleteFiles([file])}
        >
          Delete
        </button>
      </div>
    </li>
  )
}

function DuplicateList({
  groups,
  deletedIds,
  ...actions
}: FileActions & {
  groups: DuplicateDocuments[]
  deletedIds: number[]
}) {
  const visible = groups
    .map((group) => ({ ...group, files: group.files.filter(({ id }) => !deletedIds.includes(id)) }))
    .filter(({ files }) => files.length > 1)
  if (!visible.length) return <p className="lp-manage__empty">No possible duplicates found.</p>
  return visible.map(({ key, reason, files }) => {
    const [newest, ...older] = files
    return (
      <section key={key}>
        <h5>
          {reason === 'content'
            ? 'Identical files'
            : `${newest.substrand} · ${location(newest)} · ${kindName(newest)}`}
        </h5>
        <button
          type="button"
          className="btn btn--danger btn--wrap lp-document-cleanup__keep-newest computer-only"
          disabled={actions.busy}
          onClick={() => void actions.deleteFiles(older, newest)}
        >
          Keep newest, delete the others
        </button>
        <ul className="lp-manage__list">
          {files.map((file) => (
            <DocumentRow key={file.id} file={file} newest={file.id === newest.id} {...actions} />
          ))}
        </ul>
      </section>
    )
  })
}

const pageSize = 20
const sortBy = {
  uploaded: newestFirst,
  name: (a: CleanupDocument, b: CleanupDocument) =>
    a.title.localeCompare(b.title) || newestFirst(a, b),
  substrand: (a: CleanupDocument, b: CleanupDocument) =>
    a.substrand.localeCompare(b.substrand) || newestFirst(a, b),
}

const phoneQuery = `(max-width: ${MOBILE_EDIT_MAX_WIDTH}px)`
const watchPhone = (onChange: () => void) => {
  const query = window.matchMedia(phoneQuery)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

function FindDocuments({ rows, ...actions }: FileActions & { rows: CleanupDocument[] }) {
  const [query, setQuery] = useState('')
  const [grade, setGrade] = useState('')
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState<keyof typeof sortBy>('uploaded')
  const [page, setPage] = useState(1)
  // A phone has no search, filters or page buttons, so it lists every document. What was chosen on a
  // wider screen is kept for when the screen is wide again.
  const phone = useSyncExternalStore(
    watchPhone,
    () => window.matchMedia(phoneQuery).matches,
    () => false,
  )
  const grades = [...new Map(rows.map(({ gradeId, grade }) => [gradeId, grade])).entries()].sort(
    (a, b) => a[1].localeCompare(b[1]),
  )
  const tokens = tokenise(query)
  const matching = rows
    .filter(
      (file) =>
        (!grade || String(file.gradeId) === grade) &&
        (!kind || file.kind === kind) &&
        matchesTokenAnd(`${file.title} ${file.substrand}`, tokens),
    )
    .sort(sortBy[sort])
  const totalPages = Math.max(1, Math.ceil(matching.length / pageSize))
  const current = Math.min(page, totalPages)
  const shown = phone
    ? [...rows].sort(newestFirst)
    : matching.slice((current - 1) * pageSize, current * pageSize)
  return (
    <>
      <div className="lp-admin-list__bar lp-document-cleanup__filters computer-only">
        <input
          type="search"
          className="lp-admin-list__search"
          aria-label="Search documents"
          placeholder="Search documents…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setPage(1)
          }}
        />
        <label>
          Subject and grade{' '}
          <select
            className="lp-manage__select"
            value={grade}
            onChange={(event) => {
              setGrade(event.target.value)
              setPage(1)
            }}
          >
            <option value="">All subjects and grades</option>
            {grades.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
            {grade && !grades.some(([id]) => String(id) === grade) && (
              <option value={grade}>No documents in this subject and grade</option>
            )}
          </select>
        </label>
        <label>
          Kind{' '}
          <select
            className="lp-manage__select"
            value={kind}
            onChange={(event) => {
              setKind(event.target.value)
              setPage(1)
            }}
          >
            <option value="">All kinds</option>
            {kinds.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sort by{' '}
          <select
            className="lp-manage__select"
            value={sort}
            onChange={(event) => {
              setSort(event.target.value as keyof typeof sortBy)
              setPage(1)
            }}
          >
            <option value="uploaded">Upload date (newest first)</option>
            <option value="name">File name</option>
            <option value="substrand">Sub-strand</option>
          </select>
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="lp-manage__empty">No documents match.</p>
      ) : (
        <ul className="lp-manage__list">
          {shown.map((file) => (
            <DocumentRow key={file.id} file={file} {...actions} />
          ))}
        </ul>
      )}
      {totalPages > 1 && (
        <nav className="lp-users__pagination computer-only" aria-label="Document pages">
          <button
            type="button"
            className="btn btn--compact"
            disabled={current <= 1}
            onClick={() => setPage(current - 1)}
          >
            Previous
          </button>
          <span>
            Page {current} of {totalPages} · {matching.length} files
          </span>
          <button
            type="button"
            className="btn btn--compact"
            disabled={current >= totalPages}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </>
  )
}
