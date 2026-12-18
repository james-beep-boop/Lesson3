import { useState } from 'react'

// The password box keeps its own state, so typing in it re-renders only the box and the Import
// button, never the report above them (#888: one letter every few seconds on a big upload). The
// password goes to `onImport` when the button is pressed, and the box empties once that finishes.
export function PasswordAndImport({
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
