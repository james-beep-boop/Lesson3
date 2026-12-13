import { readFileSync } from 'fs'
import { join } from 'path'

import { describe, expect, it } from 'vitest'

import { recoveryCommands, recoveryLink, shellWord } from '../../src/lib/recoverySheet'

const REPO_DIR = process.env.LESSON3_REPO_ROOT ?? join(__dirname, '..', '..', '..')

/** Reads one shell word the way bash does for the quoting shellWord makes. */
function unquote(word: string): string {
  let out = ''
  for (const part of word.match(/'[^']*'|\\'/g) ?? []) {
    out += part === "\\'" ? "'" : part.slice(1, -1)
  }
  expect(word).toBe((word.match(/'[^']*'|\\'/g) ?? []).join(''))
  return out
}

describe('recovery sheet commands', () => {
  // The path rule restore-db.sh applies to a live restore. Read from the script, so a change there
  // shows up here.
  const script = readFileSync(join(REPO_DIR, 'scripts', 'restore-db.sh'), 'utf8')
  const rule = script.match(/\[\[ "\$SOURCE_LABEL" =~ (\^\[[^\]]+\]\+\$) \]\]/)?.[1]

  it('gives a restore path the live restore accepts', () => {
    expect(rule, 'the live restore path rule in restore-db.sh').toBeTruthy()
    const { restore } = recoveryCommands('/media/school/SCHOOL BACKUP/lesson3-backups')
    const file = restore.match(/--local-file (\S+)/)?.[1]
    expect(file).toBe(`${recoveryLink}/daily/NEWEST-FILE.dump.age`)
    expect(new RegExp(rule!).test(file!)).toBe(true)
    expect(restore).toContain(`AGE_IDENTITY=${recoveryLink}/school-recovery-key.age `)
  })

  it('links every folder setup accepts, spaces and quotes included', () => {
    for (const folder of [
      '/media/school/SCHOOL BACKUP/lesson3-backups',
      '/media/school/KINGSTON/lesson3-backups',
      '/media/school/Drive 2 (x)+._-/lesson3-backups',
      "/media/school/it's here/lesson3-backups",
      '/var/lib/lesson3-backups',
    ]) {
      const { link } = recoveryCommands(folder)
      expect(link.startsWith('ln -sfn ')).toBe(true)
      expect(link.endsWith(` ${recoveryLink}`)).toBe(true)
      const word = link.slice('ln -sfn '.length, -` ${recoveryLink}`.length)
      expect(unquote(word)).toBe(folder)
      expect(word).toBe(shellWord(folder))
    }
  })
})
