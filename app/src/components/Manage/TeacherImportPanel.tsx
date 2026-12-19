'use client'

import React, { useRef, useState } from 'react'
import { Button, useConfig } from '@payloadcms/ui'

import PasswordInput from '../PasswordInput'
import { apiBaseFrom } from '../../lib/apiBase'
import {
  MAX_TEACHER_CSV_BYTES,
  type RejectedTeacherRow,
  type TeacherCodeSheet,
  type TeacherImportReport,
} from '../../lib/teacherSignInContract'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { requestNewTeacherCodes, TeacherSignInSheet } from './TeacherSignInSheet'
import styles from './teacherSignInSheet.module.css'

const PERSON_FIELDS = [
  { name: 'firstName', label: 'First name' },
  { name: 'lastName', label: 'Last name' },
  { name: 'email', label: 'Email' },
] as const
type PersonRow = { id: number; values?: string[] }
type SubmittedPerson = { id: number; position: number; values: string[] }
type ImportResult = Omit<TeacherImportReport, 'codes' | 'rejected'> & {
  ids: number[]
  rejected: (RejectedTeacherRow & { person?: SubmittedPerson })[]
}
const INITIAL_ROWS = [0, 1, 2].map((id): PersonRow => ({ id }))

export function TeacherImportPanel({ schoolName }: { schoolName: string | null }) {
  const { config } = useConfig()
  return <TeacherCsvImport schoolName={schoolName} apiBase={apiBaseFrom(config)} />
}

