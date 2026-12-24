/**
 * Reads named entries from the document information dictionary of an untrusted PDF (issue 1215).
 *
 * ⚑ WHY NOT PDF-LIB. Its parser keeps the last definition of an object that it meets in the file. A
 * PDF reader uses the one the cross-reference table points to, so pdf-lib could give another
 * document's identity. It also keeps every name and reference it has ever read, for as long as the
 * server runs, and builds every object of the file. This reader follows the cross-reference table to
 * the one dictionary, as PDF readers do. Only when that dictionary has none of the names, or cannot be
 * reached, does it look through the rest of the file, keeping nothing but object numbers. One budget
 * covers all of it.
 */
import { isDeepStrictEqual } from 'node:util'
import { constants, inflateSync } from 'node:zlib'

import { PDFHexString, PDFString } from 'pdf-lib'

import { pushTo } from '../lib/pushTo'

/** Everything read from one PDF, counted together: values, table parts, packed objects and long runs. */
export const MAX_PDF_VALUES = 1_000_000
/** The packed parts of one PDF, expanded. */
const MAX_UNPACKED_BYTES = 32 * 1024 * 1024
const MAX_DEPTH = 100
/** Each time a PDF is saved with changes can add a cross-reference section. */
const MAX_SECTIONS = 1000
const MAX_TEXT_BYTES = 4096

class Name {
  constructor(readonly text: string) {}
}
class Ref {
  constructor(
    readonly number: number,
    readonly generation: number,
  ) {}
}
class Text {
  constructor(
    private readonly source: Buffer,
    private readonly start: number,
    private readonly end: number,
    private readonly hex: boolean,
  ) {}

  read(): string | null {
    if (this.end - this.start > MAX_TEXT_BYTES) return null
    const raw = this.source.toString('latin1', this.start, this.end)
    if (!this.hex) return PDFString.of(raw).decodeText()
    const digits = raw.replace(/\s/g, '')
    return /^[0-9a-f]*$/i.test(digits) ? PDFHexString.of(digits).decodeText() : null
  }
}
class Dict {
  readonly values = new Map<string, Value>()
  /** The other values of a name that is given more than once. `values` has the last one. */
  earlier?: Map<string, Value[]>
}
type Value = null | boolean | number | Name | Ref | Text | Dict | Value[]

class Budget {
  private values = MAX_PDF_VALUES
  private bytes = MAX_UNPACKED_BYTES

  spend(values = 1) {
    this.values -= values
    if (!(this.values >= 0)) throw new OverBudget()
  }

  /** Going over the same bytes again costs the same again. An ordinary word or space costs nothing. */
  pass(bytes: number) {
    this.spend(Math.floor(bytes / 64))
  }

  inflate(packed: Buffer): Buffer {
    if (this.bytes <= 0) throw new OverBudget()
    try {
      const unpacked = inflateSync(packed, {
        maxOutputLength: this.bytes,
        finishFlush: constants.Z_SYNC_FLUSH,
      })
      this.bytes -= unpacked.length
      return unpacked
    } catch (error) {
      // The work was done, so it counts even though nothing came of it.
      const tooLarge = (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
      this.bytes = tooLarge ? 0 : this.bytes - packed.length
      throw tooLarge ? new OverBudget() : error
    }
  }
}
class OverBudget extends Error {
  constructor() {
    super('This PDF is too large to read.')
  }
}

const isSpace = new Uint8Array(256)
for (const byte of [0, 9, 10, 12, 13, 32]) isSpace[byte] = 1
const endsWord = Uint8Array.from(isSpace)
for (const byte of Buffer.from('()<>[]{}/%')) endsWord[byte] = 1

const at = (character: string) => character.charCodeAt(0)
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0

/** Reads PDF values from bytes, moving `pos` past each one. */
class Reader {
  pos = 0

  constructor(
    readonly bytes: Buffer,
    readonly budget: Budget,
  ) {}

  skipSpace() {
    const { bytes } = this
    const start = this.pos
    let comment = false
    for (; this.pos < bytes.length; this.pos++) {
      const byte = bytes[this.pos]
      if (comment) comment = byte !== 10 && byte !== 13
      else if (byte === at('%')) comment = true
      else if (!isSpace[byte]) break
    }
    this.budget.pass(this.pos - start)
  }

