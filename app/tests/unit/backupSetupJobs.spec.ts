import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  backupJobFrame,
  parseBackupJob,
  parseSetupStatus,
  parseUsbDrives,
} from '../../src/lib/backupJobProtocol'
import { runHostBackupJob } from '../../src/lib/backupJobs'

const host = vi.hoisted(() => ({ sent: [] as string[], reply: '', staysOpen: false }))
vi.mock('node:net', () => ({
  createConnection: () => {
    const socket = new Readable({
      read() {
        if (!host.staysOpen) {
          this.push(host.reply)
          this.push(null)
        } else if (host.reply) {
          this.push(host.reply)
          host.reply = ''
        }
      },
    }) as Readable & { end: (frame: string) => void }
    socket.end = (frame: string) => void host.sent.push(frame)
    return socket
  },
}))

const words = 'cactus-hazard-tumble-ninth'
const drive = '0123456789abcdef'
const folder = '/media/school/KINGSTON/lesson3-backups'

beforeEach(() => {
  host.sent = []
  host.reply = ''
  host.staysOpen = false
})

describe('browser backup setup requests', () => {
  it('keeps the enrolment code in a separate, strictly framed line', () => {
    const code = 'fixture-' + 'x'.repeat(35)
    const job = { job: 'offsite-enrol', code } as const
    expect(parseBackupJob(job)).toEqual(job)
    expect(backupJobFrame(job)).toBe(`offsite-enrol\n${code}\n`)
    for (const input of [
      { ...job, code: code + '\n' },
      { ...job, code: code.slice(0, -1) + '\n' },
      { ...job, code: 'a'.repeat(42) },
      { ...job, code: { value: code } },
      { ...job, installationId: drive },
      { ...job, url: 'https://example.test' },
    ]) {
      expect(parseBackupJob(input)).toBeNull()
    }
  })

  it('accepts only the fixed setup fields', () => {
    const setup = { job: 'setup', drive, password: words, typed: words }
    expect(parseBackupJob(setup)).toEqual(setup)
    expect(parseBackupJob({ ...setup, drive: 'none' })).not.toBeNull()
    expect(parseBackupJob({ ...setup, drive: 'resume' })).not.toBeNull()
    const sheet = { ...setup, drive: 'resume', sheet: true } as const
    expect(parseBackupJob(sheet)).toEqual(sheet)
    // Only the app reads the mark: the host gets the same frame.
    expect(backupJobFrame({ ...sheet, job: 'setup' })).toBe(`setup resume\n${words}\n${words}\n`)
    expect(parseBackupJob({ job: 'setup-start' })).toEqual({ job: 'setup-start' })
    expect(parseBackupJob({ job: 'usb-list' })).toEqual({ job: 'usb-list' })
    expect(parseBackupJob({ job: 'sheet-shown' })).toEqual({ job: 'sheet-shown' })
    // The longest password fits; the host reads a frame of two of them.
    expect(
      parseBackupJob({ ...setup, password: 'p'.repeat(1024), typed: 'p'.repeat(1024) }),
    ).not.toBeNull()
    expect(parseBackupJob({ job: 'set-time', time: '07:05' })).toEqual({
      job: 'set-time',
      time: '07:05',
    })
    for (const body of [
      { ...setup, drive: folder },
      { ...setup, drive: '../etc' },
      { ...setup, drive: drive.toUpperCase() },
      { ...setup, drive: drive + '0' },
      { ...setup, extra: 1 },
      { ...setup, sheet: true },
      { ...sheet, drive: 'none' },
      { ...sheet, sheet: false },
      { ...sheet, extra: 1 },
      { job: 'setup', drive, password: words },
      { ...setup, password: `${words}\nnext` },
      { ...setup, typed: '' },
      { ...setup, typed: 'é'.repeat(513) },
      { job: 'usb-list', path: '/media' },
      { job: 'setup-start', password: words },
      { job: 'sheet-shown', password: words },
      { ...setup, password: 'p'.repeat(1025), typed: 'p'.repeat(1025) },
      { job: 'set-time', time: '24:00' },
      { job: 'set-time', time: '7:00' },
      { job: 'set-time', time: '07:00\n' },
      { job: 'set-time', time: '07:00', extra: true },
    ]) {
      expect(parseBackupJob(body)).toBeNull()
    }
  })

  it('sends the password and the typed copy as two lines after the drive', () => {
    expect(backupJobFrame({ job: 'setup', drive: 'resume', password: 'a b', typed: 'a b' })).toBe(
      'setup resume\na b\na b\n',
    )
    const move = {
      job: 'setup',
      drive,
      password: words,
      typed: words,
      recovery: 'move',
      signInPassword: 'a different password',
    } as const
    expect(parseBackupJob(move)).toEqual(move)
    expect(backupJobFrame(move)).toBe(`setup ${drive} move\n${words}\n${words}\n`)
    expect(backupJobFrame({ ...move, recovery: 'reuse' })).toBe(
      `setup ${drive} reuse\n${words}\n${words}\n`,
    )
    expect(backupJobFrame({ job: 'set-time', time: '21:30' })).toBe('set-time 21:30\n')
    expect(backupJobFrame({ job: 'usb-list' })).toBe('usb-list\n')
    expect(backupJobFrame({ job: 'sheet-shown' })).toBe('sheet-shown\n')
  })
})

