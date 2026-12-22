import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../../server/db/schema.ts'
import {
  buildGigsCalendarFeed,
  computeEventSequence,
} from '../../server/utils/gigCalendarFeed.ts'
import {
  escapeIcsText,
  foldIcsLine,
} from '../../shared/utils/icsSerializer.ts'
import { loadDrizzleJournal, splitDrizzleSqlStatements } from '../../scripts/migrate-database.mjs'

async function applyMigrationsUpTo(client, maxIdx) {
  await client.execute('PRAGMA foreign_keys = ON')
  await client.execute(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash TEXT NOT NULL,
      created_at NUMERIC
    )
  `)
  const journal = loadDrizzleJournal()
  for (const entry of journal) {
    if (entry.idx > maxIdx) break
    const rawSql = fs.readFileSync(entry.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(rawSql)) {
      await client.execute(stmt)
    }
    await client.execute({
      sql: 'INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)',
      args: [entry.tag, entry.when],
    })
  }
}

function unfoldIcs(ics) {
  return ics.replace(/\r\n[ \t]/g, '')
}

test('0008_gig_free_attribute migrates legacy status=free gigs to isFree=true with date-appropriate status', async () => {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })

  try {
    await applyMigrationsUpTo(client, 7)

    const pastMs = Date.now() - 10 * 24 * 60 * 60 * 1000
    const futureMs = Date.now() + 30 * 24 * 60 * 60 * 1000

    await client.execute({
      sql: `INSERT INTO gigs (id, date, venue, city, status) VALUES (?, ?, ?, ?, ?)`,
      args: ['gig-hoganas-past', pastMs, 'Höganäs Bryggeri', 'Höganäs', 'free'],
    })
    await client.execute({
      sql: `INSERT INTO gigs (id, date, venue, city, status) VALUES (?, ?, ?, ?, ?)`,
      args: ['gig-free-future', futureMs, 'Hamnparken', 'Ängelholm', 'free'],
    })
    await client.execute({
      sql: `INSERT INTO gigs (id, date, venue, city, status) VALUES (?, ?, ?, ?, ?)`,
      args: ['gig-paid-upcoming', futureMs, 'Klubb Sväng', 'Helsingborg', 'upcoming'],
    })

    const journal = loadDrizzleJournal()
    const m0008 = journal.find((e) => e.tag === '0008_gig_free_attribute')
    assert.ok(m0008, '0008_gig_free_attribute must exist in journal')
    const sql0008 = fs.readFileSync(m0008.filePath, 'utf8')
    for (const stmt of splitDrizzleSqlStatements(sql0008)) {
      await client.execute(stmt)
    }

    const [hoganas] = await db.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-hoganas-past'))
    const [freeFuture] = await db.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-free-future'))
    const [paidUpcoming] = await db.select().from(schema.gigs).where(eq(schema.gigs.id, 'gig-paid-upcoming'))

    assert.equal(hoganas.isFree, true)
    assert.equal(hoganas.status, 'completed')

    assert.equal(freeFuture.isFree, true)
    assert.equal(freeFuture.status, 'upcoming')

    assert.equal(paidUpcoming.isFree, false)
    assert.equal(paidUpcoming.status, 'upcoming')
  } finally {
    client.close()
  }
})

test('RFC 5545 escaping and UTF-8 octet line folding preserve Swedish characters and special symbols', () => {
  assert.equal(
    escapeIcsText('Blues, rock; källare\\svett\nRad 2'),
    'Blues\\, rock\\; källare\\\\svett\\nRad 2',
  )

  const longLine = `DESCRIPTION:${escapeIcsText('ÅÄÖ åäö — En riktigt lång beskrivning om Det 7:e Gunget i Ängelholm, Höganäs och Örebro med mycket sväng, blues, gitarrsträngar och glimt i ögat!')}`
  const folded = foldIcsLine(longLine)
  const encoder = new TextEncoder()

  for (const part of folded.split('\r\n')) {
    assert.ok(encoder.encode(part).length <= 75, `Line exceeded 75 octets: ${encoder.encode(part).length}`)
  }
  assert.equal(unfoldIcs(folded), longLine)
})

test('buildGigsCalendarFeed handles empty calendar, DST transitions, updates, cancellations, free & sold-out gigs', () => {
  const now = new Date('2026-03-20T10:00:00Z')

  // 1. Empty upcoming calendar is valid VCALENDAR with zero VEVENTs
  const emptyIcs = buildGigsCalendarFeed([], { now })
  assert.ok(emptyIcs.startsWith('BEGIN:VCALENDAR\r\n'))
  assert.ok(emptyIcs.endsWith('END:VCALENDAR\r\n'))
  assert.equal((emptyIcs.match(/BEGIN:VEVENT/g) || []).length, 0)

  // 2. Mixed gigs across Stockholm DST spring-forward (2026-03-29) and fall-back (2026-10-25)
  const gigs = [
    {
      id: 'gig-winter-free',
      date: new Date('2026-03-28T19:00:00+01:00'), // CET (+01:00) -> 18:00Z to 21:00Z
      venue: 'Höganäs Bryggeri',
      city: 'Höganäs',
      status: 'upcoming',
      isFree: true,
      notesSv: 'Dörrar 18:30; kom i tid, ta med öronproppar!',
      updatedAt: new Date('2026-03-10T12:00:00Z'),
    },
    {
      id: 'gig-summer-soldout',
      date: new Date('2026-07-15T20:00:00+02:00'), // CEST (+02:00) -> 18:00Z to 21:00Z
      venue: 'Sommarscenen',
      city: 'Ängelholm',
      status: 'sold_out',
      isFree: false,
      ticketUrl: 'https://tickets.example.se/show',
      updatedAt: new Date('2026-03-12T12:00:00Z'),
    },
    {
      id: 'gig-cancelled-recent',
      date: new Date('2026-03-10T19:00:00+01:00'), // 10 days ago, still in 30d cancelled window
      venue: 'Snöstormsklubben',
      city: 'Malmö',
      status: 'cancelled',
      isFree: false,
      updatedAt: new Date('2026-03-09T10:00:00Z'),
    },
    {
      id: 'gig-completed-past',
      date: new Date('2026-02-01T19:00:00+01:00'),
      venue: 'Gammal Spelning',
      city: 'Lund',
      status: 'completed',
      isFree: true,
      updatedAt: new Date('2026-02-02T10:00:00Z'),
    },
  ]

  const ics = buildGigsCalendarFeed(gigs, { now, siteUrl: 'https://www.sjundegunget.se' })
  const encoder = new TextEncoder()
  for (const rawLine of ics.split('\r\n')) {
    assert.ok(encoder.encode(rawLine).length <= 75, `Folded line exceeded 75 octets: ${rawLine}`)
  }

  const unfolded = unfoldIcs(ics)
  assert.equal((unfolded.match(/BEGIN:VEVENT/g) || []).length, 3)
  assert.ok(!unfolded.includes('gig-completed-past'))

  // Stable UID + DST-accurate UTC times + canonical deep link
  assert.ok(unfolded.includes('UID:gig-gig-winter-free@sjundegunget.se'))
  assert.ok(unfolded.includes('DTSTART:20260328T180000Z'))
  assert.ok(unfolded.includes('DTEND:20260328T210000Z'))
  assert.ok(unfolded.includes('URL:https://www.sjundegunget.se/gigs?gig=gig-winter-free'))
  assert.ok(unfolded.includes('Fri entré'))

  // Sold-out gig
  assert.ok(unfolded.includes('DTSTART:20260715T180000Z'))
  assert.ok(unfolded.includes('Status: Utsålt'))

  // Cancelled gig stays in feed with STATUS:CANCELLED
  assert.ok(unfolded.includes('UID:gig-gig-cancelled-recent@sjundegunget.se'))
  assert.ok(unfolded.includes('STATUS:CANCELLED'))
  assert.ok(unfolded.includes('[INSTÄLLT] Det 7:e Gunget live @ Snöstormsklubben'))

  // Updating gig keeps identical UID and increases SEQUENCE monotonically
  const seq1 = computeEventSequence(new Date('2026-03-10T12:00:00Z'))
  const seq2 = computeEventSequence(new Date('2026-03-11T12:00:00Z'))
  assert.ok(seq2 > seq1)
})