  /** Moves to where a table says something is. A comment there is not it. */
  seek(offset: number) {
    this.pos = offset
    while (isSpace[this.bytes[this.pos]] && this.pos < offset + 64) this.pos++
    if (this.bytes[this.pos] === at('%')) throw new Error('Nothing is where the table says.')
  }

  /** The bytes up to the next space or punctuation. Nothing read here needs a long one. */
  private word(): string {
    const start = this.pos
    while (this.pos < this.bytes.length && !endsWord[this.bytes[this.pos]]) this.pos++
    this.budget.pass(this.pos - start)
    return this.pos - start > 200 ? '' : this.bytes.toString('latin1', start, this.pos)
  }

  keyword(word: string): boolean {
    this.skipSpace()
    for (let i = 0; i < word.length; i++) if (this.bytes[this.pos + i] !== at(word[i])) return false
    this.pos += word.length
    return true
  }

  count(): number {
    this.skipSpace()
    const word = this.word()
    if (!/^\d{1,15}$/.test(word)) throw new Error('A number is missing.')
    return Number(word)
  }

  value(depth = 0): Value {
    this.budget.spend()
    if (depth > MAX_DEPTH) throw new Error('The values are too deep inside each other.')
    this.skipSpace()
    const { bytes } = this
    switch (bytes[this.pos]) {
      case at('/'):
        return new Name(this.name())
      case at('('):
        return this.text()
      case at('['):
        return this.array(depth)
      case at('<'):
        if (bytes[this.pos + 1] === at('<')) return this.dict(depth)
        return this.hexText()
    }
    const word = this.word()
    if (word === 'null') return null
    if (word === 'true' || word === 'false') return word === 'true'
    if (!/^[-+.\d]+$/.test(word)) throw new Error('This is not a PDF value.')
    if (!/^\d+$/.test(word)) return Number(word)
    // `12 0 R` is one value.
    const end = this.pos
    this.skipSpace()
    const generation = this.word()
    if (/^\d+$/.test(generation)) {
      this.skipSpace()
      if (this.word() === 'R') return new Ref(Number(word), Number(generation))
    }
    this.pos = end
    return Number(word)
  }

