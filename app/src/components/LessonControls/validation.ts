import type { FormState } from 'payload'
import { isPhase } from '../../fields/phases'

export const validatePhase = (value: unknown): true | string =>
  isPhase(value) || 'Choose a phase from the list.'

// Payload throttles useField validation and validateForm trusts the previous valid flag
// when no validator is registered. Reconcile only those stale flags before the save lock
// commits, including fields whose collapsed controls have not mounted yet.
export function phaseValidationUpdates(fields: FormState) {
  return Object.entries(fields).flatMap(([path, field]) => {
    if (
      !/^lessons\.\d+\.framework\.\d+\.phase$/.test(path) ||
      field.passesCondition === false ||
      ('validate' in field && typeof field.validate === 'function')
    )
      return []
    const result = validatePhase(field.value)
    const valid = result === true
    if (valid === (field.valid !== false)) return []
    return [
      {
        type: 'UPDATE' as const,
        path,
        valid,
        errorMessage: result === true ? undefined : result,
        validate: validatePhase,
      },
    ]
  })
}

/** Human positions replace internal zero-based paths in the save summary. */
function fieldErrorMessage(path: string, message: string): string {
  const phase = /^lessons\.(\d+)\.framework\.(\d+)\.phase$/.exec(path)
  if (phase)
    return `Lesson ${Number(phase[1]) + 1}, phase ${Number(phase[2]) + 1}: Choose a phase from the list.`
  if (/^Lesson \d+/.test(message)) return message
  const lesson = /^lessons\.(\d+)\.(.+)$/.exec(path)
  const label = lesson ? `Lesson ${Number(lesson[1]) + 1} — ${lesson[2]}` : path
  return label ? `${label}: ${message}` : message
}

export function invalidFields(fields: FormState): { path: string; message: string }[] {
  return Object.entries(fields)
    .filter(([, field]) => field.valid === false && field.passesCondition !== false)
    .map(([path, field]) => ({
      path,
      message: fieldErrorMessage(path, field.errorMessage || 'Check this field.'),
    }))
}

/** The generic Payload heading is not the explanation; nested errors carry the reasons. */
export function requestErrorMessage(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback
  const errors = (body as { errors?: unknown }).errors
  if (!Array.isArray(errors)) return fallback
  const messages = errors.flatMap((error: unknown): string[] => {
    if (!error || typeof error !== 'object') return []
    const entry = error as { message?: unknown; path?: unknown; data?: { errors?: unknown } }
    if (Array.isArray(entry.data?.errors)) {
      return entry.data.errors.flatMap((detail: unknown): string[] => {
        if (!detail || typeof detail !== 'object') return []
        const field = detail as { path?: unknown; message?: unknown }
        return typeof field.message === 'string'
          ? [fieldErrorMessage(typeof field.path === 'string' ? field.path : '', field.message)]
          : []
      })
    }
    return typeof entry.message === 'string'
      ? [fieldErrorMessage(typeof entry.path === 'string' ? entry.path : '', entry.message)]
      : []
  })
  return [...new Set(messages)].join('\n') || fallback
}

/** Open enclosing rows without changing unrelated rows' collapsed state. */
export function rowsToReveal(path: string, fields: FormState) {
  const parts = path.split('.')
  return parts.flatMap((part, i) => {
    if (!/^\d+$/.test(part)) return []
    const parent = parts.slice(0, i).join('.')
    const rows = fields[parent]?.rows
    const rowIndex = Number(part)
    return Array.isArray(rows) && rows[rowIndex]?.collapsed
      ? [
          {
            type: 'SET_ALL_ROWS_COLLAPSED' as const,
            path: parent,
            updatedRows: rows.map((row, index) =>
              index === rowIndex ? { ...row, collapsed: false } : row,
            ),
          },
        ]
      : []
  })
}

/**
 * How long a failed save keeps the invalid control open and focused, unless the person acts first.
 *
 * ⚑ Time, not a frame count (2026-12-24, #1229). Any form-state request that left before the save
 * carries the rows as they were then, and Payload's merge copies a stale `collapsed: true` back over
 * the row we just opened. Under CI load that response took longer than the old 120 frames (~2 s),
 * so the row closed again for good. The watch ends early at the person's next click, tap or key, so
 * it never fights a row they close on purpose.
 */
export const FOCUS_WATCH_MS = 15_000

export function focusField(path: string, revealRows?: () => void) {
  const stopAt = Date.now() + FOCUS_WATCH_MS
  let stopped = false
  let focused: HTMLElement | undefined
  const stop = () => {
    stopped = true
    document.removeEventListener('pointerdown', stop, true)
    document.removeEventListener('keydown', stop, true)
  }
  // Capture phase, so a click on a row's toggle ends the watch before that toggle closes the row.
  document.addEventListener('pointerdown', stop, true)
  document.addEventListener('keydown', stop, true)
  const reveal = () => {
    if (stopped) return
    const active = document.activeElement
    if (focused && active !== document.body && active !== focused) return stop()
    const field =
      document.getElementById(`field-${path.replaceAll('.', '__')}`) ||
      document.getElementsByName(path)[0]
    const input = field?.matches('input, select, textarea, button')
      ? field
      : field?.querySelector<HTMLElement>('input, select, textarea, button')
    // Payload merges server row metadata into the form after validation. Reopen the invalid
    // control's ancestors if a late response restores their collapsed state.
    const collapsed = input?.closest('.collapsible--collapsed')
    if (!input || collapsed) {
      revealRows?.()
      // Form state can say the row is open while Payload still renders it closed, or restore a
      // stale collapsed snapshot. Use the normal toggle handler to reopen the rendered row too.
      collapsed?.querySelector<HTMLElement>('.collapsible__toggle')?.click()
    } else if (
      input instanceof HTMLElement &&
      (!focused || active !== focused) &&
      !input.hasAttribute('disabled') &&
      input.getClientRects().length > 0
    ) {
      input.focus({ preventScroll: true })
      if (document.activeElement === input) {
        focused = input
        input.scrollIntoView({ block: 'center' })
      }
    }
    retry()
  }
  const retry = () => {
    if (Date.now() < stopAt) window.requestAnimationFrame(reveal)
    else stop()
  }
  window.requestAnimationFrame(reveal)
}
