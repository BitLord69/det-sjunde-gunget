import assert from 'node:assert/strict'
import test from 'node:test'
import jsQR from 'jsqr'
import {
  buildDecorativeSerial,
  buildSouvenirFilename,
  generateLocalQrMatrix,
  getSouvenirDisclaimer,
  SOUVENIR_DISCLAIMER_EN,
  SOUVENIR_DISCLAIMER_SV,
  wrapTextLines,
} from '../../app/utils/souvenir-ticket-canvas.ts'

function rasterizeQrToRgba(matrix, scale = 6, quiet = 4) {
  const totalModules = matrix.size + quiet * 2
  const width = totalModules * scale
  const height = width
  const rgba = new Uint8ClampedArray(width * height * 4)
  rgba.fill(255)

  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (!matrix.data[r * matrix.size + c]) continue
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = (c + quiet) * scale + dx
          const py = (r + quiet) * scale + dy
          const idx = (py * width + px) * 4
          rgba[idx] = 24
          rgba[idx + 1] = 18
          rgba[idx + 2] = 14
          rgba[idx + 3] = 255
        }
      }
    }
  }
  return { rgba, width, height }
}

test('local QR generator produces valid decodable QR codes matching exact local gig deep-link URLs', () => {
  const testUrls = [
    'http://127.0.0.1:3193/gigs?gig=gig-hoganas-2026',
    'http://127.0.0.1:3193/en/gigs?gig=gig-angelholm-long-id-12345',
  ]

  for (const url of testUrls) {
    const matrix = generateLocalQrMatrix(url)
    assert.ok(matrix.size >= 21)
    const { rgba, width, height } = rasterizeQrToRgba(matrix)
    const decoded = jsQR(rgba, width, height)
    assert.ok(decoded, `QR code should decode cleanly for ${url}`)
    assert.equal(decoded.data, url)
  }
})

test('souvenir ticket serial, filename, Swedish/English disclaimers, and long venue wrapping', () => {
  assert.equal(getSouvenirDisclaimer('sv'), SOUVENIR_DISCLAIMER_SV)
  assert.equal(getSouvenirDisclaimer('en'), SOUVENIR_DISCLAIMER_EN)

  const serial = buildDecorativeSerial({ id: 'gig-hoganas-1', date: '2026-10-18T18:00:00Z' })
  assert.match(serial, /^D7G-2026-1018-\d{3}$/)

  const filenameSv = buildSouvenirFilename({ venue: 'Höganäs Bryggeri & Ölstuga', date: '2026-10-18T18:00:00Z' }, 'sv')
  assert.equal(filenameSv, 'det-7e-gunget-minnesbiljett-hoganas-bryggeri-olstuga-2026-10-18.png')

  const filenameEn = buildSouvenirFilename({ venue: 'Kulturhuset Källaren', date: '2026-10-18T18:00:00Z' }, 'en')
  assert.equal(filenameEn, 'det-7e-gunget-souvenir-ticket-kulturhuset-kallaren-2026-10-18.png')

  const lines = wrapTextLines(
    'Kulturhuset Källarens Stora Blues- och Rockscen vid Hamnpromenaden i Ängelholm',
    260,
    (s) => s.length * 10,
    2,
  )
  assert.equal(lines.length, 2)
  assert.ok(lines[0].length * 10 <= 260)
  assert.ok(lines[1].endsWith('…'))
})
