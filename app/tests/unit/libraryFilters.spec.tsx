// @vitest-environment jsdom
import React from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

// Favorite stars (rows with a version) refresh through the router.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}))

import LibraryBrowser from '@/app/(frontend)/LibraryBrowser'
import { catalogueViewCookieName, type CatalogueView } from '@/app/(frontend)/catalogueView'
import { presentationFavoriteRow } from '@/lib/personalFavorites'
import type { LessonRow } from '@/lib/substrand'

const rows: LessonRow[] = [
  { id: 1, subjectName: 'Biology', grade: 10, substrandName: 'Cells', lessonCount: 1 },
  { id: 2, subjectName: 'Biology', grade: 11, substrandName: 'Genetics', lessonCount: 1 },
  { id: 3, subjectName: 'Chemistry', grade: 12, substrandName: 'Acids', lessonCount: 1 },
].map((row) => ({ ...row, substrandId: '1.1', strandName: 'Science' }))

function browse(grade = '', subject = '') {
  return render(
    <LibraryBrowser
      rows={rows}
      pinnedRows={[]}
      favPairs={[]}
      initial={{ q: '', subject, grade }}
    />,
  )
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

// The router's refresh is stubbed, so these also cover a refresh that never lands: Next drops the star's
// refresh when the search box's URL write runs first (issue 1122).
describe('My favourites after a star changes during a search', () => {
  const starred = rows.map((row) => ({ ...row, versionId: Number(row.id) + 10 }))
  const search = (props: { pinnedRows?: LessonRow[]; favPairs?: [number, number][] }) =>
    render(
      <LibraryBrowser
        rows={starred}
        pinnedRows={props.pinnedRows ?? []}
        favPairs={props.favPairs ?? []}
        initial={{ q: 'cells', subject: '', grade: '' }}
      />,
    )
  afterEach(() => vi.unstubAllGlobals())

  const presentation = presentationFavoriteRow(
    starred[0],
    { title: 'Microscopes', lessonNumber: 2, officialVersion: 12 },
    { id: 8, versionId: 11, semver: '1.0.2' },
  )

  it('shows only presentation stars even when no plan is starred', () => {
    render(
      <LibraryBrowser
        rows={starred}
        pinnedRows={[]}
        presentationRows={[presentation]}
        favPairs={[['deckVersion:11', 8]]}
        initial={{ q: 'microscopes', subject: 'Biology', grade: '10', view: 'favorites' }}
      />,
    )
    expect(screen.queryByText(/No favourites yet/)).toBeNull()
    expect(screen.getByText('1 favourite')).toBeTruthy()
    const link = screen.getByRole('link', { name: /Microscopes/ })
    expect(link.getAttribute('href')).toBe('/lessons/1?presentation=11#lesson-2')
    expect(link.textContent).toContain('v1.0.2 (pinned)')
    expect(link.textContent).toContain('Biology · Grade 10 · Science · Cells')
    expect(screen.getByText('Presentation · Lesson 2')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Chemistry' } })
    expect(screen.queryByText('Presentation · Lesson 2')).toBeNull()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Biology' } })
    expect(screen.getByText('Presentation · Lesson 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: '11' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '10' }))
    expect(screen.queryByText('Presentation · Lesson 2')).toBeNull()
  })

  it('removes a presentation immediately and keeps the plan with the same version id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({})),
    )
    render(
      <LibraryBrowser
        rows={starred}
        pinnedRows={[]}
        presentationRows={[presentation]}
        favPairs={[
          [11, 7],
          ['deckVersion:11', 8],
        ]}
        initial={{ q: '', subject: '', grade: '', view: 'favorites' }}
      />,
    )
    expect(screen.getByText('2 favourites')).toBeTruthy()
    const item = screen.getByText('Presentation · Lesson 2').closest('li')!
    fireEvent.click(within(item).getByRole('button', { name: 'Remove from favourites' }))
    await waitFor(() => expect(screen.queryByText('Presentation · Lesson 2')).toBeNull())
    expect(fetch).toHaveBeenCalledWith('/api/favorites/8', expect.anything())
    expect(screen.getByText('Cells')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove from favourites' })).toBeTruthy()
  })

  it('lists a plan starred from the results at once, and drops it when unstarred', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ doc: { id: 7 } })),
    )
    search({})
    fireEvent.click(screen.getByRole('button', { name: 'Add to favourites' }))
    await screen.findByRole('button', { name: 'Remove from favourites' })
    fireEvent.click(screen.getByRole('button', { name: 'My favourites' }))
    expect(screen.getByText('Cells')).toBeTruthy()
    expect(screen.getByText('1 plan')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove from favourites' }))
    await waitFor(() => expect(screen.queryByText('Cells')).toBeNull())
    expect(fetch).toHaveBeenLastCalledWith('/api/favorites/7', expect.anything())
  })

  it('keeps a second star when the first refresh was read before it was saved', async () => {
    let id = 6
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ doc: { id: ++id } })),
    )
    const library = (favPairs: [number, number][]) => (
      <LibraryBrowser
        rows={starred}
        pinnedRows={[]}
        favPairs={favPairs}
        initial={{ q: 'science', subject: '', grade: '' }}
      />
    )
    const { rerender } = render(library([]))
    for (const left of [2, 1]) {
      fireEvent.click(screen.getAllByRole('button', { name: 'Add to favourites' })[0])
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Add to favourites' })).toHaveLength(left),
      )
    }
    fireEvent.click(screen.getByRole('button', { name: 'My favourites' }))
    expect(screen.getByText('2 plans')).toBeTruthy()

    // The first star's refresh lands late, without the second star.
    const [first, second] = [Number(rows[0].id) + 10, Number(rows[1].id) + 10]
    rerender(library([[first, 7]]))
    expect(screen.getByText('2 plans')).toBeTruthy()

    // Once the server has shown both, its later pairs decide again.
    rerender(
      library([
        [first, 7],
        [second, 8],
      ]),
    )
    rerender(library([[first, 7]]))
    expect(screen.getByText('1 plan')).toBeTruthy()
  })

  it('follows a star changed in the versions panel', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.startsWith('/api/lesson-bundle-versions')
            ? { docs: [{ id: 11, semver: '1.0.0' }] }
            : url.startsWith('/api/favorites?where')
              ? { docs: [] }
              : { doc: { id: 7 } },
        ),
      ),
    )
    render(
      <LibraryBrowser
        rows={[{ ...starred[0], canEdit: true, versionCount: 2 }]}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: 'cells', subject: '', grade: '' }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '2 versions ▾' }))
    const panel = within(await screen.findByRole('dialog'))
    fireEvent.click(await panel.findByRole('button', { name: 'Add to favourites' }))
    await panel.findByRole('button', { name: 'Remove from favourites' })
    fireEvent.click(panel.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('button', { name: 'Remove from favourites' })).toBeTruthy()
  })

  it('drops an unstarred pinned version at once', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({})),
    )
    search({
      pinnedRows: [{ ...starred[0], versionId: 99, pinnedSemver: '1.0.2' }],
      favPairs: [[99, 5]],
    })
    fireEvent.click(screen.getByRole('button', { name: 'My favourites' }))
    expect(screen.getByText('1 plan')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove from favourites' }))
    await screen.findByText('0 plans')
  })
})

