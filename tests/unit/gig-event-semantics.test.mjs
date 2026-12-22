import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import { loadDrizzleJournal, splitDrizzleSqlStatements } from '../../scripts/migrate-database.mjs'
import {
  buildGigStructuredDataOffers,
  buildSingleGigIcs,
  escapeIcsText,
  foldIcsLine,
  formatGigAdmissionLines,
} from '../../shared/utils/icsSerializer.ts'
import { buildGigsCalendarFeed } from '../../server/utils/gigCalendarFeed.ts'
import { resolveGigPosterDefaultFooter } from '../../app/utils/gig-poster-canvas.ts'
import { saveGigWithSetlist } from '../../server/utils/gigSetlist.ts'

async function createMigratedTempDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gunget-p2-sem-'))
  const dbFile = path.join(tmpDir, 'test.db')
  const client = createClient({ url: `file:${dbFile}` })
  await client.execute('PRAGMA foreign_keys = ON')
  for (const entry of loadDrizzleJournal()) {
    const rawSql = fs.readFileSync(entry.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(rawSql)) {
      await client.execute(stmt)
    }
  }
  const cleanup = () => {
    client.close()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // Ignore transient Windows file lock
    }
  }
  return { db: drizzle(client, { schema }), cleanup }
}

test('M03: poster default footer honors isFree + legacy fallback + sold_out precedence on both designs', () => {
  // Migrated / newly created free gig (status='upcoming', isFree=true)
  assert.match(resolveGigPosterDefaultFooter({ status: 'upcoming', isFree: true }, 'sunburst'), /FRI ENTRÉ/)
  assert.match(resolveGigPosterDefaultFooter({ status: 'upcoming', isFree: true }, 'classic'), /FRI ENTRÉ/)

  // Legacy free gig (status='free', isFree=false)
  assert.match(resolveGigPosterDefaultFooter({ status: 'free', isFree: false }, 'sunburst'), /FRI ENTRÉ/)
  assert.match(resolveGigPosterDefaultFooter({ status: 'free', isFree: false }, 'classic'), /FRI ENTRÉ/)

  // Paid gig
  assert.doesNotMatch(resolveGigPosterDefaultFooter({ status: 'upcoming', isFree: false }, 'sunburst'), /FRI ENTRÉ/)
  assert.match(resolveGigPosterDefaultFooter({ status: 'upcoming', isFree: false }, 'classic'), /BILJETTER/)

  // Free + sold_out: sold_out takes precedence
  assert.match(resolveGigPosterDefaultFooter({ status: 'sold_out', isFree: true }, 'sunburst'), /UTSÅLT/)
  assert.match(resolveGigPosterDefaultFooter({ status: 'sold_out', isFree: true }, 'classic'), /UTSÅLT/)
})

test('M03: saveGigWithSetlist preserves existing isFree when omitted (hasIsFree=false) and clears when explicit false', async () => {
  const { db, cleanup } = await createMigratedTempDb()
  try {
    const created = await saveGigWithSetlist(db, {
      venue: 'Källaren',
      city: 'Ängelholm',
      date: new Date('2027-05-01T19:00:00Z'),
      status: 'upcoming',
      isFree: true,
      hasIsFree: true,
      parsedSetlist: { mode: 'omit' },
    })

    // Older client omits isFree -> must preserve isFree=true
    const updatedOmitted = await saveGigWithSetlist(db, {
      id: created.id,
      venue: 'Källaren (Uppdaterad)',
      city: 'Ängelholm',
      date: new Date('2027-05-01T19:00:00Z'),
      status: 'upcoming',
      isFree: false,
      hasIsFree: false,
      expectedUpdatedAt: created.updatedAt,
      parsedSetlist: { mode: 'omit' },
    })
    const [afterOmitted] = await db.select().from(schema.gigs).where(eq(schema.gigs.id, created.id))
    assert.equal(afterOmitted.isFree, true)

    // Explicit isFree=false -> clears isFree
    await saveGigWithSetlist(db, {
      id: created.id,
      venue: 'Källaren (Betald)',
      city: 'Ängelholm',
      date: new Date('2027-05-01T19:00:00Z'),
      status: 'upcoming',
      isFree: false,
      hasIsFree: true,
      expectedUpdatedAt: updatedOmitted.updatedAt,
      parsedSetlist: { mode: 'omit' },
    })
    const [afterExplicit] = await db.select().from(schema.gigs).where(eq(schema.gigs.id, created.id))
    assert.equal(afterExplicit.isFree, false)
  } finally {
    cleanup()
  }
})

