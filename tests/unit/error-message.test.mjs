import test from 'node:test'
import assert from 'node:assert/strict'
import { getErrorMessage, getFetchErrorPayload } from '../../app/utils/error-message.ts'

test('getErrorMessage prioritizes specific data.message over generic HTTP data.statusMessage', () => {
  const err = {
    message: '[POST] "/api/admin/users": 409 Conflict',
    data: {
      statusMessage: 'Conflict',
      message: 'En administratör med denna e-post eller användarnamn finns redan',
    },
  }
  assert.equal(
    getErrorMessage(err),
    'En administratör med denna e-post eller användarnamn finns redan',
  )
})

test('getErrorMessage falls back to data.statusMessage when data.message is absent', () => {
  const err = {
    message: '[DELETE] "/api/admin/epk/documents": 400 Bad Request',
    data: {
      statusMessage: 'Dokument-ID saknas',
    },
  }
  assert.equal(getErrorMessage(err), 'Dokument-ID saknas')
})

test('getErrorMessage handles Error instances, strings, and unknown fallbacks', () => {
  assert.equal(getErrorMessage(new Error('Nätverksfel')), 'Nätverksfel')
  assert.equal(getErrorMessage('Direkt feltext'), 'Direkt feltext')
  assert.equal(getErrorMessage(null, 'Standardfel'), 'Standardfel')
})

test('getFetchErrorPayload extracts nested data.data code and fieldErrors cleanly', () => {
  const err = {
    data: {
      message: 'Valideringsfel',
      data: {
        code: 'RATE_LIMIT_EXCEEDED',
        fieldErrors: { email: ['Ogiltig e-post'] },
      },
    },
  }
  assert.deepEqual(getFetchErrorPayload(err), {
    code: 'RATE_LIMIT_EXCEEDED',
    fieldErrors: { email: ['Ogiltig e-post'] },
    statusMessage: undefined,
    message: 'Valideringsfel',
  })
})
