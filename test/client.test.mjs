
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient() {
  let captured
  const sandbox = {
    window: { __ModuleLoader__: { load(definition) { captured = definition } } },
    console,
  }
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' })
  const stubReact = {
    createElement() { return null },
    useState() { return [null, () => {}] },
    useEffect() {},
    useMemo(fn) { return fn() },
    useRef() { return { current: null } },
    useCallback(fn) { return fn },
    useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
  }
  return captured.factory((id) => {
    assert.equal(id, 'react')
    return stubReact
  })
}

const sample = loadClient()
const t = sample.__test

function makeSnapshot() {
  const nodes = new Map()
  const root = {
    callId: 'root-call', name: 'run_code', phase: 'start', turn: 2, step: 4,
    argsRaw: JSON.stringify({ code: 'await tools.pwsh({command})' }),
    subCalls: [{
      callId: 'inner-call', name: 'pwsh', phase: 'start', turn: 2, step: 4,
      parentCallId: 'root-call', argsRaw: JSON.stringify({ command: 'npm view left-pad' }), subCalls: [],
    }],
  }
  nodes.set('tool-root', { kind: 'tool-call', data: { root } })
  nodes.set('assistant-1', { kind: 'assistant-step', data: { turn: 2, step: 4, blocks: [
    { kind: 'reasoning', text: 'Need to check the registry response.' },
    { kind: 'text', text: 'I will query npm.' },
    { kind: 'tool-call', callId: 'root-call', name: 'run_code', argsRaw: '{}' },
  ] } })
  nodes.set('assistant-other', { kind: 'assistant-step', data: { turn: 2, step: 5, blocks: [
    { kind: 'reasoning', text: 'A different step that must not leak in.' },
  ] } })
  return { nodes, order: ['tool-root', 'assistant-1', 'assistant-other'] }
}

test('client module exposes apply and inject plus pure test helpers', () => {
  assert.equal(typeof sample.apply, 'function')
  assert.deepEqual(Array.from(sample.inject), ['slots', 'locale', 'uiSession'])
  for (const name of ['extractToolContext', 'pickPendingApproval', 'describeDecisionEffects', 'buildExplainRequest', 'previewArgs']) {
    assert.equal(typeof t[name], 'function', name)
  }
})

test('extractToolContext finds a nested PTC call and its step reasoning/text', () => {
  const ctx = t.extractToolContext(makeSnapshot(), 'inner-call')
  assert.ok(ctx)
  assert.equal(ctx.callId, 'inner-call')
  assert.equal(ctx.toolName, 'pwsh')
  assert.equal(ctx.argsRaw, JSON.stringify({ command: 'npm view left-pad' }))
  assert.equal(ctx.turn, 2)
  assert.equal(ctx.step, 4)
  assert.deepEqual(Array.from(ctx.callPath), ['run_code', 'pwsh'])
  assert.equal(ctx.reasoning, 'Need to check the registry response.')
  assert.equal(ctx.assistantText, 'I will query npm.')
  assert.equal(ctx.reasoning.includes('must not leak'), false)
})

test('extractToolContext finds a root call and returns null for an unknown or missing callId', () => {
  const snap = makeSnapshot()
  const root = t.extractToolContext(snap, 'root-call')
  assert.deepEqual(Array.from(root.callPath), ['run_code'])
  assert.equal(root.toolName, 'run_code')
  assert.equal(t.extractToolContext(snap, 'not-here'), null)
  assert.equal(t.extractToolContext({ nodes: new Map() }, 'root-call'), null)
  assert.equal(t.extractToolContext(null, 'root-call'), null)
})

test('extractToolContext uses the paired call argsRaw and tolerates missing reasoning text', () => {
  const nodes = new Map()
  nodes.set('tool-root', { kind: 'tool-call', data: { root: {
    kind: 'tool-result', callId: 'c1', name: 'read', turn: 1, step: 1,
    call: { name: 'read', argsRaw: '{"file":"src/a.ts"}' }, subCalls: [],
  } } })
  nodes.set('as', { kind: 'assistant-step', data: { turn: 1, step: 1, blocks: [{ kind: 'text', text: 'Reading.' }] } })
  const ctx = t.extractToolContext({ nodes, order: ['tool-root', 'as'] }, 'c1')
  assert.equal(ctx.argsRaw, '{"file":"src/a.ts"}')
  assert.equal(ctx.reasoning, '')
  assert.equal(ctx.assistantText, 'Reading.')
})

