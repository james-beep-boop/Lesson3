/** Shown only on a phone. The words are for Manage; another page passes its own. */
export function ComputerOnlyNote({
  children = 'To change this, open Manage on a computer.',
}: {
  children?: string
}) {
  return <p className="computer-only-note phone-only">{children}</p>
}
