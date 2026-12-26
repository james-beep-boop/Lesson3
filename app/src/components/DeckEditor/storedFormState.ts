import type { FormState } from 'payload'

/**
 * Payload's flat form state for a stored spec, so what reads the editor's form can read a saved
 * version too: groups and arrays are containers, leaves values. As
 * in Payload, an empty array has the value 0 and no `rows` at all.
 */
export function storedFormState(spec: Record<string, unknown>): FormState {
  const state: FormState = {}
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value)) {
      state[path] = value.length
        ? {
            value: value.length,
            rows: value.map((_, index) => ({ id: `${path}.${index}` })),
            disableFormData: true,
          }
        : { value: 0 }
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
