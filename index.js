/**
 * Approval Insight host half.
 *
 * Registers one same-origin JSON endpoint used only when the user clicks the
 * "explain consequences" button in an approval card. It resolves the current
 * session's own provider/model and performs one auxiliary LLM call through
 * ctx.llm.stream. No tool, no session event, no persisted content.
 */
import { createExplainer, ExplainError, LIMITS } from './lib/explain.js'

export const name = 'dsh-approval-insight'
export const inject = ['webServer', 'sessions', 'llm']

export const DEFAULT_TIMEOUT_MS = 30000
export const MIN_TIMEOUT_MS = 1000
export const MAX_TIMEOUT_MS = 120000

/**
 * Normalize the optional timeoutMs config: finite number -> truncate -> clamp.
 * Non-numbers and NaN fall back to 30000.
 */
export function normaliseTimeout(value) {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : DEFAULT_TIMEOUT_MS
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, number))
}

/**
 * Build the facts object consumed by host connection admission. Mirrors the
 * same-origin request admission contract used by the host's own /api routes.
 */
export function admissionFacts(req) {
  const headers = req?.headers ?? {}
  const host = headers.host ?? 'localhost'
  const scheme = req?.socket?.encrypted === true ? 'https' : 'http'
  let url
  try {
    url = new URL(req?.url ?? '/', scheme + '://' + host).href
  } catch {
    url = scheme + '://localhost/'
  }
  return { method: req?.method ?? 'GET', headers, socket: req?.socket, url }
}

/**
 * Accept the pathname shapes a prefix route can see on DSH host versions:
 * full path, /api-prefixed path, or the route-local /api/explain path.
 */
export function actionForPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return null
  const trimmed = pathname.replace(/\/+$/, '') || '/'
  if (trimmed === '/approval-insight/api/explain' || trimmed === '/api/approval-insight/api/explain' || trimmed === '/api/explain') {
    return 'explain'
  }
  return null
}

const GATE_MESSAGES = {
  401: 'DSH login is required.',
  403: 'This request is not allowed from the current origin.',
  503: 'The host could not confirm the request identity yet. Try again.',
}

function gateMessage(status) {
  return GATE_MESSAGES[status] ?? GATE_MESSAGES[403]
}

/**
 * Fail-closed request admission through the host connection service. The
 * pattern mirrors the reviewed dsh-ai-review request gate:
 *   - ctx.inject(['connection', 'connection:authentication'], ...) gives a
 *     context allowed to read connection.admit on DSH 0.4+ (the associated
 *     service key uses ':' since v0.4.0-alpha.1);
 *   - admit() returning a peer is the only pass;
 *   - no connection service / thrown check / unknown answer => refuse.
 */
function createRequestGate(ctx) {
  let gateCtx
  const scope = typeof ctx?.inject === 'function'
    ? ctx.inject(['connection', 'connection:authentication'], (loginCtx) => {
        gateCtx = loginCtx
        return () => { if (gateCtx === loginCtx) gateCtx = undefined }
      })
    : undefined

  const connectionOf = () => {
    const source = gateCtx ?? ctx
    if (source === undefined || source === null || typeof source.get !== 'function') return undefined
    try {
      return source.get('connection')
    } catch {
      return undefined
    }
  }

  return {
    check(req) {
      const connection = connectionOf()
      const admit = connection?.admit
      if (typeof admit === 'function') {
        let admission
        try {
          admission = admit.call(connection, admissionFacts(req))
        } catch {
          return { status: 503, code: 'ADMISSION_FAILED', error: gateMessage(503) }
        }
        if (admission !== null && typeof admission === 'object') {
          if (typeof admission.rejection === 'number') {
            return { status: admission.rejection, code: 'NOT_ADMITTED', error: gateMessage(admission.rejection) }
          }
          if (admission.peer) return undefined
        }
        return { status: 503, code: 'ADMISSION_FAILED', error: gateMessage(503) }
      }
      const reject = connection?.requestRejection
      if (typeof reject === 'function') {
        let rejection
        try {
          rejection = reject.call(connection, admissionFacts(req))
        } catch {
          return { status: 503, code: 'ADMISSION_FAILED', error: gateMessage(503) }
        }
        if (typeof rejection === 'number') {
          return { status: rejection, code: 'NOT_ADMITTED', error: gateMessage(rejection) }
        }
        // Older hosts can say pass/fail but cannot identify the caller.
        return { status: 503, code: 'NO_IDENTITY', error: 'The host cannot report the caller identity; refusing the request.' }
      }
      return { status: 403, code: 'NO_AUTH', error: gateMessage(403) }
    },
    dispose() {
      try {
        void Promise.resolve(scope?.dispose?.()).catch(() => {})
      } catch {
        /* already disposed */
      }
      gateCtx = undefined
    },
  }
}

