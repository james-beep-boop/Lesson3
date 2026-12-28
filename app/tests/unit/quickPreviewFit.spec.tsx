// @vitest-environment jsdom
/**
 * The quick preview draws a slide smaller while its caption (a text caption, or a figure's words) is cut
 * off below the box, so the caption shows whole, as the real slide shows it (issue 1383). jsdom has no
 * layout, so heights are stubbed.
 */
import { resolve } from 'node:path'
import React, { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import postcss from 'postcss'
import * as sass from 'sass'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { slidePreview } from '@/components/DeckEditor/model'
import SlideDrawing, { useFitSlide } from '@/components/DeckEditor/SlideDrawing'
import { storeDeckSpec } from '@/decks/storage'
import rawL1 from '@/decks/vendor/fixtures/L1.spec.json'
import { deckFormState } from '../helpers/deckFormState'

/** The quick preview's box, in px, and the heights the stubs give it. */
const BOX_CLASS = 'slide-editor__slide'
const CAPTION_CLASS = 'slide-editor__slide-block--caption'
const FIGURE_CLASS = 'slide-editor__slide-block--figure'
const BOX = 300
let box = BOX
/** The drawing's height at full size, and the bottom of its caption (the last block) at full size. */
let natural = 0
let captionBottom = 0

/** The scale a drawing is drawn at, and so how far its content reaches. */
const scaleAbove = (el: Element) =>
  Number(
    (el.closest('.slide-editor__drawing') as HTMLElement | null)?.style.getPropertyValue(
      '--slide-scale',
    ) || 1,
  )
const rect = (top: number, bottom: number) =>
  ({
    top,
    bottom,
    left: 0,
    right: 0,
    width: 0,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON() {},
  }) as DOMRect

beforeEach(() => {
  box = BOX
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  // The box is as tall as its height allows; its content is the drawing at the scale it is drawn at.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains(BOX_CLASS) ? box : 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.classList.contains(BOX_CLASS)) return 0
      return Math.max(box, natural * scaleAbove(this.firstElementChild!))
    },
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains(BOX_CLASS)) return rect(0, box)
    if (this.classList.contains(CAPTION_CLASS) || this.classList.contains(FIGURE_CLASS))
      return rect(0, captionBottom * scaleAbove(this))
    return rect(0, 0)
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight')
})

/** The quick preview's box and its drawing, as the editor's Preview draws them. */
function QuickPreview({ slide }: { slide: ReturnType<typeof slidePreview> }) {
  const quick = useRef<HTMLDivElement>(null)
  useFitSlide(quick)
  return (
    <div className={BOX_CLASS} ref={quick}>
      <SlideDrawing slide={slide} pictures={new Map()} />
    </div>
  )
}

/** Slide 2 of the vendored L1 deck, with the given block as its only block. */
const slideWithBlock = (block: Record<string, unknown>) =>
  slidePreview(
    deckFormState(
      storeDeckSpec({
        ...rawL1,
        slides: [
          {
            ...rawL1.slides[1]!,
            check_for_understanding: false,
            blocks: [block],
          },
        ],
      }),
    ),
    0,
  )
const slideWithCaption = (text: string) => slideWithBlock({ type: 'text', style: 'caption', text })
/** A figure's words are its caption, as the builder draws them under the figure (the figure's own style is 'normal' or 'caption'). */
const slideWithFigureCaption = (text: string, style = 'normal') =>
  slideWithBlock({
    type: 'figure',
    style,
    text,
    items: [],
    rows: [],
    template: 'none',
    labels: [],
    figure: '',
  })

const scaleOf = (container: HTMLElement) =>
  container
    .querySelector<HTMLElement>('.slide-editor__drawing')!
    .style.getPropertyValue('--slide-scale')

describe('the quick preview fits a slide to its box', () => {
  it('keeps a slide that fits at full size', () => {
    natural = 240
    const { container } = render(<QuickPreview slide={slideWithCaption('A short caption.')} />)
    expect(scaleOf(container)).toBe('')
  })

  it('draws a slide whose caption is cut off smaller, until the caption shows', () => {
    natural = 450
    captionBottom = natural
    const { container } = render(
      <QuickPreview
        slide={slideWithCaption('A caption that runs on for a long time. '.repeat(8))}
      />,
    )
    const scale = Number(scaleOf(container))
    expect(scale).toBeCloseTo(BOX / natural, 3)
    expect(captionBottom * scale).toBeLessThanOrEqual(BOX + 0.001)
  })

  it('draws a slide whose figure caption is cut off smaller, as the builder keeps a figure caption whole', () => {
    natural = 450
    captionBottom = natural
    const words = 'A figure caption that runs on for a long time. '.repeat(8)
    for (const style of ['normal', 'caption']) {
      const { container, unmount } = render(
        <QuickPreview slide={slideWithFigureCaption(words, style)} />,
      )
      const scale = Number(scaleOf(container))
      expect(scale).toBeCloseTo(BOX / natural, 3)
      expect(captionBottom * scale).toBeLessThanOrEqual(BOX + 0.001)
      unmount()
    }
  })

  it('leaves a slide alone while its figure caption is in view', () => {
    natural = 450
    captionBottom = 280
    const { container } = render(
      <QuickPreview slide={slideWithFigureCaption('A short caption.')} />,
    )
    expect(scaleOf(container)).toBe('')
  })

  it('leaves a slide alone while its caption is in view, even if other words run past the box', () => {
    natural = 450
    captionBottom = 280
    const { container } = render(<QuickPreview slide={slideWithCaption('A short caption.')} />)
    expect(scaleOf(container)).toBe('')
  })

  it('leaves a slide alone while its box has no height, rather than drawing it at no size', () => {
    box = 0
    natural = 450
    captionBottom = natural
    const { container } = render(<QuickPreview slide={slideWithCaption('Long. '.repeat(60))} />)
    expect(scaleOf(container)).toBe('')
  })
})

it('draws every text size and the rem of a slide through --slide-scale, so a fitted slide shrinks whole', () => {
  const css = sass.compile(resolve('src/app/(payload)/custom.scss'), {
    logger: sass.Logger.silent,
  }).css
  const sized: string[] = []
  const unscaled: string[] = []
  postcss.parse(css).walkRules((rule) => {
    if (!rule.selector.includes('slide-editor')) return
    rule.walkDecls((decl) => {
      if (
        !(decl.prop === 'font-size' || decl.prop === '--slide-rem') ||
        !decl.value.includes('cqw')
      )
        return
      sized.push(`${rule.selector}: ${decl.prop}`)
      if (!decl.value.includes('--slide-scale'))
        unscaled.push(`${rule.selector}: ${decl.prop}: ${decl.value}`)
    })
  })
  expect(sized.length).toBeGreaterThanOrEqual(8)
  expect(unscaled).toEqual([])
})
