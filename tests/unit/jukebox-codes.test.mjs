import test from 'node:test'
import assert from 'node:assert/strict'
import { assignJukeboxCodes } from '../../app/utils/jukeboxCodes.ts'

test('assignJukeboxCodes assigns A1..An to originals and B1..Bm to covers independently', () => {
  const songs = [
    { id: 'c1', title: 'Cover 1', isOriginal: false, sortOrder: 1 },
    { id: 'o1', title: 'Orig 1', isOriginal: true, sortOrder: 2 },
    { id: 'o2', title: 'Orig 2', isOriginal: true, sortOrder: 1 },
    { id: 'o3', title: 'Orig 3', isOriginal: true, sortOrder: 3 },
    { id: 'c2', title: 'Cover 2', isOriginal: false, sortOrder: 0 },
  ]

  const coded = assignJukeboxCodes(songs)
  assert.deepEqual(
    coded.map((s) => ({ id: s.id, code: s.code, side: s.side })),
    [
      { id: 'o2', code: 'A1', side: 'A' },
      { id: 'o1', code: 'A2', side: 'A' },
      { id: 'o3', code: 'A3', side: 'A' },
      { id: 'c2', code: 'B1', side: 'B' },
      { id: 'c1', code: 'B2', side: 'B' },
    ],
  )
})

test('assignJukeboxCodes supports empty categories and empty list', () => {
  assert.deepEqual(assignJukeboxCodes([]), [])
  assert.deepEqual(assignJukeboxCodes(null), [])

  const onlyOriginals = assignJukeboxCodes([
    { id: 'o1', isOriginal: true, sortOrder: 0 },
    { id: 'o2', isOriginal: true, sortOrder: 1 },
  ])
  assert.deepEqual(onlyOriginals.map((s) => s.code), ['A1', 'A2'])

  const onlyCovers = assignJukeboxCodes([
    { id: 'c1', isOriginal: false, sortOrder: 0 },
    { id: 'c2', isOriginal: false, sortOrder: 1 },
    { id: 'c3', isOriginal: false, sortOrder: 2 },
  ])
  assert.deepEqual(onlyCovers.map((s) => s.code), ['B1', 'B2', 'B3'])
})

test('assignJukeboxCodes supports double-digit numbers without switching letters', () => {
  const manyOriginals = Array.from({ length: 12 }, (_, i) => ({
    id: `o-${i + 1}`,
    isOriginal: true,
    sortOrder: i,
  }))
  const manyCovers = Array.from({ length: 11 }, (_, i) => ({
    id: `c-${i + 1}`,
    isOriginal: false,
    sortOrder: i,
  }))

  const coded = assignJukeboxCodes([...manyCovers, ...manyOriginals])
  assert.equal(coded[0]?.code, 'A1')
  assert.equal(coded[9]?.code, 'A10')
  assert.equal(coded[11]?.code, 'A12')
  assert.equal(coded[12]?.code, 'B1')
  assert.equal(coded[21]?.code, 'B10')
  assert.equal(coded[22]?.code, 'B11')
})

test('filtering coded songs preserves original A/B numbering without renumbering', () => {
  const coded = assignJukeboxCodes([
    { id: 'o1', isOriginal: true, sortOrder: 1 },
    { id: 'o2', isOriginal: true, sortOrder: 2 },
    { id: 'c1', isOriginal: false, sortOrder: 1 },
    { id: 'c2', isOriginal: false, sortOrder: 2 },
  ])

  const onlyCovers = coded.filter((s) => !s.isOriginal)
  assert.deepEqual(onlyCovers.map((s) => s.code), ['B1', 'B2'])
})
