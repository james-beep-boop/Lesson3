'use client'

import { supportingDownloadName, type SupportingFileLink } from '@/lib/supportingFiles'
import { useFileDownload } from './useFileDownload'

export default function SupportingFileDownload({
  file: { filename, title, lessonNumber },
}: {
  file: SupportingFileLink
}) {
  const { preparing, error, download } = useFileDownload(
    `/api/supporting-files/file/${encodeURIComponent(filename)}`,
    supportingDownloadName(title, filename),
  )
  return (
    <>
      {lessonNumber != null && `Lesson ${lessonNumber} · `}
      <button
        type="button"
        className="file-download"
        aria-disabled={preparing || undefined}
        onClick={download}
      >
        {preparing ? 'Preparing…' : title}
      </button>
      {error && (
        <div role="alert" className="inline-error">
          Could not download {title}. {error}
        </div>
      )}
    </>
  )
}
