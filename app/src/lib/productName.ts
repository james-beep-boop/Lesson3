/**
 * The product name as people see it: page titles, sign-in pages, emails, messages and the Guide.
 *
 * This is the only place under `app/src` where the words are typed out (a unit test enforces it).
 * A rename is a change here and a signed release, not a settings change.
 */
export const PRODUCT_NAME = 'Maandalio'

/** A page's browser tab title. The layout's `title.template` is this rule applied to `%s`. */
export const pageTitle = (page: string) => `${page} · ${PRODUCT_NAME}`
