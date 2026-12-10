export const canEmailAccountConfirmation = (): boolean => !!process.env.SMTP_HOST?.trim()

export const usesEmailedConfirmation = (enabled: unknown): boolean =>
  enabled === true && canEmailAccountConfirmation()
