'use client'

import { useState, type FormEvent } from 'react'

type Result = {
  id: number
  lessonNumber: number
  status: 'imported' | 'already here' | 'replaced' | 'added'
  semver?: string
}

export function DeckUploadForm({ plans }: { plans: { id: number; label: string }[] }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [replace, setReplace] = useState(false)

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setResults([])
    setWarnings([])
    try {
      const response = await fetch('/api/decks/upload', {
        method: 'POST',
        body: new FormData(event.currentTarget),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result) {
        throw new Error(
          result?.errors?.[0]?.message ||
            (response.status === 413 ? 'The upload is too large.' : 'The upload failed.'),
        )
      }
      setResults(result.decks)
      setWarnings(result.warnings)
      setReplace(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The upload failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <form className="login-form" onSubmit={upload}>
        <label>
          Sub-strand
          <select name="lessonPlan" required defaultValue="">
            <option value="" disabled>
              Choose a sub-strand
            </option>
            {plans.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Presentation files
          <input type="file" name="file" accept=".json,.zip" multiple required />
        </label>
        <p>
          Choose a presentation file, such as L1.spec.json. If you also have the teacher aids file
          L1.aids.json, select both files together.
        </p>
        <p>
          For a ZIP, keep each aids file in the same folder as its presentation file. You can
          include the pictures in the ZIP.
        </p>
        <label>
          Lesson number
          <input name="lessonNumber" type="number" min={1} step={1} />
        </label>
        <p>
          Fill this in if the presentation file you select on its own has no lesson number in its
          name.
        </p>
        <p>
          <strong>
            A change to the spec or aids replaces the presentation. The new presentation starts at
            version 1.0.0. Saved versions stay, marked &apos;Based on an older presentation&apos;.
          </strong>
        </p>
        <label>
          <span>
            <input
              name="replace"
              type="checkbox"
              value="yes"
              checked={replace}
              onChange={(event) => setReplace(event.target.checked)}
            />{' '}
            Replace changed presentations
          </span>
        </label>
        <button type="submit" className="btn btn--primary" disabled={busy} aria-busy={busy}>
          {busy ? 'Uploading…' : 'Upload presentations'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {results.length > 0 && (
        <ul aria-live="polite">
          {results.map(({ id, lessonNumber, status, semver }) => (
            <li key={id}>
              Lesson {lessonNumber}{' '}
              {status === 'already here'
                ? 'is already here'
                : status === 'added'
                  ? `was added at version ${semver} for the subject-grade administrator to review`
                  : `was ${status} at version ${semver}`}
              .
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <div role="status">
          <p>Upload warnings</p>
          <ul>
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
