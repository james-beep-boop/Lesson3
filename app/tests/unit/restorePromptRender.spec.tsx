// @vitest-environment jsdom
/**
 * How the restore offer RENDERS the two sides of a change — and the one case where it must not.
 *
 * ⚑ THE DECISION THIS PINS. A restorable capture shows each changed field as a word-level diff, so
 * the teacher sees the edit rather than a paragraph to scan. A READ-ONLY capture does not: that path
 * exists so prose can be read and COPIED OUT (stale or schema-mismatched work that cannot be put back
 * automatically), and unified diff output interleaves the removed words into the new text — a copy
 * would come back corrupted. Two renderings of one list, decided by `readOnly`.
 *
 * Nothing else pinned this. `restoreDiff.spec.ts` proves the diff is right and safe, and
 * `restorePromptGroups.spec.ts` proves the grouping is, but neither can see which of the two the
 * panel chose — and choosing wrong is silent: the read-only panel would still look plausible, and only
 * a teacher pasting their recovered work somewhere would find out.
 */
import React from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * ⚑ `@payloadcms/ui` IS STUBBED, and not as a convenience. `RestorePrompt` imports `Button` from the
 * package ROOT, which pulls `react-image-crop/dist/ReactCrop.css`, and the runner cannot load a `.css`
 * — the suite then fails to COLLECT and reports "0 test" rather than a failure, so a whole file of
 * assertions sits there passing by not running. That is the same trap `restoreGroups.ts` was split out
 * to avoid, hit here from the other direction; observed on the first run of this file.
 *
 * The stub is a real `<button>` so the actions stay queryable by role, and nothing in this file is
 * about Payload's button. The LEAF export the diff itself comes from
 * (`@payloadcms/ui/elements/HTMLDiff/diff`) is deliberately NOT stubbed: it has zero imports, loads
 * fine, and stubbing it would leave the annotations these cases assert on untested.
 */
vi.mock('@payloadcms/ui', () => ({
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children?: React.ReactNode
    onClick?: () => void
    disabled?: boolean
  }) => (
    <button type="button" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}))

import {
  DISCARD_FAILED,
  EditRecoveryRestorePrompt,
} from '../../src/components/EditRecovery/RestorePrompt'
import type { OfferedCapture } from '../../src/components/EditRecovery/protocol'

afterEach(cleanup)

const SAVED = 'Learners observe the mitochondria under a microscope.'
const TYPED = 'Learners observe the chloroplast under a microscope.'

const capture: OfferedCapture = {
  content: { 'lesson:L1': { overview: TYPED } },
  capturedAt: '2026-08-23T12:00:00.000Z',
  baseUpdatedAt: '2026-08-23T00:00:00.000Z',
  schemaVersion: 'sv-1',
  stale: false,
  schemaMismatch: false,
}

const show = (
  readOnly: boolean,
  now: string = TYPED,
  overrides: Partial<React.ComponentProps<typeof EditRecoveryRestorePrompt>> = {},
) =>
  render(
    <EditRecoveryRestorePrompt
      capture={{ ...capture, content: { 'lesson:L1': { overview: now } }, stale: readOnly }}
      exitHref="/version"
      anchors={[{ key: 'lesson:L1', heading: 'Lesson 1' }]}
      saved={{ 'lesson:L1': { overview: SAVED } }}
      readOnly={readOnly}
      busy={false}
      onRestore={() => {}}
      onExit={() => {}}
      onDiscard={async () => true}
      {...overrides}
    />,
  )

/** The one `<dd>` the fixture produces — the panel lists a single changed field. */
const value = () => {
  const dd = document.querySelector('.lp-restore__list dd')
  expect(dd, 'the changed field must be listed at all').not.toBeNull()
  return dd!
}

describe('a restorable capture shows the change, word level', () => {
  it('annotates only the words that moved, leaving the shared frame plain', () => {
    show(false)
    const dd = value()
    expect(dd.querySelector('[data-match-type="delete"]')?.textContent).toBe('mitochondria')
    expect(dd.querySelector('[data-match-type="create"]')?.textContent).toBe('chloroplast')
    // The unchanged frame is present and NOT annotated — the point of diffing rather than dumping.
    expect(dd.textContent).toMatch(/^Learners observe the /)
  })

  it('states which colour is which, because unified output has no pane titles', () => {
    // ⚑ On the compare page the version label above each pane carries this; collapsed into one flow
    // the orientation has nowhere to live, so losing this line makes the colours unreadable.
    show(false)
    const key = document.querySelector('.lp-restore__key')
    expect(key, 'the colour key must be rendered').not.toBeNull()
    expect(key!.textContent).toBe(
      'Green shows your draft; struck through red shows the saved version.',
    )
    expect(key!.querySelector('.lp-restore__key-create')?.tagName).toBe('STRONG')
    expect(key!.querySelector('.lp-restore__key-delete')?.tagName).toBe('STRONG')
  })
})

