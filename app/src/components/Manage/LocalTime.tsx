import React from 'react'

import type { Text } from '../../lib/backupStatus'
import { formatDay, formatKenyaDateTime } from '../../lib/formatDate'

export const localTimeText = (at: string) => `${formatKenyaDateTime(at)} (Kenya time)`

export function LocalTime({ at }: { at: string }) {
  return <time dateTime={at}>{localTimeText(at)}</time>
}

/** The date in Kenya when this happened. */
export function LocalDay({ at }: { at: string }) {
  return <time dateTime={at}>{formatDay(at)}</time>
}

/** Text with timestamps in it (Backups statements, the System Email row), each in Kenya time. */
export function TimedText({ text }: { text: string | Text }) {
  if (typeof text === 'string') return <>{text}</>
  return (
    <>
      {text.map((part, i) =>
        typeof part === 'string' ? (
          <React.Fragment key={i}>{part}</React.Fragment>
        ) : part.dayOnly ? (
          <LocalDay key={i} at={part.at} />
        ) : (
          <LocalTime key={i} at={part.at} />
        ),
      )}
    </>
  )
}
