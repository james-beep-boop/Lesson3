import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

import { parseSetupBody } from '../../src/endpoints/schoolSetup'

// Runs scripts/bench-web-upload.mjs against a fresh database, as a stub of the server. The stub
// refuses import while the subject and grade are unapproved, as ingest does, and it needs select and
// import to send the choices that the check was made with.

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

type Call = { action: string; status: number; choices?: string | null }
type Taxonomy = { subject: string; grade: number }

// Biology Grade 10 is what the synthetic grade needs, and a fresh database does not have it yet.
const needed: Taxonomy = { subject: 'Biology', grade: 10 }

it('approves the subject and grade the grade needs before it checks, selects and imports', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bench-web-upload-'))
  try {
    const zipPath = path.join(dir, 'grade.zip')
    await writeFile(zipPath, 'not a real ZIP: the stub never reads it')
    vi.stubEnv('BENCH_ZIP', zipPath)
    vi.stubEnv('BENCH_PASSWORD', 'bench-test-password')
    const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const calls: Call[] = []
    // The latest check, as the server keeps it.
    let latest: { token: string; choices: string | null; taxonomyDecided: boolean } | undefined
    let imported = false
    let checks = 0
    const approves = (taxonomy: Taxonomy[] | undefined) =>
      taxonomy?.some(
        ({ subject, grade }) => subject === needed.subject && grade === needed.grade,
      ) ?? false
    const report = () => ({
      rows: [{ id: '1', file: 'Biology/unit.json', status: 'new' }],
      missing: latest?.taxonomyDecided
        ? []
        : [{ ...needed, newSubject: true, similarTo: [], files: ['Biology/unit.json'] }],
      taxonomyDecided: latest?.taxonomyDecided ?? false,
      checkToken: latest?.token,
      ...(imported ? { imported: ['1'] } : {}),
    })

    const fetch = vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
      const { pathname, searchParams } = new URL(url)
      if (pathname === '/api/users/first-register') {
        // The server's own check, so a field the setup form now requires (issue 897) is sent.
        parseSetupBody(JSON.parse(String(init?.body)))
        calls.push({ action: 'first-register', status: 200 })
        return Response.json(
          { user: { roles: ['siteAdmin'] } },
          { headers: { 'set-cookie': 'payload-token=bench; Path=/' } },
        )
      }
      if (init?.method !== 'POST') {
        expect(searchParams.get('uploadId')).toBe('upload-1')
        calls.push({ action: 'status', status: 200 })
        return Response.json({ state: 'done', report: report() })
      }
      const form = init.body!
      const action = String(form.get('action'))
      // A missing choices field means the defaults, as the server reads it.
      const choices = form.get('choices')?.toString() ?? null
      if (action === 'start-zip') {
        calls.push({ action, status: 200 })
        return Response.json({ id: 'upload-1' })
      }
      if (action === 'zip-part') {
        calls.push({ action, status: 204 })
        return new Response(null, { status: 204 })
      }
      if (action === 'check') {
        checks++
        const taxonomy = choices
          ? (JSON.parse(choices).taxonomy as Taxonomy[] | undefined)
          : undefined
        latest = { token: `token-${checks}`, choices, taxonomyDecided: approves(taxonomy) }
        calls.push({ action, status: 202, choices })
        return Response.json({ uploadId: 'upload-1' }, { status: 202 })
      }
      const current = latest
      const matchesLatest =
        current !== undefined &&
        form.get('checkToken') === current.token &&
        choices === current.choices
      if (action === 'select') {
        calls.push({ action, status: matchesLatest ? 200 : 409, choices })
        if (!matchesLatest) return new Response('stale', { status: 409 })
        return Response.json({ confirmToken: `confirm:${current.token}:${choices}` })
      }
      if (action === 'import') {
        const accepted =
          matchesLatest &&
          current.taxonomyDecided &&
          form.get('confirmToken') === `confirm:${current.token}:${choices}`
        calls.push({ action, status: accepted ? 202 : 409, choices })
        if (!accepted) return new Response('stale', { status: 409 })
        imported = true
        return Response.json({ uploadId: 'upload-1' }, { status: 202 })
      }
      throw new Error(`Unexpected action ${action}`)
    })
    vi.stubGlobal('fetch', fetch)

    // The script runs when it is imported. It resolves once the import has been received.
    await import(fileURLToPath(new URL('../../scripts/bench-web-upload.mjs', import.meta.url)))

    expect(calls.map(({ action }) => action)).toEqual([
      'first-register',
      'start-zip',
      'zip-part',
      'check',
      'status',
      'check',
      'status',
      'select',
      'import',
      'status',
    ])
    const [first, approving] = calls.filter(({ action }) => action === 'check')
    expect(JSON.parse(first.choices!).taxonomy).toBeUndefined()
    expect(JSON.parse(approving.choices!).taxonomy).toEqual([needed])
    expect(
      calls
        .filter(({ action }) => action === 'select' || action === 'import')
        .map((c) => c.choices),
    ).toEqual([approving.choices, approving.choices])
    expect(printed).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(printed.mock.calls[0][0]))).toMatchObject({ files: 1 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

// scripts/bench-full-grade.sh sets up the administrator itself when it skips the web upload. Its
// request must carry everything the setup form requires, Offline or Online included (issue 897).
it('bench-full-grade.sh sends a complete setup request', () => {
  const script = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/bench-full-grade.sh'),
    'utf8',
  )
  const body = script
    .split("/api/users/first-register'")[1]
    ?.split('body: JSON.stringify(')[1]
    ?.split('}),')[0]
  expect(body).toBeDefined()
  // `key: 'text'`, `key: false`, or a variable (`email,` or `passwordAgain: password,`), which
  // the script fills at run time; a stand-in password takes its place here.
  const value = (raw = ''): unknown =>
    /^'.*'$/.test(raw)
      ? raw.slice(1, -1)
      : raw === 'false' || raw === 'true'
        ? raw === 'true'
        : 'School setup password!'
  const fields = Object.fromEntries(
    [...body!.matchAll(/^\s*(\w+)(?::\s*([^,]+))?,$/gm)].map(([, key, raw]) => [key, value(raw)]),
  )
  expect(() => parseSetupBody({ ...fields, email: 'benchmark@local.test' })).not.toThrow()
  expect(fields.onlineSchool).toBe(false)
})
