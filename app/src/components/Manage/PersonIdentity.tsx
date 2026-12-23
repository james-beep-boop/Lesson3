import React from 'react'

/** The same compact name/address pair in Accounts and Roles & Access. */
export function PersonIdentity({ name, email }: { name: React.ReactNode; email?: string }) {
  return (
    <span className="lp-manage__who">
      <span className="lp-manage__who-name">{name}</span>
      {email && <span className="lp-manage__who-email">{email}</span>}
    </span>
  )
}
