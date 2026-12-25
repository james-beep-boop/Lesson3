import NotFoundPage from '@/components/NotFoundPage'

/** Unknown URLs (via `[...missing]`) and every `notFound()` outside `/lessons/<id>`. */
export default function NotFound() {
  return <NotFoundPage what="page" />
}
