import type { BackupJobName, BackupJobResult, BackupProgress } from '../../lib/backupJobProtocol'

/** What each recorded job result means, in the Recent backup jobs list and the job screens. */
export const backupResultText: Record<BackupJobResult, string> = {
  incomplete: 'No result recorded.',
  disk: 'Backup done.',
  usb: 'Backup done. You can remove the drive now.',
  listed: 'Backups listed.',
  'list-partial': 'The online backups could not be listed.',
  checked: 'This backup restores correctly',
  refused: 'That backup is no longer available. Choose a backup again.',
  busy: 'A backup job is already running',
  'backup-failed': 'The backup did not finish. If you used a USB drive, leave it plugged in.',
  'list-failed': 'The server could not list the backups.',
  'check-failed': 'The check did not finish. Check the backup password and try again.',
  'key-missing': 'The school recovery key is missing or unreadable.',
  unavailable: 'The server could not confirm the result. Ask your technician to check.',
  'setup-ready': 'Backup setup opened.',
  'recipient-missing': 'The ARES recovery key is missing. Contact ARES.',
  'usb-listed': 'USB drives listed.',
  'usb-list-failed': 'The server could not look for USB drives.',
  'set-up': 'Backups are set up.',
  mismatch: 'The password typed back did not match. No key was made.',
  'wrong-password': 'That password does not open the school key saved earlier.',
  'drive-missing': 'The USB drive is not connected. Plug it in and try again.',
  'drive-read-only': 'The server cannot write to this USB drive.',
  'root-needed': 'The disk backup folder is missing. Ask your technician to see OPS.md.',
  'setup-failed': 
    'Setup stopped. Open setup again to carry on. If it stops again, ask your technician to check.',
  'time-set': 'Backup time saved.',
  'time-failed': 'The backup time could not be saved.',
  'drive-in-use': 'This USB drive holds the backups of another server.',
  'drive-full': 'This USB drive is nearly full.',
  'usb-earlier-key': 'The backups on this USB drive use this school’s earlier recovery key.',
  'usb-key-missing':
    'The backups on this USB drive use earlier keys. The locked school key is missing or unreadable.',
  'usb-no-recovery-key':
    'The locked school key is missing or unreadable. The server could not match ARES’s key to these USB backups. Contact ARES at MarkK@AresEducation.org.',
  'usb-keys-unverified': 'The server could not check which recovery keys these USB backups use.',
  'usb-ares-key-changed': 'The backups on this USB drive use a different ARES recovery key.',
  'usb-keys-conflict':
    'The recovery keys or installation marker on the USB drive do not match this setup. Ask your technician to check.',
  'disk-keys-conflict':
    'The backups on this server’s disk use other recovery keys, or the installation marker is different or missing. Ask your technician to check.',
  'setup-installation-changed':
    'The saved backup setup belongs to an earlier installation. Ask your technician to check it and keep its recovery key.',
  'remote-keys-conflict':
    'The online backup folder uses other recovery keys. Ask your technician to check.',
  'earlier-key-mismatch': 'The key that opened does not match the keys used for the USB backups.',
  'usb-move-failed':
    'The old backups could not be moved aside. Ask your technician to check, then open setup and press Carry on.',
}

/** The results that say a job a person asked for is finished; the rest are steps on the way or failures. */
const DONE: BackupJobResult[] = ['disk', 'usb', 'checked', 'set-up', 'time-set']

/** The green of a finished action for these messages, and nothing for the others. */
export const backupResultClass = (text: string) =>
  DONE.some((result) => backupResultText[result] === text) ? 'inline-success' : undefined

export const backupJobText: Record<BackupJobName, string> = {
  'backup-now': 'Back up now',
  list: 'List backups',
  check: 'Check a backup',
  'setup-start': 'Open backup setup',
  'usb-list': 'Look for USB drives',
  setup: 'Set up backups',
  'set-time': 'Change backup time',
  'sheet-shown': 'Show the recovery sheet',
}

export const backupProgressText: Record<BackupProgress, string> = {
  backup: 'Making the backup…',
  verify: 'Checking the copy on the USB drive…',
  remove: 'Getting the USB drive ready to remove…',
  check: 'Restoring into a test copy…',
  key: 'Making the school recovery key…',
  enrol: 'Connecting to Kenya Lessons…',
}
