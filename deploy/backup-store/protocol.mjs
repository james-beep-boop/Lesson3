import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { resolve, sep } from 'node:path'

export const maxUpload = 100_000_000
export const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export class Refusal extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// Check the normalized filesystem path at the point where request data becomes a filename.
// The separator keeps a sibling with the same name prefix outside the directory.
export function pathInside(directory, name) {
  const path = resolve(directory, name)
  if (!path.startsWith(directory + sep)) throw new Refusal(400, 'Path is outside the backup folder.')
  return path
}

export function enrolment(value) {
  const { installationId, schoolName, schoolCode } = value ?? {}
  const id = typeof installationId === 'string' && installationId.toLowerCase()
  const name = typeof schoolName === 'string' && schoolName.trim()
  const code = typeof schoolCode === 'string' && schoolCode.trim().toUpperCase()
  if (!idPattern.test(id) || !name || name.length > 80 || Object.keys(value).length !== 3 ||
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(schoolName) || !/^ARES-S\d{4,6}$/.test(code)) {
    throw new Refusal(400, 'Supply an Installation ID, school name and ARES school code.')
  }
  return { installationId: id, schoolName: name, schoolCode: code }
}

// Check decoded segments, then send only the canonical encoding to rclone.
// In particular, neither a URL parser nor WebDAV can reinterpret an encoded separator or dot segment.
export function davPath(raw) {
  if (!raw.startsWith('/dav/') || /[?#]/.test(raw)) throw new Refusal(404, 'Unknown path.')
  const trailingSlash = raw.endsWith('/')
  const [id, ...encoded] = raw.slice(5, trailingSlash ? -1 : undefined).split('/')
  if (!idPattern.test(id)) throw new Refusal(404, 'Unknown installation.')
  const segments = encoded.map(segment => {
    let name
    try {
      name = decodeURIComponent(segment)
    } catch {
      throw new Refusal(400, 'Invalid file name.')
    }
    if (!name || name === '.' || name === '..' || /[/\\%\x00-\x1f\x7f]/u.test(name) ||
        Buffer.byteLength(name) > 255) {
      throw new Refusal(400, 'Invalid file name.')
    }
    // The generic school backup setup copies its locked key to other destinations.
    if (/^\.?school-recovery-key(?:\.|$)/i.test(name)) {
      throw new Refusal(403, 'Keep the school recovery key outside the backup store.')
    }
    return name
  })
  const suffix = segments.map(encodeURIComponent).join('/')
  return { id, segments, url: `/dav/${id}/${suffix}${suffix && trailingSlash ? '/' : ''}` }
}

export function moveDestination(header, host, id) {
  // Strip the origin without parsing the path. URL would normalize encoded dots before validation.
  const absolute = /^https?:\/\/([^/?#]+)(\/.*)$/i.exec(header ?? '')
  if (absolute && absolute[1].toLowerCase() !== host?.toLowerCase()) {
    throw new Refusal(403, 'The destination must be on this backup store.')
  }
  const destination = davPath(absolute ? absolute[2] : (header ?? ''))
  if (destination.id !== id || destination.segments.length === 0) {
    throw new Refusal(403, 'The destination must be inside this school’s folder.')
  }
  return destination
}

// SHA-512 crypt is an Apache htpasswd format. Pass the password via stdin, outside argv.
export function passwordHash(password, salt = randomBytes(8).toString('hex')) {
  return new Promise((resolve, reject) => {
    const child = execFile('openssl', ['passwd', '-6', '-salt', salt, '-stdin'],
      { maxBuffer: 1024 }, (error, stdout) => {
        if (error) reject(error)
        else resolve(stdout.trim())
      })
    child.stdin.on('error', reject)
    child.stdin.end(`${password}\n`)
  })
}

export async function validLogin(auth, line) {
  const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(auth ?? '')
  if (!basic || !line) return false
  const record = /^([a-f0-9]{32}):(\$6\$([a-f0-9]{16})\$[A-Za-z0-9./]{86})$/.exec(line.trimEnd())
  if (!record) return false
  const [, username, hash, salt] = record
  const credentials = Buffer.from(basic[1], 'base64').toString('utf8')
  const separator = credentials.indexOf(':')
  const password = credentials.slice(separator + 1)
  if (separator < 0 || credentials.slice(0, separator) !== username ||
      !/^[A-Za-z0-9_-]{43}$/.test(password)) return false
  const expected = Buffer.from(hash)
  const supplied = Buffer.from(await passwordHash(password, salt))
  return expected.length === supplied.length && timingSafeEqual(expected, supplied)
}

export function checkQuota(used, previous, incoming, quota) {
  if (used - previous + incoming > quota) {
    throw new Refusal(507, 'School backup quota exceeded. Free space or contact ARES.')
  }
}
