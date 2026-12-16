import type { SupportingFileLink } from '@/lib/supportingFiles'

export default function SupportingFileDownload({
  file: { filename, title, lessonNumber },
}: {
  file: SupportingFileLink
}) {
  const extension = filename.match(/\.[^.]+$/)?.[0] ?? ''
  return (
    <>
      {lessonNumber != null && `Lesson ${lessonNumber} · `}
      <a
        href={`/api/supporting-files/file/${encodeURIComponent(filename)}`}
        download={title.toLowerCase().endsWith(extension) ? title : title + extension}
      >
        {title}
      </a>
    </>
  )
}
