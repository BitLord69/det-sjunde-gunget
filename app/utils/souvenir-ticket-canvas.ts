import QRCode from 'qrcode'
import { drawRoundedRect, loadCrossOriginImage } from './studio-shared'
import { formatCalendarIsoDate, formatGigDateInStockholm, getCalendarDateParts } from './timelineGroups'

export type SouvenirTicketTheme = 'cream' | 'midnight'

export interface SouvenirTicketGig {
  id: string
  date: number | string | Date
  venue: string
  city: string
  status?: string | null
  isFree?: boolean | null
  notesSv?: string | null
  notesEn?: string | null
  posterUrl?: string | null
}

export interface SouvenirTicketRenderOptions {
  gig: SouvenirTicketGig
  theme: SouvenirTicketTheme
  locale: 'sv' | 'en' | string
  deepLinkUrl: string
  includePoster?: boolean
  serialNumber?: string
  imageCache?: Map<string, HTMLImageElement>
  isCancelled?: () => boolean
  imageTimeoutMs?: number
}

function loadImageWithTimeout(
  url: string,
  cache?: Map<string, HTMLImageElement>,
  timeoutMs = 4000,
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Image load timed out')), timeoutMs)
    loadCrossOriginImage(url, cache).then(
      (img) => {
        clearTimeout(timer)
        resolve(img)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

export const SOUVENIR_CANVAS_WIDTH = 1600
export const SOUVENIR_CANVAS_HEIGHT = 640

export const SOUVENIR_DISCLAIMER_SV = 'MINNESBILJETT – EJ GILTIG FÖR ENTRÉ'
export const SOUVENIR_DISCLAIMER_EN = 'SOUVENIR TICKET – NOT VALID FOR ENTRY'

export function getSouvenirDisclaimer(locale: string): string {
  return locale === 'en' ? SOUVENIR_DISCLAIMER_EN : SOUVENIR_DISCLAIMER_SV
}

export function buildDecorativeSerial(gig: Pick<SouvenirTicketGig, 'id' | 'date'>): string {
  const parts = getCalendarDateParts(gig.date)
  const dateSegment = parts
    ? `${parts.year}-${String(parts.month).padStart(2, '0')}${String(parts.day).padStart(2, '0')}`
    : '0000-0000'
  let hash = 0
  for (let i = 0; i < gig.id.length; i++) {
    hash = (hash * 31 + gig.id.charCodeAt(i)) % 997
  }
  const suffix = String((hash % 999) + 1).padStart(3, '0')
  return `D7G-${dateSegment}-${suffix}`
}

export function buildSouvenirFilename(gig: Pick<SouvenirTicketGig, 'venue' | 'date'>, locale: string): string {
  const isoDate = formatCalendarIsoDate(gig.date) || 'gig'
  const slug = gig.venue
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'spelning'
  const prefix = locale === 'en' ? 'det-7e-gunget-souvenir-ticket' : 'det-7e-gunget-minnesbiljett'
  return `${prefix}-${slug}-${isoDate}.png`
}

export interface QrMatrix {
  size: number
  data: Uint8Array
}

export function generateLocalQrMatrix(url: string): QrMatrix {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' })
  return {
    size: qr.modules.size,
    data: qr.modules.data,
  }
}

export function wrapTextLines(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
  maxLines = 2,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const lines: string[] = []
  let current = words[0]!

  for (let i = 1; i < words.length; i++) {
    const word = words[i]!
    const candidate = `${current} ${word}`
    if (measureWidth(candidate) <= maxWidth) {
      current = candidate
    } else {
      lines.push(current)
      current = word
      if (lines.length === maxLines - 1) {
        // Append remaining words and truncate with ellipsis if needed
        const rest = words.slice(i).join(' ')
        let fitted = rest
        while (fitted.length > 3 && measureWidth(fitted) > maxWidth) {
          fitted = `${fitted.slice(0, -2).trimEnd()}…`
        }
        lines.push(fitted)
        return lines
      }
    }
  }
  lines.push(current)
  return lines
}

function drawQrOnCanvas(
  ctx: CanvasRenderingContext2D,
  matrix: QrMatrix,
  x: number,
  y: number,
  boxSize: number,
  borderColor: string,
) {
  ctx.save()
  drawRoundedRect(ctx, x, y, boxSize, boxSize, 16)
  ctx.fillStyle = '#ffffff'
  ctx.fill()
  ctx.lineWidth = 4
  ctx.strokeStyle = borderColor
  ctx.stroke()

  const quietZone = 16
  const drawableSize = boxSize - quietZone * 2
  const cellSize = drawableSize / matrix.size

  ctx.fillStyle = '#18120e'
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (matrix.data[row * matrix.size + col]) {
        const px = x + quietZone + col * cellSize
        const py = y + quietZone + row * cellSize
        ctx.fillRect(px, py, Math.ceil(cellSize), Math.ceil(cellSize))
      }
    }
  }
  ctx.restore()
}

export async function renderSouvenirTicketToCanvas(
  canvas: HTMLCanvasElement,
  options: SouvenirTicketRenderOptions,
): Promise<{ serial: string; deepLinkUrl: string } | null> {
  const { gig, theme, locale, deepLinkUrl, includePoster = false, imageCache } = options
  const isEn = locale === 'en'
  const isCream = theme === 'cream'
  const isCancelled = gig.status === 'cancelled'
  const isFree = Boolean(gig.isFree || gig.status === 'free')
  const serial = options.serialNumber || buildDecorativeSerial(gig)

  canvas.width = SOUVENIR_CANVAS_WIDTH
  canvas.height = SOUVENIR_CANVAS_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context.')
  }

  // Wait for loaded web fonts where supported (never blocks indefinitely)
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 800))])
  }
  if (options.isCancelled?.()) return null

  const W = SOUVENIR_CANVAS_WIDTH
  const H = SOUVENIR_CANVAS_HEIGHT
  const disclaimerH = 74
  const bodyH = H - disclaimerH
  const leftStubW = 320
  const rightStubW = 350
  const mainX = leftStubW
  const mainW = W - leftStubW - rightStubW

  // 1. Outer ticket shape with rounded corners
  ctx.clearRect(0, 0, W, H)
  ctx.save()
  drawRoundedRect(ctx, 4, 4, W - 8, H - 8, 32)
  ctx.clip()

  // 2. Main background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, W, bodyH)
  if (isCream) {
    bgGrad.addColorStop(0, '#fbf4e4')
    bgGrad.addColorStop(0.55, '#f1e3c6')
    bgGrad.addColorStop(1, '#e7d4b0')
  } else {
    bgGrad.addColorStop(0, '#2a2018')
    bgGrad.addColorStop(0.6, '#17110d')
    bgGrad.addColorStop(1, '#0e0a08')
  }
  ctx.fillStyle = bgGrad
  ctx.fillRect(0, 0, W, bodyH)

  // Subtle paper texture horizontal lines
  ctx.fillStyle = isCream ? 'rgba(36, 25, 12, 0.025)' : 'rgba(235, 210, 156, 0.025)'
  for (let y = 12; y < bodyH; y += 16) {
    ctx.fillRect(0, y, W, 1)
  }

  // 3. Left Date Stub
  const leftGrad = ctx.createLinearGradient(0, 0, 0, bodyH)
  if (isCream) {
    leftGrad.addColorStop(0, '#d8ab62')
    leftGrad.addColorStop(1, '#b57b32')
  } else {
    leftGrad.addColorStop(0, '#3a2618')
    leftGrad.addColorStop(1, '#22160e')
  }
  ctx.fillStyle = leftGrad
  ctx.fillRect(0, 0, leftStubW, bodyH)

  // Right QR stub subtle tint
  ctx.fillStyle = isCream ? 'rgba(181, 131, 62, 0.13)' : 'rgba(235, 210, 156, 0.06)'
  ctx.fillRect(W - rightStubW, 0, rightStubW, bodyH)

  // 4. Date text inside Left Stub (Europe/Stockholm)
  const dateInfo = formatGigDateInStockholm(gig.date, locale)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = isCream ? 'rgba(31, 19, 8, 0.8)' : '#c8793f'
  ctx.font = '800 20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(dateInfo.weekday.toUpperCase(), leftStubW / 2, 138)

  ctx.fillStyle = isCream ? '#1f1308' : '#ebd29c'
  ctx.font = '900 118px Castoro, Georgia, serif'
  ctx.fillText(dateInfo.day, leftStubW / 2, 240)

  ctx.fillStyle = isCream ? '#1f1308' : '#f4ead8'
  ctx.font = '900 30px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(`${dateInfo.month} ${dateInfo.year}`, leftStubW / 2, 336)

  // Divider line in left stub
  ctx.strokeStyle = isCream ? 'rgba(36, 25, 12, 0.3)' : 'rgba(235, 210, 156, 0.3)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(44, 378)
  ctx.lineTo(leftStubW - 44, 378)
  ctx.stroke()

  ctx.fillStyle = isCream ? '#1f1308' : '#ebd29c'
  ctx.font = '800 24px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(`${isEn ? 'AT' : 'KL'} ${dateInfo.time}`, leftStubW / 2, 422)

  // 5. Perforated vertical tear lines + circular punch holes
  ctx.save()
  ctx.setLineDash([12, 10])
  ctx.lineWidth = 4
  ctx.strokeStyle = isCream ? 'rgba(36, 25, 12, 0.35)' : 'rgba(235, 210, 156, 0.4)'
  ctx.beginPath()
  ctx.moveTo(leftStubW, 18)
  ctx.lineTo(leftStubW, bodyH - 18)
  ctx.moveTo(W - rightStubW, 18)
  ctx.lineTo(W - rightStubW, bodyH - 18)
  ctx.stroke()
  ctx.restore()

  // Punch holes along left perforation
  ctx.fillStyle = '#161311'
  const holeCount = 6
  for (let i = 0; i < holeCount; i++) {
    const hy = 58 + (i * (bodyH - 116)) / (holeCount - 1)
    ctx.beginPath()
    ctx.arc(leftStubW, hy, 11, 0, Math.PI * 2)
    ctx.fill()
  }

  // 6. Optional official poster inset (cross-origin safe, bounded timeout, aspect-ratio preserved)
  let contentLeftX = mainX + 46
  if (includePoster && gig.posterUrl) {
    try {
      const posterImg = await loadImageWithTimeout(gig.posterUrl, imageCache, options.imageTimeoutMs ?? 4000)
      if (options.isCancelled?.()) return null
      const pW = 152
      const pH = 212
      const pX = mainX + 40
      const pY = 172
      ctx.save()
      drawRoundedRect(ctx, pX, pY, pW, pH, 12)
      ctx.clip()
      const scale = Math.max(pW / posterImg.naturalWidth, pH / posterImg.naturalHeight)
      const drawW = posterImg.naturalWidth * scale
      const drawH = posterImg.naturalHeight * scale
      ctx.drawImage(posterImg, pX + (pW - drawW) / 2, pY + (pH - drawH) / 2, drawW, drawH)
      ctx.restore()
      ctx.save()
      drawRoundedRect(ctx, pX, pY, pW, pH, 12)
      ctx.lineWidth = 3
      ctx.strokeStyle = isCream ? '#b5833e' : '#ebd29c'
      ctx.stroke()
      ctx.restore()
      contentLeftX = pX + pW + 30
    } catch {
      // Gracefully ignore unavailable/cross-origin blocked poster image
    }
  }

  // 7. Band logo emblem + header
  const logoSize = 86
  const logoX = mainX + 46
  const logoY = 44
  try {
    const logoImg = await loadImageWithTimeout('/media/brand/Logotyp_mini.webp', imageCache, options.imageTimeoutMs ?? 4000)
    if (options.isCancelled?.()) return null
    ctx.save()
    ctx.beginPath()
    ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2, 0, Math.PI * 2)
    ctx.closePath()
    ctx.fillStyle = '#18120e'
    ctx.fill()
    ctx.clip()
    ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize)
    ctx.restore()
    ctx.beginPath()
    ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2, 0, Math.PI * 2)
    ctx.lineWidth = 3.5
    ctx.strokeStyle = isCream ? '#b5833e' : '#ebd29c'
    ctx.stroke()
  } catch {
    // Fallback monogram circle if logo unavailable
    ctx.beginPath()
    ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2, 0, Math.PI * 2)
    ctx.fillStyle = '#18120e'
    ctx.fill()
    ctx.lineWidth = 3.5
    ctx.strokeStyle = '#ebd29c'
    ctx.stroke()
    ctx.fillStyle = '#ebd29c'
    ctx.font = '900 28px Castoro, Georgia, serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('7:e', logoX + logoSize / 2, logoY + logoSize / 2)
  }

  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = isCream ? '#8c4a1c' : '#c8793f'
  ctx.font = '800 20px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText('DET 7:e GUNGET • BLUES & ROCK LIVE', logoX + logoSize + 22, 82)

  // Venue Name (auto-sized & wrapped for long titles)
  const venueStartX = includePoster && gig.posterUrl && contentLeftX > mainX + 46 ? contentLeftX : mainX + 46
  const venueMaxW = mainX + mainW - venueStartX - 180
  let venueFontSize = 54
  ctx.font = `900 ${venueFontSize}px Castoro, Georgia, serif`
  let venueLines = wrapTextLines(gig.venue, Math.max(320, venueMaxW), (s) => ctx.measureText(s).width, 2)
  if (venueLines.length > 1 && venueLines.some((l) => ctx.measureText(l).width > venueMaxW)) {
    venueFontSize = 44
    ctx.font = `900 ${venueFontSize}px Castoro, Georgia, serif`
    venueLines = wrapTextLines(gig.venue, Math.max(320, venueMaxW), (s) => ctx.measureText(s).width, 2)
  }

  ctx.fillStyle = isCream ? '#24190c' : '#ebd29c'
  let cursorY = includePoster && gig.posterUrl && contentLeftX > mainX + 46 ? 215 : 210
  for (const line of venueLines) {
    ctx.fillText(line, venueStartX, cursorY)
    cursorY += venueFontSize + 10
  }

  // City + Free / Sold Out metadata
  const metaParts = [gig.city]
  if (isFree) metaParts.push(isEn ? 'Free entry' : 'Fri entré')
  if (gig.status === 'sold_out') metaParts.push(isEn ? 'Sold out' : 'Utsålt')
  ctx.fillStyle = isCream ? '#6e431a' : '#f4ead8'
  ctx.font = '800 26px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(`● ${metaParts.join(' • ')}`, venueStartX, cursorY + 14)

  // Optional short notes quote
  const noteText = ((isEn ? gig.notesEn : gig.notesSv) || gig.notesSv || gig.notesEn || '').trim()
  if (noteText) {
    ctx.fillStyle = isCream ? '#4a3520' : 'rgba(244, 234, 216, 0.74)'
    ctx.font = 'italic 22px Inter, ui-sans-serif, system-ui, sans-serif'
    const noteLines = wrapTextLines(`"${noteText}"`, mainX + mainW - venueStartX - 48, (s) => ctx.measureText(s).width, 2)
    let noteY = cursorY + 62
    for (const nl of noteLines) {
      ctx.fillText(nl, venueStartX, noteY)
      noteY += 30
    }
  }

  // Decorative circular stamp (top-right of main section)
  ctx.save()
  const stampCx = mainX + mainW - 102
  const stampCy = 104
  ctx.translate(stampCx, stampCy)
  ctx.rotate(-0.24)
  ctx.beginPath()
  ctx.arc(0, 0, 62, 0, Math.PI * 2)
  ctx.lineWidth = 4
  ctx.strokeStyle = isCream ? 'rgba(158, 56, 30, 0.72)' : 'rgba(235, 210, 156, 0.65)'
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(0, 0, 52, 0, Math.PI * 2)
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.fillStyle = isCream ? 'rgba(158, 56, 30, 0.85)' : 'rgba(235, 210, 156, 0.85)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '900 15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText('DET 7:e', 0, -14)
  ctx.fillText('GUNGET', 0, 4)
  ctx.font = '800 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText('★ LIVE ★', 0, 24)
  ctx.restore()

  // Bottom metadata row inside main body (decorative serial + site)
  ctx.strokeStyle = isCream ? 'rgba(36, 25, 12, 0.2)' : 'rgba(235, 210, 156, 0.2)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(mainX + 46, bodyH - 68)
  ctx.lineTo(mainX + mainW - 46, bodyH - 68)
  ctx.stroke()

  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = isCream ? '#5a432a' : 'rgba(235, 210, 156, 0.78)'
  ctx.font = '700 19px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(`${isEn ? 'SERIAL' : 'SERIENR'}: ${serial}`, mainX + 46, bodyH - 36)

  ctx.textAlign = 'right'
  ctx.fillText('www.sjundegunget.se', mainX + mainW - 46, bodyH - 36)

  // 8. Right QR Stub (locally generated QR matrix)
  const qrMatrix = generateLocalQrMatrix(deepLinkUrl)
  const qrBoxSize = 236
  const qrX = W - rightStubW + (rightStubW - qrBoxSize) / 2
  const qrY = 104
  drawQrOnCanvas(ctx, qrMatrix, qrX, qrY, qrBoxSize, isCream ? '#24190c' : '#ebd29c')

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = isCream ? '#5a3c1a' : '#ebd29c'
  ctx.font = '800 17px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(isEn ? 'SCAN FOR GIG ARCHIVE' : 'SKANNA FÖR SPELNINGEN', W - rightStubW / 2, qrY + qrBoxSize + 38)

  ctx.fillStyle = isCream ? '#6e5234' : 'rgba(244, 234, 216, 0.68)'
  ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(isEn ? 'Photos • Setlist • Videos' : 'Bilder • Setlista • Videor', W - rightStubW / 2, qrY + qrBoxSize + 68)

  // 9. Bold red CANCELLED stamp if gig was cancelled (Option 2 approved by Janis)
  if (isCancelled) {
    ctx.save()
    ctx.translate(mainX + mainW / 2, bodyH / 2)
    ctx.rotate(-0.22)
    drawRoundedRect(ctx, -230, -56, 460, 112, 16)
    ctx.fillStyle = 'rgba(185, 28, 28, 0.16)'
    ctx.fill()
    ctx.lineWidth = 8
    ctx.strokeStyle = '#dc2626'
    ctx.stroke()
    ctx.fillStyle = '#dc2626'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '900 58px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
    ctx.fillText(isEn ? 'CANCELLED' : 'INSTÄLLT', 0, 2)
    ctx.restore()
  }

  // 10. MANDATORY PROMINENT DISCLAIMER BAR (always visible)
  if (isCream) {
    ctx.fillStyle = '#24190c'
  } else {
    const discGrad = ctx.createLinearGradient(0, bodyH, W, bodyH)
    discGrad.addColorStop(0, '#c8793f')
    discGrad.addColorStop(0.5, '#ebd29c')
    discGrad.addColorStop(1, '#c8793f')
    ctx.fillStyle = discGrad
  }
  ctx.fillRect(0, bodyH, W, disclaimerH)

  ctx.fillStyle = isCream ? '#b5833e' : '#1c1208'
  ctx.fillRect(0, bodyH, W, 3)

  ctx.fillStyle = isCream ? '#f4ead8' : '#1c1208'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '900 25px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.fillText(`★  ${getSouvenirDisclaimer(locale)}  ★`, W / 2, bodyH + disclaimerH / 2 + 1)

  ctx.restore()

  // Outer frame stroke
  ctx.save()
  drawRoundedRect(ctx, 4, 4, W - 8, H - 8, 32)
  ctx.lineWidth = 6
  ctx.strokeStyle = isCream ? '#b5833e' : '#ebd29c'
  ctx.stroke()
  ctx.restore()

  return { serial, deepLinkUrl }
}
