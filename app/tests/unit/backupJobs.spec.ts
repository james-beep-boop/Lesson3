import type { PayloadRequest } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupJobsEndpoints } from '../../src/endpoints/backupJobs'
import {
  backupDate,
  backupJobFrame,
  parseBackupJob,
  parseBackupList,
} from '../../src/lib/backupJobProtocol'
import * as host from '../../src/lib/backupJobs'
import * as restoreControl from '../../src/lib/restoreControl'

const old = 'disk/daily/lesson3-20261130T220000Z.dump.age'
const newest = 'usb/monthly/lesson3-20261201T020000Z-monthly.dump.age'
const oldUsb = newest.replace('usb/', 'usb-0123456789abcdef/')

describe('browser backup jobs', () => {
  it('sorts and decodes choices by the archive timestamp', () => {
    expect(parseBackupList([`backup\t${old}\t5`, `backup\t${newest}\t72000`])).toEqual([
      {
        id: newest,
        place: 'usb',
        stream: 'monthly',
        at: '2026-12-01T02:00:00.000Z',
        bytes: 72000,
      },
      {
        id: old,
        place: 'disk',
        stream: 'daily',
        at: '2026-11-30T22:00:00.000Z',
        bytes: 5,
      },
    ])
  })

  it('refuses duplicate or malformed rows', () => {
    for (const line of [
      `backup\t${old}\t0`,
      `backup\t${old}\t1\textra`,
      `backup\t${old.replace('1130', '1131')}\t1`,
      `backup\t${old.replace('daily/', '../')}\t1`,
      `backup\t${old.replace('disk/', '/tmp/')}\t1`,
      `backup\t${old}\t1e9`,
      `backup\t${old}\t1\tSCHOOL BACKUP\tother`,
      `backup\t${oldUsb}\t1`,
      `backup\t${oldUsb}\t1\t/media/SCHOOL\tother`,
      `backup\t${oldUsb}\t1\tSCHOOL BACKUP\tunverified`,
    ]) {
      expect(() => parseBackupList([line])).toThrow()
    }
    const valid = `backup\t${old}\t26`
    expect(() => parseBackupList([valid, valid])).toThrow()
  })

  it('decodes USB labels and origins without sending either back to the host', () => {
    const [choice] = parseBackupList([`backup\t${oldUsb}\t7\tSCHOOL BACKUP\tother`])
    expect(choice).toMatchObject({
      id: oldUsb,
      place: 'usb',
      drive: { label: 'SCHOOL BACKUP', fromAnotherServer: true },
    })
    const request = { job: 'check', id: choice.id, password: 'fixture only' } as const
    expect(parseBackupJob(request)).toEqual(request)
    expect(backupJobFrame(request)).toBe(`check ${oldUsb}\nfixture only\n`)
  })

  it('keeps an unknown USB origin distinct from a known installation', () => {
    const [unknown, same] = ['unknown', 'same'].map(
      (origin) => parseBackupList([`backup\t${oldUsb}\t7\tSCHOOL BACKUP\t${origin}`])[0],
    )
    expect(unknown.drive).toEqual({
      label: 'SCHOOL BACKUP',
      fromAnotherServer: false,
      originUnknown: true,
    })
    expect(same.drive).toEqual({ label: 'SCHOOL BACKUP', fromAnotherServer: false })
  })

  it('uses the date of the first timestamp when a backup label also contains a timestamp', () => {
    const id = 'disk/premigrate/lesson3-20261211T230000Z-prerestore-undo-20261130T220000Z.dump.age'
    expect(backupDate(id)).toBe('2026-12-12')
    expect(backupDate(id, 'utc')).toBe('2026-12-11')
    expect(parseBackupList([`backup\t${id}\t42`])[0].at).toBe('2026-12-11T23:00:00.000Z')
  })

  it.each([
    ['20261212T205959Z', '2026-12-12'],
    ['20261212T210000Z', '2026-12-13'],
    ['20261231T223000Z', '2027-01-01'],
  ])('uses the Kenya date for a backup taken at %s', (timestamp, expected) => {
    expect(backupDate(`usb/weekly/lesson3-${timestamp}-weekly.dump.age`)).toBe(expected)
  })

  it('uses a fixed restore frame with actor data added by the server', () => {
    const request = {
      job: 'restore',
      id: old,
      typed: '2026-11-30',
      password: 'fixture only',
    } as const
    const runId = 'f'.repeat(32)
    expect(parseBackupJob(request)).toEqual(request)
    expect(parseBackupJob({ ...request, actorId: 12 })).toBeNull()
    expect(backupJobFrame({ ...request, runId, actorId: 12, actorHex: '416461' })).toBe(
      `restore ${old} ${runId} 12 416461\nfixture only\n2026-11-30\n`,
    )
    expect(parseBackupJob({ job: 'undo', journal: runId, typed: 'undo\n' })).toBeNull()
    expect(parseBackupJob({ job: 'resume', journal: runId + '\n' })).toBeNull()
  })

  it('only accepts the fixed request fields and a single-line password', () => {
    const valid = { job: 'check', id: old, password: 'a phrase with spaces ' }
    expect(parseBackupJob(valid)).toEqual(valid)
    for (const body of [
      { job: 'rm' },
      { job: 'backup-now', path: '/tmp' },
      { ...valid, path: '/tmp' },
      { ...valid, id: old + '\n' },
      { ...valid, password: 'line\nnext' },
      { ...valid, password: '\x00' },
      { ...valid, password: 'é'.repeat(513) },
    ]) {
      expect(parseBackupJob(body)).toBeNull()
    }
  })

  it('holds one job at a time and a previous job cannot release a new one', () => {
    const slot = host.createBackupJobSlot()
    const first = slot.acquire()!
    expect(slot.active).toBe(first.state)
    expect(slot.acquire()).toBeNull()
    first.release()
    const second = slot.acquire()!
    first.release()
    expect(slot.acquire()).toBeNull()
    second.release()
    expect(slot.active).toBeUndefined()
  })
})