  private name(): string {
    this.pos++
    return this.word().replace(/#([0-9a-f]{2})/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
  }

  private text(): Text {
    const { bytes } = this
    const start = ++this.pos
    let open = 1
    for (; this.pos < bytes.length; this.pos++) {
      const byte = bytes[this.pos]
      if (byte === at('\\')) this.pos++
      else if (byte === at('(')) open++
      else if (byte === at(')') && !--open) break
    }
    this.budget.pass(this.pos - start)
    if (open) throw new Error('A text has no end.')
    return new Text(bytes, start, this.pos++, false)
  }

  private hexText(): Text {
    const start = this.pos + 1
    const end = this.bytes.indexOf('>', start)
    this.pos = end < 0 ? this.bytes.length : end + 1
    this.budget.pass(this.pos - start)
    if (end < 0) throw new Error('A text has no end.')
    return new Text(this.bytes, start, end, true)
  }

  private array(depth: number): Value[] {
    const values: Value[] = []
    this.pos++
    while (!this.keyword(']')) values.push(this.value(depth + 1))
    return values
  }

  private dict(depth: number): Dict {
    const dict = new Dict()
    this.pos += 2
    while (!this.keyword('>>')) {
      if (this.bytes[this.pos] !== at('/')) throw new Error('A dictionary has no end.')
      const name = this.name()
      const value = this.value(depth + 1)
      const before = dict.values.get(name)
      if (before !== undefined) pushTo((dict.earlier ??= new Map()), name, before)
      dict.values.set(name, value)
    }
    return dict
  }

  /** Moves to the contents of the stream here, if there is one. */
  startsStream(): boolean {
    if (!this.keyword('stream')) return false
    if (this.bytes[this.pos] === 13) this.pos++
    if (this.bytes[this.pos] === 10) this.pos++
    return true
  }

  /** The contents of the stream here, when it is exactly as long as its dictionary says. */
  contents(length: Value | undefined): Buffer | undefined {
    if (!isCount(length)) return undefined
    const end = this.pos + length
    const after = /^[\0\t\n\f\r ]*endstream/.exec(this.bytes.toString('latin1', end, end + 32))
    if (!after) return undefined
    const contents = this.bytes.subarray(this.pos, end)
    this.pos = end + after[0].length
    return contents
  }
}

const isType = ({ values }: Dict, type: string) => {
  const given = values.get('Type')
  return given instanceof Name && given.text === type
}

const only = (value: Value | undefined) =>
  Array.isArray(value) && value.length < 2 ? value[0] : value

/** The contents of an object stream or cross-reference stream, expanded. */
function unpack({ values }: Dict, contents: Buffer, budget: Budget): Buffer {
  const filter = only(values.get('Filter')) ?? null
  if (filter === null) return contents
  if (!(filter instanceof Name) || filter.text !== 'FlateDecode')
    throw new Error('This PDF is packed in a way that is not known.')
  const unpacked = budget.inflate(contents)
  const parameters = only(values.get('DecodeParms'))
  const setting = (name: string, usual: number) =>
    (parameters instanceof Dict ? parameters.values.get(name) : undefined) ?? usual
  const predictor = setting('Predictor', 1)
  if (predictor === 1) return unpacked
  const columns = setting('Columns', 1)
  if (
    !isCount(predictor) ||
    predictor < 10 ||
    !isCount(columns) ||
    !columns ||
    setting('Colors', 1) !== 1 ||
    setting('BitsPerComponent', 8) !== 8
  )
    throw new Error('This PDF is packed in a way that is not known.')
  return undoPrediction(unpacked, columns)
}

/** PNG prediction: each row starts with how its bytes differ from the ones to the left and above. */
function undoPrediction(data: Buffer, columns: number): Buffer {
  const rows = Math.floor(data.length / (columns + 1))
  const plain = Buffer.alloc(rows * columns)
  for (let row = 0; row < rows; row++) {
    const from = row * (columns + 1)
    const to = row * columns
    const kind = data[from]
    if (kind > 4) throw new Error('This PDF is packed in a way that is not known.')
    for (let i = 0; i < columns; i++) {
      const left = i ? plain[to + i - 1] : 0
      const up = row ? plain[to + i - columns] : 0
      let guess = 0
      if (kind === 1) guess = left
      else if (kind === 2) guess = up
      else if (kind === 3) guess = (left + up) >> 1
      else if (kind === 4) {
        const corner = i && row ? plain[to + i - columns - 1] : 0
        const [toLeft, toUp] = [Math.abs(up - corner), Math.abs(left - corner)]
        const toCorner = Math.abs(left + up - 2 * corner)
        guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner
      }
      plain[to + i] = data[from + 1 + i] + guess
    }
  }
  return plain
}

/** The objects in an object stream: a reader of its contents, and each one's number and place. */
function packedObjects(dict: Dict, contents: Buffer, budget: Budget) {
  const [count, first] = [dict.values.get('N'), dict.values.get('First')]
  if (!isCount(count) || !isCount(first)) throw new Error('The packed objects are not counted.')
  budget.spend(count)
  const reader = new Reader(unpack(dict, contents, budget), budget)
  const objects: [number: number, start: number][] = []
  for (let i = 0; i < count; i++) objects.push([reader.count(), first + reader.count()])
  return { reader, objects }
}

/** Where an object is: at an offset, in an object stream, or nowhere (free). */
type Entry =
  | { at: 'offset'; offset: number; generation: number }
  | { at: 'packed'; stream: number; index: number }
  | { at: 'free' }
type Section = { trailer: Dict; find: (number: number) => Entry | undefined }

/** The file as a PDF reader sees it. Anything that does not fit together exactly throws. */
class Document {
  private readonly reader: Reader
  private readonly sections: Section[] = []
  private packed?: { stream: number } & ReturnType<typeof packedObjects>

  constructor(
    private readonly bytes: Buffer,
    private readonly budget: Budget,
  ) {
    this.reader = new Reader(bytes, budget)
    const start = bytes.lastIndexOf('startxref')
    if (start < 0) throw new Error('The PDF does not say where its cross-reference table is.')
    this.reader.pos = start + 'startxref'.length
    const seen = new Set<number>()
    for (let next: Value | undefined = this.reader.count(); next !== undefined;) {
      if (!isCount(next) || seen.has(next) || seen.size >= MAX_SECTIONS)
        throw new Error('The cross-reference sections do not follow each other.')
      seen.add(next)
      const section = this.section(next)
      this.sections.push(section)
      next = section.trailer.values.get('Prev')
    }
  }

