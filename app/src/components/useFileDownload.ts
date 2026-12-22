import { useState } from 'react'

import { downloadDirect } from './exportClient'

/** One download button's state: "Preparing…" while the file is fetched, then any error message. */
export function useFileDownload() {
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<string>()

  const download = async (url: string, filename: string) => {
    if (preparing) return
    setPreparing(true)
    setError(undefined)
    try {
      await downloadDirect(url, filename, {
        onState: (state, message) => {
          if (state === 'error') setError(message ?? 'Try again.')
        },
      })
    } catch {
      // `onState` has already set the message.
    } finally {
      setPreparing(false)
    }
  }

  return { preparing, error, download }
}
