// Wire-test double for the host worker. The app still uses its real socket and password check.
import { createServer } from 'node:net'
import { readFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const [socketPath, incoming] = process.argv.slice(2)
const id = 'a'.repeat(64)
const confirm = 'b'.repeat(64)
const at = '2026-12-14T12:00:00Z'
const past = []
let activity
let busy = false

const row = (...values) => values.join('\t') + '\n'
const serve = async (command, socket) => {
  const end = (result, data = '') => socket.end(data + row('result', result))
  if (command === 'status') {
    end(
      'ok',
      row('installed', 'v1.2') +
        row('free', 30_000_000_000) +
        row('idle', busy ? 'no' : 'yes') +
        row('previous', 'v1.1', at, confirm) +
        (activity ? row('activity', ...activity) : '') +
        past.map((entry) => row('past', ...entry)).join(''),
    )
    return
  }
  if (busy) return end('busy')
  if (command === 'find') return end('ok', row('candidate', id, 'usb', 'v1.3', at, 800_000_000))
  if (command === 'check-online') return end('ok', row('online', 'v1.3', at, 120_000, 800_000_000))
  const [job, arg, extra] = command.split(' ')
  if (extra !== undefined) return end('refused')
  if (job === 'update' || job === 'verify') {
    if (!/^[0-9a-f]{64}$/.test(arg) || arg !== id) return end('refused')
  } else if (job === 'go-back') {
    if (arg !== undefined) return end('refused')
  } else if (job !== 'download' || !/^v[0-9]{1,6}\.[0-9]{1,6}(\.[0-9]{1,6})?$/.test(arg)) {
    return end('refused')
  }
  let run = randomUUID()
  let actorId = '-'
  let actor = '-'
  if (job === 'update' || job === 'go-back') {
    const ticket = join(incoming, job === 'update' ? `.intent-update-${id}` : '.intent-go-back--')
    const [ticketRun, user, name, from, target] = (await readFile(ticket, 'utf8')).trim().split(' ')
    await unlink(ticket)
    if (from !== 'v1.2' || target !== (job === 'update' ? 'v1.3' : confirm)) return end('refused')
    run = ticketRun
    actorId = user
    actor = name
  }
  busy = true
  const to = job === 'go-back' ? 'v1.1' : 'v1.3'
  const source = job === 'go-back' ? 'go-back' : job === 'download' ? 'internet' : 'usb'
  activity = [run, job, source, 'v1.2', to, arg ?? '-', at, actorId, actor, 'checking', 'running']
  if (job === 'update' || job === 'go-back') past.unshift(activity)
  socket.write(row('progress', run))
  setTimeout(
    () => {
      activity[10] = {
        update: 'updated',
        'go-back': 'reverted',
        verify: 'verified',
        download: 'downloaded',
      }[job]
      busy = false
      end(activity[10])
    },
    job === 'update' || job === 'go-back' ? 1500 : 700,
  )
}

createServer({ allowHalfOpen: true }, (socket) => {
  socket.on('error', () => {})
  socket.setEncoding('utf8')
  let input = ''
  socket.on('data', (chunk) => {
    input += chunk
  })
  socket.on('end', () => {
    if (!input.endsWith('\n')) return socket.end(row('result', 'refused'))
    void serve(input.slice(0, -1), socket).catch(() => socket.end(row('result', 'refused')))
  })
}).listen(socketPath, () => {
  console.log('Update socket stub ready')
})
