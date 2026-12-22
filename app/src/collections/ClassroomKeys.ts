import type { CollectionConfig } from 'payload'

import { CLASSROOM_KEYS_SLUG } from '../lib/classroomManager'

const nobody = () => false

/**
 * The one school key ARES Classroom Manager uses when nobody is signed in (issue 1090; contract
 * `docs/CLASSROOM-MANAGER-API.md` §7, SPEC §8).
 *
 * ⚑ A PROGRAM'S KEY, NOT A PERSON AND NOT A USER TYPE. Payload's own API-key strategy signs a request
 * in with `Authorization: classroom-keys API-Key <secret>`, so the key arrives as `req.user` with
 * `collection: 'classroom-keys'`: `staffUser` refuses it, and every gate treats it as signed out. The
 * only way in is `endpoints/classroomAccess.ts`.
 *
 * ⚑ EVERY OTHER DOOR IS SHUT HERE: no password sign-in (`disableLocalStrategy`), no REST routes at all
 * (`endpoints: false` removes the auth ones too, such as `refresh-token`, `me` and `init`), no access
 * for anyone, hidden from the admin panel. `endpoints/classroomKey.ts` is the only writer.
 *
 * Payload stores the secret encrypted, looks it up by an HMAC of it, and removes both from every read.
 */
export const ClassroomKeys: CollectionConfig = {
  slug: CLASSROOM_KEYS_SLUG,
  auth: { useAPIKey: true, disableLocalStrategy: true, maxLoginAttempts: 0 },
  admin: { hidden: true, useAsTitle: 'id' },
  lockDocuments: false,
  endpoints: false,
  graphQL: false,
  access: {
    admin: nobody,
    create: nobody,
    read: nobody,
    update: nobody,
    delete: nobody,
    unlock: nobody,
  },
  // Payload's own key fields let a login manage a key by its own rule; it applies this field's access to
  // all of them (installed payload `auth/baseFields/apiKey`), so those doors are shut too.
  fields: [
    {
      name: 'apiKey',
      type: 'text',
      access: { create: nobody, read: nobody, update: nobody },
    },
  ],
}
