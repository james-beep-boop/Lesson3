import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import JSZip from 'jszip'
import { PDFDocument, StandardFonts } from 'pdf-lib'

import micrographs from '../src/decks/vendor/data/micrographs/used.json'
import bundle from '../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import lessonNineSpec from '../src/decks/vendor/fixtures/L9.spec.json'
import {
  MAX_ARES_DIRECT_BYTES,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_JSON_FILES,
  MAX_ARES_ZIP_BYTES,
} from '../src/ingest/aresUpload/limits'
import { pilotDeckSpec } from '../tests/helpers/pilotDeckSpec'

const usage = `From app/:
  npx tsx scripts/make-full-grade.ts [--out DIRECTORY] [--zip]
    [--units 26] [--lessons 271] [--picture-mb 2.3] [--seed full-grade]
    [--grade 11] [--quick-checks]

Writes a new directory (default synthetic-full-grade) and, with --zip, a sibling ZIP.
--lessons is the total across all units. For 728 lessons, try --units 67 --lessons 728.
Picture sizes use decimal MB. The smallest copies are limited by the smallest micrograph.
Large batches can be split along the unit folders for Upload ARES files.
--grade sets the Biology grade and puts it in sub-strand and lesson titles, so several grades can be
imported into one database. --quick-checks adds a Quick Check and an answer key PDF for every lesson,
with the quiz list that matches them to their lessons.`

const picturesDir = new URL('../src/decks/vendor/data/micrographs/final/', import.meta.url)
const idAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function aresId(kind: 'U' | 'L', seed: string, number: number) {
  const digest = createHash('sha256')
    .update(JSON.stringify([kind, seed, number]))
    .digest()
  const code = Array.from(digest.subarray(0, 8), (byte) => idAlphabet[byte % 32]).join('')
  return `ARES-${kind}-${code}`
}

function jpegComment(data: Buffer) {
  const header = Buffer.from([0xff, 0xfe, 0, 0])
  header.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([header, data])
}

function uniqueJpeg(source: Buffer, label: string, targetBytes: number) {
  const comments = [jpegComment(Buffer.from(label))]
  let missing = targetBytes - source.length - comments[0].length
  while (missing > 0) {
    // A JPEG comment's 16-bit length includes its own two bytes.
    const padding = jpegComment(Buffer.alloc(Math.min(65_533, Math.max(0, missing - 4))))
    comments.push(padding)
    missing -= padding.length
  }
  // Insert the comments before the end marker, preserving the image and its original headers.
  return Buffer.concat([source.subarray(0, -2), ...comments, source.subarray(-2)])
}

/**
 * A one-page PDF that says `text`, which any PDF reader opens. No dates or random ids, so the same
 * text gives the same bytes on every run.
 */
async function lessonPdf(text: string): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  // The standard fonts cover only WinAnsi; lesson titles may hold other characters.
  const plain = text.replace(/[^\x20-\x7e]/g, '?')
  pdf.addPage([595, 842]).drawText(plain, { x: 50, y: 780, size: 11, font })
  return Buffer.from(await pdf.save({ useObjectStreams: false }))
}

