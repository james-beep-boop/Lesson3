import React from 'react'

/** A post's tags (Mistake, Unclear, …), and the green Handled mark of a whole discussion. */
export default function PostTags({
  tags = [],
  handled = false,
}: {
  tags?: string[]
  handled?: boolean
}) {
  return (
    <>
      {tags.map((tag) => (
        <React.Fragment key={tag}>
          {' '}
          <span className="tag tag--soft">{tag}</span>
        </React.Fragment>
      ))}
      {handled && (
        <>
          {' '}
          <span className="tag tag--handled">Handled</span>
        </>
      )}
    </>
  )
}
