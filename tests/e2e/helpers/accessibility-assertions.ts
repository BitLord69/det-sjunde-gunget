import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

export interface A11yAuditOptions {
  include?: string[]
  exclude?: string[]
  disableRules?: string[]
  /** Fail only on impacts at or above these levels (default: critical & serious) */
  failOnImpacts?: Array<'critical' | 'serious' | 'moderate' | 'minor'>
}

export async function runAxeAudit(page: Page, options: A11yAuditOptions = {}) {
  let builder = new AxeBuilder({ page }).withTags([
    'wcag2a',
    'wcag2aa',
    'wcag21a',
    'wcag21aa',
    'wcag22aa',
  ])

  for (const selector of options.include || []) {
    builder = builder.include(selector)
  }
  for (const selector of options.exclude || []) {
    builder = builder.exclude(selector)
  }
  if (options.disableRules && options.disableRules.length > 0) {
    builder = builder.disableRules(options.disableRules)
  }

  return await builder.analyze()
}

export async function assertNoAxeViolations(
  page: Page,
  contextLabel: string,
  options: A11yAuditOptions = {},
): Promise<void> {
  const results = await runAxeAudit(page, options)
  const failImpacts = new Set(options.failOnImpacts ?? ['critical', 'serious'])

  const blocking = results.violations.filter((v) =>
    v.impact ? failImpacts.has(v.impact as 'critical' | 'serious' | 'moderate' | 'minor') : true,
  )

  const summary = blocking
    .map((v) => {
      const nodes = v.nodes
        .slice(0, 3)
        .map((n) => `    target=${n.target.join(' ')} html=${n.html.slice(0, 120)}`)
        .join('\n')
      return `  [${v.impact}] ${v.id}: ${v.help}\n${nodes}`
    })
    .join('\n')

  expect(
    blocking,
    `Tillgänglighetsfel (axe-core) i ${contextLabel}:\n${summary}`,
  ).toEqual([])
}
