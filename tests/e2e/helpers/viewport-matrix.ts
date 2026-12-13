export interface ViewportSpec {
  name: string
  width: number
  height: number
  isMobile?: boolean
  hasTouch?: boolean
}

/**
 * Mandatory responsive viewport matrix (Section 9)
 */
export const MANDATORY_VIEWPORTS: ViewportSpec[] = [
  { name: 'mobile-320', width: 320, height: 568, isMobile: true, hasTouch: true },
  { name: 'mobile-360', width: 360, height: 800, isMobile: true, hasTouch: true },
  { name: 'mobile-375', width: 375, height: 812, isMobile: true, hasTouch: true },
  { name: 'mobile-390', width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: 'mobile-430', width: 430, height: 932, isMobile: true, hasTouch: true },
  { name: 'mobile-landscape-844', width: 844, height: 390, isMobile: true, hasTouch: true },
  { name: 'tablet-768', width: 768, height: 1024, hasTouch: true },
  { name: 'tablet-landscape-1024', width: 1024, height: 768 },
  { name: 'desktop-1280', width: 1280, height: 720 },
  { name: 'desktop-1366', width: 1366, height: 768 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'desktop-1920', width: 1920, height: 1080 },
]

/**
 * Fast representative subset for routine CI & quick feedback
 */
export const FAST_VIEWPORTS: ViewportSpec[] = [
  { name: 'mobile-320', width: 320, height: 568, isMobile: true, hasTouch: true },
  { name: 'mobile-390', width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: 'tablet-768', width: 768, height: 1024, hasTouch: true },
  { name: 'desktop-1024', width: 1024, height: 768 },
  { name: 'desktop-1366', width: 1366, height: 768 },
  { name: 'desktop-1440', width: 1440, height: 900 },
]

/**
 * Tailwind CSS v4 breakpoint boundary widths (below / at / above)
 */
export const BREAKPOINT_BOUNDARY_WIDTHS: number[] = [
  639, 640, 641,
  767, 768, 769,
  1023, 1024, 1025,
  1279, 1280, 1281,
  1535, 1536, 1537,
]

/**
 * Effective narrow content widths accounting for conventional ~15px scrollbars
 * (e.g., 305px emulates a 320px viewport with a 15px space-consuming scrollbar
 * in headless Chromium where overlay scrollbars are used by default).
 */
export const EFFECTIVE_NARROW_WIDTHS: number[] = [305, 320, 345, 360, 375, 390]

/**
 * EPK press-photo gallery responsive widths covering narrow mobile,
 * effective scrollbar width (305px), and before/at/after sm (640px) & lg (1024px)
 * grid column-count transitions where individual cards become narrower.
 */
export const EPK_FULL_WIDTHS: number[] = [
  305, 320, 360, 375, 390, 414, 430, 480,
  639, 640, 641,
  768, 820, 900,
  1023, 1024, 1025,
  1100, 1280, 1366, 1440, 1920,
]

export const EPK_FAST_WIDTHS: number[] = [305, 320, 360, 390, 639, 640, 768, 1023, 1024, 1366]

/**
 * Header responsive viewports including 305px effective content width emulation
 * and mobile landscape orientations.
 */
export const HEADER_FULL_VIEWPORTS: ViewportSpec[] = [
  { name: 'effective-305', width: 305, height: 568, isMobile: true, hasTouch: true },
  { name: 'mobile-320', width: 320, height: 568, isMobile: true, hasTouch: true },
  { name: 'mobile-360', width: 360, height: 800, isMobile: true, hasTouch: true },
  { name: 'mobile-375', width: 375, height: 812, isMobile: true, hasTouch: true },
  { name: 'mobile-390', width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: 'mobile-430', width: 430, height: 932, isMobile: true, hasTouch: true },
  { name: 'mobile-landscape-568', width: 568, height: 320, isMobile: true, hasTouch: true },
  { name: 'mobile-landscape-844', width: 844, height: 390, isMobile: true, hasTouch: true },
  { name: 'tablet-768', width: 768, height: 1024, hasTouch: true },
  { name: 'tablet-landscape-1024', width: 1024, height: 768 },
  { name: 'desktop-1280', width: 1280, height: 720 },
  { name: 'desktop-1366', width: 1366, height: 768 },
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'desktop-1920', width: 1920, height: 1080 },
]

export const NAV_DENSITY_WIDTHS: number[] = [
  1024, 1100, 1200, 1279, 1280, 1300, 1366, 1440, 1536, 1920,
]

export interface PublicRouteSpec {
  path: string
  enPath: string
  label: string
}

export const PUBLIC_ROUTES: PublicRouteSpec[] = [
  { path: '/', enPath: '/en', label: 'Startsidan' },
  { path: '/news', enPath: '/en/news', label: 'Nyheter' },
  { path: '/gigs', enPath: '/en/gigs', label: 'Spelningar' },
  { path: '/music', enPath: '/en/music', label: 'Jukebox & Musik' },
  { path: '/lyrics', enPath: '/en/lyrics', label: 'Låttexter' },
  { path: '/about', enPath: '/en/about', label: 'Om Bandet' },
  { path: '/gallery', enPath: '/en/gallery', label: 'Fotogalleri' },
  { path: '/videos', enPath: '/en/videos', label: 'Videor' },
  { path: '/fancentral', enPath: '/en/fancentral', label: 'Fan Central' },
  { path: '/contact', enPath: '/en/contact', label: 'Kontakt & Bokning' },
  { path: '/epk', enPath: '/en/epk', label: 'Presskit / EPK' },
  { path: '/privacy', enPath: '/en/privacy', label: 'Integritet & Kakor' },
]
