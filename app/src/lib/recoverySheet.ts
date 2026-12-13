/**
 * The commands printed on the recovery sheet (#829). A live restore takes only letters, digits and
 * `. _ / @ + -` in the backup's path (scripts/restore-db.sh), but a USB drive's folder may hold
 * spaces ("SCHOOL BACKUP"). A short link names the backup folder, whatever it is called, and the
 * restore reads through it. The terminal sheet in scripts/setup-school-backups.sh prints the same.
 */
export const recoveryLink = '/tmp/lesson3-backups'

/** One shell word for any text: single quotes, with each `'` closed, escaped and reopened. */
export const shellWord = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export function recoveryCommands(folder: string) {
  return {
    link: `ln -sfn ${shellWord(folder)} ${recoveryLink}`,
    restore:
      `AGE_IDENTITY=${recoveryLink}/school-recovery-key.age scripts/restore-db.sh ` +
      `--local-file ${recoveryLink}/daily/NEWEST-FILE.dump.age --into lesson3 --force-prod`,
  }
}
