// @vitest-environment jsdom
/**
 * Manage → Roles & Access: the panel that grants and revokes editing access, and (for Site
 * Administrators) appoints and vacates a Subject Administrator.
 *
 * These tests exist for ONE property, and it is an authorization-UX one rather than a styling one:
 * **every user shown in this widget is identified by name AND email address, in both places a
 * choice is made** — the rows of people who can edit and the pickers' options.
 *
 * Why that needs a test. Granting editing access is an authorization decision, and a display name
 * is not an identifier: two teachers can share one. A name-only control lets an administrator grant
 * edit rights over a subject's content to the wrong person with nothing on screen to reveal the
 * mistake. The addresses were added to the ROWS first and the picker was missed (review 2026-08-02)
 * — the rows are where you notice the error afterwards, the picker is where you make it. So the
 * picker is the assertion that matters most here.
 *
 * SPEC §8 carve-out (operator decision 2026-08-02): this reaches Subject Administrators too, not
 * only Site Admins. `emailReadAccess` on the collection is unchanged, so the carve-out is confined
 * to this view — see `lib/widgetUser.ts` and SPEC §8.
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RolesAccess } from '@/lib/editorGroups'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({
  usePathname: () => '/manage',
  useRouter: () => ({ push: vi.fn(), refresh }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}))

const { AccordionPanel, AccordionProvider } = await import('@/components/Manage/Accordion')
const { RolesAccessPanel } = await import('@/components/Manage/RolesAccessPanel')
const { toWidgetUser, personLabel } = await import('@/lib/widgetUser')

/** Two people who share a display name — the case the address exists to resolve. */
const ada = { id: 1, name: 'A. Mwangi', email: 'ada.mwangi@school.test', updatedAt: 'T1' }
const alan = { id: 2, name: 'A. Mwangi', email: 'alan.mwangi@school.test', updatedAt: 'T2' }
/** Grantable, but holding no role here — the handover exclusion. */
const carol = { id: 3, name: 'Carol Okoro', email: 'carol.okoro@school.test', updatedAt: 'T3' }
type Person = typeof ada

const BIOLOGY_10 = 10
const CHEMISTRY_12 = 22

/**
 * Biology Grade 10 as `over` describes it, beside Chemistry Grade 12, which Carol runs. The second
 * cell opens only for a Site Administrator: `buildRolesAccess` sends a Subject Administrator a group
 * for their own subject-grades alone, while the table's names and counts cover all of them.
 */
const access = (
  over: {
    editors?: Person[]
    addable?: Person[]
    admins?: Person[]
    /** Which of `admins` are Site Administrators too: the server never lists those as grantable. */
    siteAdmins?: Person[]
    /** Which of the holders have not finished their first sign-in: the server never lists them as grantable. */
    awaiting?: Person[]
  },
  control: 'full' | 'handover' = 'handover',
): RolesAccess => {
  const { editors = [], addable = [], admins = [], siteAdmins = [], awaiting = [] } = over
  const people = new Map([...editors, ...addable, ...admins].map((u) => [u.id, u]))
  if (control === 'full') people.set(carol.id, carol)
  return {
    roster: [...people.values()].map(toWidgetUser),
    grantableIds: [...new Set([...addable, ...editors, ...admins])]
      .filter((u) => !siteAdmins.includes(u) && !awaiting.includes(u))
      .map(({ id }) => id),
    awaitingSignInIds: awaiting.map(({ id }) => id),
    groups: [
      {
        sgId: BIOLOGY_10,
        sgLabel: 'Biology — Grade 10',
        editorIds: editors.map(({ id }) => id),
        subjectAdminIds: admins.map(({ id }) => id),
      },
      ...(control === 'full'
        ? [
            {
              sgId: CHEMISTRY_12,
              sgLabel: 'Chemistry — Grade 12',
              editorIds: [],
              subjectAdminIds: [carol.id],
            },
          ]
        : []),
    ],
    table: {
      rows: [
        { id: 1, name: 'Biology', cells: { 10: { id: BIOLOGY_10 } } },
        { id: 2, name: 'Chemistry', cells: { 12: { id: CHEMISTRY_12 } } },
      ],
      columns: [{ grade: 10 }, { grade: 11, comingLater: true }, { grade: 12 }],
      summaries: {
        [BIOLOGY_10]: {
          administrators: admins.map(({ name }) => name),
          canEdit: new Set([...editors, ...admins]).size,
        },
        [CHEMISTRY_12]: { administrators: [carol.name], canEdit: 1 },
      },
    },
  }
}

