import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkQuota, davPath, enrolment, moveDestination, passwordHash, validLogin } from './protocol.mjs'

const id = 'de4f5610-6c61-4835-9d30-411e506e4026'
const other = 'dcff1ec6-163a-43a2-b00b-055c33f6aa4f'
const url = `/dav/${id}/`

test('enrolment canonicalizes IDs and codes, and rejects bad metadata', () => {
  const school = { installationId: id.toUpperCase(), schoolName: ' A School ', schoolCode: 'ares-s0123' }
  assert.deepEqual(enrolment(school), { installationId: id, schoolName: 'A School', schoolCode: 'ARES-S0123' })
  for (const bad of [null, {}, { ...school, installationId: '../' }, { ...school, schoolName: 'A\tB' }, { ...school, schoolCode: '0123' }, { ...school, password: 'unexpected' }]) {
    assert.throws(() => enrolment(bad), { status: 400 })
  }
})

test('DAV accepts canonical school paths and rejects ambiguous or traversing components', () => {
  assert.deepEqual(davPath(url + 'daily/test%20file.age').segments, ['daily', 'test file.age'])
  for (const bad of ['../other', '%2e%2e/other', '%252e%252e/other', 'a%2fb', 'a%5cb', 'a%00b', '%', 'x//y']) {
    assert.throws(() => davPath(url + bad), { status: 400 })
  }
  assert.throws(() => davPath('/dav/.state/accounts'), { status: 404 })
  for (const key of ['school-recovery-key.age', '.school-recovery-key.age.staged', 'daily/SCHOOL-RECOVERY-KEY.age.rclone_chunk.001']) {
    assert.throws(() => davPath(url + key), { status: 403 })
  }
})

test('MOVE destination must be inside the same school and on the same host', () => {
  const host = 'backups.example.test'
  assert.equal(moveDestination(`https://${host}${url}done`, host, id).url, url + 'done')
  assert.throws(() => moveDestination(`/dav/${other}/file`, host, id), { status: 403 })
  assert.throws(() => moveDestination(url, host, id), { status: 403 })
  assert.throws(() => moveDestination('https://elsewhere.test' + url + 'file', host, id), { status: 403 })
  assert.throws(() => moveDestination(`https://${host}${url}%2E%2E/${other}/file`, host, id), { status: 400 })
})

test('the generated htpasswd entry validates only its own credential', () => {
  const line = `school:{SHA}${passwordHash('test credential')}\n`
  const auth = (user, password) => 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  assert.equal(validLogin(auth('school', 'test credential'), line), true)
  assert.equal(validLogin(auth('school', 'wrong credential'), line), false)
  assert.equal(validLogin(auth('other', 'test credential'), line), false)
  assert.equal(validLogin(auth('school', 'test credential'), undefined), false)
})

test('quota includes existing pieces and permits a replacement within the cap', () => {
  checkQuota(80, 5, 25, 100)
  assert.throws(() => checkQuota(80, 0, 25, 100), { status: 507 })
  assert.throws(() => checkQuota(100, 5, 6, 100), { status: 507 })
})