describe('browser backup setup answers', () => {
  it('has the setup result while systemd still holds the connection open for the app restart', async () => {
    host.staysOpen = true
    host.reply = 'progress\tcheck\nresult\tset-up\n'
    const request = { job: 'setup', drive, password: words, typed: words } as const
    await expect(runHostBackupJob(request, () => {})).resolves.toEqual({
      result: 'set-up',
      backups: [],
    })
  })

  it('reports only numeric off-site progress and fixed results from the host', async () => {
    const stats = vi.fn()
    const request = { job: 'offsite-enrol', code: 'fixture-' + 'x'.repeat(35) } as const
    host.reply = 'progress\tenrol\ntransfer\t1700000000\t1000000\t600000\nresult\toffsite-done\n'
    await expect(runHostBackupJob(request, () => {}, stats)).resolves.toEqual({
      result: 'offsite-done',
      backups: [],
    })
    expect(stats).toHaveBeenCalledOnce()
    expect(stats).toHaveBeenCalledWith({ bytes: 1700000000, sent: 1000000, bytesPerSecond: 600000 })
    for (const line of [
      'username\tfixture-user',
      'password\tfixture-login',
      'transfer\t1000\t2000\t30',
      'transfer\t1000\t200\tfixture-login',
      'result\toffsite-done\tfixture-login',
    ]) {
      host.reply = `${line}\nresult\toffsite-done\n`
      await expect(runHostBackupJob(request, () => {}, stats)).rejects.toThrow()
    }
  })

  it('reads the USB drive list and refuses anything else', () => {
    expect(parseUsbDrives([`drive\t${drive}\t2048\t${folder}`])).toEqual([
      { id: drive, label: 'KINGSTON', folder, freeBytes: 2048 },
    ])
    for (const line of [
      `drive\t${drive}\t2048\t/media/school/KINGSTON`,
      `drive\t${drive}\t2048\tmedia/school/KINGSTON/lesson3-backups`,
      `drive\t${drive}\t-1\t${folder}`,
      `drive\tnot-an-id\t2048\t${folder}`,
      `drive\t${drive}\t2048\t${folder}\textra`,
      `drive\t${drive}\t2048\t/media/school/K\u0007/lesson3-backups`,
      `backup\t${drive}\t2048\t${folder}`,
    ]) {
      expect(() => parseUsbDrives([line])).toThrow()
    }
    const line = `drive\t${drive}\t1\t${folder}`
    expect(() => parseUsbDrives([line, line])).toThrow()
  })

  it('reads where setup is, with a suggestion only when a key is needed', () => {
    expect(
      parseSetupStatus([
        'state\tnew',
        'disk\t/var/lib/lesson3-backups',
        'schedule\ttimer',
        `password\t${words}`,
      ]),
    ).toEqual({
      state: 'new',
      disk: '/var/lib/lesson3-backups',
      schedule: 'timer',
      password: words,
    })
    expect(
      parseSetupStatus([
        'state\tresume',
        `chosen\tusb\t${folder}`,
        'schedule\tcron',
        'time\t02:00',
      ]),
    ).toEqual({
      state: 'resume',
      chosen: { kind: 'usb', place: folder },
      schedule: 'cron',
      time: '02:00',
    })
    expect(parseSetupStatus(['state\tdone', 'chosen\tnone', 'schedule\tsystem'])).toMatchObject({
      chosen: null,
    })
    // Setup finished while no page was open: the sheet step waits for the paper password.
    expect(parseSetupStatus(['state\tsheet', `chosen\tusb\t${folder}`, 'schedule\ttimer'])).toEqual(
      { state: 'sheet', chosen: { kind: 'usb', place: folder }, schedule: 'timer' },
    )
    // An online place set up earlier, named beside "No USB drive" while a drive can be chosen.
    expect(
      parseSetupStatus([
        'state\tnew',
        'online\tschool-cloud:lesson3',
        'schedule\tcron',
        `password\t${words}`,
      ]),
    ).toMatchObject({ online: 'school-cloud:lesson3' })
    for (const lines of [
      ['state\tnew', 'schedule\ttimer'],
      ['state\tresume', 'schedule\ttimer', `password\t${words}`],
      ['state\tnew', 'state\tnew', 'schedule\ttimer', `password\t${words}`],
      ['state\tdone', 'schedule\ttimer', 'time\t02:00'],
      ['state\tdone', 'schedule\tcron', 'time\t25:00'],
      ['state\tdone'],
      ['state\tdone', 'schedule\tcron', 'chosen\tusb\trelative/folder'],
      ['state\tdone', 'schedule\tcron', 'chosen\tnone\t/extra'],
      ['state\tdone', 'schedule\tcron', 'disk\t/var\tlib'],
      ['state\tdone', 'schedule\tcron', 'unknown\tx'],
      ['state\tnew', 'schedule\tcron', 'password\tone-two'],
      ['state\tsheet', 'schedule\tcron', `password\t${words}`],
      ['state\tnew', 'schedule\tcron', `password\t${words}`, `online\t${folder}`],
      ['state\tnew', 'schedule\tcron', `password\t${words}`, 'online\tno-colon'],
      ['state\tresume', 'schedule\tcron', 'chosen\tnone', 'online\tcloud:x'],
    ]) {
      expect(() => parseSetupStatus(lines)).toThrow()
    }
  })

  it('returns the setup status and drives from the host', async () => {
    host.reply = `state\tnew\nschedule\tcron\npassword\t${words}\nresult\tsetup-ready\n`
    await expect(runHostBackupJob({ job: 'setup-start' }, () => {})).resolves.toEqual({
      result: 'setup-ready',
      backups: [],
      setup: { state: 'new', schedule: 'cron', password: words },
    })
    expect(host.sent).toEqual(['setup-start\n'])
    host.reply = 'result\trecipient-missing\n'
    await expect(runHostBackupJob({ job: 'setup-start' }, () => {})).resolves.toEqual({
      result: 'recipient-missing',
      backups: [],
    })
    host.reply = `drive\t${drive}\t4096\t${folder}\nresult\tusb-listed\n`
    await expect(runHostBackupJob({ job: 'usb-list' }, () => {})).resolves.toMatchObject({
      result: 'usb-listed',
      drives: [{ id: drive, freeBytes: 4096 }],
    })
  })

  it('follows setup progress and accepts only setup results', async () => {
    const steps: string[] = []
    host.reply = 'progress\tkey\nprogress\tbackup\nprogress\tcheck\nresult\tset-up\n'
    const setup = { job: 'setup', drive: 'none', password: words, typed: words } as const
    await expect(runHostBackupJob(setup, (step) => steps.push(step))).resolves.toEqual({
      result: 'set-up',
      backups: [],
    })
    expect(steps).toEqual(['key', 'backup', 'check'])
    expect(host.sent).toEqual([`setup none\n${words}\n${words}\n`])
    for (const result of ['drive-in-use', 'drive-full', 'wrong-password']) {
      host.reply = `result\t${result}\n`
      await expect(runHostBackupJob(setup, () => {})).resolves.toEqual({ result, backups: [] })
    }
    for (const reply of [
      'result\tlisted\n',
      'result\tchecked\n',
      'progress\tverify\nresult\tset-up\n',
      `password\t${words}\nresult\tset-up\n`,
      'result\tset-up\nresult\tset-up\n',
      'result\tset-up',
      '',
    ]) {
      host.reply = reply
      await expect(runHostBackupJob(setup, () => {})).rejects.toThrow()
    }
    host.reply = `state\tdone\nresult\ttime-set\n`
    await expect(runHostBackupJob({ job: 'set-time', time: '01:00' }, () => {})).rejects.toThrow()
    host.reply = 'result\tset-up\n'
    await expect(runHostBackupJob({ job: 'usb-list' }, () => {})).rejects.toThrow()
  })

  it('reports the recovery sheet as shown, with no data and no progress', async () => {
    for (const result of ['set-up', 'refused']) {
      host.reply = `result\t${result}\n`
      await expect(runHostBackupJob({ job: 'sheet-shown' }, () => {})).resolves.toEqual({
        result,
        backups: [],
      })
    }
    expect(host.sent.at(-1)).toBe('sheet-shown\n')
    for (const reply of [
      'progress\tkey\nresult\tset-up\n',
      'state\tdone\nresult\tset-up\n',
      'result\tchecked\n',
    ]) {
      host.reply = reply
      await expect(runHostBackupJob({ job: 'sheet-shown' }, () => {})).rejects.toThrow()
    }
  })
})
