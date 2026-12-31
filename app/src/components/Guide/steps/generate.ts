/**
 * `npm run generate:step-guides` (from `app/`): rewrites the step-by-step sections of `USER_GUIDE.md`
 * from the content files in this folder. Run it after every change to one and commit the result.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { STEP_GUIDES } from './index'
import { withStepGuides } from './userGuide'

const path = fileURLToPath(new URL('../../../../../USER_GUIDE.md', import.meta.url))
writeFileSync(path, withStepGuides(readFileSync(path, 'utf8'), STEP_GUIDES), 'utf8')
console.log(`Wrote ${path}`)
