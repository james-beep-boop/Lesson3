import Link from 'next/link'

import type { CleanupWarning } from '@/ingest/aresUpload/types'
import { manageStepHref } from '@/lib/gettingStarted'

import { CLEANUP_DOCUMENT_PARAM } from './panelState'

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
                  <Link
                    href={`${manageStepHref('other-files.find')}&${CLEANUP_DOCUMENT_PARAM}=${id}`}
                  >
                    {title}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}
