
import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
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

class FakeResponse extends EventEmitter {
  constructor() {
    super()
    this.statusCode = 0
    this.headers = {}
    this.body = ''
    this.headersSent = false
    this.writableEnded = false
  }
  writeHead(status, headers = {}) {
    this.statusCode = status
    this.headers = { ...headers }
    this.headersSent = true
    return this
  }
  end(chunk) {
    if (chunk !== undefined) this.body += String(chunk)
    this.headersSent = true
    this.writableEnded = true
    this.emit('finish')
    return this
  }
  json() {
    try { return JSON.parse(this.body) } catch { return null }
  }
}

function makeReq({ method = 'POST', url = '/approval-insight/api/explain', body, headers = {} } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:57904', ...headers }
  req.socket = { encrypted: false }
  return req
}

function textStream(text) {
  return (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

const explainResult = {
  summary: 'It would run the command.',
  ifAllowed: ['The command runs once.'],
  ifDenied: ['The command does not run.'],
  uncertainties: [],
  confidence: 'medium',
}

const explainBody = {
  sessionId: 's1', callId: 'c1', toolName: 'pwsh', argsRaw: '{"command":"echo hi"}',
  reasoning: 'Visible reasoning.', assistantText: '', approvalReason: '', locale: 'zh',
}

function makeHarness(options = {}) {
  const connection = Object.hasOwn(options, 'connection') ? options.connection : { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }
  const session = options.session
  const llm = options.llm
  const routes = []
  const ctx = {
    sessions: { get: (id) => (session && id === 's1' ? session : undefined) },
    llm: llm || { stream() { throw new Error('LLM must not be called') } },
    webServer: { register(route) { routes.push(route); return () => {} } },
    effect(fn) { return fn() },
    inject() { return { dispose() {} } },
    get(name) { return name === 'connection' ? connection : undefined },
  }
  apply(ctx, { timeoutMs: 1000 })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  return { route: routes[0], handler: routes[0].handler }
}

async function callRoute(handler, opts = {}) {
  const res = new FakeResponse()
  await handler(makeReq(opts), res)
  return { status: res.statusCode, headers: res.headers, body: res.json(), raw: res.body }
}

const peerConnection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }
const routedSession = { requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-flash' } }) }

test('route rejects every failed admission before reading input or calling the LLM', async () => {
  let calls = 0
  const llm = { stream() { calls += 1; throw new Error('not reached') } }
  const cases = [
    [undefined, 403, 'NO_AUTH'],
    [{ admit() { throw new Error('admission exploded') } }, 503, 'ADMISSION_FAILED'],
    [{ admit() { return { rejection: 401 } } }, 401, 'NOT_ADMITTED'],
    [{ admit() { return {} } }, 503, 'ADMISSION_FAILED'],
  ]
  for (const [connection, expected, code] of cases) {
    const { handler } = makeHarness({ connection, llm })
    const out = await callRoute(handler, { body: explainBody })
    assert.equal(out.status, expected)
    assert.equal(out.body.ok, false)
    assert.equal(out.body.code, code)
  }
  assert.equal(calls, 0)
})

test('route handles path and method before admitting', async () => {
  const { handler } = makeHarness({ connection: undefined })
  assert.equal((await callRoute(handler, { method: 'GET' })).status, 405)
  assert.equal((await callRoute(handler, { method: 'GET' })).headers.allow, 'POST')
  assert.equal((await callRoute(handler, { url: '/approval-insight/api/other', body: explainBody })).status, 404)
  assert.equal((await callRoute(handler, { url: '/api/approval-insight/api/explain', body: explainBody })).status, 403)
})

test('route returns 400 for bad JSON or bad request shape without calling the LLM', async () => {
  let calls = 0
  const llm = { stream() { calls += 1; throw new Error('not reached') } }
  const { handler } = makeHarness({ connection: peerConnection, llm })
  const bad = await callRoute(handler, { body: '{bad json' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.code, 'BAD_JSON')
  const shape = await callRoute(handler, { body: { sessionId: 's1' } })
  assert.equal(shape.status, 400)
  assert.equal(shape.body.ok, false)
  assert.equal(calls, 0)
})

test('route returns 413 for declared and streamed oversized bodies', async () => {
  const { handler } = makeHarness({ connection: peerConnection })
  const declared = await callRoute(handler, {
    body: undefined,
    headers: { 'content-length': String(256 * 1024 + 1) },
  })
  assert.equal(declared.status, 413)
  assert.equal(declared.body.code, 'BODY_TOO_LARGE')
  const streamed = await callRoute(handler, { body: 'x'.repeat(256 * 1024 + 1) })
  assert.equal(streamed.status, 413)
  assert.equal(streamed.body.code, 'BODY_TOO_LARGE')
})

test('route returns 404 for an unknown session and 409 for a session without a model route', async () => {
  let calls = 0
  const llm = { stream() { calls += 1; throw new Error('not reached') } }
  const unknown = makeHarness({ connection: peerConnection, session: undefined, llm })
  assert.equal((await callRoute(unknown.handler, { body: explainBody })).status, 404)
  const noRouteSession = { requestHeader: () => ({ config: {} }) }
  const noRoute = makeHarness({ connection: peerConnection, session: noRouteSession, llm })
  const out = await callRoute(noRoute.handler, { body: explainBody })
  assert.equal(out.status, 409)
  assert.equal(out.body.code, 'NO_MODEL_ROUTE')
  assert.equal(calls, 0)
})

test('route returns 200 with the validated result and model on success', async () => {
  let seen
  const llm = {
    stream(options) {
      seen = options
      return textStream(JSON.stringify(explainResult))
    },
  }
  const { handler } = makeHarness({ connection: peerConnection, session: routedSession, llm })
  const out = await callRoute(handler, { body: explainBody })
  assert.equal(out.status, 200)
  assert.equal(out.body.ok, true)
  assert.equal(out.body.model, 'deepseek-account/deepseek-flash')
  assert.deepEqual(out.body.result, explainResult)
  assert.equal(seen.provider, 'deepseek-account')
  assert.equal(seen.model, 'deepseek-flash')
  assert.equal(seen.purpose, 'approval-insight')
  assert.equal(out.headers['cache-control'], 'no-store')
  assert.match(out.headers['content-type'], /application\/json/)
})

test('route maps malformed model output to 502 with the BAD_AI_RESPONSE code', async () => {
  const llm = { stream: () => textStream('not a JSON object') }
  const { handler } = makeHarness({ connection: peerConnection, session: routedSession, llm })
  const out = await callRoute(handler, { body: explainBody })
  assert.equal(out.status, 502)
  assert.equal(out.body.code, 'BAD_AI_RESPONSE')
})

test('closing the response before completion aborts the in-flight LLM stream', async () => {
  let aborted = false
  const llm = {
    stream(options) {
      return (async function* () {
        await new Promise((resolve) => options.signal.addEventListener('abort', resolve, { once: true }))
        aborted = true
        throw new Error('aborted')
      })()
    },
  }
  const { handler } = makeHarness({ connection: peerConnection, session: routedSession, llm })
  const req = makeReq({ body: explainBody })
  const res = new FakeResponse()
  const running = handler(req, res)
  await new Promise((resolve) => setTimeout(resolve, 30))
  res.emit('close')
  await running
  assert.equal(aborted, true)
  assert.equal(res.statusCode, 499)
})