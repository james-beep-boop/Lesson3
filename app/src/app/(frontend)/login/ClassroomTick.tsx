'use client'

/**
 * "Go to Classroom Navigator after signing in" (issue 1088, docs/CLASSROOM-MANAGER-API.md §4.1),
 * below the password on the sign-in page. Drawn only while "Classroom Navigator is installed on
 * this server" is on; the page decides that and passes `classroomTick`.
 *
 * The browser remembers the last choice (`localStorage`), and `?then=classroom` ticks it. Greyed out,
 * with a line saying why, on the "Choose your password" step: someone still on a sign-in sheet code
 * has not finished setting up their account, so they cannot go on to Classroom Navigator yet.
 *
 * The tick only chooses where the browser goes next (`CLASSROOM_MANAGER_HOP`). The server decides
 * whether anyone is actually sent to Classroom Navigator, and where (`login/page.tsx`).
 */
import React, { useId, useState, useSyncExternalStore } from 'react'

import { CLASSROOM_TICK_STORAGE_KEY } from '@/lib/classroomManager'
import { CLASSROOM_APP_NAME } from '@/lib/productName'

/** What the sign-in page passes down: null hides the tick box (the setting is off). */
export type ClassroomTickSetting = { requested: boolean } | null

export const CLASSROOM_TICK_LABEL = `Go to ${CLASSROOM_APP_NAME} after signing in`
export const CLASSROOM_TICK_NOT_YET =
  'You can use this after you have chosen your password and signed in.'

/** The remembered choice, or null when there is none (or storage is blocked). */
function rememberedChoice(): boolean | null {
  try {
    const stored = window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)
    return stored === '1' ? true : stored === '0' ? false : null
  } catch {
    return null
  }
}

function remember(ticked: boolean): void {
  try {
    window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, ticked ? '1' : '0')
  } catch {
    // Storage blocked (a private window): the box still works for this sign-in.
  }
}

/** No change events to follow: the choice is read once, after the page reaches the browser. */
const noSubscription = () => () => {}

/**
 * The tick box's state: ticked for `?then=classroom`, otherwise the remembered choice, and from then
 * on whatever the person ticks. The remembered choice is read as an outside store, so the server's
 * markup (which cannot read `localStorage`) and the browser's first render agree: both start from
 * "not remembered", and the stored choice shows straight after.
 */
export function useClassroomTick(setting: ClassroomTickSetting) {
  const requested = setting?.requested === true
  const stored = useSyncExternalStore(noSubscription, rememberedChoice, () => null)
  const [chosen, setChosen] = useState<boolean | null>(null)
  const ticked = chosen ?? (requested || (stored ?? false))
  const choose = (value: boolean) => {
    setChosen(value)
    remember(value)
  }
  return { ticked: setting !== null && ticked, choose }
}

export function ClassroomTick({
  ticked,
  onChange,
  disabled = false,
  notYet = false,
}: {
  ticked: boolean
  onChange?: (ticked: boolean) => void
  /** While a sign-in is being sent. */
  disabled?: boolean
  /** Greyed out: this person has not finished setting up their account. */
  notYet?: boolean
}) {
  const hintId = useId()
  return (
    <>
      <label className={`login-check${notYet ? ' login-check--off' : ''}`}>
        <input
          type="checkbox"
          checked={notYet ? false : ticked}
          disabled={disabled || notYet}
          aria-describedby={notYet ? hintId : undefined}
          onChange={(event) => onChange?.(event.target.checked)}
        />
        {CLASSROOM_TICK_LABEL}
      </label>
      {notYet && (
        <p id={hintId} className="login-check__hint">
          {CLASSROOM_TICK_NOT_YET}
        </p>
      )}
    </>
  )
}
