'use client'

import { PRODUCT_NAME } from '@/lib/productName'
import React from 'react'
import { Button } from '@payloadcms/ui'
import Modal from '../Modal'
import { linkIsLoopback } from '../../lib/emailLinkBase'
import { QrSvg } from './ResetLinkQr'
import type { TeacherCodeSheet } from '../../lib/teacherSignInContract'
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
  // The saved school address for teachers, as the server read it when it made these codes (issue
  // 979); else the address this browser is using. Teachers sign in on the ordinary sign-in page,
  // with the code as a one-time temporary password (issue 982).
  const { schoolAddress } = sheet
  const address = new URL('/login', schoolAddress || window.location.origin).href
  const loopback = linkIsLoopback(address)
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
      {loopback && (
        <p className={styles.screenOnly} role="status">
          Other devices cannot open this address.{' '}
          {schoolAddress
            ? 'Change School address for teachers in Manage → System → Features.'
            : 'Open Manage at the school address.'}{' '}
          Go to People to get new codes.
        </p>
      )}
      <section className={styles.sheet} aria-label="Sign-in instructions and codes">
        <h3>{schoolName || PRODUCT_NAME}</h3>
        <ol>
          <li>Connect to the school Wi-Fi (the ARES network).</li>
          <li>
            Open{' '}
            <a href={address} target="_blank" rel="noreferrer">
              {address}
            </a>
            {loopback ? '.' : ' (or scan the code below).'}
          </li>
          <li>Sign in with your email address and your code from this list as the password.</li>
          <li>Choose your own password.</li>
        </ol>
        {!loopback && (
          <figure className={styles.qr}>
            <QrSvg text={address} label={`QR code of ${address}`} />
            <figcaption>Or scan this on the school Wi-Fi</figcaption>
          </figure>
        )}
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
