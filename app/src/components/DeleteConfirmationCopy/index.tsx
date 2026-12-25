'use client'

import type { AcceptedLanguages } from '@payloadcms/translations'
import { TranslationProvider, useConfig, useTranslation } from '@payloadcms/ui'
import { usePathname } from 'next/navigation'
import { useMemo, type ReactNode } from 'react'

import { restoreAfterDelete } from '../../lib/deletedItemsCopy'
import { DeletedItemsRetention } from '../Manage/DeletedItemsRetention'

const restorable = new Set([
  'lesson-plans',
  'lesson-bundle-versions',
  'decks',
  'deck-versions',
  'supporting-files',
])

/** Add the same notice to Payload's single and bulk delete dialogs for the five collections. */
export function DeleteConfirmationCopy({
  children,
  retentionDays,
}: {
  children: ReactNode
  retentionDays: number
}) {
  const pathname = usePathname()
  const { config } = useConfig()
  const { i18n, languageOptions, switchLanguage } = useTranslation()
  const prefix = `${config.routes.admin}/collections/`
  const applies =
    pathname.startsWith(prefix) && restorable.has(pathname.slice(prefix.length).split('/')[0])
  const translations = useMemo(() => {
    const { general } = i18n.translations
    if (!applies || typeof general !== 'object') return i18n.translations
    const updated = { ...general }
    for (const [key, text] of Object.entries(general)) {
      if (
        typeof text === 'string' &&
        (key === 'aboutToDelete' || key.startsWith('aboutToDeleteCount'))
      ) {
        updated[key] = `${text} ${restoreAfterDelete(retentionDays)}`
      }
    }
    return { ...i18n.translations, general: updated }
  }, [applies, i18n.translations, retentionDays])

  return (
    <TranslationProvider
      dateFNSKey={i18n.dateFNSKey}
      fallbackLang={i18n.fallbackLanguage as AcceptedLanguages}
      language={i18n.language}
      languageOptions={languageOptions}
      switchLanguageServerAction={async (lang) => {
        if (switchLanguage) await switchLanguage(lang as AcceptedLanguages)
      }}
      translations={translations}
    >
      <DeletedItemsRetention days={retentionDays}>{children}</DeletedItemsRetention>
    </TranslationProvider>
  )
}
