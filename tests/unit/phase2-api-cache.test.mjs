import test from 'node:test'
import assert from 'node:assert/strict'

// Provide Nitro auto-import globals for unit testing server/utils/publicApi.ts
const headersMap = new WeakMap()
const cookiesMap = new WeakMap()
const reqHeadersMap = new WeakMap()

globalThis.getCookie = (event, name) => cookiesMap.get(event)?.[name]
globalThis.getHeader = (event, name) => reqHeadersMap.get(event)?.[name.toLowerCase()]
globalThis.setResponseHeader = (event, name, value) => {
  const map = headersMap.get(event) || {}
  map[name.toLowerCase()] = value
  headersMap.set(event, map)
}
globalThis.createError = (input) => Object.assign(new Error(input.message || input.statusMessage || 'Error'), input)

const { handlePublicRead, DEFAULT_PUBLIC_CACHE_CONTROL, ADMIN_NO_CACHE_CONTROL } = await import(
  '../../server/utils/publicApi.ts'
)

function makeEvent({ cookies = {}, headers = {} } = {}) {
  const event = {}
  cookiesMap.set(event, cookies)
  reqHeadersMap.set(event, headers)
  headersMap.set(event, {})
  return event
}

test('API-01: handlePublicRead sets public Cache-Control on successful non-empty and empty responses', async () => {
  const ev1 = makeEvent()
  const data = await handlePublicRead(ev1, 'test', async () => [{ id: '1' }])
  assert.deepEqual(data, [{ id: '1' }])
  assert.equal(headersMap.get(ev1)['cache-control'], DEFAULT_PUBLIC_CACHE_CONTROL)

  const ev2 = makeEvent()
  const empty = await handlePublicRead(ev2, 'test', async () => [])
  assert.deepEqual(empty, [])
  assert.equal(headersMap.get(ev2)['cache-control'], DEFAULT_PUBLIC_CACHE_CONTROL)
})

test('API-01: handlePublicRead sets no-store for admin sessions and no-cache requests', async () => {
  const adminEv = makeEvent({ cookies: { gunget_session: 'abc' } })
  await handlePublicRead(adminEv, 'test', async () => [{ id: '1' }])
  assert.equal(headersMap.get(adminEv)['cache-control'], ADMIN_NO_CACHE_CONTROL)

  const noCacheEv = makeEvent({ headers: { 'cache-control': 'no-cache' } })
  await handlePublicRead(noCacheEv, 'test', async () => [{ id: '1' }])
  assert.equal(headersMap.get(noCacheEv)['cache-control'], ADMIN_NO_CACHE_CONTROL)
})

test('API-01: handlePublicRead forces no-store and throws sanitized 503 on database failure', async () => {
  const ev = makeEvent()
  const origError = console.error
  console.error = () => {}
  try {
    await assert.rejects(
      () =>
        handlePublicRead(
          ev,
          'songs.get',
          async () => {
            throw new Error('SQLITE_BUSY: secret connection string')
          },
          { errorMessage: 'Kunde inte hämta låtkatalogen just nu.' },
        ),
      (err) => {
        assert.equal(err.statusCode, 503)
        assert.equal(err.message, 'Kunde inte hämta låtkatalogen just nu.')
        assert.ok(!err.message.includes('SQLITE_BUSY'))
        return true
      },
    )
    assert.equal(headersMap.get(ev)['cache-control'], 'no-store')
  } finally {
    console.error = origError
  }
})
