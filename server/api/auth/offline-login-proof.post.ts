import { consumeOfflineLoginProof } from '../../utils/social-auth'

export default defineEventHandler(async (event) => {
  enforceRateLimit(event, {
    scope: 'offline-login-proof',
    maxRequests: 15,
    windowMs: 10 * 60 * 1000,
  })
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const body = await readBody<{ nonce?: unknown }>(event)
  return { verified: await consumeOfflineLoginProof(event, body?.nonce) }
})