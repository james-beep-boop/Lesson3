// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { focusField } from '../../src/components/LessonControls/validation'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it.each([false, true])('handles phase replacement when focus moved = %s', (moved) => {
  vi.useFakeTimers()
  const path = 'lessons.0.framework.5.phase'
  const phase = document.createElement('select')
  phase.name = path
  const other = document.createElement('button')
  document.body.append(phase, other)
  // jsdom has no layout or scrolling.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({
    length: 1,
  } as DOMRectList)
  phase.scrollIntoView = vi.fn()
  focusField(path)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)

  const replacement = document.createElement('select')
  replacement.name = path
  replacement.scrollIntoView = vi.fn()
  phase.replaceWith(replacement)
  if (moved) other.focus()
  vi.runAllTimers()
  expect(document.activeElement).toBe(moved ? other : replacement)
})
