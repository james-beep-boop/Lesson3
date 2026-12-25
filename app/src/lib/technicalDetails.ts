/**
 * A message can end with technical details for a technician, after this marker. The upload report
 * shows the plain part and keeps the rest behind **Show details**.
 */
export const TECHNICAL_DETAILS = 'Technical details:'

export function splitTechnicalDetails(text: string) {
  const at = text.indexOf(TECHNICAL_DETAILS)
  if (at < 0) return { plain: text }
  return {
    plain: text.slice(0, at).trim(),
    technical: text.slice(at + TECHNICAL_DETAILS.length).trim(),
  }
}
