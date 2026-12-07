import type { FormState } from 'payload'

/** Payload's flat form state for a stored spec: groups and arrays are containers, leaves values. */
export function deckFormState(spec: Record<string, unknown>): FormState {
  const state: FormState = {}
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value)) {
      state[path] = {
        value: value.length,
        rows: value.map((_, index) => ({ id: `${path}.${index}` })),
        disableFormData: value.length > 0,
      }
      value.forEach((row, index) => walk(row, `${path}.${index}`))
    } else if (value && typeof value === 'object') {
      if (!/\.\d+$/.test(path)) state[path] = { disableFormData: true }
      else state[`${path}.id`] = { value: path }
      for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`)
    } else state[path] = { value }
  }
  walk(spec, 'spec')
  return state
}
