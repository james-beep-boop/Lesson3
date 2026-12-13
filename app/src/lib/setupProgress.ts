export function teachingMaterialsProgress(done: number, total: number, elapsedMs: number) {
  if (done >= total) return 'Teaching materials ready'
  const minutes = Math.max(
    1,
    Math.ceil(((elapsedMs / Math.max(1, done)) * (total - done)) / 60_000),
  )
  const left =
    done === 0
      ? 'Estimating time left…'
      : minutes >= 60
        ? `About ${Math.ceil(minutes / 60)} ${minutes <= 60 ? 'hour' : 'hours'} left.`
        : `About ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} left.`
  return `${done} of ${total} lesson plans and presentations done. ${left}`
}
