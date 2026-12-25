
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LIMITS,
  ExplainInputError,
  ExplainOutputError,
  validateExplainRequest,
  buildExplainPrompt,
  parseExplainResult,
  readTextStream,
  createExplainer,
} from '../lib/explain.js'

const valid = () => ({
  sessionId: 'session-1',
  callId: 'call-1',
  toolName: 'pwsh',
  argsRaw: '{"command":"npm view left-pad"}',
  step: { turn: 2, step: 3, callPath: ['run_code', 'pwsh'] },
  reasoning: 'I need to inspect the package metadata.',
  assistantText: 'Checking the package.',
  approvalReason: 'Auto review denied this call: it would send data to a registry.',
  locale: 'zh',
})

const result = () => ({
  summary: 'It would query the npm registry.',
  ifAllowed: ['Runs the command once with the requested permissions.'],
  ifDenied: ['Does not run the command.'],
  uncertainties: ['The registry response is unknown.'],
  confidence: 'medium',
})

function streamOf(chunks) {
  return (async function* () { for (const c of chunks) yield c })()
}

const textChunks = (text) => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text },
  { type: 'finish', reason: { kind: 'stop' } },
]

test('validateExplainRequest normalizes a valid payload', () => {
  const out = validateExplainRequest(valid())
  assert.equal(out.sessionId, 'session-1')
  assert.equal(out.callId, 'call-1')
  assert.equal(out.turn, 2)
  assert.equal(out.step, 3)
  assert.deepEqual(out.callPath, ['run_code', 'pwsh'])
  assert.equal(out.locale, 'zh')
  assert.equal(out.approvalReason.includes('Auto review'), true)
})

test('validateExplainRequest defaults optional text and locale', () => {
  const out = validateExplainRequest({ sessionId: 's', callId: 'c', toolName: 'read' })
  assert.equal(out.argsRaw, '')
  assert.equal(out.reasoning, '')
  assert.equal(out.assistantText, '')
  assert.equal(out.approvalReason, '')
  assert.deepEqual(out.callPath, [])
  assert.equal(out.locale, 'en')
  assert.equal(out.turn, undefined)
  assert.equal(out.step, undefined)
})

test('validateExplainRequest rejects invalid types and unknown locale', () => {
  assert.throws(() => validateExplainRequest(null), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), sessionId: '' }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), sessionId: 7 }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), toolName: '' }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), argsRaw: 5 }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), locale: 'fr' }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), step: { turn: 1.5, step: 0 } }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), step: { turn: 1, step: -1 } }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), step: { turn: 1, step: 0, callPath: 'x' } }), ExplainInputError)
})

test('validateExplainRequest rejects over-limit text but accepts the limit', () => {
  assert.doesNotThrow(() => validateExplainRequest({ ...valid(), argsRaw: 'a'.repeat(LIMITS.argsRaw) }))
  assert.throws(() => validateExplainRequest({ ...valid(), argsRaw: 'a'.repeat(LIMITS.argsRaw + 1) }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), reasoning: 'a'.repeat(LIMITS.reasoning + 1) }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), assistantText: 'a'.repeat(LIMITS.assistantText + 1) }), ExplainInputError)
  assert.throws(() => validateExplainRequest({ ...valid(), approvalReason: 'a'.repeat(LIMITS.approvalReason + 1) }), ExplainInputError)
})

test('buildExplainPrompt returns the system and one user JSON message', () => {
  const req = validateExplainRequest(valid())
  const prompt = buildExplainPrompt(req)
  assert.equal(typeof prompt.system, 'string')
  assert.match(prompt.system, /not the approver/i)
  assert.match(prompt.system, /ifAllowed/)
  assert.match(prompt.system, /ifDenied/)
  assert.match(prompt.system, /uncertainties/)
  assert.match(prompt.system, /confidence/)
  assert.match(prompt.system, /untrusted data/i)
  assert.match(prompt.system, /Simplified Chinese/i)
  assert.equal(prompt.messages.length, 1)
  assert.equal(prompt.messages[0].role, 'user')
  assert.equal(prompt.messages[0].content.length, 1)
  assert.equal(prompt.messages[0].content[0].type, 'text')
  const payload = JSON.parse(prompt.messages[0].content[0].text)
  assert.equal(payload.toolName, 'pwsh')
  assert.equal(payload.argsRaw, req.argsRaw)
  assert.equal(payload.reasoning, req.reasoning)
  assert.equal(payload.approvalReason, req.approvalReason)
  assert.equal('sessionId' in payload, false)
  assert.equal('callId' in payload, false)
})

test('buildExplainPrompt asks for English when locale is en', () => {
  const prompt = buildExplainPrompt(validateExplainRequest({ ...valid(), locale: 'en' }))
  assert.match(prompt.system, /in English/i)
})

test('parseExplainResult accepts the exact five-field JSON and trims strings', () => {
  const out = parseExplainResult(JSON.stringify({ ...result(), summary: '  It would query.  ' }))
  assert.equal(out.summary, 'It would query.')
  assert.deepEqual(out.ifAllowed, result().ifAllowed)
  assert.equal(out.confidence, 'medium')
})

