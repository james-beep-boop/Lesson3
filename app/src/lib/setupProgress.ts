export const SETUP_RECHECK_MS = 3 * 60_000

// Shows the share of teaching materials done, never a time estimate: early files are slow, so any
// time left guess would be far too long (issue 1338).
export function teachingMaterialsProgress(done: number, total: number) {
  if (done >= total) return 'Teaching materials ready'
  const percent = Math.floor((done * 100) / total)
  return `${done} of ${total} ${total === 1 ? 'item' : 'items'} prepared (${percent}%).`
}
