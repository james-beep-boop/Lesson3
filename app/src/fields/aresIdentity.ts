import type { TextField } from 'payload'
import { systemOnly } from '../access/bundle'

export const aresIdentityField = (name: string): TextField => ({
  name,
  type: 'text',
  access: { create: systemOnly, update: systemOnly },
  admin: { hidden: true, readOnly: true },
})
