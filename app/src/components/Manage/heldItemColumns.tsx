import type { ListColumn } from '../ListTable'

/** Columns that Recently deleted and Replaced plans and presentations share. */
type HeldItem = { title: string; subjectGrade: string | null; daysLeft: number }

export const titleColumn: ListColumn<HeldItem> = {
  label: 'Title',
  render: (item) => item.title,
  sortBy: (item) => item.title,
}

export const subjectGradeColumn: ListColumn<HeldItem> = {
  label: 'Subject and grade',
  render: (item) => item.subjectGrade ?? 'Unknown',
  sortBy: (item) => item.subjectGrade ?? '',
}

export const daysLeftColumn: ListColumn<HeldItem> = {
  label: 'Days left',
  render: ({ daysLeft }) => (
    <span className={daysLeft <= 3 ? 'list-table__soon' : undefined}>
      {daysLeft}
      <span className="phone-only"> {daysLeft === 1 ? 'day' : 'days'} left</span>
    </span>
  ),
  sortBy: (item) => item.daysLeft,
}
