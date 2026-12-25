/**
 * Compare two presentations by content, ignoring the build-date stamps (developer/CI tool).
 *
 *   npx tsx scripts/compare-decks.ts <a.pptx> <b.pptx>
 *   npx tsx scripts/compare-decks.ts <folderA> <folderB>
 *
 * Two files: prints "Same deck" or one line per differing part (part, slide, kind).
 * Two folders: pairs the `.pptx` files with the same name, compares each pair, lists files found on
 * one side only, and ends with a summary such as "12 same, 1 different, 2 only in A".
 *
 * Exit 0 when everything matches, 1 when anything differs or is on one side only, 2 on a missing
 * file or folder or a file JSZip cannot read. In folder mode such a pair is listed as unreadable,
 * the other pairs and the summary are still printed, and the exit is 2. Two folders with no decks
 * print "0 same, 0 different" and exit 0. What counts as the same deck is `compareDecks`
 * (src/decks/compareDecks.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { compareDecks, type DeckDifference } from '../src/decks/compareDecks'

function differenceLine({ part, slide, kind }: DeckDifference): string {
  return [part, slide ? `slide ${slide}` : '', kind].filter(Boolean).join('  ')
}

async function compareFiles(a: string, b: string): Promise<DeckDifference[]> {
  // A missing file throws here with its path in the message.
  const [bytesA, bytesB] = [readFileSync(a), readFileSync(b)]
  try {
    return (await compareDecks(bytesA, bytesB)).differences
  } catch (error) {
    throw new Error(`${a} vs ${b}: ${(error as Error).message}`)
  }
}

async function compareFolders(a: string, b: string): Promise<number> {
  // Only files: a subfolder named like a deck (archive.pptx) is not one. statSync follows links.
  const decks = (dir: string) =>
    readdirSync(dir).filter(
      (name) => /\.pptx$/i.test(name) && statSync(path.join(dir, name)).isFile(),
    )
  const inA = new Set(decks(a))
  const inB = new Set(decks(b))
  const names = [...new Set([...inA, ...inB])].sort((x, y) =>
    x.localeCompare(y, 'en', { numeric: true }),
  )
  const counts = { same: 0, different: 0, onlyA: 0, onlyB: 0, unreadable: 0 }
  for (const name of names) {
    if (!inB.has(name)) {
      counts.onlyA++
      console.log(`${name}: only in A`)
    } else if (!inA.has(name)) {
      counts.onlyB++
      console.log(`${name}: only in B`)
    } else {
      // A bad pair is reported and counted; the rest of the folder is still compared.
      const differences = await compareFiles(path.join(a, name), path.join(b, name)).catch(
        (error: Error) => {
          counts.unreadable++
          console.log(`${name}: unreadable: ${error.message}`)
          return null
        },
      )
      if (!differences) continue
      if (differences.length === 0) {
        counts.same++
        console.log(`${name}: same`)
      } else {
        counts.different++
        console.log(`${name}: different`)
        for (const difference of differences) console.log(`  ${differenceLine(difference)}`)
      }
    }
  }
  const summary = [`${counts.same} same`, `${counts.different} different`]
  if (counts.onlyA) summary.push(`${counts.onlyA} only in A`)
  if (counts.onlyB) summary.push(`${counts.onlyB} only in B`)
  if (counts.unreadable) summary.push(`${counts.unreadable} unreadable`)
  console.log(summary.join(', '))
  if (counts.unreadable) return 2
  return counts.different + counts.onlyA + counts.onlyB === 0 ? 0 : 1
}

async function main(args: string[]): Promise<number> {
  if (args.length !== 2) {
    console.error('Usage: compare-decks <a.pptx> <b.pptx> | <folderA> <folderB>')
    return 2
  }
  const [a, b] = args as [string, string]
  try {
    const folders = [a, b].map((target) => statSync(target).isDirectory())
    if (folders[0] !== folders[1]) throw new Error('give two .pptx files or two folders')
    if (folders[0]) return await compareFolders(a, b)
    const differences = await compareFiles(a, b)
    if (differences.length === 0) {
      console.log('Same deck')
      return 0
    }
    for (const difference of differences) console.log(differenceLine(difference))
    return 1
  } catch (error) {
    console.error(`compare-decks: ${(error as Error).message}`)
    return 2
  }
}

process.exitCode = await main(process.argv.slice(2))