const cell = (name: RegExp) => screen.getByRole('button', { name })
const biology = () => cell(/^Biology, Grade 10:/)

/** Render the panel and open Biology Grade 10. */
function openBiology(
  over: Parameters<typeof access>[0],
  subjectAdminControl: 'full' | 'handover' = 'handover',
) {
  render(
    <RolesAccessPanel
      access={access(over, subjectAdminControl)}
      subjectAdminControl={subjectAdminControl}
    />,
  )
  fireEvent.click(biology())
  return within(screen.getByRole('region', { name: 'Biology · Grade 10' }))
}

const optionLabels = (picker: HTMLElement) =>
  within(picker)
    .getAllByRole('option')
    .slice(1)
    .map(({ textContent }) => textContent)

const fetchMock = vi.fn()
const confirmMock = vi.fn()

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
  confirmMock.mockReturnValue(true)
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('confirm', confirmMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

const writes = () =>
  fetchMock.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(init.body as string) }))

describe('the Roles & Access table', () => {
  it('uses the shared table, with the administrator and the count in each cell', () => {
    render(
      <RolesAccessPanel
        access={access({ admins: [ada], editors: [alan] }, 'full')}
        subjectAdminControl="full"
      />,
    )
    const table = screen.getByRole('table', { name: 'Roles and access' })
    expect(table.classList.contains('teaching-grid')).toBe(true)
    expect(biology().textContent).toBe('Biology, Grade 10: A. Mwangi2 can edit')
    expect(cell(/^Chemistry, Grade 12:/).textContent).toContain('Carol Okoro1 can edit')
  })

  it('says No administrator, and what that means', () => {
    render(<RolesAccessPanel access={access({})} subjectAdminControl="handover" />)
    expect(within(biology()).getByText('No administrator').className).toBe('lp-roles__none')
    expect(biology().textContent).toContain('0 can edit')
    expect(document.querySelector('.lp-roles__key')?.textContent).toBe(
      'No administrator = nobody runs it yet',
    )
  })

  it('opens one panel at a time under the table, and builds no picker before that', () => {
    render(
      <RolesAccessPanel
        access={access({ admins: [ada], addable: [alan] }, 'full')}
        subjectAdminControl="full"
      />,
    )
    // Issue 958: each picker lists every grantable person, so closed cells must not build one.
    expect(document.querySelectorAll('option')).toHaveLength(0)
    fireEvent.click(biology())
    expect(biology().getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(biology().getAttribute('aria-controls')!)).toBe(
      screen.getByRole('region', { name: 'Biology · Grade 10' }),
    )

    fireEvent.click(cell(/^Chemistry, Grade 12:/))
    expect(screen.getAllByRole('region')).toEqual([
      screen.getByRole('region', { name: 'Chemistry · Grade 12' }),
    ])
    expect(biology().getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(cell(/^Chemistry, Grade 12:/))
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('moves the keyboard into the panel each time a cell opens one', () => {
    render(
      <RolesAccessPanel access={access({ admins: [ada] }, 'full')} subjectAdminControl="full" />,
    )
    for (const [open, name] of [
      [biology, 'Biology · Grade 10'],
      [() => cell(/^Chemistry, Grade 12:/), 'Chemistry · Grade 12'],
      [biology, 'Biology · Grade 10'],
    ] as const) {
      open().focus()
      fireEvent.click(open())
      // The next Tab reaches the panel's first control, not the next cell.
      expect(document.activeElement).toBe(screen.getByRole('region', { name }))
    }
    // Closing leaves the keyboard on the cell.
    biology().focus()
    fireEvent.click(biology())
    expect(document.activeElement).toBe(biology())
  })

  it('lets a Subject Administrator open only their own cells, and shows the others', () => {
    render(<RolesAccessPanel access={access({ admins: [ada] })} subjectAdminControl="handover" />)
    expect(screen.getAllByRole('button')).toEqual([biology()])
    const other = document.querySelector('.lp-roles__cell--locked')!
    expect(other.tagName).toBe('DIV')
    expect(other.textContent).toBe('Carol Okoro1 can edit')
  })

  it('shows short names and no controls on a phone', () => {
    openBiology({ admins: [{ ...ada, name: 'Otieno Wafula Kamau' }], addable: [alan] })
    const phone = [...document.querySelectorAll('td .phone-only')].map((el) => el.textContent)
    expect(phone).toEqual(['Otieno K.1 can edit', '–', '–', '–', '–', 'Carol O.1 can edit'])
    expect(document.querySelector('td .phone-only button')).toBeNull()
    expect(screen.getByRole('region').classList.contains('computer-only')).toBe(true)
    expect(biology().closest('.computer-only')).not.toBeNull()
    expect(screen.getByText('To change this, open Manage on a computer.')).toBeTruthy()
  })

  it.each([
    ['one of their own', BIOLOGY_10, 'Biology · Grade 10'],
    ['one they do not administer', CHEMISTRY_12, null],
  ])('a link to a subject-grade opens its panel: %s', (_what, sgId, heading) => {
    window.history.replaceState(null, '', `/manage?open=users,users.access&at=sg-${sgId}`)
    render(
      <AccordionProvider
        available={['users.access']}
        initialOpen={['users.access']}
        initialAt={`sg-${sgId}`}
      >
        <AccordionPanel id="users.access" title="Roles & Access">
          <RolesAccessPanel access={access({ admins: [ada] })} subjectAdminControl="handover" />
        </AccordionPanel>
      </AccordionProvider>,
    )
    if (heading) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByRole('region', { name: heading }))
    } else {
      expect(document.querySelector('.lp-roles__panel')).toBeNull()
    }
  })
})

describe('Roles & Access identifies people by address, not just name', () => {
  it('shows the address beside everyone who can edit, and marks the administrator', () => {
    const panel = openBiology({ admins: [ada], editors: [alan] })
    const rows = within(panel.getByRole('list', { name: 'Can edit' })).getAllByRole('listitem')
    expect(rows.map((row) => row.querySelector('.lp-manage__who-email')?.textContent)).toEqual([
      ada.email,
      alan.email,
    ])
    expect(within(rows[0]).getByText('administrator')).toBeTruthy()
    expect(within(rows[1]).queryByText('administrator')).toBeNull()
  })

  it('shows the address in both pickers, where the choice is made', () => {
    // With names alone the two people are literally indistinguishable.
    const panel = openBiology({ addable: [ada, alan] }, 'full')
    const labels = [ada, alan].map((u) => personLabel(toWidgetUser(u)))
    expect(new Set(labels).size).toBe(2)
    const search = panel.getByRole('combobox', { name: 'Give editing access to' })
    expect([...(search as HTMLInputElement).list!.options].map((option) => option.value)).toEqual(
      labels,
    )
    fireEvent.click(panel.getByRole('button', { name: 'Choose administrator' }))
    expect(optionLabels(panel.getByRole('combobox', { name: /^New administrator of/ }))).toEqual(
      labels,
    )
  })

  it('names the person in the Remove confirmation and in each Remove button', () => {
    confirmMock.mockReturnValue(false)
    const panel = openBiology({ editors: [ada, alan] })
    const buttons = panel.getAllByRole('button', { name: /^Remove editing access for/ })
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Remove editing access for A. Mwangi — ada.mwangi@school.test in Biology — Grade 10',
      'Remove editing access for A. Mwangi — alan.mwangi@school.test in Biology — Grade 10',
    ])
    expect(buttons[0].textContent).toBe('Remove')
    fireEvent.click(buttons[0])
    expect(confirmMock.mock.calls[0][0]).toContain(ada.email)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renders no address markup when the server sent none', () => {
    openBiology({ editors: [{ id: 4, name: 'Nameless', email: '', updatedAt: 'T' }] })
    expect(document.querySelector('.lp-manage__who-name')?.textContent).toBe('Nameless')
    expect(document.querySelector('.lp-manage__who-email')).toBeNull()
  })

  it('links names to the person under People for a Site Administrator only', () => {
    const panel = openBiology({ editors: [alan] }, 'full')
    expect(panel.getByRole('link', { name: alan.name }).getAttribute('href')).toBe(
      '/manage?open=users.accounts,users.access&at=user-2',
    )
    expect(panel.getByText('Click a name to see everything that person can do.')).toBeTruthy()
    cleanup()
    // People is not on a Subject Administrator's page.
    expect(openBiology({ editors: [alan] }).queryByRole('link')).toBeNull()
    expect(screen.queryByText(/Click a name/)).toBeNull()
  })
})

