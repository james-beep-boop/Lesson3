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
  const focus = vi.spyOn(phase, 'focus')
  focusField(path)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)
  // A later form update can replace the selector after several stable frames.
  vi.advanceTimersToNextFrame()
  vi.advanceTimersToNextFrame()
  expect(focus).toHaveBeenCalledTimes(1)
  expect(phase.scrollIntoView).toHaveBeenCalledTimes(1)

  const replacement = document.createElement('select')
  replacement.name = path
  replacement.scrollIntoView = vi.fn()
  phase.replaceWith(replacement)
  if (moved) other.focus()
  vi.runAllTimers()
  expect(document.activeElement).toBe(moved ? other : replacement)
})

it('reopens the invalid phase if a later form update collapses it again', () => {
  vi.useFakeTimers()
  const path = 'lessons.0.framework.5.phase'
  const row = document.createElement('div')
  const phase = document.createElement('select')
  phase.name = path
  phase.scrollIntoView = vi.fn()
  row.append(phase)
  document.body.append(row)
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList)
  const revealRows = vi.fn(() => row.classList.remove('collapsible--collapsed'))

  focusField(path, revealRows)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)

  row.classList.add('collapsible--collapsed')
  phase.blur()
  vi.advanceTimersToNextFrame()
  expect(revealRows).toHaveBeenCalledOnce()
  expect(row.classList.contains('collapsible--collapsed')).toBe(false)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)
})
