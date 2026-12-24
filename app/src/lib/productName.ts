import { headingSlug } from './headingSlug'

/**
 * The names people see: page titles, sign-in pages, emails, messages and the Guide.
 *
 * This is the only place under `app/src` where the words are typed out (a unit test enforces it).
 * A rename is a change here and a signed release, not a settings change.
 */
export const PRODUCT_NAME = 'Content Manager'

/** Mark's classroom app, on the same school server. */
export const CLASSROOM_APP_NAME = 'Classroom Navigator'

/** The two apps together. Shown only as the email sender and in one sentence of the Guide. */
export const SUITE_NAME = 'Boresha Learning'

/** Starts the names of the files people download, such as the usage counts. */
export const PRODUCT_FILE_PREFIX = headingSlug(PRODUCT_NAME)

/** The Technician guide's "Update <name>" section: its id is made from that heading in docs/OPS.md. */
export const UPDATE_GUIDE_SECTION = headingSlug(`Update ${PRODUCT_NAME}`)

/** A page's browser tab title. The layout's `title.template` is this rule applied to `%s`. */
export const pageTitle = (page: string) => `${page} · ${PRODUCT_NAME}`
