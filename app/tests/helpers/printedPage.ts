import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import sharp from 'sharp'

const DPI = '144'
const run = promisify(execFile)

export async function rasterizePrintedPage(pdfPath: string): Promise<Buffer> {
  const { stdout } = await run('pdftocairo', ['-r', DPI, '-png', '-singlefile', pdfPath, '-'], {
    encoding: 'buffer',
  })
  return stdout
}

export async function decodeQr(pngPath: string): Promise<string> {
  const { stdout } = await run('zbarimg', [
    '--quiet',
    '--raw',
    '--nodbus',
    '-Sdisable',
    '-Sqrcode.enable',
    pngPath,
  ])
  return stdout.trim()
}

/** Require ink where Poppler found words, since even invisible PDF text can be extracted. */
export async function visiblePrintedText(pdfPath: string, png: Buffer): Promise<string> {
  const { data, info } = await sharp(png)
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { stdout: positions } = await run('pdftotext', ['-r', DPI, '-tsv', pdfPath, '-'])
  for (const line of positions.trimEnd().split('\n')) {
    const [level, , , , , , left, top, width, height, , word] = line.split('\t')
    if (level !== '5') continue
    const x0 = Math.ceil(Number(left))
    const x1 = Math.floor(Number(left) + Number(width))
    const y0 = Math.ceil(Number(top))
    const y1 = Math.floor(Number(top) + Number(height))
    let hasInk = false
    for (let y = y0; y < y1 && !hasInk; y++) {
      const offset = y * info.width
      hasInk = data.subarray(offset + x0, offset + x1).some((pixel) => pixel < 128)
    }
    assert(hasInk, `No ink for "${word}" in the printed PDF`)
  }
  const { stdout } = await run('pdftotext', ['-layout', pdfPath, '-'])
  return stdout
}
