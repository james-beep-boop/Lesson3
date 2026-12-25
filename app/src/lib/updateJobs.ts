import { createConnection } from 'node:net'
import { join } from 'node:path'

import { OPS_DIR } from './backupStatus'
import {
  type OnlineUpdate,
  type UpdateActivity,
  type UpdateCandidate,
  type UpdateSource,
  type UpdateStatus,
  updateId,
  updateRunId,
  updateVersion,
} from './updateProtocol'

export const updateBrowserEnabled = () => process.env.UPDATE_BROWSER_CONTROL === '1'

type HostCommand =
  | 'status'
  | 'find'
  | 'check-online'
  | 'go-back'
  | `verify ${string}`
  | `update ${string}`
  | `download ${string}`

type HostReply = {
  id?: string
  result?: string
  candidates: UpdateCandidate[]
  online?: OnlineUpdate
  status: UpdateStatus
}
const sources = ['usb', 'image', 'phone', 'internet']
const date = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/
const bytes = (value: string) => /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value))

function readActivity(values: string[]): UpdateActivity | undefined {
  const [id, job, source, from, to, target, at, actorId, actorHex, phase, result] = values
  if (
    values.length !== 11 ||
    !updateRunId.test(id) ||
    !date.test(at) ||
    !updateVersion.test(from) ||
    !updateVersion.test(to) ||
    ![...sources, 'go-back'].includes(source) ||
    !['verify', 'download', 'update', 'go-back'].includes(job)
  )
    return
  const actor = /^([0-9a-f]{2}){1,512}$/.test(actorHex)
    ? Buffer.from(actorHex, 'hex').toString()
    : undefined
  return {
    id,
    job,
    source: source as UpdateActivity['source'],
    from,
    to,
    target,
    at,
    phase,
    result,
    actorId: /^\d{1,16}$/.test(actorId) ? Number(actorId) : undefined,
    actor,
  }
}

function receive(reply: HostReply, line: string) {
  const [type, ...values] = line.split('\t')
  const [a, b, c, d, e] = values
  switch (type) {
    case 'result':
      if (values.length !== 1 || !/^[a-z-]+$/.test(a)) break
      reply.result = a
      return
    case 'progress':
      if (values.length !== 1 || !updateRunId.test(a)) break
      reply.id = a
      return
    case 'installed':
      if (values.length !== 1 || !updateVersion.test(a)) break
      reply.status.installed = a
      return
    case 'free':
      if (values.length !== 1 || !bytes(a)) break
      reply.status.freeBytes = Number(a)
      return
    case 'idle':
      if (values.length !== 1 || !['yes', 'no'].includes(a)) break
      reply.status.busy = a === 'no'
      return
    case 'previous':
      if (values.length !== 3 || !updateVersion.test(a) || !date.test(b) || !updateId.test(c)) break
      reply.status.previous = { version: a, at: b, confirmation: c }
      return
    case 'candidate':
      if (
        values.length !== 5 ||
        !updateId.test(a) ||
        !sources.includes(b) ||
        !updateVersion.test(c) ||
        !date.test(d) ||
        !bytes(e)
      )
        break
      reply.candidates.push({
        id: a,
        source: b as UpdateSource,
        version: c,
        at: d,
        bytes: Number(e),
      })
      return
    case 'online':
      if (values.length !== 4 || !updateVersion.test(a) || !date.test(b) || !bytes(c) || !bytes(d))
        break
      reply.online = { version: a, at: b, bundleBytes: Number(c), estimateBytes: Number(d) }
      return
    case 'activity':
    case 'past': {
      const activity = readActivity(values)
      if (!activity) break
      if (type === 'activity') reply.status.activity = activity
      else reply.status.past.push(activity)
      return
    }
  }
  throw new Error('Invalid update job response')
}

/** Payload jobs run inside the app. The socket delegates host work to systemd so it survives app shutdown. */
export async function runHostUpdateJob(command: HostCommand) {
  const socket = createConnection({ path: join(OPS_DIR, 'update-jobs.sock'), allowHalfOpen: true })
  socket.setEncoding('utf8')
  socket.setTimeout(40_000, () => socket.destroy(new Error('Update job timed out')))
  socket.end(`${command}\n`)
  const reply: HostReply = { candidates: [], status: { busy: true, backupsOK: false, past: [] } }
  let pending = ''
  let received = 0
  try {
    for await (const chunk of socket) {
      received += Buffer.byteLength(chunk)
      if (received > 256 * 1024) throw new Error('Update job response too large')
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()!
      if (pending.length > 2048) throw new Error('Invalid update job response')
      for (const line of lines) {
        if (reply.result) throw new Error('Data after the end of an update job')
        receive(reply, line)
        // The host has durably recorded acceptance. It continues even if this app is stopped.
        if (reply.id) return reply
      }
    }
    if (pending || !reply.result) throw new Error('Incomplete update job response')
    return reply
  } finally {
    socket.destroy()
  }
}
