import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react'

import {
  CHECK_COLOUR,
  PHASES,
  slideColours,
  TITLE_SLIDE_COLOUR,
  type ProsePart,
  type SlidePreview,
} from './model'
import type { Pictures } from './usePictures'

type Block = SlidePreview['blocks'][number]

/** The drawing's colours, for custom.scss. */
const colourVars = (hex = PHASES[0]!.hex) => {
  const colours = slideColours(hex)
  return {
    '--slide-phase': colours.phase,
    '--slide-on-phase': colours.onPhase,
    '--slide-box': colours.box,
    '--slide-line': colours.line,
    '--slide-heading': colours.heading,
    '--slide-table-head': colours.tableHead,
    '--slide-check': CHECK_COLOUR,
    '--slide-title-slide': TITLE_SLIDE_COLOUR,
  } as CSSProperties
}

/** The slide's own picture, asked for once it is in view; a placeholder until then or without it. */
function SlidePicture({ url, alt = '' }: { url?: string; alt?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const [inView, setInView] = useState(false)
  // The address that could not be read. A new address is tried again, so a changed picture shows.
  const [failedUrl, setFailedUrl] = useState<string>()
  useEffect(() => {
    if (!url || !box.current) return
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setInView(true)
      observer.disconnect()
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [url])
  if (url && inView && url !== failedUrl) {
    return (
      // A stored file behind its own access rule, which Next's image service could not read.
      // eslint-disable-next-line @next/next/no-img-element
      <img className="slide-editor__image" src={url} alt={alt} onError={() => setFailedUrl(url)} />
    )
  }
  return (
    <span ref={box} className="slide-editor__slide-picture">
      Picture
    </span>
  )
}

function DottedList({ items, numbered = false }: { items: string[]; numbered?: boolean }) {
  const List = numbered ? 'ol' : 'ul'
  return (
    <List className="slide-editor__dots">
      {items.map((item, i) => (
        <li key={i}>
          <span className={`slide-editor__dot${numbered ? ' slide-editor__dot--number' : ''}`}>
            {numbered && i + 1}
          </span>
          <span>{item}</span>
        </li>
      ))}
    </List>
  )
}

const Prose = ({ parts }: { parts: ProsePart[] }) =>
  parts.map((part, i) =>
    part.list ? <DottedList key={i} items={part.items} /> : <p key={i}>{part.text}</p>,
  )

/** Items the builder draws as boxes: columns ("Heading :: text"), tiles and cards. */
function Boxes({ type, items }: { type: string; items: string[] }) {
  return (
    <ul className={`slide-editor__boxes slide-editor__boxes--${type}`}>
      {items.map((item, i) => {
        if (type !== 'columns') {
          // The builder gives each tile the next phase's colour.
          const hex = PHASES[i % PHASES.length]!.hex
          return (
            <li key={i} style={type === 'tiles' ? colourVars(hex) : undefined}>
              {item}
            </li>
          )
        }
        const [heading, ...body] = item.split('::')
        const text = body.join('::').trim()
        return (
          <li key={i}>
            <strong>{heading!.trim()}</strong>
            {text && <p>{text}</p>}
          </li>
        )
      })}
    </ul>
  )
}

/** The first row is the heading row, as the builder reads it. */
function Table({ rows: [head, ...rows] }: { rows: string[][] }) {
  return (
    <table>
      <thead>
        <tr>
          {head!.map((cell, c) => (
            <th key={c} scope="col">
              {cell}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, c) => (
              <td key={c}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const isPicture = ({ type }: Block) => ['illustration', 'diagram', 'figure'].includes(type)

function DrawnBlock({ block, pictures }: { block: Block; pictures: Pictures }) {
  const { type, style, text, items, rows, artId } = block
  const look = type === 'text' ? style : type
  return (
    <div className={`slide-editor__slide-block slide-editor__slide-block--${look}`}>
      {type === 'illustration' && <SlidePicture url={artId && pictures.get(artId)} />}
      {/* Only the builder can draw these. */}
      {(type === 'diagram' || type === 'figure') && (
        <span className="slide-editor__slide-picture">Diagram</span>
      )}
      <Prose parts={text} />
      {items.length > 0 &&
        (['columns', 'tiles', 'cards'].includes(type) ? (
          <Boxes type={type} items={items} />
        ) : type === 'callout' ? (
          items.map((item, i) => <p key={i}>{item}</p>)
        ) : (
          <DottedList items={items} numbered={type === 'numbered'} />
        ))}
      {rows.length > 0 && <Table rows={rows} />}
    </div>
  )
}

/** Part 1 is the question with its options, part 2 asks for the reason. */
function Check({ part, question, options }: NonNullable<SlidePreview['check']>) {
  return (
    <div className={`slide-editor__check slide-editor__check--part-${part}`}>
      <p className="slide-editor__check-part">
        {part === 1 ? 'Part 1 of 2: Answer' : 'Part 2 of 2: Reason'}
      </p>
      {question && <p className="slide-editor__check-question">{question}</p>}
      {options.length > 0 && (
        <ol>
          {options.map((option, i) => (
            <li key={i}>
              <span className="slide-editor__check-letter">{'ABCD'.charAt(i)}</span>
              <span>{option}</span>
            </li>
          ))}
        </ol>
      )}
      {part === 2 && <p className="slide-editor__check-reason">I chose ____ because ________ .</p>}
    </div>
  )
}

function TitleSlide({ slide, pictures }: { slide: SlidePreview; pictures: Pictures }) {
  const { title, subtitle, hero } = slide
  return (
    <div className="slide-editor__drawing slide-editor__drawing--title" style={colourVars()}>
      <div className="slide-editor__columns">
        <div>
          {title && <h3 className="slide-editor__title-slide-title">{title}</h3>}
          {subtitle && <p>{subtitle}</p>}
          <p className="slide-editor__title-slide-label">Today&apos;s lesson</p>
          <ul className="slide-editor__dots">
            {PHASES.map(({ label, hex }) => (
              <li key={label}>
                <span className="slide-editor__dot" style={colourVars(hex)} />
                <span>{label}</span>
              </li>
            ))}
          </ul>
        </div>
        {hero && <SlidePicture url={pictures.get(hero.artId)} alt={hero.alt} />}
      </div>
    </div>
  )
}

/**
 * Draws the slide in its box smaller while its caption, the last words of the slide, is cut off below
 * the box, so the caption shows whole. A figure's words are its caption (the builder draws them under
 * the figure), so they count too. The builder keeps a real caption whole by giving its figure less room,
 * and never clips a slide (it reports one that does not fit), so the drawing is the one place it differs:
 * here the whole slide is drawn smaller. Any other slide, and a caption already in view, keeps its
 * size: `--slide-scale` is not set, so it reads as 1. Issue 1383.
 */
export function useFitSlide(box: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const frame = box.current
    const drawing = frame?.firstElementChild
    if (!frame || !(drawing instanceof HTMLElement)) return
    const captionCut = () => {
      const captions = frame.querySelectorAll(
        '.slide-editor__slide-block--caption, .slide-editor__slide-block--figure, .slide-editor__slide-block--diagram',
      )
      const last = captions[captions.length - 1]
      return !!last && last.getBoundingClientRect().bottom > frame.getBoundingClientRect().bottom
    }
    const fit = () => {
      // No property at all for a slide that fits, so its markup is exactly as before.
      drawing.style.removeProperty('--slide-scale')
      let scale = 1
      // Words wrap differently at each size, so a few steps settle it. A box with no height (hidden) is left alone.
      for (
        let step = 0;
        step < 4 &&
        frame.clientHeight > 0 &&
        frame.scrollHeight > frame.clientHeight &&
        captionCut();
        step++
      ) {
        scale *= frame.clientHeight / frame.scrollHeight
        drawing.style.setProperty('--slide-scale', String(scale))
      }
    }
    fit()
    // A picture that loads, a font that arrives or a window that resizes changes the fit. The fit
    // itself resizes the drawing, so it waits a frame rather than run inside the observer's callback.
    let frameId = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(fit)
    })
    observer.observe(frame)
    observer.observe(drawing)
    return () => {
      cancelAnimationFrame(frameId)
      observer.disconnect()
    }
  })
}

/**
 * A slide drawn roughly as the builder draws it, for the quick preview and, scaled down, the
 * thumbnails. *Show real slide* is the exact one.
 */
export default function SlideDrawing({
  slide,
  pictures,
}: {
  slide: SlidePreview
  pictures: Pictures
}) {
  if (slide.isTitle) return <TitleSlide slide={slide} pictures={pictures} />
  const { title, subtitle, phase, check, blocks } = slide
  const label = phase && <span className="slide-editor__phase">{phase.label.toUpperCase()}</span>
  const heading = title && <span className="slide-editor__slide-title">{title}</span>
  const draw = (block: Block, index: number) => (
    <DrawnBlock key={index} block={block} pictures={pictures} />
  )
  // As in the builder, pictures and diagrams stand to the right of the words; a table needs the width.
  const drawn = blocks.filter(isPicture)
  const written = blocks.filter((block) => !isPicture(block))
  return (
    <div
      className="slide-editor__drawing"
      style={{ ...colourVars(phase?.hex), borderTopColor: phase?.hex }}
    >
      {check ? (
        <div className="slide-editor__band">
          <h3>STOP – {heading}</h3>
          {label}
          <span className="slide-editor__stop">STOP</span>
        </div>
      ) : (
        <>
          {label}
          {heading && <h3>{heading}</h3>}
        </>
      )}
      {subtitle && <p className="slide-editor__slide-subtitle">{subtitle}</p>}
      {check && <Check {...check} />}
      {drawn.length && written.length && !written.some(({ rows }) => rows.length) ? (
        <div className="slide-editor__columns">
          <div>{written.map(draw)}</div>
          <div>{drawn.map(draw)}</div>
        </div>
      ) : (
        blocks.map(draw)
      )}
    </div>
  )
}
