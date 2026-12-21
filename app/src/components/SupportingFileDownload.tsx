import { supportingDownloadName, type SupportingFileLink } from '@/lib/supportingFiles'

export default function SupportingFileDownload({
  file: { filename, title, lessonNumber },
}: {
  file: SupportingFileLink
}) {
  return (
    <>
      {lessonNumber != null && `Lesson ${lessonNumber} · `}
      <a
        href={`/api/supporting-files/file/${encodeURIComponent(filename)}`}
        download={supportingDownloadName(title, filename)}
      >
        {title}
      </a>
    </>
  )
}