describe('changing who can edit', () => {
  it('adds the chosen person through the endpoint, with the freshness token', async () => {
    const panel = openBiology({ addable: [ada, alan] })
    const search = panel.getByLabelText('Give editing access to') as HTMLInputElement
    const add = panel.getByRole('button', { name: 'Add' }) as HTMLButtonElement
    // A name two people share is not a choice; neither is half of one.
    for (const typed of ['', 'A.', 'A. Mwangi']) {
      fireEvent.change(search, { target: { value: typed } })
      expect(add.disabled).toBe(true)
    }
    fireEvent.change(search, { target: { value: personLabel(toWidgetUser(alan)) } })
    fireEvent.click(add)
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(writes()).toEqual([
      {
        url: '/api/users/2/assign-editor',
        body: { subjectGradeId: BIOLOGY_10, expectedUpdatedAt: 'T2' },
      },
    ])
    expect(search.value).toBe('')
  })

  it('accepts a whole email address typed by hand', () => {
    const panel = openBiology({ addable: [ada, alan] })
    fireEvent.change(panel.getByLabelText('Give editing access to'), {
      target: { value: ' Ada.Mwangi@school.test ' },
    })
    expect((panel.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('removes editing access, and keeps a refusal on screen', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ errors: [{ message: 'Roles changed. Reload.' }] }), {
          status: 409,
        }),
    )
    const panel = openBiology({ editors: [ada] })
    fireEvent.click(panel.getByRole('button', { name: /^Remove editing access for/ }))
    expect((await panel.findByRole('alert')).textContent).toBe('Roles changed. Reload.')
    expect(writes()).toEqual([
      {
        url: '/api/users/1/unassign-editor',
        body: { subjectGradeId: BIOLOGY_10, expectedUpdatedAt: 'T1' },
      },
    ])
  })
})

