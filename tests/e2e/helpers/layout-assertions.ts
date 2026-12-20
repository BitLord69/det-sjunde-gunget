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
  configuredViewportWidth: number | null
  innerWidth: number
  clientWidth: number
  scrollWidth: number
  scrollbarWidth: number
  overflowPx: number
  offenders: OverflowOffender[]
}

export interface CollectionControlFailure {
  itemIndex: number
  itemLabel: string
  itemWidth: number
  controlLabel: string
  reason: string
  clippedPx: number
  ancestor?: string
}

export interface CollectionAuditReport {
  itemCount: number
  controlCount: number
  minItemWidth: number
  maxItemWidth: number
  failures: CollectionControlFailure[]
}

/**
 * Level 1 — Document-level fit.
 * Inspects document-level horizontal overflow comparing scrollWidth to clientWidth,
 * records effective scrollbar width, and identifies offending elements.
 */
export async function measureDocumentOverflow(
  page: Page,
  tolerancePx = 2,
): Promise<DocumentOverflowReport> {
  const configuredViewportWidth = page.viewportSize()?.width ?? null
  const raw = await page.evaluate((tol) => {
    const docEl = document.documentElement
    const innerWidth = window.innerWidth
    const clientWidth = docEl.clientWidth
    const scrollWidth = docEl.scrollWidth
    const scrollbarWidth = Math.max(0, innerWidth - clientWidth)
    const overflowPx = Math.max(0, scrollWidth - clientWidth)
    const offenders: OverflowOffender[] = []

    if (overflowPx > tol) {
      const elements = document.querySelectorAll('body *')
      for (const el of elements) {
        const style = window.getComputedStyle(el)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        // Skip elements inside intentional horizontal scroll or clipped containers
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

    return { innerWidth, clientWidth, scrollWidth, scrollbarWidth, overflowPx, offenders }
  }, tolerancePx)

  return { configuredViewportWidth, ...raw }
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

/**
 * Level 2 & 3 — Repeated-component & interactive-content verification.
 * Enumerates EVERY rendered item matching `itemSelector`, verifies every interactive
 * control inside it fits the item and all clipping ancestors, does not overlap sibling
 * controls, and is not disabled or zero-sized. Fails if fewer than `minItems` exist.
 */
export async function assertCollectionControlsFit(
  page: Page,
  options: {
    itemSelector: string
    controlSelector?: string
    contextLabel: string
    minItems?: number
    tolerancePx?: number
  },
): Promise<CollectionAuditReport> {
  const {
    itemSelector,
    controlSelector = 'a[href], button',
    contextLabel,
    minItems = 1,
    tolerancePx = 2,
  } = options

  const report = await page.evaluate(
    ({ itemSel, ctrlSel, tol }) => {
      const vw = document.documentElement.clientWidth
      const items = Array.from(document.querySelectorAll<HTMLElement>(itemSel))
      const widths: number[] = []
      let controlCount = 0
      const failures: Array<{
        itemIndex: number
        itemLabel: string
        itemWidth: number
        controlLabel: string
        reason: string
        clippedPx: number
        ancestor?: string
      }> = []

      items.forEach((item, idx) => {
        const iRect = item.getBoundingClientRect()
        const itemWidth = Math.round(iRect.width)
        widths.push(itemWidth)
        const heading = item.querySelector('h1, h2, h3, h4, h5')
        const itemLabel = (heading?.textContent || `item-${idx}`).trim().slice(0, 50)

        const controls = Array.from(item.querySelectorAll<HTMLElement>(ctrlSel)).filter((el) => {
          const st = window.getComputedStyle(el)
          return st.display !== 'none' && st.visibility !== 'hidden'
        })

        const ctrlRects: Array<{ label: string; rect: DOMRect }> = []

        for (const ctrl of controls) {
          controlCount++
          const cRect = ctrl.getBoundingClientRect()
          const cLabel = (
            ctrl.getAttribute('aria-label') ||
            ctrl.textContent ||
            ctrl.tagName
          )
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 50)

          if (cRect.width <= 0 || cRect.height <= 0) {
            failures.push({
              itemIndex: idx,
              itemLabel,
              itemWidth,
              controlLabel: cLabel,
              reason: 'zero-size',
              clippedPx: 0,
            })
            continue
          }

          if ((ctrl as HTMLButtonElement).disabled) {
            failures.push({
              itemIndex: idx,
              itemLabel,
              itemWidth,
              controlLabel: cLabel,
              reason: 'unexpectedly-disabled',
              clippedPx: 0,
            })
          }

          if (cRect.right > vw + tol || cRect.left < -tol) {
            const clip = Math.round(Math.max(cRect.right - vw, -cRect.left))
            failures.push({
              itemIndex: idx,
              itemLabel,
              itemWidth,
              controlLabel: cLabel,
              reason: 'offscreen-viewport',
              clippedPx: clip,
              ancestor: `viewport(${vw}px)`,
            })
          }

          if (cRect.right > iRect.right + tol || cRect.left < iRect.left - tol) {
            const clip = Math.round(Math.max(cRect.right - iRect.right, iRect.left - cRect.left))
            failures.push({
              itemIndex: idx,
              itemLabel,
              itemWidth,
              controlLabel: cLabel,
              reason: 'overflows-item-card',
              clippedPx: clip,
              ancestor: `${item.tagName.toLowerCase()}(w=${itemWidth}px)`,
            })
          }

          // Check all clipping ancestors (overflow: hidden | clip)
          let parent = ctrl.parentElement
          while (parent && parent !== document.documentElement) {
            const pStyle = window.getComputedStyle(parent)
            if (pStyle.overflowX === 'hidden' || pStyle.overflowX === 'clip') {
              const pRect = parent.getBoundingClientRect()
              if (cRect.right > pRect.right + tol || cRect.left < pRect.left - tol) {
                const clip = Math.round(
                  Math.max(cRect.right - pRect.right, pRect.left - cRect.left),
                )
                failures.push({
                  itemIndex: idx,
                  itemLabel,
                  itemWidth,
                  controlLabel: cLabel,
                  reason: 'clipped-by-ancestor',
                  clippedPx: clip,
                  ancestor: `<${parent.tagName.toLowerCase()}>`,
                })
                break
              }
            }
            parent = parent.parentElement
          }

          ctrlRects.push({ label: cLabel, rect: cRect })
        }

        // Check pairwise overlap between sibling controls inside the same card
        for (let i = 0; i < ctrlRects.length; i++) {
          for (let j = i + 1; j < ctrlRects.length; j++) {
            const a = ctrlRects[i]!
            const b = ctrlRects[j]!
            const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left)
            const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top)
            if (overlapX > 2 && overlapY > 2) {
              failures.push({
                itemIndex: idx,
                itemLabel,
                itemWidth,
                controlLabel: `${a.label} <> ${b.label}`,
                reason: 'control-overlap',
                clippedPx: Math.round(Math.min(overlapX, overlapY)),
              })
            }
          }
        }
      })

      return {
        itemCount: items.length,
        controlCount,
        minItemWidth: widths.length ? Math.min(...widths) : 0,
        maxItemWidth: widths.length ? Math.max(...widths) : 0,
        failures,
      }
    },
    { itemSel: itemSelector, ctrlSel: controlSelector, tol: tolerancePx },
  )

  expect(
    report.itemCount,
    `${contextLabel}: förväntade minst ${minItems} renderade komponenter för "${itemSelector}", hittade ${report.itemCount}`,
  ).toBeGreaterThanOrEqual(minItems)

  const summary = report.failures
    .slice(0, 10)
    .map(
      (f) =>
        `  - #${f.itemIndex} "${f.itemLabel}" (card=${f.itemWidth}px) [${f.controlLabel}]: ${f.reason} (${f.clippedPx}px${f.ancestor ? `, ${f.ancestor}` : ''})`,
    )
    .join('\n')

  expect(
    report.failures,
    `Komponentnivå-klippning eller överlapp i ${contextLabel} (${report.itemCount} kort, ${report.controlCount} kontroller):\n${summary}`,
  ).toEqual([])

  return report
}

