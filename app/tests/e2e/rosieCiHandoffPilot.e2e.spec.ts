import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

test('disposable Rosie CI handoff reports the fixture count', () => {
  const fixture = new URL('../fixtures/rosie-ci-handoff-count.txt', import.meta.url)
  expect(readFileSync(fixture, 'utf8').trim()).toBe('6')
})