describe('library filters', () => {
  it('starts at All, supports multiple grades, and restores All after the last is unchecked', () => {
    browse()
    const all = screen.getByRole('checkbox', { name: 'All' }) as HTMLInputElement
    expect(all.checked).toBe(true)
    expect((screen.getByRole('combobox', { name: 'Subject' }) as HTMLSelectElement).value).toBe('')

    fireEvent.click(screen.getByRole('checkbox', { name: '10' }))
    expect(all.checked).toBe(false)
    expect(screen.queryByText('Genetics')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: '11' }))
    expect(screen.getByText('Cells')).toBeTruthy()
    expect(screen.getByText('Genetics')).toBeTruthy()
    expect(screen.queryByText('Acids')).toBeNull()

    fireEvent.click(screen.getByRole('checkbox', { name: '10' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '11' }))
    expect(all.checked).toBe(true)
    expect(screen.getByText('Acids')).toBeTruthy()
  })

  it('All clears individual grades and cannot leave every checkbox unchecked', () => {
    browse('10,11')
    fireEvent.click(screen.getByRole('checkbox', { name: 'All' }))
    for (const name of ['10', '11', '12']) {
      expect((screen.getByRole('checkbox', { name }) as HTMLInputElement).checked).toBe(false)
    }
    fireEvent.click(screen.getByRole('checkbox', { name: 'All' }))
    expect((screen.getByRole('checkbox', { name: 'All' }) as HTMLInputElement).checked).toBe(true)
  })

  it('combines multiple grades, a subject, and search without shrinking the available options', () => {
    browse('10,11')
    fireEvent.change(screen.getByRole('combobox', { name: 'Subject' }), {
      target: { value: 'Biology' },
    })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'genetics' } })
    expect(screen.getByText('Genetics')).toBeTruthy()
    expect(screen.queryByText('Cells')).toBeNull()
    expect(screen.queryByText('Acids')).toBeNull()
    expect(screen.getByRole('option', { name: 'Chemistry' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: '12' })).toBeTruthy()
    // Chemistry has no Grade 10 or 11 plans at all: that is "not available yet", not "no match".
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Chemistry' } })
    expect(
      screen.getByText('No Grade 10 or Grade 11 Chemistry lesson plans are available yet.'),
    ).toBeTruthy()
  })

  it('a search that excludes existing plans says they do not match', () => {
    browse('10')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } })
    expect(screen.getByText('No lesson plans match “zzz” with these filters.')).toBeTruthy()
  })

  it('lists a plan whose only match is a lesson title as a normal result (issue 1058)', () => {
    render(
      <LibraryBrowser
        rows={[
          ...rows,
          {
            id: 4,
            subjectName: 'Biology',
            grade: 10,
            substrandId: '1.4',
            substrandName: 'Chemicals of Life',
            strandName: 'Cell Biology',
            lessonCount: 2,
            lessonTitles: ['Introduction to Enzymes', 'Enzyme Activity'],
          },
        ]}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '' }}
      />,
    )
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'enzyme' } })
    expect(screen.getByText('Chemicals of Life')).toBeTruthy()
    expect(screen.queryByText('Cells')).toBeNull()
    expect(screen.queryByText('Introduction to Enzymes')).toBeNull()
  })

  it('commits the typed value before replacing the plan results', () => {
    const commits: { query: string; links: number }[] = []
    render(
      <React.Profiler
        id="catalogue"
        onRender={() => {
          const box = screen.getByRole<HTMLInputElement>('searchbox')
          commits.push({
            query: box.value,
            links: document.querySelectorAll('.substrand-link').length,
          })
        }}
      >
        <LibraryBrowser
          rows={rows}
          pinnedRows={[]}
          favPairs={[]}
          initial={{ q: '', subject: '', grade: '' }}
        />
      </React.Profiler>,
    )

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'genetics' } })

    expect(commits.filter(({ query }) => query === 'genetics')).toEqual([
      { query: 'genetics', links: 3 },
      { query: 'genetics', links: 1 },
    ])
    expect(screen.getByText('Genetics')).toBeTruthy()
  })

  it('round-trips multiple grades in the URL and restores a legacy single-grade URL on navigation', () => {
    vi.useFakeTimers()
    browse()
    fireEvent.click(screen.getByRole('checkbox', { name: '11' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '10' }))
    vi.advanceTimersByTime(250)
    expect(new URLSearchParams(window.location.search).get('grade')).toBe('10,11')

    // A pending write must not overwrite the restored history entry.
    fireEvent.click(screen.getByRole('checkbox', { name: '12' }))
    window.history.replaceState(null, '', '/?grade=12&subject=Chemistry')
    fireEvent(window, new PopStateEvent('popstate'))
    vi.advanceTimersByTime(250)
    expect(new URLSearchParams(window.location.search).get('grade')).toBe('12')
    expect((screen.getByRole('checkbox', { name: '12' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Acids')).toBeTruthy()
    expect(screen.queryByText('Genetics')).toBeNull()
  })

  it('treats invalid or unavailable grades as All', () => {
    browse('abc,99')
    expect((screen.getByRole('checkbox', { name: 'All' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Cells')).toBeTruthy()
  })

  it('treats an unavailable subject as All on first render and history navigation', () => {
    browse('', 'Physics')
    const select = screen.getByRole('combobox', { name: 'Subject' }) as HTMLSelectElement
    expect(select.value).toBe('')
    expect(screen.getByText('Cells')).toBeTruthy()
    expect(screen.getByText('Acids')).toBeTruthy()

    fireEvent.change(select, { target: { value: 'Biology' } })
    expect(screen.queryByText('Acids')).toBeNull()
    window.history.replaceState(null, '', '/?subject=Physics&grade=12')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(select.value).toBe('')
    expect(screen.getByText('Acids')).toBeTruthy()
    expect(screen.queryByText('Cells')).toBeNull()
  })

  it('always offers Grades 10, 11 and 12, and keeps grade=12 selected with no Grade 12 plans', () => {
    render(
      <LibraryBrowser
        rows={rows.filter((r) => r.grade === 10)}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '12' }}
      />,
    )
    for (const name of ['10', '11', '12'])
      expect(screen.getByRole('checkbox', { name })).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: '12' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('No Grade 12 lesson plans are available yet.')).toBeTruthy()
    expect(screen.queryByText('Cells')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all grades' }))
    expect(screen.getByText('Cells')).toBeTruthy()
  })

  it('offers a grade outside 10 to 12 when a plan exists at it', () => {
    render(
      <LibraryBrowser
        rows={[...rows, { ...rows[0], id: 9, grade: 9, substrandName: 'Plants' }]}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '9' }}
      />,
    )
    expect((screen.getByRole('checkbox', { name: '9' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('Plants')).toBeTruthy()
    expect(screen.queryByText('Cells')).toBeNull()
  })
})

describe('All lesson plans and My favourites', () => {
  const withVersions = rows.map((r) => ({ ...r, versionId: Number(r.id) * 10 }))

  it('switches views without a history entry, applies the filters to both, and writes view= to the URL', () => {
    vi.useFakeTimers()
    const before = window.history.length
    render(
      <LibraryBrowser
        rows={withVersions}
        pinnedRows={[]}
        favPairs={[[20, 1]]}
        initial={{ q: '', subject: '', grade: '' }}
      />,
    )
    const all = screen.getByRole('button', { name: 'All lesson plans' })
    const favs = screen.getByRole('button', { name: 'My favourites' })
    expect(all.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('3 plans')).toBeTruthy()

    fireEvent.click(favs)
    expect(favs.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Genetics')).toBeTruthy()
    expect(screen.queryByText('Cells')).toBeNull()
    expect(screen.getByText('1 plan')).toBeTruthy()
    vi.advanceTimersByTime(250)
    expect(new URLSearchParams(window.location.search).get('view')).toBe('favorites')
    expect(window.history.length).toBe(before)

    fireEvent.click(screen.getByRole('checkbox', { name: '10' }))
    expect(screen.queryByText('Genetics')).toBeNull()
    expect(screen.getByText('No lesson plans match these filters.')).toBeTruthy()
  })

  it('says how to add a favorite when there are none', () => {
    render(
      <LibraryBrowser
        rows={withVersions}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '', view: 'favorites' }}
      />,
    )
    expect(screen.getByText(/No favourites yet/)).toBeTruthy()
  })
})

describe('My subjects', () => {
  const teachingRows = rows.map((row) => ({ ...row, subjectGradeId: Number(row.id) }))
  const teaching = { userId: 5, subjects: [{ id: 1, label: 'Biology Grade 10' }] }

  afterEach(() => {
    document.cookie = `${catalogueViewCookieName(teaching.userId)}=; Path=/; Max-Age=0`
  })

  it.each([
    { savedView: 'all', label: 'All subjects', count: '3 plans' },
    { savedView: 'favorites', label: 'My favourites', count: '0 plans' },
  ] as const)(
    'renders remembered $label before browser JavaScript runs',
    ({ savedView, label, count }) => {
      const markup = document.createElement('div')
      markup.innerHTML = renderToString(
        <LibraryBrowser
          rows={teachingRows}
          pinnedRows={[]}
          favPairs={[]}
          initial={{ q: '', subject: '', grade: '' }}
          teaching={{ ...teaching, savedView }}
        />,
      )
      expect(markup.querySelector('button[aria-pressed="true"]')?.getAttribute('aria-label')).toBe(
        label,
      )
      expect(markup.querySelector('.filter-group--subject select')).not.toBeNull()
      expect(markup.querySelector('.filter-grades')).not.toBeNull()
      expect(markup.querySelector('.lp-teaching')).toBeNull()
      expect(markup.querySelector('.lp-views__count')?.textContent).toBe(count)
    },
  )

  function browseSubjects(
    subjects = teaching.subjects,
    initial = { q: '', subject: '', grade: '' },
    savedView?: CatalogueView,
  ) {
    return render(
      <LibraryBrowser
        rows={teachingRows}
        pinnedRows={[]}
        favPairs={[]}
        initial={initial}
        teaching={{ ...teaching, subjects, savedView }}
      />,
    )
  }

  it('starts with the saved subject-grade and searches only within it', () => {
    browseSubjects()
    expect(screen.getByRole('button', { name: 'My subjects' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(screen.getByText('Your subjects: Biology Grade 10 ·')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Change' }).getAttribute('href')).toBe('/what-i-teach')
    expect(screen.getByText('1 plan')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Subject' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Grades' })).toBeNull()
    expect(screen.getByText('Cells')).toBeTruthy()
    expect(screen.queryByText('Genetics')).toBeNull()
    expect(screen.queryByText('Acids')).toBeNull()

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Genetics' } })
    expect(screen.getByText('0 plans')).toBeTruthy()
    expect(screen.queryByText('Genetics')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All subjects' }))
    expect(screen.getByText('Genetics')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Subject' })).toBeTruthy()
  })

  it('starts on All when the saved subjects have no plans, even when My subjects was remembered', () => {
    const unrelatedRows = teachingRows.map((row) => ({ ...row, subjectGradeId: 2 }))
    render(
      <LibraryBrowser
        rows={unrelatedRows}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '' }}
        teaching={teaching}
      />,
    )
    expect(screen.getByRole('button', { name: 'All subjects' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(screen.getByText('Cells')).toBeTruthy()
  })

  it.each(['', 'zzz'])('links from empty My subjects to All and preserves query %s', (query) => {
    browseSubjects([{ id: 99, label: 'Biology Grade 11' }], { q: query, subject: '', grade: '' })
    fireEvent.click(screen.getByRole('button', { name: 'My subjects' }))
    expect(
      screen.getByText(
        query
          ? 'No lesson plans match “zzz” in your subjects.'
          : 'No lesson plans in your subjects yet.',
      ),
    ).toBeTruthy()
    fireEvent.click(
      screen.getByRole('button', {
        name: query ? 'Search all lesson plans' : 'See all lesson plans',
      }),
    )
    expect(screen.getByRole('button', { name: 'All subjects' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    if (query) expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe(query)
  })

  it('stores each chosen view in the browser and honors shared filter URLs', () => {
    const first = browseSubjects()
    const cookie = catalogueViewCookieName(teaching.userId)
    fireEvent.click(screen.getByRole('button', { name: 'All subjects' }))
    expect(document.cookie).toContain(`${cookie}=all`)
    fireEvent.click(screen.getByRole('button', { name: 'My favourites' }))
    expect(document.cookie).toContain(`${cookie}=favorites`)
    fireEvent.click(screen.getByRole('button', { name: 'My subjects' }))
    expect(document.cookie).toContain(`${cookie}=subjects`)
    first.unmount()
    browseSubjects(teaching.subjects, { q: '', subject: 'Chemistry', grade: '12' }, 'favorites')
    expect(screen.getByRole('button', { name: 'All subjects' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(screen.getByText('Acids')).toBeTruthy()
  })

  it.each([undefined, 'subjects'] as const)(
    'opens All subjects with an empty teaching list and saved view %s',
    (savedView) => {
      browseSubjects([], undefined, savedView)
      expect(
        screen.getByRole('button', { name: 'All subjects' }).getAttribute('aria-pressed'),
      ).toBe('true')
      fireEvent.click(screen.getByRole('button', { name: 'My subjects' }))
      expect(
        screen.getByRole('link', { name: 'Tell us what you teach' }).getAttribute('href'),
      ).toBe('/what-i-teach')
      expect(screen.getByText('0 plans')).toBeTruthy()
      expect(screen.queryByRole('searchbox')).toBeNull()
    },
  )
})

describe('catalogue groups and the resume row', () => {
  it('only shows the supporting documents disclosure on rows the caller can edit', () => {
    const { container } = render(
      <LibraryBrowser
        rows={rows.slice(0, 2).map((row, index) => ({
          ...row,
          versionId: index + 10,
          deliverables: ['lessonSequence', 'summaryTable'],
          canEdit: index === 0,
        }))}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: 'biology', subject: '', grade: '' }}
      />,
    )
    const [editable, readOnly] = container.querySelectorAll<HTMLElement>('.substrand-row')
    expect(within(editable).getByText('Supporting documents (1)')).toBeTruthy()
    expect(within(readOnly).queryByText(/Supporting documents/)).toBeNull()
    expect(within(readOnly).getByRole('button', { name: /^PDF$/ })).toBeTruthy()
    expect(within(readOnly).getByRole('button', { name: /^Word$/ })).toBeTruthy()
  })

  it('starts every strand group closed when the browser has no preferences', () => {
    const { container } = browse()
    const groups = container.querySelectorAll<HTMLDetailsElement>('details.strand-section')
    expect(groups).toHaveLength(3)
    expect(Array.from(groups, (group) => group.open)).toEqual([false, false, false])
  })

  it('remembers strands separately for each subject and grade', async () => {
    const grade10Key = 'lesson3:catalogue-strand:["Biology::10","n1"]'
    const grade11Key = 'lesson3:catalogue-strand:["Biology::11","n1"]'
    localStorage.setItem(grade10Key, '1')
    localStorage.setItem('lesson3:catalogue-strand:["Biology::11","n2"]', '1')
    localStorage.setItem('lesson3:catalogue-strand:["Chemistry::12","n1"]', 'invalid')
    const { container } = browse()
    const groups = container.querySelectorAll<HTMLDetailsElement>('details.strand-section')
    expect(Array.from(groups, (group) => group.open)).toEqual([true, false, false])

    fireEvent.click(groups[0].querySelector('summary')!)
    fireEvent.click(groups[1].querySelector('summary')!)
    await waitFor(() => {
      expect(localStorage.getItem(grade10Key)).toBeNull()
      expect(localStorage.getItem(grade11Key)).toBe('1')
    })
  })

  it('shows one resume link only when there is work, worded by whether it can be restored', () => {
    const { rerender } = render(
      <LibraryBrowser
        rows={rows}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '' }}
      />,
    )
    expect(screen.queryByText(/Pick up where you left off/)).toBeNull()
    const href = '/admin/collections/lesson-bundle-versions/7?edit=1'
    rerender(
      <LibraryBrowser
        rows={rows}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '' }}
        resume={{ label: 'Cells', href, restorable: true }}
      />,
    )
    expect(screen.getByRole('link', { name: 'Continue editing Cells' }).getAttribute('href')).toBe(
      href,
    )
    rerender(
      <LibraryBrowser
        rows={rows}
        pinnedRows={[]}
        favPairs={[]}
        initial={{ q: '', subject: '', grade: '' }}
        resume={{ label: 'Cells', href, restorable: false }}
      />,
    )
    expect(screen.getByRole('link', { name: 'Open to copy Cells' })).toBeTruthy()
  })
})
