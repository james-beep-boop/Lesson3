import React from 'react'

/**
 * The heading at the top of Presentation ▾ and Share ▾ (mockup D3, 2026-12-11), shared by both
 * menus so they read alike. Line 1 is the lesson plan's sub-strand name, bold. Line 2 is smaller
 * and grey: what the menu is about on the left (`Lesson 3`, or `Lesson plan`) and the version on the
 * right, shown as `v` + semver. With no version, the right side is left off. Styles: `.share-menu__heading`
 * in `styles.css`.
 */
export default function MenuHeading({
  subStrandName,
  left,
  semver,
}: {
  subStrandName: string
  left?: string
  semver?: string | null
}) {
  return (
    <div className="share-menu__heading">
      <p className="share-menu__heading-title">{subStrandName}</p>
      {left && (
        <p className="share-menu__heading-meta">
          <span>{left}</span>
          {semver && <span>v{semver}</span>}
        </p>
      )}
    </div>
  )
}
