/**
 * Manage accordion — the URL⇄open-state projection (`components/Manage/panelState.ts`, D7a).
 *
 * These are the rules a browser test cannot pin cheaply: what a stale or hostile `?open=` does, that
 * serialisation is stable, and that the initial-open decision is the one the design records rather
 * than whatever `useState` an implementer typed. The DOM behaviour they underwrite is asserted in
 * `tests/e2e/manage.e2e.spec.ts`.
 *
 * ⚑ This file also owns PR 1's half of the cross-panel-jump contract. §7 assigned PR 1 an E2E
 * assertion that "a jump adds exactly one history entry", but the only jump D7a specifies is
 * Users → Roles & Access, and the Users panel does not exist until PR 2b — so PR 1 cannot honestly
 * drive that in a browser without inventing a transitional affordance. The serialisation half is
 * pinned here; the history-entry half belongs to 2b, where the jump becomes real.
 */
import { SITE_STEPS, manageStepHref } from '../../src/lib/gettingStarted'
import { describe, it, expect } from 'vitest'

import {
  PANEL_IDS,
  initialOpen,
  parentOf,
  parseOpen,
  resolveServerPanelState,
  serialiseOpen,
  withAncestors,
  withoutDescendants,
} from '../../src/components/Manage/panelState'

/**
 * Everything a Site Admin's page can render, which is the widest `available` in the product.
 *
 * ⚑ DERIVED FROM `PANEL_IDS`, NOT RETYPED. This was a hand-written list, and hand-written lists of a
 * closed vocabulary drift: it had already lost `system` / `system.deployment` — Site-Admin-only panels
 * that ARE in `PANEL_IDS` — so the doc comment above claimed "everything" while the fixture omitted
 * two. It also had to be edited by hand for the 2026-08-27 `versions` → `plans.versions` rename, which
 * is exactly the kind of edit a grep for the old id can miss (that rename took three gate runs, one of
 * them lost to the id surviving inside a regex).
 *
 * Deriving it means a new panel joins this fixture the day it joins the vocabulary.
 */
const SITE_ADMIN: readonly string[] = PANEL_IDS

describe('parentOf', () => {
  it('reads the one level of nesting the grammar allows', () => {
    expect(parentOf('plans')).toBeNull()
    expect(parentOf('plans.repair')).toBe('plans')
  })

  it('gives the boxes that were inside Users and System no parent (issue 1142)', () => {
    expect(parentOf('users.access')).toBeNull()
    expect(parentOf('system.backups')).toBeNull()
  })
})

/** `PANEL_IDS` as it was before the five headings (main cdd8ea5). A URL contract, so never edited. */
const IDS_BEFORE_1142 = [
  'users',
  'users.accounts',
  'users.import-teachers',
  'users.access',
  'curriculum',
  'usage',
  'plans',
  'plans.mine',
  'plans.drafts',
  'plans.delete',
  'plans.versions',
  'plans.repair',
  'presentations',
  'presentations.mine',
  'presentations.drafts',
  'presentations.delete',
  'presentations.versions',
  'presentations.repair',
  'other-files',
  'other-files.unlinked',
  'other-files.duplicates',
  'other-files.find',
  'upload',
  'recently-deleted',
  'replaced',
  'system',
  'system.features',
  'system.term-dates',
  'system.deployment',
  'system.backups',
  'system.update',
]
const NOBODY_WAITING = PANEL_IDS.filter((id) => id !== 'users.waiting')

describe('bookmarks from before the five headings (issue 1142)', () => {
  const opensBox: Record<string, string> = { users: 'users.accounts', system: 'system.features' }

  it.each(IDS_BEFORE_1142)('?open=%s still opens its box', (id) => {
    const box = opensBox[id] ?? id
    expect(parseOpen(`?open=${id}`, NOBODY_WAITING)).toContain(box)
    // The form the old page left in the address bar named the parent as well.
    const parent = id.split('.')[0]
    expect(parseOpen(`?open=${parent},${id}`, NOBODY_WAITING)).toEqual(
      parentOf(id) ? [parent, id] : [box],
    )
  })

  it.each(IDS_BEFORE_1142)('?at= for the title of %s still lands on its box', (id) => {
    const at = `panel-${id.replace('.', '-')}`
    expect(resolveServerPanelState({ open: id, at }, NOBODY_WAITING)).toMatchObject({
      at: `panel-${(opensBox[id] ?? id).replace('.', '-')}`,
      open: expect.arrayContaining([opensBox[id] ?? id]),
    })
  })

  it('an old parent opens the first of its boxes this person has', () => {
    expect(parseOpen('?open=users', PANEL_IDS)).toEqual(['users.waiting'])
    expect(parseOpen('?open=users', ['users.access', 'plans'])).toEqual(['users.access'])
    // They named a box this person does not have, so the parent decides.
    expect(parseOpen('?open=users,users.accounts', ['users.access', 'plans'])).toEqual([
      'users.access',
    ])
  })

  it('an old parent this person has none of opens nothing and jumps nowhere', () => {
    expect(
      resolveServerPanelState({ open: 'system', at: 'panel-system' }, ['users.access', 'plans']),
    ).toEqual({ open: [], at: null })
  })
})

