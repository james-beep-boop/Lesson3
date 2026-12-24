'use client'

import React from 'react'

import { MAX_POST_TAGS, POST_TAGS, type PostTag } from '@/lib/discussionText'

/**
 * The tag buttons a post and a note for later share. Both surfaces' button classes, because the note box
 * also opens in the presentation editor (`(payload)/custom.scss`).
 */
export default function TagButtons({
  tags,
  onChange,
  disabled,
}: {
  tags: PostTag[]
  onChange: (tags: PostTag[]) => void
  disabled: boolean
}) {
  return POST_TAGS.map((tag) => {
    const chosen = tags.includes(tag.value)
    return (
      <button
        key={tag.value}
        type="button"
        className={`btn btn--quiet btn--compact lp-btn--quiet lp-btn--compact${chosen ? ' is-active' : ''}`}
        aria-pressed={chosen}
        disabled={disabled || (!chosen && tags.length >= MAX_POST_TAGS)}
        onClick={() =>
          onChange(chosen ? tags.filter((t) => t !== tag.value) : [...tags, tag.value])
        }
      >
        {tag.label}
      </button>
    )
  })
}
