import { describe, expect, it } from 'vitest'
import { parseBackupJob, parseBackupList } from '../../src/lib/backupJobProtocol'
import { createBackupJobSlot } from '../../src/lib/backupJobs'

const old = 'disk/daily/lesson3-20261130T220000Z.dump.age'
const newest = 'usb/monthly/lesson3-20261201T020000Z-monthly.dump.age'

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
    ]) {
      expect(() => parseBackupList([line])).toThrow()
    }
    const valid = `backup\t${old}\t26`
    expect(() => parseBackupList([valid, valid])).toThrow()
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
    const slot = createBackupJobSlot()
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
