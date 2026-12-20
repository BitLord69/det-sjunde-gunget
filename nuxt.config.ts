import { createRequire } from 'node:module'
import tailwindcss from '@tailwindcss/vite'

function windowsLibsqlBinary() {
  const client = createRequire(createRequire(import.meta.url).resolve('@libsql/client'))
  return createRequire(client.resolve('libsql')).resolve('@libsql/win32-x64-msvc')
}

const SITE_URL = 'https://www.sjundegunget.se'

// Nuxt configuration for Det 7:e Gunget
export default defineNuxtConfig({
  // libSQL loads its optional Windows binary dynamically. Trace the installed
  // driver's own binary so standalone Windows builds can run without NODE_PATH.
  nitro: {
    externals: {
      traceInclude: process.platform === 'win32' && process.arch === 'x64'
        ? [windowsLibsqlBinary()]
        : [],
    },
  },
  future: {
    compatibilityVersion: 4,
  },
  experimental: {
    appManifest: false,
  },
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  app: {
    head: {
      title: 'Det 7:e Gunget | Blues och rock med glimt i ögat',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'description', content: 'Blues, rock, egna låtar och precis lagom mycket oväsen. Det 7:e Gunget från Ängelholm & Skåne.' },
        { name: 'theme-color', content: '#e2bd72' },
        { property: 'og:site_name', content: 'Det 7:e Gunget' },
        { property: 'og:title', content: 'Det 7:e Gunget | Blues och rock med glimt i ögat' },
        { property: 'og:description', content: 'Blues, rock, egna låtar och precis lagom mycket oväsen. Spelningar, musik och gött gung.' },
        { property: 'og:type', content: 'website' },
        { property: 'og:image', content: '/media/og/og-share.jpg' },
        { property: 'og:image:width', content: '1200' },
        { property: 'og:image:height', content: '630' },
        { property: 'og:image:alt', content: 'Det 7:e Gunget - Blues & Rock \'n\' Roll' },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:title', content: 'Det 7:e Gunget | Blues och rock med glimt i ögat' },
        { name: 'twitter:description', content: 'Blues, rock, egna låtar och precis lagom mycket oväsen. Se gig och lyssna i jukeboxen!' },
        { name: 'twitter:image', content: '/media/og/og-share.jpg' },
      ],
      link: [
        { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
        { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon.png' },
        { rel: 'icon', type: 'image/webp', href: '/media/brand/favicon.webp' },
        { key: 'apple-touch-icon', rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
      ],
    },
  },
  vite: {
    plugins: [tailwindcss()],
  },
  modules: [
    '@nuxt/image',
    '@nuxt/fonts',
    '@nuxt/icon',
    '@nuxtjs/i18n',
    '@nuxtjs/color-mode',
    '@nuxtjs/sitemap',
    '@nuxtjs/robots',
    '@nuxt/eslint',
    '@vercel/speed-insights/nuxt',
  ],
  css: ['~/assets/css/main.css'],
  fonts: {
    families: [
      { name: 'Inter', provider: 'google' },
      { name: 'Castoro', provider: 'google', weights: [400], styles: ['normal', 'italic'] },
    ],
  },
  i18n: {
    baseUrl: SITE_URL,
    defaultLocale: 'sv',
    strategy: 'prefix_except_default',
    locales: [
      { code: 'sv', language: 'sv-SE', name: 'Svenska', file: 'sv.json' },
      { code: 'en', language: 'en-US', name: 'English', file: 'en.json' },
    ],
    langDir: '../i18n/locales',
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'i18n_redirected',
      redirectOn: 'root',
    },
  },
  colorMode: {
    preference: 'system',
    fallback: 'dark',
    dataValue: 'theme',
    classSuffix: '',
  },
  image: {
    quality: 80,
    format: ['webp'],
    none: {},
  },
  routeRules: {
    '/admin': { ssr: false },
    '/admin/**': { ssr: false },
  },
  site: {
    url: SITE_URL,
    name: 'Det 7:e Gunget',
    description: 'Blues, rock och lagom mycket oväsen.',
  },
  sitemap: {
    exclude: ['/admin/**', '/api/**'],
  },
  robots: {
    groups: [
      {
        userAgent: ['*'],
        disallow: ['/admin', '/admin/**'],
      },
    ],
  },
})