// Loaded only in the disposable endpoint server and its workers.
const original = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input)
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return original(input, init)
  if (url.hostname === 'www.youtube.com') {
    if (url.pathname === '/oembed') return Response.json({ title: 'Fixture video' })
    if (url.pathname === '/feeds/videos.xml') return new Response('<feed/>', { headers: { 'Content-Type': 'text/xml' } })
  }
  if (url.hostname === 'det-7e-gunget.myspreadshop.se' && url.pathname.endsWith('/sellables')) {
    return Response.json({ sellables: [] })
  }
  throw new Error('External fetch blocked during endpoint tests')
}
