import { expect, type Locator, type Page } from '@playwright/test'

export interface OverflowOffender {
  tag: string
  id: string
  className: string
  right: number
  left: number
  width: number
  text: string
}

export interface DocumentOverflowReport {
  clientWidth: number
  scrollWidth: number
  overflowPx: number
  offenders: OverflowOffender[]
}

/**
 * Inspects document-level horizontal overflow comparing scrollWidth to clientWidth
 * and identifies offending elements for actionable failure diagnostics.
 */
export async function measureDocumentOverflow(
  page: Page,
  tolerancePx = 2,
): Promise<DocumentOverflowReport> {
  return await page.evaluate((tol) => {
    const docEl = document.documentElement
    const clientWidth = docEl.clientWidth
    const scrollWidth = docEl.scrollWidth
    const overflowPx = Math.max(0, scrollWidth - clientWidth)
    const offenders: OverflowOffender[] = []

    if (overflowPx > tol) {
      const elements = document.querySelectorAll('body *')
      for (const el of elements) {
        const style = window.getComputedStyle(el)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        // Skip elements inside intentional horizontal scroll containers
        let ancestor = el.parentElement
        let insideAllowedScroll = false
        while (ancestor && ancestor !== document.body) {
          const aStyle = window.getComputedStyle(ancestor)
          if (
            (aStyle.overflowX === 'auto' || aStyle.overflowX === 'scroll') &&
            ancestor.scrollWidth > ancestor.clientWidth
          ) {
            insideAllowedScroll = true
            break
          }
          ancestor = ancestor.parentElement
        }
        if (insideAllowedScroll) continue

        const rect = el.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) continue
        if (rect.right > clientWidth + tol || rect.left < -tol) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            className: typeof el.className === 'string' ? el.className.slice(0, 90) : '',
            right: Math.round(rect.right),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 45),
          })
          if (offenders.length >= 8) break
        }
      }
    }

    return { clientWidth, scrollWidth, overflowPx, offenders }
  }, tolerancePx)
}

export async function assertNoDocumentOverflow(
  page: Page,
  contextLabel: string,
  tolerancePx = 2,
): Promise<void> {
  const report = await measureDocumentOverflow(page, tolerancePx)
  const details = report.offenders
    .map(
      (o) =>
        `  - <${o.tag}${o.id ? `#${o.id}` : ''}> right=${o.right}px left=${o.left}px w=${o.width}px class="${o.className}" text="${o.text}"`,
    )
    .join('\n')

  expect(
    report.scrollWidth,
    `Oavsiktlig horisontell overflow (${contextLabel}): scrollWidth=${report.scrollWidth}px > clientWidth=${report.clientWidth}px (+${report.overflowPx}px)\nOffending elements:\n${details || '  (none identified)'}`,
  ).toBeLessThanOrEqual(report.clientWidth + tolerancePx)
}

/**
 * Verifies that an interactive control is fully visible within the viewport
 * and not horizontally clipped by any overflow:hidden/clip ancestor.
 */
export async function assertControlNotClipped(
  locator: Locator,
  label: string,
  tolerancePx = 2,
): Promise<void> {
  await expect(locator, `${label} ska vara synlig`).toBeVisible()

  const result = await locator.evaluate((el, tol) => {
    const rect = el.getBoundingClientRect()
    const vw = document.documentElement.clientWidth
    const clippedBy: string[] = []

    if (rect.right > vw + tol) {
      clippedBy.push(`viewport right (${Math.round(rect.right)}px > ${vw}px)`)
    }
    if (rect.left < -tol) {
      clippedBy.push(`viewport left (${Math.round(rect.left)}px < 0px)`)
    }

    let parent = el.parentElement
    while (parent && parent !== document.documentElement) {
      const style = window.getComputedStyle(parent)
      if (style.overflowX === 'hidden' || style.overflowX === 'clip') {
        const pRect = parent.getBoundingClientRect()
        if (rect.right > pRect.right + tol) {
          clippedBy.push(
            `<${parent.tagName.toLowerCase()}> right (${Math.round(rect.right)}px > ${Math.round(pRect.right)}px)`,
          )
        }
        if (rect.left < pRect.left - tol) {
          clippedBy.push(
            `<${parent.tagName.toLowerCase()}> left (${Math.round(rect.left)}px < ${Math.round(pRect.left)}px)`,
          )
        }
      }
      parent = parent.parentElement
    }

    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      clippedBy,
    }
  }, tolerancePx)

  expect(result.width, `${label} har bredd 0`).toBeGreaterThan(0)
  expect(result.height, `${label} har höjd 0`).toBeGreaterThan(0)
  expect(
    result.clippedBy,
    `${label} är klippt av förälder eller viewport: ${result.clippedBy.join('; ')}`,
  ).toEqual([])
}

export async function dismissCookieBannerNecessaryOnly(page: Page): Promise<void> {
  const btn = page
    .locator('button:has-text("Endast nödvändiga"), button:has-text("Necessary only")')
    .first()
  const appeared = await btn
    .waitFor({ state: 'visible', timeout: 2500 })
    .then(() => true)
    .catch(() => false)
  if (appeared) {
    await btn.click()
    await page.waitForTimeout(250)
  }
}