  /** The information dictionary in use, or undefined when the file has none. */
  info(): Dict | undefined {
    const trailer = this.sections.find(({ trailer }) => trailer.values.has('Info'))?.trailer
    if (!trailer) return undefined
    const info = this.resolve(trailer.values.get('Info')!)
    if (!(info instanceof Dict)) throw new Error('The document information is missing.')
    return info
  }

  resolve(value: Value, depth = 0): Value {
    if (!(value instanceof Ref)) return value
    if (depth > 5) throw new Error('The references go round.')
    const { number, generation } = value
    const entry = this.entry(number)
    // A reference to an object that does not exist is null.
    if (!entry || entry.at === 'free') return null
    if (entry.at === 'offset') {
      if (entry.generation !== generation) return null
      this.open(number, entry)
      return this.reader.value()
    }
    if (generation) return null
    if (this.packed?.stream !== entry.stream) {
      const holder = this.entry(entry.stream)
      if (holder?.at !== 'offset') throw new Error('An object stream is missing.')
      this.open(entry.stream, holder)
      const dict = this.reader.value()
      if (!(dict instanceof Dict) || !isType(dict, 'ObjStm') || dict.earlier)
        throw new Error('An object stream is missing.')
      const { pos } = this.reader
      const length = this.resolve(dict.values.get('Length') ?? null, depth + 1)
      this.reader.pos = pos
      const contents = this.reader.startsStream() && this.reader.contents(length)
      if (!contents) throw new Error('An object stream has the wrong length.')
      this.packed = { stream: entry.stream, ...packedObjects(dict, contents, this.budget) }
    }
    const { reader, objects } = this.packed
    const object = objects[entry.index]
    if (object?.[0] !== number) throw new Error('An object is not where the table says.')
    reader.pos = object[1]
    return reader.value()
  }

  private entry(number: number): Entry | undefined {
    for (const { find } of this.sections) {
      const entry = find(number)
      if (entry) return entry
    }
  }

  private open(number: number, entry: { offset: number; generation: number }) {
    const { reader } = this
    reader.seek(entry.offset)
    if (reader.count() !== number || reader.count() !== entry.generation || !reader.keyword('obj'))
      throw new Error('An object is not where the table says.')
  }

  private section(offset: number): Section {
    this.reader.seek(offset)
    if (!this.reader.keyword('xref')) return this.streamSection(offset)
    const table = this.tableSection()
    const extra = table.trailer.values.get('XRefStm')
    if (extra === undefined) return table
    // For older programs the table calls the objects that only newer ones can read free.
    if (!isCount(extra)) throw new Error('A cross-reference section is missing.')
    const stream = this.streamSection(extra)
    return {
      trailer: table.trailer,
      find: (number) => {
        const [entry, newer] = [table.find(number), stream.find(number)]
        if (!newer || !entry || entry.at === 'free') return newer ?? entry
        // PDF readers do not agree on which one wins, so the two must lead to the same object.
        if (!isDeepStrictEqual(entry, newer))
          throw new Error('The two cross-reference sections do not agree.')
        return entry
      },
    }
  }

  private tableSection(): Section {
    const { reader, bytes } = this
    const parts: { first: number; count: number; start: number }[] = []
    while (!reader.keyword('trailer')) {
      this.budget.spend()
      const [first, count] = [reader.count(), reader.count()]
      reader.skipSpace()
      parts.push({ first, count, start: reader.pos })
      reader.pos += count * 20
      if (reader.pos > bytes.length) throw new Error('The table is shorter than it says.')
    }
    return {
      trailer: this.trailer(reader.value()),
      find: (number) => {
        const part = parts.find(({ first, count }) => number >= first && number < first + count)
        if (!part) return undefined
        const start = part.start + (number - part.first) * 20
        const row = /^(\d{10}) (\d{5}) ([nf])/.exec(bytes.toString('latin1', start, start + 20))
        if (!row) throw new Error('The table has a wrong row.')
        return row[3] === 'f'
          ? { at: 'free' }
          : { at: 'offset', offset: Number(row[1]), generation: Number(row[2]) }
      },
    }
  }

