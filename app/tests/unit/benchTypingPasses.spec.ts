// @vitest-environment jsdom
/**
 * scripts/lib/typing.mjs (issue 948): every CPU rate types the same keys into the same box state.
 * The page is a stand-in whose keyboard edits a real input at its caret, as Chromium would.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { measureTyping } from '../../scripts/lib/typing.mjs'

let box: HTMLInputElement

beforeEach(() => {
  box = document.createElement('input')
  box.id = 'box'
  document.body.replaceChildren(box)
  vi.stubGlobal(
    'PerformanceObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => vi.unstubAllGlobals())

function fakePage({ backspaceWorks = true } = {}) {
  const typedInto: string[] = []
  const edit = (next: (value: string, caret: number) => [string, number]) => {
    box.dispatchEvent(new KeyboardEvent('keydown'))
    const [value, caret] = next(box.value, box.selectionStart ?? box.value.length)
    box.value = value
    box.setSelectionRange(caret, caret)
  }
  const page = {
    context: () => ({
      newCDPSession: async () => ({ send: async () => ({}), detach: async () => {} }),
    }),
    waitForTimeout: async () => {},
    evaluate: async <T, A>(fn: (arg: A) => T, arg: A) => fn(arg),
    keyboard: {
      type: async (text: string) => {
        typedInto.push(box.value)
        for (const ch of text) edit((v, c) => [v.slice(0, c) + ch + v.slice(c), c + 1])
      },
      press: async (key: string) => {
        if (key !== 'Backspace' || !backspaceWorks) return
        edit((v, c) => [v.slice(0, c - 1) + v.slice(c), c - 1])
      },
    },
  }
  return { page, typedInto }
}

it('starts every rate from the empty search box', async () => {
  const { page, typedInto } = fakePage()
  const { delivered, passes } = await measureTyping(page, '#box', {
    text: 'cell structure',
    rates: [1, 4, 6],
  })
  expect(delivered).toBe(true)
  expect(Object.keys(passes)).toEqual(['cpu1x', 'cpu4x', 'cpu6x'])
  expect(typedInto).toEqual(['', '', ''])
  expect(box.value).toBe('')
})

it('puts back the text around the caret in a box that already had some', async () => {
  box.value = 'Cells and tissues'
  box.setSelectionRange(5, 5)
  const { page, typedInto } = fakePage()
  const { delivered } = await measureTyping(page, '#box', { text: ' of plants', rates: [1, 4] })
  expect(delivered).toBe(true)
  expect(typedInto).toEqual(['Cells and tissues', 'Cells and tissues'])
  expect(box.value).toBe('Cells and tissues')
})

it('stops loudly when the box does not go back to its text', async () => {
  const { page } = fakePage({ backspaceWorks: false })
  await expect(
    measureTyping(page, '#box', { text: 'mitochondria', rates: [1, 4] }),
  ).rejects.toThrow('did not go back')
})
