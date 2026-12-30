'use client'

export function filterHeldItems<Item extends { title: string }>(items: Item[], query: string) {
  const term = query.trim().toLowerCase()
  return term ? items.filter(({ title }) => title.toLowerCase().includes(term)) : items
}

export function HeldListTools({
  searchLabel,
  query,
  onSearch,
  shown,
  total,
  action,
}: {
  searchLabel: string
  query: string
  onSearch: (query: string) => void
  shown: number
  total: number
  action: {
    label: string
    onClick: () => void
    disabled: boolean
    danger?: boolean
  }
}) {
  return (
    <div className="list-table__tools">
      <input
        type="search"
        className="lp-admin-list__search"
        aria-label={searchLabel}
        placeholder="Search by title"
        value={query}
        onChange={(event) => onSearch(event.target.value)}
      />
      <span aria-live="polite">
        {shown} of {total}
      </span>
      <button
        type="button"
        className={action.danger ? 'btn btn--danger' : 'btn btn--primary'}
        disabled={action.disabled}
        onClick={action.onClick}
      >
        {action.label}
      </button>
    </div>
  )
}
