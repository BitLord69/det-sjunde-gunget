import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

function collectVueFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectVueFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.vue')) {
      results.push(fullPath)
    }
  }
  return results
}

const NON_CANONICAL_PATTERNS = [
  { name: 'flex-shrink-* (use shrink-*)', regex: /\b(?:[a-z0-9-[\]]+:)?flex-shrink(?:-0)?\b/g },
  { name: 'flex-grow* (use grow*)', regex: /\b(?:[a-z0-9-[\]]+:)?flex-grow(?:-0)?\b/g },
  { name: 'bg-gradient-to-* (use bg-linear-to-*)', regex: /\b(?:[a-z0-9-[\]]+:)?bg-gradient-to-(?:t|tr|r|br|b|bl|l|tl)\b/g },
  {
    name: 'leading !important utility (use trailing !)',
    regex: /(?<=[\s'":])!(?:text|bg|border|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-|max-|flex|grid|hidden|block|inline|opacity|z-|rounded|shadow|ring|outline|cursor|font|leading|tracking|scale|translate|rotate)-[a-z0-9-/[\]]+/g,
  },
  { name: 'w-[1px]/h-[1px] (use w-px/h-px)', regex: /\b(?:[a-z0-9-[\]]+:)?(?:min-|max-)?[wh]-\[1px\]/g },
  { name: 'max-w-[36px] (use max-w-9)', regex: /\b(?:[a-z0-9-[\]]+:)?(?:min-|max-)?[wh]-\[36px\]/g },
  { name: 'scale-[1.02] (use scale-102)', regex: /\b(?:[a-z0-9-[\]]+:)?scale-\[1\.02\]/g },
]

function findViolations(filePath) {
  const source = readFileSync(filePath, 'utf8')
  const templateMatch = source.match(/<template>([\s\S]*)<\/template>/)
  if (!templateMatch) return []
  const template = templateMatch[1]

  const violations = []
  for (const { name, regex } of NON_CANONICAL_PATTERNS) {
    const matches = [...template.matchAll(regex)].map((m) => m[0])
    if (matches.length > 0) {
      violations.push(`${name}: ${matches.join(', ')}`)
    }
  }
  return violations
}

for (const relPath of ['app/components/SiteHeader.vue', 'app/components/VinylSingleCard.vue']) {
  test(`${relPath} uses canonical Tailwind CSS v4 utility classes`, () => {
    const violations = findViolations(resolve(process.cwd(), relPath))
    assert.deepEqual(
      violations,
      [],
      `Found non-canonical Tailwind v4 classes in ${relPath}:\n${violations.join('\n')}`,
    )
  })
}

test('all app/**/*.vue templates use canonical Tailwind CSS v4 utility classes', () => {
  const appDir = resolve(process.cwd(), 'app')
  const vueFiles = collectVueFiles(appDir)
  assert.ok(vueFiles.length > 0, 'Expected Vue files under app/')

  const allViolations = []
  for (const filePath of vueFiles) {
    const violations = findViolations(filePath)
    if (violations.length > 0) {
      const rel = relative(process.cwd(), filePath).replace(/\\/g, '/')
      allViolations.push(`${rel}:\n  ${violations.join('\n  ')}`)
    }
  }

  assert.deepEqual(
    allViolations,
    [],
    `Found non-canonical Tailwind v4 classes:\n${allViolations.join('\n')}`,
  )
})
