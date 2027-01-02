/** Writes a step-by-step page as its section of `USER_GUIDE.md` (see `stepGuide.ts`). */
import { ROLE_CHIPS } from '../RoleChips'
import { pictureSrc, type StepGuide } from './stepGuide'

const START = ({ slug }: StepGuide) =>
  `<!-- START ${slug}: made by \`npm run generate:step-guides\` in app/. Do not edit here. -->`
const END = ({ slug }: StepGuide) => `<!-- END ${slug} -->`

function sectionOf(guide: StepGuide): string {
  const blocks = [`### Step by step: ${guide.title}`, ...guide.intro]
  // Each picture links to itself: a viewer that scales it to the text column can still open it full size.
  const picture = ({ file, alt }: { file: string; alt: string }) => {
    const src = `app/public${pictureSrc(guide, file)}`
    return `[![${alt}](${src})](${src})`
  }
  guide.steps.forEach((step, i) => {
    blocks.push(`#### ${i + 1}. ${step.title}`)
    if (step.who) blocks.push(`*Who: ${step.who.map((kind) => ROLE_CHIPS[kind]).join(', ')}*`)
    blocks.push(step.why)
    for (const part of step.parts) {
      if (part.title) blocks.push(`**${part.title}**`)
      blocks.push(
        part.do.map((line, n) => `${n + 1}. ${line}`).join('\n'),
        ...(part.picture ? [picture(part.picture)] : []),
        `**When it worked:** ${part.worked}`,
      )
    }
    if (step.more) blocks.push(`More detail:`, step.more.map((line) => `- ${line}`).join('\n'))
    if (step.table) {
      const { head, rows } = step.table
      const lines = [head, head.map(() => '---'), ...rows]
      blocks.push(lines.map((cells) => `| ${cells.join(' | ')} |`).join('\n'))
    }
  })
  return blocks.join('\n\n')
}

/** `USER_GUIDE.md` with each page's section, between its two markers, replaced by a fresh one. */
export function withStepGuides(userGuide: string, guides: StepGuide[]): string {
  return guides.reduce((text, guide) => {
    const start = text.indexOf(START(guide))
    const end = text.indexOf(END(guide))
    if (start < 0 || end < start) {
      throw new Error(
        `USER_GUIDE.md needs these two lines where "${guide.title}" goes:\n${START(guide)}\n${END(guide)}`,
      )
    }
    const before = text.slice(0, start + START(guide).length)
    return `${before}\n\n${sectionOf(guide)}\n\n${text.slice(end)}`
  }, userGuide)
}