export async function makeFullGrade({
  out,
  units,
  lessons,
  pictureMb,
  seed,
  withZip,
  grade,
  quickChecks,
}: {
  out: string
  units: number
  lessons: number
  pictureMb: number
  seed: string
  withZip?: boolean
  /** Without it, Grade 10 and titles without a grade, as before. */
  grade?: number
  quickChecks?: boolean
}) {
  if (
    !Number.isSafeInteger(units) ||
    !Number.isSafeInteger(lessons) ||
    units < 1 ||
    lessons < units
  )
    throw new Error('Choose positive whole numbers with at least one lesson per unit.')
  // The two pilot decks use at least three distinct pictures each. Keep every picture uploadable.
  if (!Number.isFinite(pictureMb) || pictureMb <= 0 || pictureMb * 1_000_000 > 30 * 1024 * 1024)
    throw new Error('Choose a positive picture size up to 31.45 MB per lesson.')
  if (grade !== undefined && !Number.isSafeInteger(grade))
    throw new Error('Choose a whole number for the grade.')
  const gradeTag = grade === undefined ? '' : `G${grade} `
  const pictureBytes = Math.round(pictureMb * 1_000_000)

  const jpegs = await Promise.all(
    Object.entries(micrographs).map(async ([id, { credit, page }]) => {
      const source = await readFile(new URL(`${id}.jpg`, picturesDir))
      const attribution = `\n${credit}\n${page}`
      return { source, attribution, size: source.length + Buffer.byteLength(attribution) + 4 }
    }),
  )
  jpegs.sort((a, b) => a.size - b.size)

  if (!(await mkdir(out, { recursive: true }))) throw new Error(`Folder already exists: ${out}`)
  const zip = withZip ? new JSZip() : undefined
  const date = new Date('2000-01-01T00:00:00Z')
  const totals = { lessons: 0, files: 0, pictures: 0, documents: 0, bytes: 0 }

  async function write(path: string, data: string | Buffer) {
    const file = join(out, path)
    await writeFile(file, data)
    if (zip) {
      const contents = Readable.from(
        (async function* () {
          yield await readFile(file)
        })(),
        { objectMode: false },
      )
      zip.file(path, contents, { date, createFolders: false })
    }
    totals.files++
    totals.bytes += Buffer.byteLength(data)
  }

  const pilotLessons = [
    { lesson: bundle.LESSONS[0], summary: bundle.SUMMARY_TABLE.lessons[0], spec: pilotDeckSpec() },
    { lesson: bundle.LESSONS[8], summary: bundle.SUMMARY_TABLE.lessons[8], spec: lessonNineSpec },
  ]
  for (let unit = 1; unit <= units; unit++) {
    const unitId = aresId('U', seed, unit)
    const substrand = `Synthetic Cell Structure ${gradeTag}${unit}`
    const substrandId = `99.${unit}`
    const folder = `Biology/SS${substrandId}_${substrand.replaceAll(' ', '_')}`
    const filePrefix = `Biology_${substrand.replaceAll(' ', '_')}`
    await mkdir(join(out, folder, 'art', 'final'), { recursive: true })

    const count = Math.floor(lessons / units) + (unit <= lessons % units ? 1 : 0)
    const entries = Array.from({ length: count }, (_, index) => {
      const ordinal = totals.lessons + index
      const pilot = pilotLessons[ordinal % pilotLessons.length]
      const number = index + 1
      const title = `${pilot.spec.lesson_title_short} (${gradeTag}U${unit} L${number})`
      const lessonId = aresId('L', seed, ordinal + 1)
      return {
        lesson: { ...pilot.lesson, lessonId, number, title, substrand },
        summary: { ...pilot.summary, number, title },
        spec: structuredClone(pilot.spec),
      }
    })
    const titles = entries.map(({ lesson }) => lesson.title)
    const duration = entries.reduce((sum, { lesson }) => sum + Number.parseInt(lesson.duration), 0)
    const metaGrade = grade ?? bundle.META.grade
    await write(
      `${folder}/${filePrefix}_data.json`,
      JSON.stringify({
        ...bundle,
        schemaVersion: '1.2.0',
        META: {
          ...bundle.META,
          unitId,
          grade: metaGrade,
          substrand_id: substrandId,
          substrand_name: substrand,
          outputDir: folder,
          filePrefix,
          titleDoc: `BIOLOGY GRADE ${metaGrade}: ${substrand.toUpperCase()}`,
          subtitleDoc: `CBE Phenomenon-Driven Lesson Sequence — Sub-Strand ${substrandId}`,
        },
        UNIT: { ...bundle.UNIT, substrand, totalDuration: `${duration} minutes total` },
        LESSONS: entries.map(({ lesson }) => lesson),
        FINAL_EXPLANATION: {
          ...bundle.FINAL_EXPLANATION,
          rubric: bundle.FINAL_EXPLANATION.rubric.map((row) => ({ ...row, belowExpectations: '' })),
        },
        SUMMARY_TABLE: {
          ...bundle.SUMMARY_TABLE,
          subStrand: substrand,
          lessons: entries.map(({ summary }) => summary),
        },
      }),
    )

    for (const { lesson, spec } of entries) {
      const { lessonId, number, title } = lesson
      spec.lesson_title_short = title
      spec.unit_map_titles = titles
      const art = new Set<string>()
      function artName(original: string) {
        const name = `${lessonId.replaceAll('-', '_').toLowerCase()}_${original}`
        art.add(name)
        return name
      }
      spec.hero.art_id = artName(spec.hero.art_id)
      for (const slide of spec.slides)
        for (const block of slide.blocks)
          if (block.type === 'illustration') block.items[0] = artName(block.items[0])

      const perPicture = Math.ceil(pictureBytes / art.size)
      for (const name of art) {
        // Cycle through the largest copies that fit to vary the pictures and keep padding small.
        const candidates = jpegs
          .filter((jpeg) => jpeg.size + Buffer.byteLength(name) <= perPicture)
          .slice(-3)
        const { source, attribution } = candidates.length
          ? candidates[totals.pictures % candidates.length]
          : jpegs[0]
        await write(
          `${folder}/art/final/${name}.jpg`,
          uniqueJpeg(source, name + attribution, perPicture),
        )
        totals.pictures++
      }

      await write(`${folder}/L${number}.spec.json`, JSON.stringify(spec))
      await write(
        `${folder}/L${number}.aids.json`,
        JSON.stringify({
          aids: [
            {
              kind: 'reference_sheet',
              title: `${title} reference sheet`,
              slide: spec.slides[0].title,
              intro: spec.lesson_oneliner,
              sections: [{ heading: 'Materials', text: spec.glance.materials.join('\n') }],
            },
          ],
        }),
      )
    }
    if (quickChecks) {
      // The ARES quiz list, then one small one-page PDF of each kind per lesson. Each names its
      // lesson, so no two files have the same bytes.
      await write(
        `${folder}/${filePrefix}_quiz.json`,
        JSON.stringify({
          quizSchemaVersion: '1.0.0',
          meta: {
            unitId,
            subject: bundle.META.subject,
            grade: metaGrade,
            substrandId,
            substrandName: substrand,
            filePrefix,
          },
          lessons: entries.map(({ lesson: { lessonId, number, title } }) => ({
            lessonId,
            number,
            title,
          })),
        }),
      )
      for (const { lesson } of entries) {
        for (const kind of ['QuickCheck', 'AnswerKey']) {
          await write(
            `${folder}/${filePrefix}_L${lesson.number}_${kind}.pdf`,
            await lessonPdf(`${kind} for ${lesson.lessonId}: ${lesson.title}`),
          )
          totals.documents++
        }
      }
    }
    totals.lessons += count
  }

  let archive: { path: string; bytes: number } | undefined
  if (zip) {
    const zipPath = `${out}.zip`
    const output = createWriteStream(zipPath, { flags: 'wx' })
    const written = finished(output)
    zip
      .generateNodeStream({ streamFiles: true })
      .on('error', (error: Error) => output.destroy(error))
      .pipe(output)
    await written
    archive = { path: zipPath, bytes: (await stat(zipPath)).size }
  }
  return { ...totals, archive }
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: 'synthetic-full-grade' },
      zip: { type: 'boolean' },
      units: { type: 'string', default: '26' },
      lessons: { type: 'string', default: '271' },
      'picture-mb': { type: 'string', default: '2.3' },
      seed: { type: 'string', default: 'full-grade' },
      grade: { type: 'string' },
      'quick-checks': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  const out = resolve(values.out)
  const totals = await makeFullGrade({
    out,
    units: Number(values.units),
    lessons: Number(values.lessons),
    pictureMb: Number(values['picture-mb']),
    seed: values.seed,
    withZip: values.zip,
    grade: values.grade === undefined ? undefined : Number(values.grade),
    quickChecks: values['quick-checks'],
  })
  if (totals.archive) console.log(`ZIP ${totals.archive.path} (${totals.archive.bytes} bytes)`)
  console.log(
    `${totals.lessons} lessons, ${totals.files} files, ${totals.pictures} pictures, ${totals.documents} PDFs, ${totals.bytes} bytes in ${out}`,
  )
  if (
    (totals.archive?.bytes ?? totals.bytes) > MAX_ARES_ZIP_BYTES ||
    totals.bytes > MAX_ARES_EXPANDED_BYTES ||
    totals.files > MAX_ARES_FILES ||
    totals.files - totals.pictures - totals.documents > MAX_ARES_JSON_FILES
  ) {
    console.log('This batch exceeds the current upload limits. Upload smaller groups of units.')
  } else if (!totals.archive && totals.bytes > MAX_ARES_DIRECT_BYTES) {
    console.log('This folder exceeds the direct upload limit. Use --zip or upload smaller groups.')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main()
  } catch (error) {
    console.error(`make-full-grade: ${(error as Error).message}`)
    process.exitCode = 1
  }
}