describe('recent restore after the app restarts', () => {
  const id = 'a'.repeat(32)
  const incomplete = {
    journal: { id, state: 'starting', backupDate: '2026-11-30', undoUntil: null, canUndo: false },
    receipt: {
      id,
      job: 'restore',
      target: old,
      actorId: 1,
      actor: 'School administrator',
      at: '2026-11-30T22:00:00Z',
      result: 'incomplete',
    },
  } satisfies restoreControl.RestoreControl

  const recent = async () => {
    vi.stubEnv('BACKUP_BROWSER_CONTROL', '1')
    const response = await backupJobsEndpoints[0]!.handler({
      user: { collection: 'users', roles: ['siteAdmin'] },
      context: {},
      payload: {
        find: async () => ({ docs: [] }),
        findGlobal: async () => ({ features: { onlineSchool: false } }),
        logger: { error: () => {} },
      },
    } as unknown as PayloadRequest)
    expect(response.status).toBe(200)
    const data = await response.json()
    expect(data.active).toBeUndefined()
    return data.restore
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('continues polling for a host job that is still running after the app restart', async () => {
    vi.spyOn(restoreControl, 'readRestoreControl').mockResolvedValue(incomplete)
    const socket = vi
      .spyOn(host, 'runHostBackupJob')
      .mockResolvedValue({ result: 'busy', backups: [] })
    expect(await recent()).toMatchObject({ ...incomplete, running: true })
    expect(socket).toHaveBeenCalledWith({ job: 'status' }, expect.any(Function))
  })

  it('reports an interruption when the host is idle and the incomplete receipt remains', async () => {
    vi.spyOn(restoreControl, 'readRestoreControl').mockResolvedValue(incomplete)
    vi.spyOn(host, 'runHostBackupJob').mockResolvedValue({ result: 'status-ready', backups: [] })
    expect(await recent()).toMatchObject({ ...incomplete, running: false })
  })

  it('keeps checking when the host lock status is unavailable', async () => {
    vi.spyOn(restoreControl, 'readRestoreControl').mockResolvedValue(incomplete)
    vi.spyOn(host, 'runHostBackupJob').mockRejectedValue(new Error('fixture socket unavailable'))
    expect(await recent()).toMatchObject({ ...incomplete, running: true, statusUnavailable: true })
  })

  it('reads the final result if the job finishes before the host reports idle', async () => {
    const finished = {
      journal: { ...incomplete.journal, state: 'provisional' },
      receipt: { ...incomplete.receipt, result: 'restore-finished' },
    } satisfies restoreControl.RestoreControl
    vi.spyOn(restoreControl, 'readRestoreControl')
      .mockResolvedValueOnce(incomplete)
      .mockResolvedValueOnce(finished)
    vi.spyOn(host, 'runHostBackupJob').mockResolvedValue({ result: 'status-ready', backups: [] })
    expect(await recent()).toEqual(finished)
  })
})
