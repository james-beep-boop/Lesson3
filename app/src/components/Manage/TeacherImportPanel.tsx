'use client'

import React, { useState } from 'react'
import { Button, useConfig } from '@payloadcms/ui'

import { apiBaseFrom } from '../../lib/apiBase'
import {
  MAX_TEACHER_CSV_BYTES,
  type TeacherCodeSheet,
  type TeacherImportReport,
} from '../../lib/teacherSignInContract'
import { caughtErrorMessage, responseErrorMessage } from '../../lib/wireError'
import { requestNewTeacherCodes, TeacherSignInSheet } from './TeacherSignInSheet'
import styles from './teacherSignInSheet.module.css'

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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [report, setReport] = useState<Omit<TeacherImportReport, 'codes'> & { ids: number[] }>()
  const [sheet, setSheet] = useState<TeacherCodeSheet>()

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
    const form = event.currentTarget
    const data = new FormData(form)
    const file = data.get('file')
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith('.csv')) {
      setError('Choose a CSV file.')
      return
    }
    if (file.size > MAX_TEACHER_CSV_BYTES) {
      setError('Use a CSV file smaller than 1 MB.')
      return
    }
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
        throw new Error(await responseErrorMessage(response, 'Could not add teachers. Try again.'))
      }
      const { codes, ...result } = (await response.json()) as TeacherImportReport
      setReport({ ...result, ids: codes.map(({ id }) => id) })
      if (codes.length) setSheet({ codes, expiresAt: result.expiresAt })
      form.reset()
    })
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
      <p className="lp-manage__desc">
        Save your spreadsheet as CSV with the headings First name, Last name and Email. You can add
        up to 500 teachers at a time.
      </p>
      <form className={styles.upload} onSubmit={upload}>
        <label>
          Teacher CSV file
          <input type="file" name="file" accept=".csv,text/csv" required disabled={busy} />
        </label>
        <Button type="submit" className="lp-btn" buttonStyle="primary" disabled={busy}>
          {busy ? 'Working…' : 'Add teachers'}
        </Button>
      </form>
      {error && (
        <p className="lp-manage__error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {report && (
        <div>
          <p role="status">
            <strong>
              {report.added} added, {report.notAdded} not added
            </strong>
          </p>
          {report.rejected.length > 0 && (
            <>
              <p>Fix these lines and upload only the rows that were not added.</p>
              <ul>
                {report.rejected.map(({ line, reason }) => (
                  <li key={line}>
                    Line {line} — {reason}
                  </li>
                ))}
              </ul>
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
        </div>
      )}
      {sheet && (
        <TeacherSignInSheet
          sheet={sheet}
          schoolName={schoolName}
          onClose={() => setSheet(undefined)}
        />
      )}
    </>
  )
}