/**
 * ⚑ D6a's PRESENTATION HALF, AS AMENDED 2026-08-19. The server rule is `enforceAssignmentScope` plus
 * the route's own `assertSiteAdmin` for the removal half; it is pinned in
 * `tests/unit/enforceAssignmentScope.spec.ts` and `tests/int/subjectAdminHandover.int.spec.ts`. These
 * assert that no control invites a write the server refuses, and that a permitted one has a control.
 */
describe('the administrator: handed over by its holder, changed or removed by a Site Admin', () => {
  const choose = (panel: ReturnType<typeof openBiology>, person: Person, button: string) => {
    fireEvent.click(panel.getByRole('button', { name: 'Change administrator' }))
    fireEvent.change(panel.getByRole('combobox', { name: /^New administrator of/ }), {
      target: { value: String(person.id) },
    })
    fireEvent.click(panel.getByRole('button', { name: button }))
  }

  it('offers a handover ONLY to people who can already edit here', () => {
    const everyone = { admins: [ada], editors: [alan], addable: [carol] }
    let panel = openBiology(everyone)
    expect(
      panel.getByText(
        'You can hand this over to someone who already has editing access here. You will stop being the administrator.',
      ),
    ).toBeTruthy()
    // Nothing removes an administrator: the server lets only a Site Administrator do that.
    expect(panel.queryByRole('button', { name: /as Subject Administrator of/ })).toBeNull()
    fireEvent.click(panel.getByRole('button', { name: 'Change administrator' }))
    expect(optionLabels(panel.getByRole('combobox', { name: /^New administrator/ }))).toEqual([
      personLabel(toWidgetUser(alan)),
    ])
    cleanup()

    // The same people, seen by a Site Administrator: Carol is offered, so her absence is the rule.
    panel = openBiology(everyone, 'full')
    expect(
      panel.getByText(
        'You can choose anyone. The new administrator also gets editing access here.',
      ),
    ).toBeTruthy()
    fireEvent.click(panel.getByRole('button', { name: 'Change administrator' }))
    expect(optionLabels(panel.getByRole('combobox', { name: /^New administrator/ }))).toEqual(
      [carol, alan].map((u) => personLabel(toWidgetUser(u))),
    )
  })

  it('names the self-demotion AND the irreversibility in the handover confirmation', async () => {
    const panel = openBiology({ admins: [ada], editors: [alan] })
    confirmMock.mockReturnValueOnce(false)
    choose(panel, alan, 'Hand over')
    const message = confirmMock.mock.calls[0][0]
    expect(message).toContain('You are demoted to editing access')
    expect(message).toContain('Only a Site Administrator can give it back')
    expect(message).toContain(alan.email)
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(panel.getByRole('button', { name: 'Hand over' }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(writes()).toEqual([
      {
        url: '/api/users/2/assign-subject-admin',
        body: { subjectGradeId: BIOLOGY_10, expectedUpdatedAt: 'T2' },
      },
    ])
  })

  it('offers no handover when nobody else can edit, and says what to do first', () => {
    const panel = openBiology({ admins: [ada], addable: [carol] })
    expect(panel.queryByRole('button', { name: 'Change administrator' })).toBeNull()
    expect(panel.getByText(/First give someone editing access below\.$/)).toBeTruthy()
  })

  it('lets a Site Admin choose the first administrator', async () => {
    const panel = openBiology({ addable: [carol] }, 'full')
    fireEvent.click(panel.getByRole('button', { name: 'Choose administrator' }))
    fireEvent.change(panel.getByRole('combobox', { name: /^New administrator of/ }), {
      target: { value: '3' },
    })
    await act(async () => panel.getByRole('button', { name: 'Make administrator' }).click())
    expect(writes()[0].url).toBe('/api/users/3/assign-subject-admin')
    expect(confirmMock.mock.calls[0][0]).not.toContain('demoted')
  })

  /**
   * ⚑ THE PLURAL SHAPE, which the data can hold and the policy does not: no unique index enforces ≤1,
   * so legacy rows can leave two holders. Appointing demotes ALL of them, so all are named.
   */
  it('shows every administrator and names them ALL in the demotion warning', () => {
    confirmMock.mockReturnValue(false)
    const panel = openBiology({ admins: [ada, alan], addable: [carol] }, 'full')
    expect(panel.getByRole('heading', { name: 'Administrators (2)' })).toBeTruthy()
    choose(panel, carol, 'Make administrator')
    const message = confirmMock.mock.calls[0][0]
    expect(message).toContain(ada.email)
    expect(message).toContain(alan.email)
    expect(message).toContain('are demoted to editing access')
  })

  it('removes an administrator, promising none is left only when that is true', async () => {
    confirmMock.mockReturnValue(false)
    let panel = openBiology({ admins: [ada, alan] }, 'full')
    fireEvent.click(panel.getAllByRole('button', { name: /as Subject Administrator of/ })[0])
    expect(confirmMock.mock.calls[0][0]).not.toContain('no administrator')
    expect(confirmMock.mock.calls[0][0]).toContain(`${alan.email} remains its`)
    cleanup()

    confirmMock.mockReturnValue(true)
    panel = openBiology({ admins: [ada] }, 'full')
    fireEvent.click(panel.getByRole('button', { name: /as Subject Administrator of/ }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(confirmMock.mock.calls[1][0]).toContain('It will have no administrator')
    expect(confirmMock.mock.calls[1][0]).toContain('They also lose editing access here.')
    expect(writes()[0].url).toBe('/api/users/1/unassign-subject-admin')
  })

  it.each([
    ['a Site Administrator, who can edit everywhere', { siteAdmins: [ada] }],
    ['someone with their own editing access here', { editors: [ada] }],
  ])('does not say editing access is lost by %s', (_who, over) => {
    confirmMock.mockReturnValue(false)
    const panel = openBiology({ admins: [ada], ...over }, 'full')
    fireEvent.click(panel.getByRole('button', { name: /as Subject Administrator of/ }))
    expect(confirmMock.mock.calls[0][0]).toContain('It will have no administrator')
    expect(confirmMock.mock.calls[0][0]).not.toContain('lose editing access')
  })

  it('says editing access is lost by an administrator who has not signed in yet', () => {
    // ⚑ A pending holder is not grantable, but they are not a Site Administrator either, so the
    // warning must still say they lose editing access.
    confirmMock.mockReturnValue(false)
    const panel = openBiology({ admins: [ada], awaiting: [ada] }, 'full')
    fireEvent.click(panel.getByRole('button', { name: /as Subject Administrator of/ }))
    expect(confirmMock.mock.calls[0][0]).toContain('They also lose editing access here.')
  })

  it.each(['full', 'handover'] as const)(
    'never offers a legacy editor who has not signed in as administrator (%s)',
    (control) => {
      // ⚑ They still hold editing access, so they stay in the list of people who can edit (and can be
      // removed), but the picker must not offer them: the server refuses the appointment.
      const panel = openBiology(
        { admins: [ada], editors: [alan, carol], awaiting: [alan] },
        control,
      )
      expect(
        within(panel.getByRole('list', { name: 'Can edit' })).getByText(alan.email),
      ).toBeTruthy()
      fireEvent.click(panel.getByRole('button', { name: 'Change administrator' }))
      expect(optionLabels(panel.getByRole('combobox', { name: /^New administrator/ }))).toEqual([
        personLabel(toWidgetUser(carol)),
      ])
    },
  )
})

describe('toWidgetUser', () => {
  it('carries id, name, address and the freshness token', () => {
    expect(toWidgetUser(ada)).toEqual({
      id: 1,
      name: 'A. Mwangi',
      email: 'ada.mwangi@school.test',
      updatedAt: 'T1',
    })
  })

  it('OMITS the email key rather than emitting null or an empty string', () => {
    // An empty string would still cross the wire and would render as a stray separator.
    for (const email of [null, undefined, '']) {
      const projected = toWidgetUser({ id: 5, name: 'X', email, updatedAt: 'T' })
      expect('email' in projected, `email=${JSON.stringify(email)} should omit the key`).toBe(false)
    }
  })

  it('falls back to a display name when the record has none', () => {
    expect(toWidgetUser({ id: 9, name: null, updatedAt: 'T' }).name).toBe('User 9')
  })

  it('takes no per-role flag — there is no way to project a user without their address', () => {
    // The reviewer's P3, answered by construction rather than by a watcher test: the previous
    // `includeEmail` boolean was true at every call site, so it could only ever be passed WRONG.
    // Deleting it removes the failure mode. This asserts the signature stays that way.
    expect(toWidgetUser.length, 'toWidgetUser must take exactly one argument').toBe(1)
  })
})
