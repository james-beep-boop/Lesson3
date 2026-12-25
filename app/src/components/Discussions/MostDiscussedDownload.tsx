'use client'

import React from 'react'

import { PRODUCT_FILE_PREFIX } from '@/lib/productName'
import { useFileDownload } from '../useFileDownload'

/** The Most discussed list as a CSV file, for Site Administrators. The server names the file. */
export default function MostDiscussedDownload({ url }: { url: string }) {
  const { preparing, error, download } = useFileDownload(
    url,
    `${PRODUCT_FILE_PREFIX}-most-discussed.csv`,
  )
  return (
    <div className="disc-download">
      <button type="button" className="btn" disabled={preparing} onClick={download}>
        {preparing ? 'Preparing…' : 'Download this list (.csv)'}
      </button>
      {error && (
        <p role="alert" className="inline-error">
          Could not download the list. {error}
        </p>
      )}
    </div>
  )
}
