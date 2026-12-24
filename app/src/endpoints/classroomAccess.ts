/**
 * Who may read Classroom Navigator's addresses (contract `docs/CLASSROOM-MANAGER-API.md` §5.1, §7,
 * §8). One decision, shared by every endpoint a school key may call.
 *
 * | Case                                                        | Answer                        |
 * |-------------------------------------------------------------|-------------------------------|
 * | a school key, not from the server itself                    | 403 `not_from_server`         |
 * | a school key that is wrong, revoked, replaced or restored   | 401 `not_signed_in`           |
 * | a school key revoked or replaced while the request ran      | 401 `not_signed_in`           |
 * | a person                                                    | what the endpoint's rule says |
 *
 * ⚑ A REQUEST CARRYING A KEY IS JUDGED BY THE KEY ALONE. Payload tries the key first and then the
 * cookie, so a revoked key sent beside someone's cookie would otherwise be answered as that person.
 * The address check comes before the key check, so nobody off the server can test a key.
 */
import type { PayloadRequest } from 'payload'

import { isSiteAdmin, staffUser } from '../access'
import {
  CLASSROOM_KEYS_SLUG,
  isClassroomKeyRequest,
  readyForClassroomManager,
} from '../lib/classroomManager'
import { currentClassroomKey } from '../lib/currentClassroomKey'
import { cameByServerOnlyPort } from '../lib/serverOnlyPort'
import { json } from './respond'

export const NO_STORE = { 'Cache-Control': 'no-store' }

const notSignedIn = () => json({ error: 'not_signed_in' }, 401, NO_STORE)
export const notFromServer = () => json({ error: 'not_from_server' }, 403, NO_STORE)

/** A person's rule: null to let them in, or the refusal. */
type PersonRule = (req: PayloadRequest) => Response | null
type Handler = (req: PayloadRequest) => Promise<Response>

/** Staff who can open Classroom Navigator and read Official content. */
export const classroomStaffRule: PersonRule = (req) => {
  const caller = staffUser(req.user)
  return caller?._verified && !caller.signInDisabled && readyForClassroomManager(caller)
    ? null
    : notSignedIn()
}

/** Site Administrators who have finished setting up their account. */
export const siteAdministratorRule: PersonRule = (req) => {
  const caller = staffUser(req.user)
  if (!caller || !caller._verified || caller.signInDisabled) return notSignedIn()
  if (!isSiteAdmin(caller) || !readyForClassroomManager(caller)) {
    return json({ error: 'forbidden' }, 403, NO_STORE)
  }
  return null
}

/** Is the key this request signed in with the school's key, now? A row a restore brought back is not. */
async function keyWorks(req: PayloadRequest): Promise<boolean> {
  const user = req.user
  if (user?.collection !== CLASSROOM_KEYS_SLUG) return false
  return (await currentClassroomKey(req.payload, req))?.id === user.id
}

/**
 * Wrap a read so the school key may use it, and people as `personRule` says. The key is checked again
 * after `handler` has its answer: replacing a key makes a new row, so an answer that was still being
 * prepared when the key was revoked or replaced is dropped.
 */
export const classroomRead =
  (personRule: PersonRule, handler: Handler): Handler =>
  async (req) => {
    if (!isClassroomKeyRequest(req.headers)) return personRule(req) ?? handler(req)
    if (!cameByServerOnlyPort(req.headers)) return notFromServer()
    if (!(await keyWorks(req))) return notSignedIn()
    const answer = await handler(req)
    return (await keyWorks(req)) ? answer : notSignedIn()
  }
