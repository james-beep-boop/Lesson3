/** The name of a presentation version in Manage, including drafts based on it. */
export function presentationVersionName(
  shortTitle: string | null | undefined,
  parent?: { lessonNumber?: number | null; title?: string | null },
): string {
  const title = shortTitle || parent?.title || 'Presentation'
  return parent?.lessonNumber != null ? `Lesson ${parent.lessonNumber} · ${title}` : title
}
