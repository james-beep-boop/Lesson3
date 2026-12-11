import type { nodemailerAdapter } from '@payloadcms/email-nodemailer'

// nodemailer 10 moved `auth` from the base connection options to the transport options (types only;
// `createTransport` accepts it at runtime), but Payload's adapter still types `transportOptions` as
// the connection options. Widen the type here, derived from the adapter's own signature so it keeps
// tracking whatever Payload declares.
export type SmtpTransportOptions = NonNullable<
  NonNullable<Parameters<typeof nodemailerAdapter>[0]>['transportOptions']
> & { auth?: { user?: string; pass?: string } }

// Longest wait, in ms, at each stage of one SMTP send. nodemailer's defaults are 2 minutes to connect,
// 30 seconds for the greeting and 10 minutes of silence, so one send to a dead mail server would hold
// the shared job runner (which waits for each batch to finish) for minutes, once per retry, and PDF
// exports queue behind it. connectionTimeout covers the DNS lookup, the connection and the greeting
// together. socketTimeout is the silence allowed after that. So a server that accepts the connection
// and then says nothing fails within about 30 seconds in total.
export const SMTP_TIMEOUT_MS = 15_000

export function buildSmtpTransportOptions(
  {
    host,
    port,
    user,
    pass,
  }: { host: string | undefined; port: number; user: string | undefined; pass: string | undefined },
  timeoutMs: number = SMTP_TIMEOUT_MS,
): SmtpTransportOptions {
  return {
    host,
    port,
    // Port 465 = implicit TLS; anything else (e.g. 587) = STARTTLS.
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
    dnsTimeout: timeoutMs,
  }
}
