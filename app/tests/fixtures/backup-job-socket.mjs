// The HTTP and browser CI jobs use the real API and a disposable host socket in out/ops.
import { appendFileSync, chmodSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'

const path = process.argv[2]
const disk = 'disk/daily/lesson3-20261211T050000Z.dump.age'
const usb = 'usb/weekly/lesson3-20261212T223000Z-weekly.dump.age'
// Browser backup setup (#829). A finished setup waits for its recovery sheet: the paper password
// checked again shows it, as often as needed, until the page reports it on screen (sheet-shown).
// After that the next run starts a new setup.
const words = 'cactus-hazard-tumble-ninth'
const drive = '5c0f3a9e1b7d2c46'
const oldUsb = `usb-${drive}/weekly/lesson3-20261212T222900Z-weekly.dump.age`
const folder = '/media/school/SCHOOL BACKUP/lesson3-backups'
let sheetPending = false
let wrongRestoreReachedHost = false
let restoreJournal
const ops = dirname(path)
const copiedSchoolRequests = join(ops, 'copied-school-backup-requests.log')
const copiedSchoolSocket = join(ops, 'copied-school-backup.sock')
writeFileSync(copiedSchoolRequests, '', { mode: 0o644 })

createServer({ allowHalfOpen: true }, (socket) => {
  socket.on('error', () => socket.destroy())
  socket.setEncoding('utf8')
  let frame = ''
  socket.on('data', (chunk) => {
    frame += chunk
    if (frame.length > 4096) socket.destroy()
  })
  socket.on('end', () => {
    appendFileSync(copiedSchoolRequests, frame)
    socket.end('backup-complete\n')
  })
}).listen(copiedSchoolSocket, () => chmodSync(copiedSchoolSocket, 0o666))

const timestamp = (offset = 0) =>
  new Date(Date.now() + offset).toISOString().replace(/\.\d{3}Z$/, 'Z')
function writeRecord(file, record) {
  const target = join(ops, file)
  writeFileSync(target + '.tmp', JSON.stringify(record), { mode: 0o644 })
  renameSync(target + '.tmp', target)
}

function restoreJob(frame, socket) {
  const [line, secret, typed] = frame.trimEnd().split('\n')
  const [job, target, id, actorId, actorHex] = line.split(' ')
  if (job === 'restore' && (![usb, oldUsb].includes(target) || typed !== '2026-12-12')) {
    wrongRestoreReachedHost = true
    socket.end('result\trefused\n')
    return
  }
  if (job === 'restore' && secret !== 'school fixture password') {
    socket.end('result\trestore-failed\n')
    return
  }
  if (
    job !== 'restore' &&
    (target !== restoreJournal?.browserId || (job === 'undo' && secret !== 'undo'))
  ) {
    socket.end('result\trefused\n')
    return
  }
  const receipt = { id, job, target, actorId: Number(actorId), actorHex, at: timestamp() }
  writeRecord('restore-browser-job.json', { ...receipt, result: 'incomplete' })
  setTimeout(() => {
    restoreJournal = {
      state: job === 'undo' ? 'undone' : 'provisional',
      browserId: job === 'restore' ? id : target,
      backupDate: '2026-12-12',
      backupTime: '22:30 UTC',
      startedAt: timestamp(),
      updatedAt: timestamp(),
      undoUntil: timestamp(30 * 86400_000),
    }
    writeRecord('restore-journal.json', restoreJournal)
    writeRecord('restore-browser-job.json', { ...receipt, result: 'restore-finished' })
    socket.end('result\trestore-finished\n')
  }, 1800)
}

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
      socket.end(
        `backup\t${disk}\t23400\nbackup\t${usb}\t125000\nbackup\t${oldUsb}\t100000\tSCHOOL BACKUP\tother\nresult\tlisted\n`,
      )
    } else if (frame === 'backup-now\n') {
      socket.write('progress\tbackup\n')
      setTimeout(() => socket.write('progress\tverify\n'), 1500)
      setTimeout(() => socket.end('progress\tremove\nresult\tusb\n'), 3200)
    } else if ([usb, oldUsb].some((id) => frame === `check ${id}\nschool fixture password\n`)) {
      socket.end('progress\tcheck\nresult\tchecked\n')
    } else if (frame === 'status\n') {
      socket.end(wrongRestoreReachedHost ? 'result\trestore-failed\n' : 'result\tstatus-ready\n')
    } else if (/^(restore|undo|resume) /.test(frame)) {
      restoreJob(frame, socket)
    } else if (frame === 'setup-start\n') {
      socket.end(
        sheetPending
          ? `state\tsheet\ndisk\t/var/lib/lesson3-backups\nchosen\tusb\t${folder}\nschedule\tcron\nresult\tsetup-ready\n`
          : `state\tnew\ndisk\t/var/lib/lesson3-backups\nschedule\tcron\npassword\t${words}\nresult\tsetup-ready\n`,
      )
    } else if (/^move-old disk [0-9a-f]{64}\n$/.test(frame)) {
      socket.end('result\tmoved\n')
    } else if (/^move-old usb [0-9a-f]{64}\n$/.test(frame)) {
      socket.end('result\tnot-another\n')
    } else if (frame === 'usb-list\n') {
      socket.end(`drive\t${drive}\t31500000000\t${folder}\nresult\tusb-listed\n`)
    } else if (frame === `setup ${drive}\nfrom-the-earlier-backup\nfrom-the-earlier-backup\n`) {
      socket.end('result\tusb-earlier-key\n')
    } else if (
      frame === 'setup resume\nsaved-for-earlier-installation\nsaved-for-earlier-installation\n'
    ) {
      socket.end('result\tsetup-installation-changed\n')
    } else if (
      ['reuse', 'move'].some(
        (choice) =>
          frame === `setup ${drive} ${choice}\nfrom-the-earlier-backup\nfrom-the-earlier-backup\n`,
      )
    ) {
      socket.end('progress\tkey\nresult\tset-up\n')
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
    } else if (frame === 'setup resume\nhost-is-busy\nhost-is-busy\n') {
      socket.end('result\tbusy\n')
    } else if (frame === 'sheet-shown\n') {
      socket.end(sheetPending ? 'result\tset-up\n' : 'result\trefused\n')
      sheetPending = false
    } else if (frame.startsWith('setup resume\n')) {
      socket.end('result\twrong-password\n')
    } else if (/^set-time ([01]\d|2[0-3]):[0-5]\d\n$/.test(frame)) {
      socket.end('result\ttime-set\n')
    } else if (/^offsite-enrol\n[a-z]{43}\n$/.test(frame)) {
      const result = {
        a: 'offsite-done',
        b: 'offsite-conflict',
        c: 'offsite-quota',
        d: 'offsite-connection',
      }[frame.split('\n')[1][0]]
      socket.write('progress\tenrol\n')
      if (result === 'offsite-done') {
        socket.write('progress\tbackup\ntransfer\t1700000000\t1000000\t600000\n')
      }
      setTimeout(
        () => socket.end(`result\t${result ?? 'offsite-code'}\n`),
        result === 'offsite-done' ? 3500 : 350,
      )
    } else {
      socket.end('result\trefused\n')
    }
    frame = ''
  })
}).listen(path, () => chmodSync(path, 0o666))
