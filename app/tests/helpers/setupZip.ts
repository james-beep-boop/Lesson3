import JSZip from 'jszip'

import { pilotV2Release } from './pilotV2Fixture'
import { sha256 } from '../../src/ingest/lessonManifest'

export type SetupFixtureFile = { path: string; data: object | Buffer; kind: string }

export function setupZipFixture(files: SetupFixtureFile[], date: string, manifest = true) {
  const zip = new JSZip()
  const entries = Object.fromEntries(
    files.map(({ path, data, kind }) => {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))
      zip.file(path, bytes, { date: new Date(`${date}T12:00:00Z`) })
      return [path, { kind, sha256: sha256(bytes) }]
    }),
  )
  if (manifest) {
    zip.file(
      'LESSONS.json',
      JSON.stringify({
        format: 1,
        release: { id: `setup-${date}`, date },
        schemaVersion: '1.2.0',
        minProgram: '1.0',
        files: entries,
      }),
    )
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

export function setupReleaseFixture() {
  const release = pilotV2Release()
  const explanation = release.plan.FINAL_EXPLANATION
  return {
    ...release,
    plan: {
      ...release.plan,
      FINAL_EXPLANATION: {
        ...explanation,
        rubric: explanation.rubric.map((row) => ({
          ...row,
          belowExpectations: 'Needs more practice.',
        })),
      },
    },
  }
}
