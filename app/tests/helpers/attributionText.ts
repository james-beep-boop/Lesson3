/**
 * The credits text an attribution.yaml prints, read independently of the vendored code. Its `mode`
 * (draft or final) decides, so the tests follow the switch without naming either text.
 */
import { readFileSync } from 'node:fs'
import { load } from 'js-yaml'

const CONFIG = new URL('../../src/generator/config/attribution.yaml', import.meta.url)

type Mode = 'draft' | 'final'
type Config = {
  mode: Mode
  year: number
  substrand_header: Record<Mode, string[]>
  file_footer: Record<Mode, string>
}

export function attributionText(file: URL | string = CONFIG) {
  const config = load(readFileSync(file, 'utf8')) as Config
  const fill = (text: string) => text.replaceAll('{YEAR}', String(config.year)).trim()
  return {
    mode: config.mode,
    /** Level 2, one line per paragraph: the top of the Lesson Sequence. */
    header: config.substrand_header[config.mode].map(fill),
    /** Level 3: every page of every document, the Lesson Sequence too (issue 1284), and every slide. */
    footer: fill(config.file_footer[config.mode]),
  }
}

/** The joined text runs of a Word part or a PowerPoint slide, with `&` decoded. */
export const xmlText = (xml: string) =>
  [...xml.matchAll(/<[wa]:t(?: [^>]*)?>([^<]*)</g)]
    .map(([, text]) => text)
    .join('')
    .replaceAll('&amp;', '&')
