import Link from 'next/link'

/** The Technician guide page: docs/OPS.md Part 1 in the app (issue 867). */
const TECHNICIAN_GUIDE_PATH = '/guide/technician'

/**
 * A link to the Technician guide, optionally to one of its sections (an id from OPS.md, such as
 * `update-content-manager`). ⚑ Only Site administrators can open the page, so only render this for
 * them.
 */
export function TechnicianGuideLink({ section }: { section?: string }) {
  return (
    <Link href={section ? `${TECHNICIAN_GUIDE_PATH}#${section}` : TECHNICIAN_GUIDE_PATH}>
      Technician guide
    </Link>
  )
}