describe('parseOpen', () => {
  it('keeps ids that are both known and available', () => {
    expect(parseOpen('?open=plans,plans.versions', SITE_ADMIN)).toEqual(['plans', 'plans.versions'])
  })

  it('opens the update box from its deep link', () => {
    expect(resolveServerPanelState({ open: 'system.update' }, PANEL_IDS)).toEqual({
      open: ['system.update'],
      at: null,
    })
  })

  it('opens Usage from a deep link only when Usage is available', () => {
    expect(parseOpen('?open=usage', SITE_ADMIN)).toEqual(['usage'])
    expect(parseOpen('?open=usage', ['plans', 'plans.mine'])).toEqual([])
  })

  it('drops ids that are not in the closed vocabulary', () => {
    expect(parseOpen('?open=plans,nonsense', SITE_ADMIN)).toEqual(['plans'])
  })

  it('drops ids the CALLER cannot see, even though they are valid ids', () => {
    // The Subject Admin case: `curriculum` is a real panel, just not one this page rendered. It must
    // vanish silently — an error or an empty panel would tell them something was withheld. Their own
    // panel still opens.
    expect(parseOpen('?open=curriculum,users.access', ['users.access', 'plans.versions'])).toEqual([
      'users.access',
    ])
  })

  /**
   * ⚑ A RETIRED id, which is a different case from an unknown one and from an inaccessible one — and
   * the only one of the three that a REAL bookmark can hit. The vocabulary is a URL contract, and this
   * is what retiring an entry in it is supposed to feel like from the outside: a normal Manage page
   * with nothing opened, not an error and not a resurrected panel.
   *
   * ⚑ THE IDS HERE CHANGED ON 2026-08-18 and again on 2026-10-16 — worth naming each generation
   * because the tempting "fix" for a broken old link is to re-add the id it names.
   *   Round one: `curriculum` shipped as a holding-pen panel and PR 3 dissolved it into `subjects` +
   *     `subject-grades`.
   *   Round two: the four-box regrouping retired those two (`curriculum.subjects` /
   *     `curriculum.subject-grades`) along with top-level `access`.
   *   Round three: the unified matrix (SubjectsAndGradesPanel) retired `curriculum.subjects` and
   *     `curriculum.subject-grades`; `curriculum` itself remains as a leaf.
   */
  it('drops a RETIRED id, so an old bookmark degrades instead of erroring', () => {
    expect(parseOpen('?open=subjects', SITE_ADMIN)).toEqual([])
    expect(parseOpen('?open=subject-grades', SITE_ADMIN)).toEqual([])
    expect(parseOpen('?open=access,plans', SITE_ADMIN)).toEqual(['plans'])
    expect(parseOpen('?open=curriculum.subjects', SITE_ADMIN)).toEqual([])
    expect(parseOpen('?open=curriculum.subject-grades', SITE_ADMIN)).toEqual([])
  })

  /**
   * ⚑ AND THE OTHER HALF OF THAT CHANGE, which is not a retirement: `curriculum` came BACK as the
   * group whose children are what it originally dissolved into, so that ancient bookmark resolves again.
   *
   * This is pinned rather than left to inference because the file it guards spent two months telling
   * the next reader not to re-add `curriculum`. That prohibition was about resurrecting a panel the
   * product no longer had; the product has one again.
   */
  it('re-uses `curriculum`, deliberately', () => {
    expect(parseOpen('?open=curriculum', SITE_ADMIN)).toEqual(['curriculum'])
  })

  it('is order-stable, so a parsed value re-serialises to itself', () => {
    // Otherwise `?open=plans,access` and `?open=access,plans` would keep rewriting each other's URL.
    expect(parseOpen('?open=plans.versions,plans', SITE_ADMIN)).toEqual(
      parseOpen('?open=plans,plans.versions', SITE_ADMIN),
    )
  })

  it('tolerates whitespace, empty entries and a missing parameter', () => {
    expect(parseOpen('?open= plans.versions , ,plans ', SITE_ADMIN)).toEqual([
      'plans',
      'plans.versions',
    ])
    expect(parseOpen('', SITE_ADMIN)).toEqual([])
    expect(parseOpen('?other=1', SITE_ADMIN)).toEqual([])
  })

  it('opens the ancestors of anything nested, without being asked', () => {
    // The ancestor step lives INSIDE parseOpen rather than at its call sites, so a third caller
    // cannot forget it. Forgetting it fails silently: a child rendered inside a hidden parent shows
    // nothing while the URL still claims it is open.
    expect(parseOpen('?open=plans.delete', SITE_ADMIN)).toEqual(['plans', 'plans.delete'])
  })

  it('does not open an ancestor the caller may not see', () => {
    // Belt-and-braces: a role that renders a child always renders its parent today, so this holds by
    // coincidence as well as by rule — and a rule that holds only by coincidence is the kind that
    // stops holding quietly.
    expect(parseOpen('?open=plans.delete', ['plans.delete', 'plans.versions'])).toEqual([])
  })
})

