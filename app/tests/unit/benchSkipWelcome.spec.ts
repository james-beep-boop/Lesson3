/**
 * scripts/lib/typing.mjs (issue 964): the bench scripts close what a new account sees after signing
 * in — an administrator's setup checklist, then the welcome tour — through each dialog's own button,
 * and report the pair of versions a Combine review actually compared.
 *
 * The page is a stand-in that behaves like the welcome: the tour, when due, shows once the checklist
 * is closed, or at once when no checklist is due.
 */
import { expect, it } from 'vitest'

import { combinePair, skipWelcome } from '../../scripts/lib/typing.mjs'

const TOUR = 'Skip tour'
const CHECKLIST = 'Remind me next time'

function fakeWelcome({ tour, checklist }: { tour: boolean; checklist: boolean }) {
  const state = { tour: tour && !checklist, checklist, clicked: [] as string[] }
  const visible = (names: string[]) =>
    names.some((name) => (name === TOUR ? state.tour : name === CHECKLIST && state.checklist))
  const locator = (names: string[]) => ({
    or: (other: { names: string[] }) => locator([...names, ...other.names]),
    first: () => locator(names),
    names,
    isVisible: async () => visible(names),
    waitFor: async ({ state: want }: { state: 'visible' | 'hidden' }) => {
      if (visible(names) !== (want === 'visible')) throw new Error('Timeout')
    },
    click: async () => {
      state.clicked.push(names[0])
      if (names[0] === CHECKLIST) {
        state.checklist = false
        state.tour = tour
      } else state.tour = false
    },
  })
  const page = {
    getByRole: (role: string, { name }: { name: string }) => {
      expect(role).toBe('button')
      return locator([name])
    },
  }
  return { page, state }
}

it('puts off the checklist, then skips the tour it reveals', async () => {
  const { page, state } = fakeWelcome({ tour: true, checklist: true })
  expect(await skipWelcome(page)).toEqual({ tour: true, checklist: true })
  expect(state.clicked).toEqual([CHECKLIST, TOUR])
  expect(state.tour).toBe(false)
})

it('puts off a checklist that shows without a tour', async () => {
  const { page, state } = fakeWelcome({ tour: false, checklist: true })
  expect(await skipWelcome(page)).toEqual({ tour: false, checklist: true })
  expect(state.clicked).toEqual([CHECKLIST])
})

it('skips a tour with no checklist behind it (a Teacher)', async () => {
  const { page, state } = fakeWelcome({ tour: true, checklist: false })
  expect(await skipWelcome(page)).toEqual({ tour: true, checklist: false })
  expect(state.clicked).toEqual([TOUR])
})

it('carries on when nothing shows', async () => {
  const { page, state } = fakeWelcome({ tour: false, checklist: false })
  expect(await skipWelcome(page, { timeoutMs: 1 })).toEqual({ tour: false, checklist: false })
  expect(state.clicked).toEqual([])
})

it('reports both versions of a Combine review, whichever it started from', () => {
  // Started on the version opened.
  expect(combinePair('12', '12', '34')).toEqual({ version: '12', combineWith: '34' })
  // Moved to the other version first: the opened one is still reported.
  expect(combinePair('34', '12', '34')).toEqual({ version: '34', combineWith: '12' })
})
