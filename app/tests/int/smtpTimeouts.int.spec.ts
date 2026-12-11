import net from 'node:net'
import nodemailer from 'nodemailer'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildSmtpTransportOptions } from '@/lib/smtpTransport'

// A mail server that accepts the TCP connection and then never sends the SMTP greeting. A send to it
// must give up within its time limits, not wait for nodemailer's 30-second greeting default. The
// limit is lowered for the test; it goes through the same builder production uses, so this also
// proves the time-limit options reach nodemailer.
describe('SMTP send to a server that never greets', () => {
  const LIMIT_MS = 1000
  const MARGIN_MS = 1500

  let server: net.Server
  let port: number
  const sockets = new Set<net.Socket>()

  beforeEach(async () => {
    server = net.createServer((socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => {})
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as net.AddressInfo).port
  })

  afterEach(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('rejects within the configured limit plus a small margin', async () => {
    const transport = nodemailer.createTransport(
      buildSmtpTransportOptions(
        { host: '127.0.0.1', port, user: undefined, pass: undefined },
        LIMIT_MS,
      ),
    )

    const started = Date.now()
    const error = await transport
      .sendMail({
        from: 'ARES Lesson Plans <no-reply@example.org>',
        to: 'teacher@example.org',
        subject: 'Time limit test',
        text: 'Time limit test',
      })
      .then(
        () => null,
        (caught: unknown) => caught,
      )
    const elapsed = Date.now() - started

    // A fast failure for another reason would also be quick, so check it is the time limit.
    expect(error).toBeInstanceOf(Error)
    expect((error as { code?: string }).code).toBe('ETIMEDOUT')
    expect(elapsed).toBeLessThan(LIMIT_MS + MARGIN_MS)
  }, 10_000)
})
