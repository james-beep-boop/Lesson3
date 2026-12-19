/**
 * Pins `editVersionHref` to the exact strings the screens wrote by hand before it existed, one case
 * per call shape in use (Continue editing, Edit, the candidate list, Your drafts, the deck link). A
 * change here would change a link a reader can see, so each expected value is the old literal.
 */
import { describe, it, expect } from 'vitest'

import { editVersionHref } from '../../src/lib/editVersionHref.js'

describe('editVersionHref', () => {
  it('defaults to lesson-plan versions and asks for edit intent', () => {
    // Edit on the lesson page, and Continue editing when the collection is not known.
    expect(editVersionHref({ versionId: 12 })).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1',
    )
    expect(editVersionHref({ collection: null, versionId: 12 })).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1',
    )
  })

  it('uses the collection it is given, for a deck version', () => {
    expect(editVersionHref({ collection: 'deck-versions', versionId: 7 })).toBe(
      '/admin/collections/deck-versions/7?edit=1',
    )
  })

  it('leaves out edit intent when editing is not wanted', () => {
    // The candidate list: a row whose subject-grade access was revoked opens to read.
    expect(editVersionHref({ versionId: 12, edit: false })).toBe(
      '/admin/collections/lesson-bundle-versions/12',
    )
  })

  it('appends the lesson as given, keeping its digits exactly', () => {
    // EditActions carries the reader's lesson from the `#lesson-<n>` hash as a string.
    expect(editVersionHref({ versionId: 12, lesson: '4' })).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1&lesson=4',
    )
    expect(editVersionHref({ versionId: 12, lesson: '007' })).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1&lesson=007',
    )
    // No hash match: no lesson parameter at all.
    expect(editVersionHref({ versionId: 12, lesson: undefined })).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1',
    )
  })

  it('appends the plan version after edit intent for the deck link', () => {
    expect(editVersionHref({ collection: 'deck-versions', versionId: 7, planVersion: 3 })).toBe(
      '/admin/collections/deck-versions/7?edit=1&planVersion=3',
    )
  })

  it('opens Combine with the other version named and no edit intent', () => {
    // NewerAresPrompt: "Combine them?" on a version based on an older ARES release.
    expect(editVersionHref({ versionId: 12, edit: false, combineWith: 7 })).toBe(
      '/admin/collections/lesson-bundle-versions/12?combineWith=7',
    )
    // CombineVersions "Continue in editor" and LessonControls "Combine with <draft>": the same shape.
    expect(editVersionHref({ versionId: 5, edit: false, combineWith: 9 })).toBe(
      '/admin/collections/lesson-bundle-versions/5?combineWith=9',
    )
  })

  it('puts combineWith after edit intent when both are given', () => {
    expect(editVersionHref({ versionId: 12, combineWith: 7 })).toBe(
      '/admin/collections/lesson-bundle-versions/12?edit=1&combineWith=7',
    )
  })

  it('keeps the plan version and no edit intent for a presentation switch or exit link', () => {
    // LessonControls: the presentation switcher and the restore prompt's exit link. Lesson plans
    // have no plan version, so the link is the bare version path.
    expect(
      editVersionHref({ collection: 'deck-versions', versionId: 9, edit: false, planVersion: 3 }),
    ).toBe('/admin/collections/deck-versions/9?planVersion=3')
    expect(
      editVersionHref({
        collection: 'lesson-bundle-versions',
        versionId: 12,
        edit: false,
        planVersion: undefined,
      }),
    ).toBe('/admin/collections/lesson-bundle-versions/12')
  })
})
