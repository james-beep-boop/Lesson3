import { redirect } from 'next/navigation'

/**
 * Open self-registration (2026-07-09) now lives on the sign-in page, as its Create an account tab
 * (issue 672). This address stays for the links that already point here (the verify-email page, the
 * Guide, emails, bookmarks). `/login` itself sends a signed-in user on, and shows first-run setup
 * while the installation has no users, so both still hold here.
 */
export default function SignupPage() {
  redirect('/login?tab=create')
}
