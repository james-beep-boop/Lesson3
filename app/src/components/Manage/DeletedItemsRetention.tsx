'use client'

import { createContext, useContext, type ReactNode } from 'react'

import { defaultDeletedItemsRetentionDays, restoreAfterDelete } from '../../lib/deletedItemsCopy'

const RetentionContext = createContext(defaultDeletedItemsRetentionDays)

export function DeletedItemsRetention({ days, children }: { days: number; children: ReactNode }) {
  return <RetentionContext value={days}>{children}</RetentionContext>
}

export const useDeletedItemsRetention = () => useContext(RetentionContext)

export const useRestoreAfterDelete = () => restoreAfterDelete(useDeletedItemsRetention())
