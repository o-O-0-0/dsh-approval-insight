
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, admissionFacts, normaliseTimeout, actionForPath, inject } from '../index.js'

test('host exports the expected injection surface', () => {
  assert.equal(typeof apply, 'function')
  assert.ok(inject.includes('webServer'))
  assert.ok(inject.includes('sessions'))
  assert.ok(inject.includes('llm'))
})

test('normaliseTimeout defaults and clamps an integer millisecond budget', () => {
  assert.equal(normaliseTimeout(undefined), 30000)
  assert.equal(normaliseTimeout(45000), 45000)
  assert.equal(normaliseTimeout(5000.9), 5000)
  assert.equal(normaliseTimeout(10), 1000)
  assert.equal(normaliseTimeout(999999), 120000)
  assert.equal(normaliseTimeout('45000'), 30000)
  assert.equal(normaliseTimeout(Number.NaN), 30000)
})

test('admissionFacts builds the host connection admission request shape', () => {
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321' },
    socket: { encrypted: false },
    url: '/approval-insight/api/explain?x=1',
  }
  const facts = admissionFacts(req)
  assert.equal(facts.method, 'POST')
  assert.equal(facts.headers, req.headers)
  assert.equal(facts.socket, req.socket)
  assert.equal(facts.url, 'http://127.0.0.1:4321/approval-insight/api/explain?x=1')
  const tls = admissionFacts({ method: 'GET', headers: {}, socket: { encrypted: true }, url: '/x' })
  assert.equal(tls.url, 'https://localhost/x')
})

test('actionForPath accepts the host prefix variants and rejects other paths', () => {
  assert.equal(actionForPath('/approval-insight/api/explain'), 'explain')
  assert.equal(actionForPath('/api/approval-insight/api/explain'), 'explain')
  assert.equal(actionForPath('/api/explain'), 'explain')
  assert.equal(actionForPath('/approval-insight/api/explain/'), 'explain')
  assert.equal(actionForPath('/approval-insight/api/other'), null)
  assert.equal(actionForPath('/approval-insight'), null)
  assert.equal(actionForPath('/api/health'), null)
})
