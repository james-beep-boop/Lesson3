/**
 * How a presentation's slides are numbered and named: slide 1 is the first entry of `spec.slides`.
 * Apart from `model.ts`, so the discussion composers can load it without the whole deck schema.
 */
export const numberedSlide = (title: string, index: number) =>
  `${index + 1} · ${title.trim() || 'Untitled slide'}`

/**
 * The slide editor's list (`slideName`) for a stored presentation version, not an open form. Its
 * length is `slideCount`. Discussion posts name a slide by this number.
 */
export const storedSlideNames = (
  spec: { slides?: { title?: string | null }[] | null } | null | undefined,
): string[] => (spec?.slides ?? []).map((slide, index) => numberedSlide(slide.title ?? '', index))
