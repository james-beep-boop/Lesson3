import { redirect } from 'next/navigation'

/**
 * The Update page's old address (issue 885). Old links and bookmarks land on `/update`, which keeps
 * its own sign-in and Site-administrator checks, so this page needs none of its own.
 */
export default function OldUpdatePage(): never {
  redirect('/update')
}