describe('resolveServerPanelState', () => {
  it('reads Next’s searchParams record directly, so the page component does no plumbing', () => {
    expect(resolveServerPanelState({ open: 'plans.delete', at: 'sg-12' }, SITE_ADMIN)).toEqual({
      open: ['plans', 'plans.delete'],
      at: 'sg-12',
    })
  })

  it('handles a repeated parameter, an absent record, and an absent `at`', () => {
    // Next gives `string[]` when a key repeats; dropping the extras silently would be the kind of
    // lossy flattening nobody notices until a URL stops working.
    expect(resolveServerPanelState({ open: ['plans.versions', 'plans'] }, SITE_ADMIN).open).toEqual(
      ['plans', 'plans.versions'],
    )
    expect(resolveServerPanelState(undefined, NOBODY_WAITING)).toEqual({ open: [], at: null })
    expect(resolveServerPanelState({ open: 'plans' }, SITE_ADMIN).at).toBeNull()
  })

  it('ignores malformed dynamic jump targets before a focus consumer can receive them', () => {
    expect(resolveServerPanelState({ at: 'sg-12' }, SITE_ADMIN).at).toBe('sg-12')
    expect(resolveServerPanelState({ at: '' }, SITE_ADMIN).at).toBeNull()
    expect(resolveServerPanelState({ at: 'sg 12' }, SITE_ADMIN).at).toBeNull()
    expect(resolveServerPanelState({ at: 'x'.repeat(65) }, SITE_ADMIN).at).toBeNull()
  })

  it('applies the single-section auto-expand when the query says nothing', () => {
    expect(resolveServerPanelState({}, ['plans', 'plans.versions']).open).toEqual([
      'plans',
      'plans.versions',
    ])
  })
})

describe('withAncestors / withoutDescendants', () => {
  it('opening a nested panel opens its parent', () => {
    // A child inside a hidden parent renders as nothing while the URL claims it is open.
    expect(withAncestors(['plans.delete'])).toEqual(['plans', 'plans.delete'])
  })

  it('closing a parent closes its subtree', () => {
    // ⚑ `plans.versions` is a DESCENDANT, so closing "Lesson plans" also closes a teacher's saved
    // versions — the substantive consequence of nesting it rather than placing it beside the box.
    expect(
      withoutDescendants(['curriculum', 'plans', 'plans.delete', 'plans.versions'], 'plans'),
    ).toEqual(['curriculum'])
  })

  it('closing a parent leaves unrelated panels alone', () => {
    expect(withoutDescendants(['curriculum', 'plans', 'plans.repair'], 'plans')).toEqual([
      'curriculum',
    ])
  })
})