test('M04 & H03: JSON-LD offers omit unknown paid-at-door prices & cancelled offers, emit 0 SEK only for free', () => {
  // Paid at door (no ticketUrl, not free) -> undefined (never price: 0)
  assert.equal(buildGigStructuredDataOffers({ status: 'upcoming', isFree: false, ticketUrl: null }), undefined)

  // Cancelled -> undefined even with ticketUrl or isFree
  assert.equal(buildGigStructuredDataOffers({ status: 'cancelled', isFree: false, ticketUrl: 'https://tickets.example/1' }), undefined)
  assert.equal(buildGigStructuredDataOffers({ status: 'cancelled', isFree: true, ticketUrl: null }), undefined)

  // Free without URL -> price 0 SEK, InStock
  const freeOffer = buildGigStructuredDataOffers({ status: 'upcoming', isFree: true, ticketUrl: null })
  assert.equal(freeOffer?.price, '0')
  assert.equal(freeOffer?.priceCurrency, 'SEK')
  assert.equal(freeOffer?.availability, 'https://schema.org/InStock')

  // Free with registration URL + sold out -> price 0 SEK, url preserved, SoldOut
  const freeSoldOut = buildGigStructuredDataOffers({ status: 'sold_out', isFree: true, ticketUrl: 'https://rsvp.example/1' })
  assert.equal(freeSoldOut?.price, '0')
  assert.equal(freeSoldOut?.url, 'https://rsvp.example/1')
  assert.equal(freeSoldOut?.availability, 'https://schema.org/SoldOut')
})

test('M04: client single-gig ICS and server feed escape RFC 5545 chars, fold <=75 octets, localize, and keep free RSVP URL', () => {
  const gig = {
    id: 'gig-rsvp-1',
    date: new Date('2027-07-15T18:00:00Z'),
    venue: 'Ångbåtsbryggan, Scen; Nord\\1',
    city: 'Ängelholm',
    status: 'upcoming',
    isFree: true,
    ticketUrl: 'https://rsvp.example/gunget-free',
    notesSv: 'Dörrar 18:00, blues & rock;\nTa med vänner! ÅÄÖåäö — lång svensk beskrivning som måste brytas korrekt vid sjuttiofem oktetter.',
    notesEn: 'Doors 18:00, blues & rock;\nBring friends!',
    updatedAt: new Date('2027-01-10T10:00:00Z'),
  }

  const svIcs = buildSingleGigIcs(gig, { locale: 'sv', now: new Date('2027-01-10T12:00:00Z') })
  const enIcs = buildSingleGigIcs(gig, { locale: 'en', now: new Date('2027-01-10T12:00:00Z') })
  const feedIcs = buildGigsCalendarFeed([gig], { now: new Date('2027-01-10T12:00:00Z') })

  const encoder = new TextEncoder()
  for (const doc of [svIcs, enIcs, feedIcs]) {
    for (const line of doc.split('\r\n')) {
      assert.ok(encoder.encode(line).length <= 75, `Line exceeded 75 octets: ${line}`)
    }
    const unfolded = doc.replace(/\r\n /g, '')
    assert.ok(unfolded.includes('SUMMARY:Det 7:e Gunget live @ Ångbåtsbryggan\\, Scen\\; Nord\\\\1'))
    assert.ok(unfolded.includes('https://rsvp.example/gunget-free'), 'Free registration URL must be preserved')
  }

  // Swedish single ICS uses Swedish labels (not English)
  const unfoldedSv = svIcs.replace(/\r\n /g, '')
  assert.ok(unfoldedSv.includes('Entré: Fri entré (Anmälan / info: https://rsvp.example/gunget-free)'))
  assert.ok(!unfoldedSv.includes('Free entry'))

  // English single ICS uses English labels
  const unfoldedEn = enIcs.replace(/\r\n /g, '')
  assert.ok(unfoldedEn.includes('Admission: Free entry (Registration / info: https://rsvp.example/gunget-free)'))

  // Escape & fold sanity
  assert.equal(escapeIcsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne')
  assert.ok(foldIcsLine(`DESCRIPTION:${'Å'.repeat(50)}`).includes('\r\n '))
  assert.deepEqual(formatGigAdmissionLines({ status: 'cancelled', isFree: false, ticketUrl: null }, 'en'), [
    'NOTE: This show has been cancelled.',
  ])
})
