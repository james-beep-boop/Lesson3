// The HTTP and browser CI jobs use the real API and a disposable host socket in out/ops.
import { chmodSync } from 'node:fs'
import { createServer } from 'node:net'

const path = process.argv[2]
const disk = 'disk/daily/lesson3-20261211T050000Z.dump.age'
const usb = 'usb/weekly/lesson3-20261212T060000Z-weekly.dump.age'
// Browser backup setup (#829). Stateless: every run starts a new setup.
const words = 'cactus-hazard-tumble-ninth'
const drive = '5c0f3a9e1b7d2c46'

createServer({ allowHalfOpen: true }, (socket) => {
  socket.on('error', () => socket.destroy())
  socket.setEncoding('utf8')
  let frame = ''
  socket.on('data', (chunk) => {
    frame += chunk
    if (frame.length > 2048) socket.destroy()
  })
  socket.on('end', () => {
    if (frame === 'list\n') {
      socket.end(`backup\t${disk}\t23400\nbackup\t${usb}\t125000\nresult\tlisted\n`)
    } else if (frame === 'backup-now\n') {
      socket.write('progress\tbackup\n')
      setTimeout(() => socket.write('progress\tverify\n'), 1500)
      setTimeout(() => socket.end('progress\tremove\nresult\tusb\n'), 3200)
    } else if (frame === `check ${usb}\nschool fixture password\n`) {
      socket.end('progress\tcheck\nresult\tchecked\n')
    } else if (frame === 'setup-start\n') {
      socket.end(
        `state\tnew\ndisk\t/var/lib/lesson3-backups\nschedule\tcron\npassword\t${words}\nresult\tsetup-ready\n`,
      )
    } else if (frame === 'usb-list\n') {
      socket.end(
        `drive\t${drive}\t31500000000\t/media/school/SCHOOLUSB/lesson3-backups\nresult\tusb-listed\n`,
      )
    } else if (frame === `setup ${drive}\n${words}\n${words}\n`) {
      socket.write('progress\tkey\n')
      setTimeout(() => socket.write('progress\tbackup\n'), 1500)
      setTimeout(() => socket.end('progress\tcheck\nresult\tset-up\n'), 3500)
    } else if (frame.startsWith(`setup ${drive}\n`)) {
      socket.end('result\tmismatch\n')
    } else if (/^set-time ([01]\d|2[0-3]):[0-5]\d\n$/.test(frame)) {
      socket.end('result\ttime-set\n')
    } else {
      socket.end('result\trefused\n')
    }
    frame = ''
  })
}).listen(path, () => chmodSync(path, 0o666))