  private streamSection(offset: number): Section {
    const { reader } = this
    reader.seek(offset)
    reader.count()
    reader.count()
    const trailer = reader.keyword('obj') && this.trailer(reader.value())
    if (!trailer || !isType(trailer, 'XRef'))
      throw new Error('A cross-reference section is missing.')
    const { values } = trailer
    const contents = reader.startsStream() && reader.contents(values.get('Length'))
    if (!contents) throw new Error('A cross-reference stream has the wrong length.')
    const data = unpack(trailer, contents, this.budget)
    const widths = values.get('W')
    const index = values.get('Index') ?? [0, values.get('Size') ?? null]
    if (
      !Array.isArray(widths) ||
      widths.length !== 3 ||
      !widths.every((width) => isCount(width) && width <= 8) ||
      !Array.isArray(index) ||
      index.length % 2 ||
      !index.every(isCount)
    )
      throw new Error('The table has no valid size.')
    const [w0, w1, w2] = widths as number[]
    const width = w0 + w1 + w2
    const parts: { first: number; count: number; start: number }[] = []
    let rows = 0
    for (let i = 0; i < index.length; i += 2) {
      const [first, count] = index.slice(i, i + 2) as number[]
      parts.push({ first, count, start: rows * width })
      rows += count
    }
    if (!width || rows * width > data.length) throw new Error('The table is shorter than it says.')
    const field = (start: number, size: number) =>
      data.subarray(start, start + size).reduce((total, byte) => total * 256 + byte, 0)
    return {
      trailer,
      find: (number) => {
        const part = parts.find(({ first, count }) => number >= first && number < first + count)
        if (!part) return undefined
        const start = part.start + (number - part.first) * width
        const [type, a, b] = [
          w0 ? field(start, w0) : 1,
          field(start + w0, w1),
          field(start + w0 + w1, w2),
        ]
        if (type === 1) return { at: 'offset', offset: a, generation: b }
        // A kind of row that is not known counts as a missing object.
        return type === 2 ? { at: 'packed', stream: a, index: b } : { at: 'free' }
      },
    }
  }

