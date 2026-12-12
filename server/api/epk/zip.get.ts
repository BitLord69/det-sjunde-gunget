import fs from 'node:fs/promises'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import JSZip from 'jszip'
import { db } from '../../db/client'
import { epkDocuments, galleryItems, siteSettings } from '../../db/schema'
import { recordPublicAnalyticsEvent } from '../../utils/analytics'

export default defineEventHandler(async (event) => {
  await enforceRateLimit(event, {
    scope: 'epk-zip',
    maxRequests: 8,
    windowMs: 10 * 60 * 1000,
    errorMessage: 'För många nedladdningar av presskitet på kort tid. Vänta en liten stund.',
  })

  // Record EPK ZIP download in Arrangörsradar (ignores admin & bots automatically)
  recordPublicAnalyticsEvent(event, {
    eventType: 'epk_zip_download',
    path: '/epk',
    targetId: 'epk-zip',
    targetLabel: 'Komplett Presskit (.zip)',
  }).catch(() => {})

  const zip = new JSZip()

  // 1. Fetch active EPK press photos
  const photos = await db
    .select()
    .from(galleryItems)
    .where(eq(galleryItems.isEpk, true))

  // 2. Fetch active EPK documents
  const docs = await db
    .select()
    .from(epkDocuments)
    .where(eq(epkDocuments.isActive, true))

  // 3. Fetch notification email from site_settings
  let contactEmail = 'info@sjundegunget.se'
  try {
    const settingsList = await db.select().from(siteSettings)
    const emailSetting = settingsList.find(s => s.key === 'notification_email')?.value
    if (emailSetting) {
      contactEmail = emailSetting.split(/[,;]/)[0]?.trim() || contactEmail
    }
  } catch {
    // Ignore settings read error
  }

  // Folders inside the zip
  const photosFolder = zip.folder('Pressfoton-HighRes')
  const logosFolder = zip.folder('Logotyper-Grafik')
  const docsFolder = zip.folder('Arrangorsdokument-PDF')

  const publicRoot = path.resolve(process.cwd(), 'public')

  // Helper to load file buffer from local public dir or remote URL
  const loadFileBuffer = async (fileUrl: string): Promise<Buffer | null> => {
    try {
      if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://')) {
        const res = await fetch(fileUrl)
        if (!res.ok) return null
        const arrayBuf = await res.arrayBuffer()
        return Buffer.from(arrayBuf)
      }

      // Local file in /public/ with strict path-containment check
      const cleanPath = fileUrl.startsWith('/') ? fileUrl.slice(1) : fileUrl
      const localPath = path.resolve(publicRoot, cleanPath)
      if (!localPath.startsWith(publicRoot + path.sep)) {
        return null
      }
      return await fs.readFile(localPath)
    } catch (err: unknown) {
      console.warn(`[EPK Zip] Could not read file ${fileUrl}:`, err instanceof Error ? err.message : String(err))
      return null
    }
  }

  const brandLogos = [
    { name: 'Det-7e-Gunget-Logotyp-Cirkel.webp', path: '/media/brand/Logotyp.webp' },
    { name: 'Det-7e-Gunget-Logotyp-Badge.webp', path: '/media/brand/Logotyp_mini.webp' },
  ]

  // Fetch all photos, logos, and documents in parallel instead of sequentially
  const [loadedPhotos, loadedLogos, loadedDocs] = await Promise.all([
    Promise.all(photos.map(async (p, index) => ({ p, index, buf: await loadFileBuffer(p.mediaUrl) }))),
    Promise.all(brandLogos.map(async (logo) => ({ logo, buf: await loadFileBuffer(logo.path) }))),
    Promise.all(docs.map(async (d, index) => ({ d, index, buf: await loadFileBuffer(d.fileUrl) }))),
  ])

  // Add already-compressed media with STORE (no wasted CPU re-compressing JPEG/WebP/PDF)
  if (photosFolder) {
    for (const { p, index, buf } of loadedPhotos) {
      if (buf) {
        const ext = path.extname(p.mediaUrl) || '.jpg'
        const safeTitle = (p.epkTitleSv || p.captionSv || `Bandfoto-${index + 1}`)
          .replace(/[^a-zA-Z0-9åäöÅÄÖ _-]/g, '')
          .trim()
        photosFolder.file(`${index + 1}-${safeTitle}${ext}`, buf, { compression: 'STORE' })
      }
    }
  }

  if (logosFolder) {
    for (const { logo, buf } of loadedLogos) {
      if (buf) {
        logosFolder.file(logo.name, buf, { compression: 'STORE' })
      }
    }
  }

  if (docsFolder) {
    for (const { d, index, buf } of loadedDocs) {
      if (buf) {
        const ext = path.extname(d.fileUrl) || `.${d.fileType || 'pdf'}`
        const safeTitle = d.titleSv.replace(/[^a-zA-Z0-9åäöÅÄÖ _-]/g, '').trim()
        docsFolder.file(`${index + 1}-${safeTitle}${ext}`, buf, { compression: 'STORE' })
      }
    }
  }

  // Add README text file
  const readmeContent = `=====================================================
DET 7:e GUNGET — OFFICIELLT ARRANGÖRS- & PRESSKIT (EPK)
=====================================================

Webbplats: https://sjundegunget.se
Arrangörssida: https://sjundegunget.se/epk
Bokning & Kontakt: ${contactEmail}

OM BANDET:
Det 7:e Gunget levererar tung gungande bluesrock med svängig soul,
fett munspel, distad Hammond och ett sound som träffar rakt i magen.
4 erfarna musiker med rötterna i 60- och 70-talets råa bluespuls!

MEDLEMMAR:
- Janis: Huvudsång & Munspel
- Marcus: Elgitarr & Körsång
- Bosse: Bas & Körsång
- Jonas: Trumset

BILD- & MATERIALRÄTTIGHETER:
Samtliga bilder och logotyper i detta pressarkiv är godkända för fri
användning vid marknadsföring av bandets spelningar och recensioner/press.
Vid publicering av pressfoton, ange gärna:
"Foto: Det 7:e Gunget"

INNEHÅLL I DETTA ARKIV:
- /Pressfoton-HighRes/ : Högupplösta press- och bandfoton (300 DPI)
- /Logotyper-Grafik/   : Officiella högupplösta logotyper för affischer & tryck
- /Arrangorsdokument-PDF/ : Tryckfärdiga affischer och tekniska bilagor

För tekniska frågor, scenplot och patchlista (13 kanaler), besök:
https://sjundegunget.se/epk
`
  zip.file('README-Presskit.txt', readmeContent, {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
  })

  const dateStr = new Date().toISOString().split('T')[0]
  const filename = `Det-7e-Gunget-Komplett-Presskit-${dateStr}.zip`

  setResponseHeaders(event, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': zipBuffer.length.toString(),
    'Cache-Control': 'no-cache',
  })

  return zipBuffer
})
