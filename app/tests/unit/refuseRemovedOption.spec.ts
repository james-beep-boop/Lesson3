/**
 * Issue 1052: save-as-new's `deleteSource` and make-official's `deletePrevious` are refused with 400
 * whatever their value or spelling. The guard reads the raw URL, because Payload's `qs` parse keeps
 * only the first 1000 parameters and would drop an option sent after them.
 */
import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import { refuseRemovedOption } from '../../src/endpoints/versionEdit'

const filler = Array.from({ length: 1000 }, (_, i) => `p${i}=0`).join('&')

const request = (search: string, query: Record<string, unknown> = {}) =>
  ({
    url: `http://localhost/api/lesson-bundle-versions/1/save-as-new?${search}`,
    query,
  }) as never as PayloadRequest

const refuses = (req: PayloadRequest, option: string) => {
  try {
    refuseRemovedOption(req, option, 'refused')
    return false
  } catch (error) {
    expect(error).toMatchObject({ status: 400, message: 'refused' })
    return true
  }
}

describe('refuseRemovedOption', () => {
  const long = (rest: string) => `${filler}&${rest}`
  it.each([
    ['deleteSource=true', 'deleteSource', 'deleteSource=true'],
    ['deleteSource=false', 'deleteSource', 'deleteSource=false'],
    ['a bare deleteSource', 'deleteSource', 'deleteSource'],
    ['deleteSource[]', 'deleteSource', 'deleteSource[]=true'],
    ['deleteSource[a]', 'deleteSource', 'deleteSource[a]=true'],
    ['a percent-encoded name', 'deleteSource', 'delete%53ource=true'],
    ['deleteSource after 1000 others', 'deleteSource', long('deleteSource=true')],
    ['deletePrevious after 1000 others', 'deletePrevious', long('deletePrevious=true')],
    ['deletePrevious[] after 1000 others', 'deletePrevious', long('deletePrevious[]=true')],
    [
      'expectedPreviousOfficialId after 1000 others',
      'expectedPreviousOfficialId',
      long('expectedPreviousOfficialId=3'),
    ],
  ])('refuses %s', (_, option, search) => {
    expect(refuses(request(search), option)).toBe(true)
  })

  it('refuses an option a local caller set on req.query without a URL', () => {
    expect(refuses({ query: { deletePrevious: 'true' } } as never, 'deletePrevious')).toBe(true)
  })

  it.each([
    ['no query', ''],
    ['planVersion', 'planVersion=7'],
    ['a longer name', 'deleteSourceX=true'],
    ['1000 unrelated parameters', filler],
  ])('allows %s', (_, search) => {
    expect(refuses(request(search), 'deleteSource')).toBe(false)
  })
})