  private trailer(value: Value): Dict {
    // With two values for one name, two programs can read two different files.
    if (!(value instanceof Dict) || value.earlier) throw new Error('A trailer is wrong.')
    return value
  }
}

/** What the whole file shows, whatever its cross-reference table says. */
type Evidence = {
  /** One of the names is somewhere it could be meant as a detail of this document. */
  named: boolean
  /** Something could not be read. */
  doubtful: boolean
  /** Every information dictionary that a trailer names was found, or a trailer says there is none. */
  complete: boolean
  /** Whether there is any PDF object at all. */
  objects: boolean
}

/** Looks at every object in turn. `sign` is the name that marks a dictionary wherever it is. */
function searchObjects(
  bytes: Buffer,
  budget: Budget,
  names: readonly string[],
  sign: string,
): Evidence {
  const reader = new Reader(bytes, budget)
  const infos: Value[] = []
  /** A plain trailer without an Info entry says that the PDF has no such dictionary. */
  let saysNone = false
  const defined = new Set<number>()
  const marked = new Set<number>()
  let signed = bytes.includes(`/${sign}`)
  let doubtful = false
  /** No stream ends after this. */
  let lastEnd = bytes.length

  const hasSign = (value: Value): boolean =>
    value instanceof Dict
      ? value.values.has(sign) || [...value.values.values()].some(hasSign)
      : Array.isArray(value) && value.some(hasSign)
  const hasName = (value: Value) =>
    value instanceof Dict && names.some((name) => value.values.has(name))
  const note = (number: number, value: Value) => {
    defined.add(number)
    if (hasName(value)) marked.add(number)
    signed ||= hasSign(value)
  }
  const noteTrailer = (value: Value) => {
    if (!(value instanceof Dict)) return
    const info = value.values.get('Info')
    if (info !== undefined) infos.push(info)
    infos.push(...(value.earlier?.get('Info') ?? []))
  }
  const readPacked = (dict: Dict, contents: Buffer) => {
    const { reader: inner, objects } = packedObjects(dict, contents, budget)
    for (const [number, start] of objects) {
      // They are in order and apart. One that starts inside another would be read again each time.
      if (start < inner.pos) throw new Error('Packed objects overlap.')
      inner.pos = start
      note(number, inner.value())
    }
  }
  /** Moves past the stream after this dictionary, if there is one. */
  const contentsOf = (dict: Dict): Buffer | undefined => {
    if (!reader.startsStream()) return
    const contents = reader.contents(dict.values.get('Length'))
    if (contents) return contents
    const end = reader.pos < lastEnd ? bytes.indexOf('endstream', reader.pos) : -1
    if (end < 0) {
      lastEnd = Math.min(lastEnd, reader.pos)
      doubtful = true
      return
    }
    const found = bytes.subarray(reader.pos, end)
    reader.pos = end + 'endstream'.length
    return found
  }

  const next = { obj: -1, trailer: -1 }
  for (let pos = 0; ;) {
    for (const word of ['obj', 'trailer'] as const)
      if (next[word] < pos) {
        const found = bytes.indexOf(word, pos)
        next[word] = found < 0 ? Infinity : found
      }
    const word = next.obj < next.trailer ? 'obj' : 'trailer'
    const start = next[word]
    if (start === Infinity) break
    pos = start + word.length
    const number =
      word === 'obj' &&
      /(?:^|\D)(\d{1,10})[\0\t\n\f\r ]+\d{1,5}[\0\t\n\f\r ]*$/.exec(
        bytes.toString('latin1', Math.max(0, start - 60), start),
      )?.[1]
    if (word === 'obj' && !number) continue
    reader.pos = pos
    try {
      const value = reader.value()
      if (!number) {
        noteTrailer(value)
        saysNone ||= value instanceof Dict && !value.values.has('Info')
      } else {
        note(Number(number), value)
        const contents = value instanceof Dict ? contentsOf(value) : undefined
        if (value instanceof Dict && isType(value, 'XRef')) noteTrailer(value)
        if (value instanceof Dict && isType(value, 'ObjStm')) {
          pos = reader.pos
          readPacked(value, contents ?? Buffer.alloc(0))
        }
      }
      pos = reader.pos
    } catch (error) {
      doubtful = true
      if (error instanceof OverBudget) break
    }
  }
  return {
    named:
      signed ||
      infos.some((info) => hasName(info) || (info instanceof Ref && marked.has(info.number))),
    doubtful,
    complete:
      (infos.length > 0 || saysNone) &&
      infos.every((info) => !(info instanceof Ref) || defined.has(info.number)),
    objects: defined.size > 0 || infos.length > 0,
  }
}

/**
 * The entries with these names in the PDF's information dictionary, in the order of `names`. A value
 * that is not text is null, and a name given twice has two entries. Null for a PDF with none of them.
 * 'unreadable' when the file has them but not where a PDF reader looks, or is too damaged to tell.
 * `sign` is the name that shows a dictionary holds these details wherever it is.
 */
export function readPdfDetails(
  bytes: Buffer,
  names: readonly string[],
  sign: string,
): [name: string, value: string | null][] | 'unreadable' | null {
  const budget = new Budget()
  let followed = false
  try {
    const document = new Document(bytes, budget)
    const info = document.info()
    const text = (value: Value) => {
      try {
        const found = document.resolve(value)
        return found instanceof Text ? found.read() : null
      } catch {
        return null
      }
    }
    // The key counts even when its value is null or missing: only a file with no key goes by name.
    const found = names.flatMap<[string, string | null]>((name) => {
      const value = info?.values.get(name)
      if (value === undefined) return []
      const entry: [string, string | null] = [name, text(value)]
      return info!.earlier?.has(name) ? [entry, entry] : [entry]
    })
    if (found.length) return found
    followed = true
  } catch {
    // It cannot be followed as a PDF reader would. What the objects show decides below.
  }
  const evidence = searchObjects(bytes, budget, names, sign)
  if (evidence.named) return 'unreadable'
  // The dictionary in use is known, and has no such name.
  if (followed || !evidence.objects) return null
  return evidence.complete && !evidence.doubtful ? null : 'unreadable'
}