/**
 * Level 3 — Hit-test reachability check.
 * Verifies a control's center point is not obscured by sticky headers, banners, or adjacent overlays.
 */
export async function assertControlHitTestable(
  locator: Locator,
  label: string,
): Promise<void> {
  await expect(locator, `${label} ska vara synlig`).toBeVisible()
  await locator.scrollIntoViewIfNeeded()

  const hit = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const topEl = document.elementFromPoint(cx, cy)
    const reachable = Boolean(topEl && (topEl === el || el.contains(topEl) || topEl.contains(el)))
    return {
      reachable,
      topTag: topEl?.tagName.toLowerCase() || 'none',
      topClass: typeof topEl?.className === 'string' ? topEl.className.slice(0, 60) : '',
    }
  })

  expect(
    hit.reachable,
    `${label} skyms av annat element vid klickpunkten (<${hit.topTag} class="${hit.topClass}">)`,
  ).toBe(true)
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

// SSR controls can be visible before Vue attaches their event handlers.
export async function waitForHydration(page: Page) {
  await page.waitForFunction(() => {
    const root = document.querySelector<HTMLElement & {
      __vue_app__?: { $nuxt: { isHydrating: boolean } }
    }>('#__nuxt')
    return root?.__vue_app__?.$nuxt.isHydrating === false
  })
}
