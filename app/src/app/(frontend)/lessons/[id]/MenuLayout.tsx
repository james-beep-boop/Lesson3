import React from 'react'

export function MenuGroup({
  label,
  children,
}: {
  label?: 'Download' | 'Email' | 'Discuss' | 'Other documents' | 'Send to a colleague'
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
  tone = 'strong',
  children,
}: {
  label: string
  tone?: 'strong' | 'muted' | 'normal'
  children: React.ReactNode
}) {
  return (
    <div className="share-menu__row">
      {tone === 'strong' ? (
        <strong>{label}</strong>
      ) : (
        <span className={tone === 'muted' ? 'muted' : undefined}>{label}</span>
      )}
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
