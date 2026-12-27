/**
 * The Boresha Learning icon on its white tile, at the left of every header (issue 1305). Decoration
 * beside the written name, so its `alt` is empty. The tile and its sizes: `.brand__icon` in
 * `app/app-chrome.scss`, and the sign-in pages' own sizes in `(frontend)/styles.css`.
 */
export default function BrandIcon() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="brand__icon" src="/logos/boresha-icon.svg" alt="" width={44} height={44} />
  )
}