export function TeacherCsvImport({
  schoolName,
  apiBase,
  setup = false,
}: {
  schoolName: string | null
  apiBase: string
  setup?: boolean
}) {
  const [rows, setRows] = useState(INITIAL_ROWS)
  const nextRow = useRef(INITIAL_ROWS.length)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [report, setReport] = useState<ImportResult>()
  const [sheet, setSheet] = useState<TeacherCodeSheet>()
  const skippedPeople = report?.rejected.flatMap(({ person }) => (person ? [person] : [])) ?? []

  async function run(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
    } catch (caught) {
      setError(caughtErrorMessage(caught, 'Something went wrong. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const typed = rows
      .map(({ id }, index): SubmittedPerson => ({
        id,
        position: index + 1,
        values: PERSON_FIELDS.map(({ name }) => String(fields.get(`${name}-${id}`) ?? '')),
      }))
      .filter(
        ({ id, values }) => values.some((value) => value.trim()) || fields.get(`password-${id}`),
      )
    const hasPasswords = typed.some(({ id }) => fields.get(`password-${id}`) !== '')
    const selected = fields.get('file')
    let file = selected instanceof File && selected.name ? selected : undefined
    if (file && typed.length) {
      setError('Use the rows or a file, not both.')
      return
    }
    if (typed.length) {
      const lines = typed.map(({ id, values }) => {
        const columns = hasPasswords
          ? [...values, String(fields.get(`password-${id}`) ?? '')]
          : values
        return columns.map((value) => `"${value.replaceAll('"', '""')}"`).join(',')
      })
      const header = 'First name,Last name,Email' + (hasPasswords ? ',Password' : '')
      file = new File([[header, ...lines].join('\n')], 'people.csv', {
        type: 'text/csv',
      })
    }
    if (!file) {
      setError('Type at least one person or choose a CSV file.')
      return
    }
    if (!file.name.toLowerCase().endsWith('.csv')) {
      setError('Choose a CSV file.')
      return
    }
    if (file.size > MAX_TEACHER_CSV_BYTES) {
      setError('Use a CSV file smaller than 1 MB.')
      return
    }
    const data = new FormData()
    data.set('file', file)
    if (fields.get('mustChangePassword') === '1') data.set('mustChangePassword', '1')
    void run(async () => {
      const response = await fetch(`${apiBase}/users/import-teachers`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(setup ? { 'X-School-Setup': '1' } : {}),
        },
        body: data,
      })
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response, 'Could not add people. Try again.'))
      }
      const { codes, rejected, ...result } = (await response.json()) as TeacherImportReport
      // Typed passwords are never kept in report state or copied back to a retry form.
      setReport({
        ...result,
        ids: codes.map(({ id }) => id),
        // Each typed record takes one line after the heading. Blank inputs were left out.
        rejected: rejected.map((row) => ({ ...row, person: typed[row.line - 2] })),
      })
      if (codes.length)
        setSheet({ codes, expiresAt: result.expiresAt, schoolAddress: result.schoolAddress })
    })
  }

  function resetForm(initialRows: PersonRow[]) {
    setSheet(undefined)
    setReport(undefined)
    setError('')
    setNotice('')
    setRows(initialRows)
  }

  function renew(ids: number[]) {
    void run(async () => {
      const replacement = await requestNewTeacherCodes(apiBase, ids, { skipMissing: true })
      if (replacement.codes.length) setSheet(replacement)
      else setNotice('No accounts in this upload can use a new sign-in code.')
    })
  }

  return (
    <>
      {!report && (
        <form className={styles.upload} method="post" onSubmit={upload}>
          <p className="lp-manage__desc">
            Everyone you add starts as a Teacher. Leave a password blank to give that person a
            sign-in code on a sheet you can print.
          </p>
          <fieldset disabled={busy}>
            <legend>Type them in</legend>
            {rows.map(({ id, values }, index) => (
              <div className={styles.personRow} key={id}>
                {PERSON_FIELDS.map(({ name, label }, fieldIndex) => (
                  <label key={name}>
                    {label}
                    <input
                      className={styles.personInput}
                      name={`${name}-${id}`}
                      defaultValue={values?.[fieldIndex]}
                      inputMode={name === 'email' ? 'email' : undefined}
                    />
                  </label>
                ))}
                <label>
                  Password (optional)
                  <PasswordInput name={`password-${id}`} autoComplete="new-password" />
                </label>
                <button
                  type="button"
                  className={styles.textButton}
                  aria-label={`Remove person ${index + 1}`}
                  onClick={() => setRows((current) => current.filter((row) => row.id !== id))}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className={styles.textButton}
              onClick={() => {
                const id = nextRow.current++
                setRows((current) => [...current, { id }])
              }}
            >
              + Add another person
            </button>
          </fieldset>
          <label className={styles.fileLabel}>
            Or choose a file
            <input type="file" name="file" accept=".csv,text/csv" disabled={busy} />
          </label>
          <p className="lp-manage__desc">
            A CSV file with the headings First name, Last name, Email and, if you like, Password. Up
            to 500 people at a time. Use at least 8 characters for each password.
          </p>
          <label className={styles.mustChange}>
            <input type="checkbox" name="mustChangePassword" value="1" disabled={busy} />
            Ask them to choose their own password when they first sign in
          </label>
          <Button
            type="submit"
            className="lp-btn btn--primary"
            buttonStyle="primary"
            disabled={busy}
          >
            {busy ? 'Working…' : 'Add people'}
          </Button>
        </form>
      )}
      {error && (
        <p className="lp-manage__error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {report && (
        <div className={styles.report}>
          <p role="status">
            <strong>
              Added {report.added} {report.added === 1 ? 'person' : 'people'}: {report.ready} ready
              to use, {report.withCodes} with{' '}
              {report.withCodes === 1 ? 'a sign-in code' : 'sign-in codes'}. {report.notAdded} not
              added.
            </strong>
          </p>
          {report.rejected.length > 0 && (
            <>
              <p>
                {skippedPeople.length
                  ? 'You can open the skipped rows to correct them and try again.'
                  : 'Fix these lines and try again with only the rows that were not added.'}
              </p>
              <ul>
                {report.rejected.map(({ line, reason, person }) => {
                  const label = person
                    ? `Row ${person.position} (${person.values.join(' ').trim()})`
                    : `Line ${line}`
                  return (
                    <li key={line}>
                      {label} — {reason}
                    </li>
                  )
                })}
              </ul>
              {skippedPeople.length > 0 && !sheet && (
                <button
                  type="button"
                  className="btn lp-btn"
                  disabled={busy}
                  onClick={() => resetForm(skippedPeople)}
                >
                  Fix skipped rows
                </button>
              )}
            </>
          )}
          {report.ids.length > 0 && (
            <button
              type="button"
              className="btn lp-btn"
              disabled={busy}
              onClick={() => renew(report.ids)}
            >
              New codes for people who haven&apos;t signed in
            </button>
          )}
          <p>
            At first sign-in, teachers tick the subjects they teach. You can give access to ready
            accounts in <em>People</em> straight away. For people with codes, wait until they have
            signed in.
          </p>
          {!sheet && (
            <button
              type="button"
              className="btn lp-btn"
              disabled={busy}
              onClick={() => resetForm(INITIAL_ROWS)}
            >
              Add more people
            </button>
          )}
        </div>
      )}
      {sheet && (
        <TeacherSignInSheet
          sheet={sheet}
          schoolName={schoolName}
          onClose={() => setSheet(undefined)}
          onAddMore={() => resetForm(INITIAL_ROWS)}
        />
      )}
    </>
  )
}
