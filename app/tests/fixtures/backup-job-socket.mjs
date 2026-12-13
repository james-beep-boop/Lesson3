// The HTTP and browser CI jobs use the real API and a disposable host socket in out/ops.
import { chmodSync } from 'node:fs'
import { createServer } from 'node:net'

const path = process.argv[2]
const disk = 'disk/daily/lesson3-20261211T050000Z.dump.age'
const usb = 'usb/weekly/lesson3-20261212T060000Z-weekly.dump.age'
// Browser backup setup (#829). A finished setup waits for its recovery sheet: the paper password
// checked again shows it, as often as needed, until the page reports it on screen (sheet-shown).
// After that the next run starts a new setup.
const words = 'cactus-hazard-tumble-ninth'
const drive = '5c0f3a9e1b7d2c46'
const folder = '/media/school/SCHOOL BACKUP/lesson3-backups'
let sheetPending = false

createServer({ allowHalfOpen: true }, (socket) => {
  socket.on('error', () => socket.destroy())
  socket.setEncoding('utf8')
  let frame = ''
  socket.on('data', (chunk) => {
    frame += chunk
    if (frame.length > 4096) socket.destroy()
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
        sheetPending
          ? `state\tsheet\ndisk\t/var/lib/lesson3-backups\nchosen\tusb\t${folder}\nschedule\tcron\nresult\tsetup-ready\n`
          : `state\tnew\ndisk\t/var/lib/lesson3-backups\nschedule\tcron\npassword\t${words}\nresult\tsetup-ready\n`,
      )
    } else if (frame === 'usb-list\n') {
      socket.end(`drive\t${drive}\t31500000000\t${folder}\nresult\tusb-listed\n`)
    } else if (frame === `setup ${drive}\n${words}\n${words}\n`) {
      socket.write('progress\tkey\n')
      setTimeout(() => socket.write('progress\tbackup\n'), 1500)
      setTimeout(() => {
        sheetPending = true
        socket.end('progress\tcheck\nresult\tset-up\n')
      }, 3500)
    } else if (frame.startsWith(`setup ${drive}\n`)) {
      socket.end('result\tmismatch\n')
    } else if (frame === `setup resume\n${words}\n${words}\n`) {
      socket.end(sheetPending ? 'result\tset-up\n' : 'result\trefused\n')
    } else if (frame === 'sheet-shown\n') {
      socket.end(sheetPending ? 'result\tset-up\n' : 'result\trefused\n')
      sheetPending = false
    } else if (frame.startsWith('setup resume\n')) {
      socket.end('result\twrong-password\n')
    } else if (/^set-time ([01]\d|2[0-3]):[0-5]\d\n$/.test(frame)) {
      socket.end('result\ttime-set\n')
    } else {
      socket.end('result\trefused\n')
    }
    frame = ''
  })
}).listen(path, () => chmodSync(path, 0o666))
