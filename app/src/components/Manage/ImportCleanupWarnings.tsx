import Link from 'next/link'

import type { CleanupWarning } from '@/ingest/aresUpload/types'

export function ImportCleanupWarnings({ warnings }: { warnings?: CleanupWarning[] }) {
  if (!warnings?.length) return null
  return (
    <div role="status">
      {warnings.map(({ message, documents }, index) => (
        <div key={index}>
          <p>{message}</p>
          {documents && (
            <ul>
              {documents.map(({ id, title }) => (
                <li key={id}>
                  <Link href={`/admin/collections/supporting-files/${id}`}>{title}</Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}