describe('a field the restore would CLEAR', () => {
  /**
   * ⚑ The change a teacher most needs to see before pressing Put the changes back. `applyCapture`
   * writes a captured `''` through, so this is real deletion — and until it was found in review the
   * panel hid it entirely and could report "nothing differs" while the restore wiped a paragraph.
   */
  const cleared = (readOnly: boolean) => show(readOnly, '')

  it('shows the whole saved text struck through, and nothing added', () => {
    cleared(false)
    const dd = value()
    expect(dd.querySelector('[data-match-type="delete"]')?.textContent).toBe(SAVED)
    expect(dd.querySelector('[data-match-type="create"]'), 'nothing is being added').toBeNull()
  })

  it('names a PARAGRAPH change the diff engine cannot draw', () => {
    // ⚑ `\n` is a paragraph in this editor's grammar, so a merge really does change the generated
    // document — and it is exactly what HtmlDiff hides, because it tokenizes by word. A blank row
    // here (the first bug) or "whitespace only" (the first label) would both be wrong.
    render(
      <EditRecoveryRestorePrompt
        capture={{ ...capture, content: { 'lesson:L1': { overview: 'One idea. Two ideas.' } } }}
        exitHref="/version"
        anchors={[{ key: 'lesson:L1', heading: 'Lesson 1' }]}
        saved={{ 'lesson:L1': { overview: 'One idea.\nTwo ideas.' } }}
        readOnly={false}
        busy={false}
        onRestore={() => {}}
        onExit={() => {}}
        onDiscard={async () => true}
      />,
    )
    expect(value().textContent).toMatch(/Paragraph breaks changed/)
  })

  it('says "Emptied" on the read-only path, where there is no text to strike', () => {
    // A bare empty <dd> under a field name reads as the panel having lost something.
    cleared(true)
    expect(value().textContent).toBe('Emptied')
  })
})

describe('a READ-ONLY capture shows plain text, so it can be copied', () => {
  it('renders the captured prose verbatim, with no annotations anywhere', () => {
    show(true)
    const dd = value()
    // ⚑ Verbatim and EXACT. A diff here would read as `…the mitochondriachloroplast under…` once the
    // spans are stripped by a copy, which is worse than useless — it is wrong text presented as theirs.
    expect(dd.textContent).toBe(TYPED)
    expect(
      dd.querySelector('[data-match-type]'),
      'no diff annotations on the read-only path',
    ).toBeNull()
  })

  it('and does not offer the colour key it has no colours for', () => {
    show(true)
    expect(document.querySelector('.lp-restore__key')).toBeNull()
  })

  it('says EMPTIED, not "no visible change", when a saved paragraph is replaced by a space', () => {
    // ⚑ The read-only branch used to decide from the captured value alone, so this rendered
    // "Spacing only — no visible change" while the saved paragraph disappeared. Pinned at the
    // rendered text, because that sentence is the whole of what a teacher gets on this path.
    render(
      <EditRecoveryRestorePrompt
        capture={{ ...capture, content: { 'lesson:L1': { overview: ' ' } }, stale: true }}
        exitHref="/version"
        anchors={[{ key: 'lesson:L1', heading: 'Lesson 1' }]}
        saved={{ 'lesson:L1': { overview: 'A saved paragraph the teacher would lose' } }}
        readOnly
        busy={false}
        onRestore={() => {}}
        onExit={() => {}}
        onDiscard={async () => true}
      />,
    )
    expect(value().textContent).toBe('Emptied')
    expect(document.body.textContent).not.toMatch(/no visible change/)
  })

  it('still says why the work cannot be put back', () => {
    show(true)
    expect(screen.getByText(/cannot be put back automatically/)).toBeTruthy()
  })
})

describe('the draft date in the heading', () => {
  it.each([0, 1])('uses the local short date for a draft %s years old', (yearsAgo) => {
    const date = new Date(new Date().getFullYear() - yearsAgo, 11, 11, 12)
    show(false, TYPED, { capture: { ...capture, capturedAt: date.toISOString() } })
    const day = date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      ...(yearsAgo ? { year: 'numeric' } : {}),
    })
    expect(screen.getByRole('heading', { name: `You have a draft from ${day}.` })).toBeTruthy()
    expect(document.querySelector('time')?.dateTime).toBe(date.toISOString())
  })

  it('leaves out the date and time when the timestamp cannot be read', () => {
    show(false, TYPED, { capture: { ...capture, capturedAt: 'invalid' } })
    expect(screen.getByRole('heading', { name: 'You have a draft.' })).toBeTruthy()
    expect(document.querySelector('time')).toBeNull()
  })
})

