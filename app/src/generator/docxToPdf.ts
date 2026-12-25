/**
 * docxToPdf — the swappable DOCX→PDF conversion seam (SPEC §9).
 *
 * PDF is NOT a parallel renderer: it is the generator's own DOCX run through a local
 * office engine, so the PDF reproduces the approved DOCX layout exactly (the same
 * "one source of layout truth" rule that limits the mammoth view to a content preview).
 *
 * The engine lives in a sidecar container (Gotenberg wrapping headless LibreOffice —
 * faithful, free, fully offline; see docker-compose.yml + SPEC §9). This module is the
 * only place that knows the engine; callers depend on `docxToPdf(buffer) -> buffer`, so
 * the engine can be swapped without touching the export path. (The old pixel-diff gate that
 * would have compared engines, `scripts/pdf-fidelity-check.ts`, was RETIRED 2026-07-20 — its
 * Word-vs-LibreOffice methodology had already been abandoned and its parser was broken. DOCX
 * remains the authoritative layout deliverable; see DECISIONS 2026-07-20.)
 */

import { positiveIntEnv } from '../lib/env'
import { mimeFor } from './exportArtifacts'
import { stampPdfIdentity } from './pdfIdentity'

/** Thrown when the conversion sidecar is unreachable or returns a non-2xx response. */
export class PdfConversionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PdfConversionError'
  }
}

/**
 * Base URL of the Gotenberg sidecar; internal compose host in production.
 *
 * ⚑ EXPORTED so the health probe in `lib/systemFacts.ts` asks the same host the exporter uses. This
 * module's header claims to be "the only place that knows the engine", and a second copy of the
 * default would let the exporter move while the panel kept reporting on the old URL — a probe
 * confidently describing a host nothing else talks to is worse than no probe.
 */
export const gotenbergUrl = (): string =>
  (process.env.GOTENBERG_URL || 'http://gotenberg:3000').replace(/\/+$/, '')

/**
 * Convert a single DOCX buffer to a PDF buffer via the Gotenberg LibreOffice route.
 * `filename` only sets the multipart part name the engine sees — it must keep a
 * .docx extension for LibreOffice to pick the right import filter.
 * The converter drops the DOCX's ARES document IDs, so they are put into the PDF afterwards.
 */
export async function docxToPdf(docx: Buffer, filename = 'document.docx'): Promise<Buffer> {
  const pdf = await officeToPdf(
    docx,
    filename.endsWith('.docx') ? filename : `${filename}.docx`,
    mimeFor('docx'),
  )
  return stampPdfIdentity(pdf, docx)
}

export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

/**
 * By default the PDF follows the slideshow and leaves out hidden teacher slides. Like `docxToPdf`, it
 * puts the file's ARES document ID into the PDF; a PPTX without one gives the converter's own PDF.
 */
export async function pptxToPdf(
  pptx: Buffer,
  { includeHiddenSlides = false }: { includeHiddenSlides?: boolean } = {},
): Promise<Buffer> {
  const pdf = await officeToPdf(pptx, 'slides.pptx', PPTX_MIME, {
    exportHiddenSlides: String(includeHiddenSlides),
  })
  return stampPdfIdentity(pdf, pptx)
}

async function officeToPdf(
  bytes: Buffer,
  filename: string,
  mime: string,
  options: Record<string, string> = {},
): Promise<Buffer> {
  const form = new FormData()
  // A Blob over a fresh Uint8Array view avoids leaking the Buffer's backing pool.
  form.append('files', new Blob([new Uint8Array(bytes)], { type: mime }), filename)
  for (const [key, value] of Object.entries(options)) form.set(key, value)

  const base = gotenbergUrl()
  // Cap a hung conversion so it can't pin a Node request slot indefinitely (the converter is
  // a separate process; a dead socket would otherwise block forever). This is the floor-level
  // safety net — per-user rate-limiting + a Jobs Queue for the heavy path are the tracked
  // follow-ups. Default sits at the sidecar's own --api-timeout (120s); override via env.
  const timeoutMs = positiveIntEnv('GOTENBERG_TIMEOUT_MS', 120_000)
  let res: Response
  try {
    res = await fetch(`${base}/forms/libreoffice/convert`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new PdfConversionError(
      `PDF converter unreachable or timed out at ${base}: ${(err as Error).message}`,
    )
  }

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 500)
    throw new PdfConversionError(
      `PDF converter returned ${res.status} ${res.statusText}${detail ? `: ${detail}` : ''}`,
    )
  }

  // The timeout signal also covers reading the BODY, so a sidecar that sends success headers and
  // then stalls rejects here — still a converter failure, not a generator one (audit F-C42-002).
  try {
    return Buffer.from(await res.arrayBuffer())
  } catch (err) {
    throw new PdfConversionError(
      `PDF converter response failed or timed out at ${base}: ${(err as Error).message}`,
    )
  }
}