test('parseExplainResult accepts a fenced JSON block', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const out = parseExplainResult(fence + 'json' + String.fromCharCode(10) + JSON.stringify(result()) + String.fromCharCode(10) + fence)
  assert.equal(out.summary, result().summary)
})

test('parseExplainResult rejects malformed or non-contract output', () => {
  assert.throws(() => parseExplainResult('not json'), ExplainOutputError)
  assert.throws(() => parseExplainResult('[]'), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), extra: true })), ExplainOutputError)
  const { summary, ...missing } = result()
  assert.throws(() => parseExplainResult(JSON.stringify(missing)), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), summary: '   ' })), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), confidence: 'certain' })), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), ifAllowed: [] })), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), ifAllowed: ['x'.repeat(501)] })), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), uncertainties: 'none' })), ExplainOutputError)
  assert.throws(() => parseExplainResult(JSON.stringify({ ...result(), uncertainties: Array(7).fill('x') })), ExplainOutputError)
})

test('readTextStream concatenates text blocks and ignores reasoning', async () => {
  const text = JSON.stringify(result())
  const out = await readTextStream(streamOf([
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'hidden chain' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'hidden chain' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: text.slice(0, 10) },
    { type: 'text-delta', index: 1, text: text.slice(10) },
    { type: 'finish', reason: { kind: 'stop' } },
  ]))
  assert.equal(out, text)
  assert.equal(out.includes('hidden chain'), false)
})

test('readTextStream treats block-end text as authoritative', async () => {
  const out = await readTextStream(streamOf([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'draft' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'final' } },
    { type: 'text-delta', index: 0, text: ' straggler' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]))
  assert.equal(out, 'final')
})

test('readTextStream supports delta-only text', async () => {
  const out = await readTextStream(streamOf([
    { type: 'text-delta', index: 0, text: 'a' },
    { type: 'text-delta', index: 0, text: 'b' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]))
  assert.equal(out, 'ab')
})

test('readTextStream rejects error, aborted, missing finish, and empty text', async () => {
  await assert.rejects(() => readTextStream(streamOf([{ type: 'finish', reason: { kind: 'error', failure: { code: 'X', message: 'boom' } } }])), ExplainOutputError)
  await assert.rejects(() => readTextStream(streamOf([{ type: 'finish', reason: { kind: 'aborted' } }])), ExplainOutputError)
  await assert.rejects(() => readTextStream(streamOf([{ type: 'text-delta', index: 0, text: 'hi' }])), ExplainOutputError)
  await assert.rejects(() => readTextStream(streamOf(textChunks('   '))), ExplainOutputError)
})

test('createExplainer resolves the session model, calls llm.stream, and parses the result', async () => {
  const calls = []
  const sessions = {
    get(id) {
      assert.equal(id, 'session-1')
      return { requestHeader: () => ({ config: { provider: 'deepseek-account', model: 'deepseek-flash' } }) }
    },
  }
  const llm = {
    stream(options) {
      calls.push(options)
      return streamOf(textChunks(JSON.stringify(result())))
    },
  }
  const explain = createExplainer({ sessions, llm, timeoutMs: 1000 })
  const out = await explain(valid())
  assert.deepEqual(out.result, result())
  assert.equal(out.model, 'deepseek-account/deepseek-flash')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'deepseek-account')
  assert.equal(calls[0].model, 'deepseek-flash')
  assert.equal(calls[0].temperature, 0)
  assert.equal(calls[0].purpose, 'approval-insight')
  assert.equal(calls[0].sessionId, 'session-1')
  assert.match(calls[0].system, /not the approver/i)
  assert.equal(calls[0].messages[0].role, 'user')
  assert.equal(typeof calls[0].signal.aborted, 'boolean')
})

test('createExplainer rejects missing session and missing route before calling llm', async () => {
  let called = 0
  const llm = { stream() { called += 1; throw new Error('should not call') } }
  const missing = createExplainer({ sessions: { get: () => undefined }, llm, timeoutMs: 1000 })
  await assert.rejects(() => missing(valid()), (e) => e.status === 404)
  const noRoute = createExplainer({ sessions: { get: () => ({ requestHeader: () => ({ config: {} }) }) }, llm, timeoutMs: 1000 })
  await assert.rejects(() => noRoute(valid()), (e) => e.status === 409)
  assert.equal(called, 0)
})

test('createExplainer turns malformed AI output into a 502 error', async () => {
  const sessions = { get: () => ({ requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }) }
  const llm = { stream: () => streamOf(textChunks('I think it is fine.')) }
  const explain = createExplainer({ sessions, llm, timeoutMs: 1000 })
  await assert.rejects(() => explain(valid()), (e) => e.status === 502 && e.code === 'BAD_AI_RESPONSE')
})

test('createExplainer times out and aborts the LLM stream', async () => {
  const sessions = { get: () => ({ requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }) }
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
  const explain = createExplainer({ sessions, llm, timeoutMs: 20 })
  await assert.rejects(() => explain(valid()), (e) => e.status === 504 && e.code === 'TIMEOUT')
  assert.equal(aborted, true)
})