test('pickPendingApproval returns the session approval only', () => {
  const approval = { kind: 'approval', key: 'approval:1', sessionId: 's1', callId: 'c1', reason: 'r' }
  const pmap = new Map([['s1', approval], ['s2', { kind: 'question', key: 'q', sessionId: 's2' }]])
  assert.equal(t.pickPendingApproval(pmap, 's1'), approval)
  assert.equal(t.pickPendingApproval(pmap, 's2'), null)
  assert.equal(t.pickPendingApproval(pmap, 'nope'), null)
  assert.equal(t.pickPendingApproval(undefined, 's1'), null)
})

test('describeDecisionEffects classifies escalation, auto-review, generic, and unknown approvals', () => {
  const esc = t.describeDecisionEffects({ kind: 'approval', key: 'approval:1', reason: 'escalate sandbox to workspace-write: run this command' })
  assert.equal(esc.kind, 'escalation')
  assert.equal(esc.mode, 'workspace-write')
  const escLocalized = t.describeDecisionEffects({ kind: 'approval', key: 'approval:2', reason: '', displayReason: { zh: 'escalate sandbox to danger-full-access' } })
  assert.equal(escLocalized.kind, 'escalation')
  assert.equal(escLocalized.mode, 'danger-full-access')
  const auto = t.describeDecisionEffects({ kind: 'approval', key: 'approval:3', reason: '', displayReason: { zh: 'Auto review 拒绝了此调用：x', en: 'Auto review denied this call: x' } })
  assert.equal(auto.kind, 'auto-review')
  assert.equal(auto.mode, '')
  assert.equal(t.describeDecisionEffects({ kind: 'approval', key: 'approval:4', reason: 'the operation requires approval' }).kind, 'generic')
  assert.equal(t.describeDecisionEffects(null).kind, 'unknown')
  assert.equal(t.describeDecisionEffects(null).mode, '')
})

test('same callId with different pending approval reasons yields different kinds', () => {
  const first = { kind: 'approval', key: 'approval:10', callId: 'c1', reason: 'Auto review denied tool pwsh' }
  const second = { kind: 'approval', key: 'approval:11', callId: 'c1', reason: 'escalate sandbox to workspace-write' }
  assert.equal(t.describeDecisionEffects(first).kind, 'auto-review')
  assert.equal(t.describeDecisionEffects(second).kind, 'escalation')
})

test('buildExplainRequest emits only protocol fields and picks approvalReason from the pending request', () => {
  const ctx = t.extractToolContext(makeSnapshot(), 'inner-call')
  const pending = { kind: 'approval', key: 'approval:5', callId: 'inner-call', reason: 'Auto review denied this call: sends data externally', displayReason: { zh: 'Auto review 拒绝了此调用：sent' } }
  const req = t.buildExplainRequest({ context: ctx, sessionId: 'session-1', locale: 'zh', pending })
  assert.deepEqual(Object.keys(req).sort(), ['approvalReason', 'argsRaw', 'assistantText', 'callId', 'locale', 'reasoning', 'sessionId', 'step', 'toolName'])
  assert.equal(req.sessionId, 'session-1')
  assert.equal(req.callId, 'inner-call')
  assert.equal(req.toolName, 'pwsh')
  assert.equal(req.locale, 'zh')
  assert.equal(req.approvalReason, pending.reason)
  assert.equal(req.step.turn, 2)
  assert.equal(req.step.step, 4)
  assert.deepEqual(Array.from(req.step.callPath), ['run_code', 'pwsh'])
})

test('buildExplainRequest truncates long fields with a visible marker and omits missing step', () => {
  const long = 'a'.repeat(50000)
  const req = t.buildExplainRequest({
    context: { callId: 'c', toolName: 'pwsh', argsRaw: long, reasoning: long, assistantText: long, turn: null, step: null, callPath: [] },
    sessionId: 's', locale: 'en',
    pending: { kind: 'approval', key: 'approval:6', reason: '', displayReason: { en: long } },
  })
  assert.equal(req.argsRaw.length, 32768)
  assert.equal(req.reasoning.length, 12288)
  assert.equal(req.assistantText.length, 6144)
  assert.equal(req.approvalReason.length, 4096)
  assert.match(req.argsRaw, /truncated/i)
  assert.match(req.approvalReason, /truncated/i)
  assert.equal('step' in req, false)
  assert.equal(req.locale, 'en')
})

