import { wireErrorMessage } from '@/lib/wireError'

export async function saveGettingStarted(
  action: 'read-site' | 'read-grant' | 'remind' | 'hide' | 'show' | 'mark-done',
  body?: object,
): Promise<void> {
  const response = await fetch(`/api/getting-started/${action}`, {
    method: 'POST',
    ...(body
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  if (!response.ok)
    throw new Error(await wireErrorMessage(response, 'Could not save your checklist. Try again.'))
}
