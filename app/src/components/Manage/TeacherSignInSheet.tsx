'use client'

import { PRODUCT_NAME } from '@/lib/productName'
import React from 'react'
import { Button } from '@payloadcms/ui'
import Modal from '../Modal'
import { linkIsLoopback } from '../../lib/emailLinkBase'
import { FIRST_SIGN_IN_PATH, type TeacherCodeSheet } from '../../lib/teacherSignInContract'
import { responseErrorMessage } from '../../lib/wireError'
import styles from './teacherSignInSheet.module.css'

export async function requestNewTeacherCodes(
  apiBase: string,
  ids: number[],
  options?: { skipMissing: boolean },
): Promise<TeacherCodeSheet> {
  const response = await fetch(`${apiBase}/users/new-sign-in-codes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, ...options }),
  })
  if (!response.ok) {
    throw new Error(await responseErrorMessage(response, 'Could not make new codes. Try again.'))
  }
  return (await response.json()) as TeacherCodeSheet
}

export function TeacherSignInSheet({
  sheet,
  schoolName,
  onClose,
  onAddMore,
}: {
  sheet: TeacherCodeSheet
  schoolName: string | null
  onClose: () => void
  onAddMore?: () => void
}) {
  const address = new URL(FIRST_SIGN_IN_PATH, window.location.origin).href
  const expires = new Intl.DateTimeFormat('en-KE', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Africa/Nairobi',
  }).format(new Date(sheet.expiresAt))

  const confirmDiscard = (discard: () => void) => {
    if (window.confirm('Close this sheet? Print it first if you still need these codes.')) {
      discard()
    }
  }
  const confirmClose = () => confirmDiscard(onClose)

  return (
    <Modal
      title="Teacher sign-in sheet"
      className={styles.dialog}
      onClose={confirmClose}
      closeOnBackdrop={false}
    >
      <p className={styles.screenOnly}>
        Print this sheet now. The site cannot show these codes again after you close the sheet.
      </p>
      {linkIsLoopback(address) && (
        <p className={styles.screenOnly} role="status">
          Other devices cannot open this address. Open Manage at the school address and ask for new
          codes under Accounts.
        </p>
      )}
      <section className={styles.sheet} aria-label="Sign-in instructions and codes">
        <h3>{schoolName || PRODUCT_NAME}</h3>
        <ol>
          <li>Connect to the ARES network.</li>
          <li>
            Go to{' '}
            <a href={address} target="_blank" rel="noreferrer">
              {address}
            </a>
            .
          </li>
          <li>Enter your name, email address, and the special code shown on this list.</li>
          <li>Choose your password.</li>
          <li>Click Confirm.</li>
        </ol>
        <p>Codes work once, until {expires}.</p>
        <table>
          <colgroup>
            <col />
            <col />
            <col className={styles.codeColumn} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Code</th>
            </tr>
          </thead>
          <tbody>
            {sheet.codes.map(({ id, name, email, code }) => (
              <tr key={id}>
                <td>{name}</td>
                <td>{email}</td>
                <td className={styles.code}>{code}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <div className={`${styles.actions} ${styles.screenOnly}`}>
        <Button type="button" buttonStyle="primary" onClick={() => window.print()}>
          Print sign-in sheet
        </Button>
        {onAddMore && (
          <button type="button" className="btn" onClick={() => confirmDiscard(onAddMore)}>
            Add more people
          </button>
        )}
        <button type="button" className="btn" onClick={confirmClose}>
          Close sheet
        </button>
      </div>
    </Modal>
  )
}
