'use client'

/**
 * A disclosure, not an ARIA `menu`: a button that says whether it is open, and a short list of
 * ordinary buttons reached with Tab. Escape closes it and returns focus to the button; a click
 * outside closes it; choosing an item closes it and returns focus to the button.
 */
import React, { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@payloadcms/ui'

interface MoreMenuItem {
  key: string
  label: string
  onSelect?: () => void
  disabled?: boolean
  ariaLabel?: string
  busy?: boolean
  choices?: () => MoreMenuItem[]
}

export function MoreMenu({
  items,
  label = 'More',
}: {
  items: MoreMenuItem[]
  label?: string
}) {
  const [choices, setChoices] = useState<MoreMenuItem[]>([])
  const [open, setOpen] = useState(false)
  const listId = useId()
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLAnchorElement | HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  if (!items.length) return null
  return (
    <div className="lp-more" ref={wrap}>
      <Button
        ref={trigger}
        buttonStyle="secondary"
        size="small"
        extraButtonProps={{ 'aria-expanded': open, 'aria-controls': listId }}
        onClick={() => {
          setChoices([])
          setOpen((current) => !current)
        }}
      >
        {`${label} ▾`}
      </Button>
      {open && (
        <div id={listId} className="lp-more__list">
          {[...items, ...choices].map((item) => (
            <button
              key={item.key}
              type="button"
              className="lp-more__item"
              disabled={item.disabled}
              aria-label={item.ariaLabel}
              aria-busy={item.busy}
              aria-expanded={item.choices ? choices.length > 0 : undefined}
              onClick={() => {
                let select = item.onSelect
                if (item.choices) {
                  if (choices.length) {
                    setChoices([])
                    return
                  }
                  const documents = item.choices()
                  if (documents.length > 1) {
                    setChoices(documents)
                    return
                  }
                  select = documents[0]?.onSelect
                }
                // Focus goes back to More ▾ BEFORE the action: closing removes the focused item,
                // which would otherwise drop keyboard users on <body>. An action that opens a
                // dialog still takes focus from here as usual.
                setOpen(false)
                trigger.current?.focus()
                select?.()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
