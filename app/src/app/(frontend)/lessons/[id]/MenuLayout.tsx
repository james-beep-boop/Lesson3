import React from 'react'

export function MenuGroup({
  label,
  children,
}: {
  label?: 'Download' | 'Email' | 'Discuss'
  children: React.ReactNode
}) {
  return (
    <div className="share-menu__group" role={label ? 'group' : undefined} aria-label={label}>
      {label && <p className="share-menu__group-label">{label.toUpperCase()}</p>}
      {children}
    </div>
  )
}

export function MenuFormatRow({
  label,
  muted = false,
  children,
}: {
  label: string
  muted?: boolean
  children: React.ReactNode
}) {
  return (
    <div className="share-menu__row">
      {muted ? <span className="muted">{label}</span> : <strong>{label}</strong>}
      <div className="share-menu__formats">{children}</div>
    </div>
  )
}

export function MenuFormatButton({
  label,
  hideOnPhone = false,
  children,
  ...props
}: Pick<React.ComponentProps<'button'>, 'onClick' | 'disabled' | 'aria-disabled'> & {
  label?: string
  hideOnPhone?: boolean
  children: React.ReactNode
}) {
  const buttonClass = hideOnPhone
    ? 'btn btn--quiet btn--compact share-menu__phone-hidden'
    : 'btn btn--quiet btn--compact'
  return (
    <button type="button" className={buttonClass} aria-label={label} {...props}>
      {children}
    </button>
  )
}
