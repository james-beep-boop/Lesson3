// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { FOCUS_WATCH_MS, focusField } from '../../src/components/LessonControls/validation'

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

it('uses the rendered collapsible toggle when form state cannot reopen the row', () => {
  vi.useFakeTimers()
  const { path, row, phase } = collapsiblePhase()
  const toggle = document.createElement('button')
  toggle.className = 'collapsible__toggle'
  toggle.addEventListener('click', () => row.classList.remove('collapsible--collapsed'))
  row.prepend(toggle)
  row.classList.add('collapsible--collapsed')
  const revealRows = vi.fn()

  focusField(path, revealRows)
  vi.advanceTimersToNextFrame()
  expect(revealRows).toHaveBeenCalledOnce()
  expect(row.classList.contains('collapsible--collapsed')).toBe(false)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)
})

function collapsiblePhase() {
  const path = 'lessons.0.framework.5.phase'
  const row = document.createElement('div')
  const phase = document.createElement('select')
  phase.name = path
  phase.scrollIntoView = vi.fn()
  row.append(phase)
  document.body.append(row)
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList)
  const revealRows = vi.fn(() => row.classList.remove('collapsible--collapsed'))
  return { path, row, phase, revealRows }
}

// #1229: a form-state request sent before the save answered after the old 120-frame watch ended,
// and its stale `collapsed: true` closed the invalid row for good.
it('reopens the invalid phase when a slow form update collapses it seconds later', () => {
  vi.useFakeTimers()
  const { path, row, phase, revealRows } = collapsiblePhase()
  focusField(path, revealRows)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)

  vi.advanceTimersByTime(4_000)
  row.classList.add('collapsible--collapsed')
  phase.blur()
  vi.advanceTimersToNextFrame()
  expect(revealRows).toHaveBeenCalledOnce()
  expect(row.classList.contains('collapsible--collapsed')).toBe(false)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)
})

it('stops watching at the next click, so a row the person closes stays closed', () => {
  vi.useFakeTimers()
  const { path, row, phase, revealRows } = collapsiblePhase()
  focusField(path, revealRows)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)

  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  row.classList.add('collapsible--collapsed')
  phase.blur()
  vi.runAllTimers()
  expect(revealRows).not.toHaveBeenCalled()
  expect(row.classList.contains('collapsible--collapsed')).toBe(true)
})

it('stops watching after the time limit', () => {
  vi.useFakeTimers()
  const { path, row, phase, revealRows } = collapsiblePhase()
  focusField(path, revealRows)
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)

  vi.advanceTimersByTime(FOCUS_WATCH_MS + 1_000)
  row.classList.add('collapsible--collapsed')
  vi.runAllTimers()
  expect(revealRows).not.toHaveBeenCalled()
})

it('reopens a collapsed row even while its selector is unmounted', () => {
  vi.useFakeTimers()
  const { path, row, phase, revealRows } = collapsiblePhase()
  row.classList.add('collapsible--collapsed')
  phase.remove()
  focusField(path, () => {
    revealRows()
    row.append(phase)
  })
  vi.advanceTimersToNextFrame()
  expect(revealRows).toHaveBeenCalledOnce()
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(phase)
  vi.runAllTimers()
})