describe.each([false, true])('draft controls with read-only %s', (readOnly) => {
  it('leaves edit mode when the exit link is clicked', () => {
    const onExit = vi.fn()
    const onDiscard = vi.fn(async () => true)
    show(readOnly, TYPED, { onExit, onDiscard })
    expect(screen.queryByRole('button', { name: 'Decide later' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Continue editing' })).toBeNull()
    expect(screen.getByText('Your draft stays saved.')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'Exit edit mode' }))
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(onDiscard).not.toHaveBeenCalled()
  })

  it('keeps the draft on Cancel and discards only after confirmation', () => {
    const onExit = vi.fn()
    const onDiscard = vi.fn(async () => true)
    show(readOnly, TYPED, { onExit, onDiscard })
    const openConfirmation = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard draft and edit original' }))
      expect(
        screen.getByRole('dialog', { name: "Discard your draft? This can't be undone." }),
      ).toBeTruthy()
    }
    openConfirmation()
    expect(onDiscard).not.toHaveBeenCalled()
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(document.activeElement).toBe(cancel)
    fireEvent.click(cancel)
    expect(onDiscard).not.toHaveBeenCalled()
    openConfirmation()
    fireEvent.click(screen.getByRole('button', { name: /^Discard draft$/ }))
    expect(onDiscard).toHaveBeenCalledTimes(1)
    expect(onExit).not.toHaveBeenCalled()
  })

  /**
   * #1056: a refused or failed discard keeps the draft dialog open and says why. It returns to the
   * draft itself, so a draft another tab changed is read again before the next confirmation.
   */
  it('stays open with a message when the discard fails, and can try again', async () => {
    const onDiscard = vi.fn(async () => false)
    show(readOnly, TYPED, { onDiscard })
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft and edit original' }))
    fireEvent.click(screen.getByRole('button', { name: /^Discard draft$/ }))
    expect((await screen.findByRole('alert')).textContent).toBe(DISCARD_FAILED)
    expect(DISCARD_FAILED).toBe(
      'Your draft could not be discarded. Try again, or discard it in Manage under Your drafts.',
    )
    expect(screen.getByRole('dialog', { name: /You have a draft/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard draft and edit original' }))
    fireEvent.click(screen.getByRole('button', { name: /^Discard draft$/ }))
    await waitFor(() => expect(onDiscard).toHaveBeenCalledTimes(2))
  })
})

describe.each(['Escape', 'backdrop'] as const)('%s leaves edit mode', (gesture) => {
  it.each([false, true])('keeps the draft with confirmation open: %s', (confirming) => {
    const onExit = vi.fn()
    const onDiscard = vi.fn(async () => true)
    show(false, TYPED, { onExit, onDiscard })
    if (confirming) {
      fireEvent.click(screen.getByRole('button', { name: 'Discard draft and edit original' }))
    }
    if (gesture === 'Escape') fireEvent.keyDown(document, { key: 'Escape' })
    else fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(onExit).toHaveBeenCalledTimes(1)
    expect(onDiscard).not.toHaveBeenCalled()
  })
})

describe.each(['release', 'descendant'] as const)('draft Combine guidance: %s', (kind) => {
  const releaseMessage =
    "There's a newer ARES release, version 1.0.2. To bring your changes onto it, save your draft as a version, then combine it with 1.0.2."
  const descendantMessage =
    'Version 1.0.2 builds on version 1.0.0. To bring your changes together, save your draft as a version, then combine it with 1.0.2.'
  it.each([
    [false, false, true],
    [true, false, false],
    [false, true, false],
  ])('read-only %s, Combine draft %s: notice visible %s', (readOnly, combine, visible) => {
    render(
      <EditRecoveryRestorePrompt
        capture={{
          ...capture,
          ...(combine ? { combineContext: { mergeParent: 2, resolvedKeys: [] } } : {}),
        }}
        exitHref="/version"
        anchors={[]}
        saved={{}}
        readOnly={readOnly}
        busy={false}
        newerVersion={{ source: '1.0.0', newer: '1.0.2', kind }}
        onRestore={() => {}}
        onExit={() => {}}
        onDiscard={async () => true}
      />,
    )
    expect(
      screen.queryByText(kind === 'release' ? releaseMessage : descendantMessage) !== null,
    ).toBe(visible)
    expect(screen.queryByText(kind === 'release' ? descendantMessage : releaseMessage)).toBeNull()
  })
})
