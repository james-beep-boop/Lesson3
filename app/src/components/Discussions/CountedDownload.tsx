'use client'

import React from 'react'

import { PRODUCT_FILE_PREFIX } from '@/lib/productName'
import { useFileDownload } from '../useFileDownload'

/**
 * The Most discussed or Most edited list as a CSV file, for Site Administrators. The server names the
 * file; `name` is used only when its answer has no name.
 */
export default function CountedDownload({
  url,
  name,
  label,
}: {
  url: string
  name: string
  label: string
}) {
  const { preparing, error, download } = useFileDownload(url, `${PRODUCT_FILE_PREFIX}-${name}.csv`)
  return (
    <div className="disc-download">
      <button type="button" className="btn" disabled={preparing} onClick={download}>
        {preparing ? 'Preparing…' : label}
      </button>
      {error && (
        <p role="alert" className="inline-error">
          Could not download the list. {error}
        </p>
      )}
    </div>
  )
}