function sendJson(res, status, body, extraHeaders) {
  try {
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(extraHeaders ?? {}),
    }
    res.writeHead(status, headers)
    res.end(JSON.stringify(body))
  } catch {
    /* client already disconnected */
  }
}

async function readJsonBody(req) {
  const limit = LIMITS.bodyBytes
  const declared = Number(req?.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > limit) {
    throw new ExplainError(413, 'BODY_TOO_LARGE', 'Request body is too large.')
  }
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.length
      if (size > limit) throw new ExplainError(413, 'BODY_TOO_LARGE', 'Request body is too large.')
      chunks.push(bytes)
    }
  } catch (error) {
    if (error instanceof ExplainError) throw error
    throw new ExplainError(400, 'BODY_READ_FAILED', 'The request body could not be read.')
  }
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ExplainError(400, 'BAD_JSON', 'Request body must be valid JSON.')
  }
  return value
}

function errorResponse(error) {
  if (error instanceof ExplainError) {
    return { status: error.status ?? 500, code: error.code ?? 'ERROR', message: error.message ?? 'Request failed.' }
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Internal error.' }
}

/**
 * Mount the plugin: build the explainer, create the fail-closed gate, and
 * register the /approval-insight prefix route on the host web server.
 */
export function apply(ctx, config) {
  const timeoutMs = normaliseTimeout(config?.timeoutMs)
  const explain = createExplainer({ sessions: ctx.sessions, llm: ctx.llm, timeoutMs })
  const gate = createRequestGate(ctx)

  const handler = async (req, res) => {
    let clientGone = false
    let controller
    let onClose
    try {
      let pathname = '/'
      try {
        pathname = new URL(req?.url ?? '/', 'http://127.0.0.1').pathname
      } catch {
        pathname = '/'
      }
      const action = actionForPath(pathname)
      if (action === null) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Not found.' })
        return
      }
      if (req?.method !== 'POST') {
        sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST.' }, { allow: 'POST' })
        return
      }
      const refused = gate.check(req)
      if (refused !== undefined) {
        sendJson(res, refused.status, { ok: false, code: refused.code, error: refused.error })
        return
      }
      const raw = await readJsonBody(req)
      controller = new AbortController()
      onClose = () => {
        if (!res.writableEnded) {
          clientGone = true
          try { controller.abort(new Error('client closed')) } catch { /* pool aborted */ }
        }
      }
      res.on('close', onClose)
      const output = await explain(raw, { signal: controller.signal })
      if (!clientGone) sendJson(res, 200, { ok: true, result: output.result, model: output.model })
      else void controller
    } catch (error) {
      const details = errorResponse(error)
      if (!res.headersSent) sendJson(res, details.status, { ok: false, code: details.code, error: details.message })
      else {
        try { res.end() } catch { /* already closed */ }
      }
    } finally {
      if (res !== undefined && onClose !== undefined) {
        try { res.off('close', onClose) } catch { /* ignore */ }
      }
    }
  }

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: '/approval-insight',
      handler,
    }, 'dsh-approval-insight: explain API')
    return () => {
      try { disposeRoute?.() } catch { /* ignore */ }
      gate.dispose()
    }
  }, 'dsh-approval-insight: explain route')
}
