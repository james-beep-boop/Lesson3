/**
 * The step-by-step Guide pages (issue 1449): what a page is made of.
 *
 * ⚑ ONE SOURCE. A page's words and pictures are one `StepGuide` in this folder. The app page renders it
 * (`StepGuideArticle.tsx`), and `npm run generate:step-guides` writes its section of `USER_GUIDE.md`
 * (`userGuide.ts`); `tests/unit/stepGuides.spec.tsx` fails when that section is out of date.
 *
 * To add a page: write its content file here, add it to `STEP_GUIDES` (`index.ts`) and to the Guide menu
 * (`GuideMenu/stepPages.ts`), add its `page.tsx` under `app/(frontend)/guide/`, and take its pictures in
 * `tests/e2e/guidePictures.e2e.spec.ts`.
 *
 * Text is plain, with two marks that mean the same in Markdown: `*Edit*` for a name on the screen and
 * a pair of backticks for something to type.
 */
import type { RoleChipKind } from '../RoleChips'

interface StepPart {
  /** Names the choice, when a step offers more than one. */
  title?: string
  /** One action per line. It must work without the picture, whose circles carry these line numbers. */
  do: string[]
  /** Left out only when the step happens outside the app, or its pages are shown elsewhere. */
  picture?: { file: string; alt: string }
  /** What the teacher sees when it worked. */
  worked: string
}

interface Step {
  title: string
  who?: readonly RoleChipKind[]
  /** One sentence: what this step is for. */
  why: string
  parts: StepPart[]
  /** Shown closed, under "More detail". */
  more?: string[]
  /** A table after the lines of `more`. */
  table?: { head: string[]; rows: string[][] }
}

export interface StepGuide {
  /** The page's address, `/guide/<slug>`, and its pictures' folder. */
  slug: string
  title: string
  intro: string[]
  steps: Step[]
}

export const stepGuidePath = ({ slug }: StepGuide) => `/guide/${slug}`

/** A picture's address in the app. The file is in `app/public`, so a school needs no internet for it. */
export const pictureSrc = ({ slug }: StepGuide, file: string) => `/guide/steps/${slug}/${file}`

export const pictureFiles = ({ steps }: StepGuide) =>
  steps.flatMap(({ parts }) => parts.flatMap(({ picture }) => picture?.file ?? []))
