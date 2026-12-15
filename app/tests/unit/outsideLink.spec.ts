/**
 * "Is this an outside address?" (issue 897). On an Offline school an outside link in a lesson or a
 * discussion gets a "needs internet" label; nothing else does.
 */
import { describe, expect, it } from 'vitest'

import { isOutsideAddress, labelOutsideLinks, NEEDS_INTERNET_HTML } from '../../src/lib/outsideLink'

const here = ['school.lan:3000', 'http://192.168.1.20']

describe('isOutsideAddress', () => {
  it.each([
    'http://school.lan:3000/lessons/4',
    'http://SCHOOL.lan/lessons/4',
    'https://school.lan:8443/guide',
    'http://192.168.1.20/discuss/1',
    'http://ares.local/modules/plant.pdf',
    'http://ares.local:8069/tracker/local_launch.html',
    'https://ARES.LOCAL/x',
    '/lessons/4',
    'lessons/4?version=2',
    '../guide#manage',
    '#lesson-2',
    'mailto:MarkK@AresEducation.org',
    '',
  ])('%s is inside', (href) => {
    expect(isOutsideAddress(href, here)).toBe(false)
  })

  it.each([
    'https://www.youtube.com/watch?v=abc',
    'https://youtube.com/watch?v=abc',
    'https://phet.colorado.edu/en/simulations/ph-scale',
    'http://example.org',
    'https://ares.local.example.com/x',
    'https://school.lan.example.org/x',
  ])('%s is outside', (href) => {
    expect(isOutsideAddress(href, here)).toBe(true)
  })

  it('with no known address of its own, still treats ares.local and relative links as inside', () => {
    expect(isOutsideAddress('/lessons/1', [])).toBe(false)
    expect(isOutsideAddress('http://ares.local:8069/', [null, undefined])).toBe(false)
    expect(isOutsideAddress('https://www.youtube.com/', [])).toBe(true)
  })
})

describe('labelOutsideLinks', () => {
  it('labels each outside link and leaves the rest of the HTML as it was', () => {
    const html =
      '<p>Watch <a href="https://www.youtube.com/watch?v=a&amp;t=3">the video</a>, open ' +
      '<a href="http://ares.local/modules/a.pdf">the module</a> and ' +
      '<a href="https://phet.colorado.edu/sims">PhET</a>.<a id="bookmark"></a></p>'
    expect(labelOutsideLinks(html, here)).toBe(
      '<p>Watch <a href="https://www.youtube.com/watch?v=a&amp;t=3">the video</a> ' +
        NEEDS_INTERNET_HTML +
        ', open <a href="http://ares.local/modules/a.pdf">the module</a> and ' +
        '<a href="https://phet.colorado.edu/sims">PhET</a> ' +
        NEEDS_INTERNET_HTML +
        '.<a id="bookmark"></a></p>',
    )
  })

  it("reads the preview sanitizer's links, which carry target and rel after the address", () => {
    const link =
      '<a href="https://www.youtube.com/watch?v=a" target="_blank" rel="noopener noreferrer">video</a>'
    expect(labelOutsideLinks(`<p>${link}</p>`, here)).toBe(`<p>${link} ${NEEDS_INTERNET_HTML}</p>`)
  })

  it('changes nothing when every link is inside', () => {
    const html = '<p><a href="/lessons/2">Lesson 2</a> <a href="http://school.lan:3000/x">x</a></p>'
    expect(labelOutsideLinks(html, here)).toBe(html)
  })
})
