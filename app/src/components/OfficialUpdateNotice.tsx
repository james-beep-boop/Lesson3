import React from 'react'

import { LocalDay } from './Manage/LocalTime'

export default function OfficialUpdateNotice({
  uploaderName,
  changedAt,
  previousSemver,
}: {
  uploaderName: string | null
  changedAt: string
  previousSemver: string | null
}) {
  return (
    <p className="disc-notice lesson-release-notice" role="note">
      {uploaderName ? `Updated by ${uploaderName} (from ARES)` : 'Updated from ARES'} on{' '}
      <LocalDay at={changedAt} />.
      {previousSemver && (
        <>
          <br />
          The earlier v{previousSemver} remains in Versions &amp; details.
        </>
      )}
    </p>
  )
}