describe('serialiseOpen', () => {
  it('writes the open list and drops the parameter entirely when nothing is open', () => {
    expect(serialiseOpen('/manage', '', ['plans', 'plans.versions'])).toBe(
      '/manage?open=plans%2Cplans.versions',
    )
    expect(serialiseOpen('/manage', '?open=plans', [])).toBe('/manage')
  })

  it('always drops `at`, which is a one-shot instruction', () => {
    // Leaving it would re-fire the jump (scroll + focus move) on every reload.
    expect(serialiseOpen('/manage', '?open=users.access&at=sg-12', ['users.access'])).not.toContain(
      'at=',
    )
  })

  it('preserves unrelated query parameters', () => {
    // A URL is shared state; silently dropping something a colleague appended is a loss that is only
    // noticed once.
    expect(serialiseOpen('/manage', '?ref=email&open=plans', ['plans.versions'])).toContain(
      'ref=email',
    )
  })
})

describe('initialOpen', () => {
  it('a valid deep link wins outright', () => {
    expect(initialOpen('?open=plans', SITE_ADMIN)).toEqual(['plans'])
  })

  it('a deep link to a nested panel brings its ancestor with it', () => {
    expect(initialOpen('?open=plans.delete', SITE_ADMIN)).toEqual(['plans', 'plans.delete'])
  })

  it('opens presentation cleanup and repair in render order', () => {
    expect(initialOpen('?open=presentations.repair,presentations.versions', SITE_ADMIN)).toEqual([
      'presentations',
      'presentations.versions',
      'presentations.repair',
    ])
  })

  it('opens and targets the upload row from Getting started and older Manage links', () => {
    const upload = SITE_STEPS.find(({ id }) => id === 'upload')
    expect(upload?.label).toBe('Upload lesson plans, presentations and documents')
    expect(manageStepHref(upload?.panel)).toBe('/manage?at=panel-upload')
    expect(resolveServerPanelState({ at: 'panel-upload' }, NOBODY_WAITING)).toEqual({
      at: 'panel-upload',
      open: ['upload'],
    })
    for (const panel of ['plans.upload', 'plans.import-files']) {
      expect(resolveServerPanelState({ open: panel }, NOBODY_WAITING)).toEqual({
        at: 'panel-upload',
        open: ['upload'],
      })
    }
  })

  it('opens the upload row on a deep link, and never for a role that cannot see it', () => {
    expect(initialOpen('?open=upload', SITE_ADMIN)).toEqual(['upload'])
    // A teacher is never offered the row, so the jump opens nothing and names no hidden panel.
    const TEACHER = ['plans', 'plans.mine', 'plans.drafts']
    expect(resolveServerPanelState({ at: 'panel-upload' }, TEACHER)).toEqual({
      at: 'panel-upload',
      open: ['plans', 'plans.mine'],
    })
  })

  it('lists the boxes in the order of the page', () => {
    expect(PANEL_IDS.filter((id) => parentOf(id) === null)).toEqual([
      // People
      'users.waiting',
      'users.accounts',
      'users.import-teachers',
      'users.access',
      // Lesson Materials
      'upload',
      'plans',
      'presentations',
      'other-files',
      'recently-deleted',
      'replaced',
      // School
      'system.features',
      'curriculum',
      'system.term-dates',
      // Reports
      'usage',
      // Server
      'system.deployment',
      'system.backups',
      'system.update',
    ])
  })

  it('opens Replaced plans and presentations only on demand', () => {
    expect(initialOpen('', ['plans', 'plans.mine', 'replaced'])).toEqual(['plans', 'plans.mine'])
    expect(initialOpen('?open=replaced', ['plans', 'plans.mine', 'replaced'])).toEqual(['replaced'])
  })

  it('a role with exactly ONE top-level section gets it expanded', () => {
    // The lone-child rule also opens the available operation inside the box.
    expect(initialOpen('', ['plans', 'plans.repair'])).toEqual(['plans', 'plans.repair'])
  })

  it('a teacher with editing access lands on their saved versions, with drafts closed', () => {
    // Proposal B (operator decisions 2026-10-22): saved versions open, drafts never open by default.
    expect(
      initialOpen('', [
        'plans',
        'plans.mine',
        'plans.drafts',
        'presentations',
        'presentations.mine',
        'presentations.drafts',
        'recently-deleted',
      ]),
    ).toEqual(['plans', 'plans.mine'])
  })

  it('opens Recently deleted explicitly without opening the other sections', () => {
    expect(
      initialOpen('?open=recently-deleted', ['plans', 'plans.mine', 'recently-deleted']),
    ).toEqual(['recently-deleted'])
  })

  it('"first" is first on the page, whatever order `available` arrives in', () => {
    expect(initialOpen('', ['plans.drafts', 'plans', 'plans.mine'])).toEqual([
      'plans',
      'plans.mine',
    ])
  })

  /**
   * A teacher's bookmark from before Proposal B. `plans.versions` is now administrator-only; for a
   * teacher, `parseOpen` reads it as `plans.mine`, where their saved versions moved.
   *
   * ⚑ THE CANONICAL FORM IS THE ONE THAT MATTERS (Codex review of #434). The old accordion wrote the
   * teacher's page as `?open=plans,plans.versions`. Dropping the child kept `plans`, so the URL won
   * and they landed on a bare box with Your saved versions closed. Both forms are pinned.
   */
  const TEACHER = ['plans', 'plans.mine', 'plans.drafts']
  it("a teacher's old ?open=plans,plans.versions bookmark lands on their saved versions", () => {
    expect(initialOpen('?open=plans,plans.versions', TEACHER)).toEqual(['plans', 'plans.mine'])
  })

  it('…and so does the short form, ?open=plans.versions', () => {
    expect(initialOpen('?open=plans.versions', TEACHER)).toEqual(['plans', 'plans.mine'])
  })

  it("an administrator's plans.versions is their cleanup queue, and is not moved", () => {
    expect(parseOpen('?open=plans,plans.versions', SITE_ADMIN)).toEqual(['plans', 'plans.versions'])
  })

  it('a deliberately closed Your saved versions stays closed (?open=plans alone)', () => {
    expect(initialOpen('?open=plans', TEACHER)).toEqual(['plans'])
  })

  /** ⚑ ONE box with SEVERAL children opens its FIRST child (2026-10-22; until then it opened the box
   *  alone). Pinned against a fixture that is not the teacher's, so the rule is structural. */
  it('one top-level box with SEVERAL children opens its first child', () => {
    expect(initialOpen('', ['plans', 'plans.mine', 'plans.delete'])).toEqual([
      'plans',
      'plans.mine',
    ])
  })

  it('a top-level box with no children opens alone', () => {
    expect(initialOpen('', ['curriculum'])).toEqual(['curriculum'])
  })

  it('Waiting for you starts open when someone is waiting, and a link still wins', () => {
    expect(initialOpen('', SITE_ADMIN)).toEqual(['users.waiting'])
    expect(initialOpen('?open=plans', SITE_ADMIN)).toEqual(['plans'])
  })

  it('a role with several sections starts fully collapsed', () => {
    // The redesign's point: the page grows long and unwieldy. Pinned as a decision (round 5's lesson
    // — an unstated default is still a decision, made by whoever types the code first).
    expect(initialOpen('', NOBODY_WAITING)).toEqual([])
  })

  it('a lone box with no children opens (Roles & Access alone)', () => {
    expect(initialOpen('', ['users.access'])).toEqual(['users.access'])
  })

  it('…but two top-level boxes still start collapsed (every Subject Administrator since Proposal B)', () => {
    // Roles & Access plus Lesson plans (their own work): the multi-section case (operator decision
    // 2026-10-22, the plan's Q7).
    expect(initialOpen('', ['users.access', 'plans', 'plans.mine', 'plans.drafts'])).toEqual([])
  })

  it('an entirely stale deep link falls back to the default rather than erroring', () => {
    expect(initialOpen('?open=nonsense', NOBODY_WAITING)).toEqual([])
  })
})

describe('the id vocabulary', () => {
  it('is a closed list with no duplicates', () => {
    expect(new Set(PANEL_IDS).size).toBe(PANEL_IDS.length)
  })

  it('caps nesting at two levels', () => {
    // D7's "two levels maximum" — a second dot is not a deeper panel, it is a typo.
    for (const id of PANEL_IDS) expect(id.split('.').length).toBeLessThanOrEqual(2)
  })

  it('names a parent for every nested id', () => {
    // A child whose parent is not itself a panel could never be opened, since opening it opens an
    // ancestor that does not exist.
    for (const id of PANEL_IDS) {
      const parent = parentOf(id)
      if (parent) expect(PANEL_IDS).toContain(parent as (typeof PANEL_IDS)[number])
    }
  })
})
