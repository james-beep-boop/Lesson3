import { EventEmitter } from 'node:events'
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'

const { createServer, readFile, unlink } = vi.hoisted(() => ({
  createServer: vi.fn<(_options: unknown, connect: (socket: EventEmitter) => void) => unknown>(
    () => ({ listen: vi.fn() }),
  ),
  readFile: vi.fn(),
  unlink: vi.fn(),
}))

vi.mock('node:net', () => ({ createServer }))
vi.mock('node:fs/promises', () => ({ readFile, unlink }))

const id = 'a'.repeat(64)
const run = '12345678-1234-1234-1234-123456789abc'
const incoming = '/test/incoming'

beforeAll(async () => {
  const argv = process.argv
  process.argv = [...argv.slice(0, 2), '/test/update.sock', incoming]
  try {
    await import('../fixtures/update-job-socket.mjs')
  } finally {
    process.argv = argv
  }
})

beforeEach(() => {
  readFile.mockReset().mockRejectedValue(new Error('No test ticket'))
  unlink.mockReset().mockResolvedValue(undefined)
})

function request(command: string) {
  return new Promise<string>((end) => {
    const socket = Object.assign(new EventEmitter(), { end, setEncoding: vi.fn(), write: vi.fn() })
    createServer.mock.calls[0][1](socket)
    socket.emit('data', `${command}\n`)
    socket.emit('end')
  })
}

it.each([
  'update',
  `update ${id.slice(1)}`,
  `update ${id}a`,
  `update ${id.toUpperCase()}`,
  `update ${'g'.repeat(64)}`,
  `update ${'c'.repeat(64)}`,
  `update ${id} extra`,
  'go-back -',
  'go-back extra',
])('refuses %s before reading or removing a ticket', async (command) => {
  expect(await request(command)).toBe('result\trefused\n')
  expect(readFile).not.toHaveBeenCalled()
  expect(unlink).not.toHaveBeenCalled()
})

it.each([
  [`update ${id}`, `.intent-update-${id}`, 'v1.3', 'updated'],
  ['go-back', '.intent-go-back--', 'b'.repeat(64), 'reverted'],
])('uses the expected ticket for %s', async (command, file, target, result) => {
  readFile.mockResolvedValueOnce(`${run} 42 416461 v1.2 ${target}\n`)
  expect(await request(command)).toBe(`result\t${result}\n`)
  expect(readFile).toHaveBeenCalledExactlyOnceWith(`${incoming}/${file}`, 'utf8')
  expect(unlink).toHaveBeenCalledExactlyOnceWith(`${incoming}/${file}`)
})
