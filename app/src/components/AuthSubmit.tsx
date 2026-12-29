'use client'

import React from 'react'
import { CLASSROOM_TICK_STORAGE_KEY } from '@/lib/classroomManager'
import { CLASSROOM_APP_NAME, PRODUCT_NAME } from '@/lib/productName'

export type AuthDestination = 'classroom' | 'content'

const DESTINATIONS = [
  { value: 'classroom', label: CLASSROOM_APP_NAME, className: 'btn btn--primary' },
  { value: 'content', label: PRODUCT_NAME, className: 'btn btn--primary btn--content' },
] as const

function rememberDestination(destination: AuthDestination): void {
  try {
    window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, destination === 'classroom' ? '1' : '0')
  } catch {
    // The button still works when the browser blocks storage.
  }
}

/** Read the clicked submit button, or choose the destination for an implicit submission. */
export function submitDestination(
  event: React.FormEvent<HTMLFormElement>,
  classroomEnabled: boolean,
  preferred?: AuthDestination,
): AuthDestination {
  if (!classroomEnabled) return 'content'
  const submitter = (event.nativeEvent as SubmitEvent).submitter
  if (submitter instanceof HTMLButtonElement && submitter.name === 'destination') {
    return submitter.value === 'classroom' ? 'classroom' : 'content'
  }
  if (preferred) return preferred
  try {
    if (window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY) === '1') return 'classroom'
  } catch {
    // Use the default when the browser blocks storage.
  }
  return 'content'
}

export default function AuthSubmit({
  classroomEnabled,
  pending,
  disabled = pending !== null,
  prompt,
  label,
  busyLabel,
}: {
  classroomEnabled: boolean
  pending: AuthDestination | null
  disabled?: boolean
  prompt: string
  label: string
  busyLabel: string
}) {
  if (!classroomEnabled) {
    return (
      <button type="submit" className="btn btn--primary" disabled={disabled} aria-busy={disabled}>
        {disabled ? busyLabel : label}
      </button>
    )
  }
  return (
    <fieldset className="auth-destinations" disabled={disabled}>
      <legend>{prompt}</legend>
      <div className="auth-destinations__buttons">
        {/* Keep the default Enter submitter rendered for WebKit, with native validation. */}
        <button
          type="submit"
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          aria-label={label}
        />
        {DESTINATIONS.map(({ value, label, className }) => (
          <button
            key={value}
            type="submit"
            name="destination"
            value={value}
            className={className}
            aria-busy={pending === value}
            onClick={() => rememberDestination(value)}
          >
            {pending === value ? busyLabel : label}
          </button>
        ))}
      </div>
    </fieldset>
  )
}