test('buildExplainRequest falls back to the localized displayReason when pending.reason is empty', () => {
  const ctx = { callId: 'c', toolName: 'read', argsRaw: '', reasoning: '', assistantText: '', turn: 1, step: 0, callPath: [] }
  const req = t.buildExplainRequest({ context: ctx, sessionId: 's', locale: 'en', pending: { kind: 'approval', key: 'app:1', reason: '', displayReason: { zh: '中文原因', en: 'English reason' } } })
  assert.equal(req.approvalReason, 'English reason')
  const reqZh = t.buildExplainRequest({ context: ctx, sessionId: 's', locale: 'zh', pending: { kind: 'approval', key: 'app:1', reason: '', displayReason: { zh: '中文原因', en: 'English reason' } } })
  assert.equal(reqZh.approvalReason, '中文原因')
})

test('previewArgs shows a shell command, terminal text, or compact args and is single-line bounded', () => {
  assert.equal(t.previewArgs('pwsh', JSON.stringify({ command: 'npm view left-pad', workdir: 'D:/x' })), 'npm view left-pad')
  assert.equal(t.previewArgs('terminal_send', JSON.stringify({ text: 'echo hello' })), 'echo hello')
  assert.equal(t.previewArgs('read', JSON.stringify({ file: 'src/a.ts' })), '{"file":"src/a.ts"}')
  assert.equal(t.previewArgs('read', 'not json'), 'not json')
  const multi = JSON.stringify({ command: 'echo a' + String.fromCharCode(10) + 'echo b' })
  const collapsed = t.previewArgs('pwsh', multi)
  assert.equal(collapsed.includes(String.fromCharCode(10)), false)
  assert.equal(collapsed, 'echo a echo b')
  const long = t.previewArgs('pwsh', JSON.stringify({ command: 'x'.repeat(500) }))
  assert.ok(long.length <= 200)
  assert.ok(long.endsWith('…'))
})

test('apply registers the locale dictionary and shadows the approval detail slot at priority -100', () => {
  const calls = { locale: null, injectKey: null, options: null, component: null }
  const ctx = {
    effect(fn) { return fn() },
    locale: {
      register(ns, dict) { calls.locale = { ns, dict }; return () => {} },
      getSnapshot() { return { active: 'en' } },
      subscribe() { return () => {} },
    },
    slots: {
      inject(key, callback) { calls.injectKey = key; return callback() },
      register(options, component) { calls.options = options; calls.component = component; return () => {} },
    },
    uiSession: {
      pendingInteractions: { getSnapshot() { return new Map() }, subscribe() { return () => {} } },
    },
  }
  sample.apply(ctx)
  assert.ok(calls.locale)
  assert.equal(calls.locale.ns, 'approvalInsight')
  assert.ok(calls.locale.dict.zh && calls.locale.dict.en)
  assert.equal(calls.injectKey, 'conversation.approval.detail')
  assert.equal(calls.options.name, 'conversation.approval.detail')
  assert.equal(calls.options.priority, -100)
  assert.equal(calls.options.locale, 'approvalInsight')
  assert.equal(typeof calls.component, 'function')
})

test('summarizeReasoning normalizes whitespace, keeps short text, and bounds long text', () => {
  assert.equal(t.summarizeReasoning('  Need to  check\n\nthe registry.  '), 'Need to check the registry.')
  const long = 'a'.repeat(300)
  const short = t.summarizeReasoning(long)
  assert.ok(short.length <= 220)
  assert.ok(short.endsWith('…'))
  const sents = '一。'.repeat(200)
  const trimmed = t.summarizeReasoning(sents)
  assert.ok(trimmed.length <= 220)
  assert.ok(trimmed.endsWith('。'))
  assert.equal(t.summarizeReasoning(''), '')
})

test('client dictionaries have the same non-empty keys', () => {
  const dicts = t.dictionaries
  assert.ok(dicts && dicts.zh && dicts.en)
  assert.deepEqual(Object.keys(dicts.zh).sort(), Object.keys(dicts.en).sort())
  for (const key of Object.keys(dicts.zh)) {
    assert.equal(typeof dicts.zh[key], 'string')
    assert.equal(typeof dicts.en[key], 'string')
    assert.ok(dicts.zh[key].length > 0, 'empty zh ' + key)
    assert.ok(dicts.en[key].length > 0, 'empty en ' + key)
  }
})
