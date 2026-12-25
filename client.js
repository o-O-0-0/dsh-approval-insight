/** Approval Insight browser module. Pure derivation helpers; UI follows in Task 5. */
window.__ModuleLoader__.load({
  id: 'dsh-approval-insight',
  factory(require) {
    const React = require('react')
    void React

    const TEXT_LIMITS = Object.freeze({
      argsRaw: 32768,
      reasoning: 12288,
      assistantText: 6144,
      approvalReason: 4096,
      callPathItems: 16,
      preview: 200,
    })

    function truncateText(value, max) {
      const text = typeof value === 'string' ? value : ''
      if (text.length <= max) return text
      const suffix = ' [truncated]'
      return text.slice(0, Math.max(0, max - suffix.length)) + suffix
    }

    function collectNodes(snapshot) {
      if (!snapshot || !snapshot.nodes) return []
      const nodes = []
      const seen = new Set()
      if (Array.isArray(snapshot.order) && typeof snapshot.nodes.get === 'function') {
        for (const key of snapshot.order) {
          const node = snapshot.nodes.get(key)
          if (node && !seen.has(node)) { seen.add(node); nodes.push(node) }
        }
      }
      if (typeof snapshot.nodes.values === 'function') {
        try {
          for (const node of snapshot.nodes.values()) {
            if (node && !seen.has(node)) { seen.add(node); nodes.push(node) }
          }
        } catch {
          /* iterator unavailable */
        }
      }
      return nodes
    }

    function findCallInBlock(block, callId, chain) {
      if (block === null || typeof block !== 'object') return null
      const nextChain = chain.concat([typeof block.name === 'string' ? block.name : ''])
      if (block.callId === callId) return { block, callPath: nextChain }
      if (Array.isArray(block.subCalls)) {
        for (const sub of block.subCalls) {
          const found = findCallInBlock(sub, callId, nextChain)
          if (found) return found
        }
      }
      return null
    }

    function extractToolContext(snapshot, callId) {
      if (typeof callId !== 'string' || callId.length === 0) return null
      const nodes = collectNodes(snapshot)
      let match = null
      for (const node of nodes) {
        if (node && node.kind === 'tool-call' && node.data && node.data.root) {
          match = findCallInBlock(node.data.root, callId, [])
          if (match) break
        }
      }
      if (!match) return null
      const block = match.block
      let argsRaw = ''
      if (typeof block.argsRaw === 'string') argsRaw = block.argsRaw
      else if (block.call && typeof block.call.argsRaw === 'string') argsRaw = block.call.argsRaw
      const turn = Number.isInteger(block.turn) ? block.turn : null
      const step = Number.isInteger(block.step) ? block.step : null
      const reasoningParts = []
      const textParts = []
      if (turn !== null && step !== null) {
        for (const node of nodes) {
          if (!node || node.kind !== 'assistant-step' || !node.data) continue
          if (node.data.turn !== turn || node.data.step !== step || !Array.isArray(node.data.blocks)) continue
          for (const content of node.data.blocks) {
            if (!content || typeof content.text !== 'string') continue
            const part = content.text.trim()
            if (part.length === 0) continue
            if (content.kind === 'reasoning') reasoningParts.push(part)
            else if (content.kind === 'text') textParts.push(part)
          }
        }
      }
      return {
        callId: block.callId,
        toolName: typeof block.name === 'string' ? block.name : (block.call && typeof block.call.name === 'string' ? block.call.name : ''),
        argsRaw,
        turn,
        step,
        callPath: match.callPath,
        reasoning: reasoningParts.join('\n\n'),
        assistantText: textParts.join('\n\n'),
      }
    }

    function pickPendingApproval(pendingMap, sessionId) {
      if (!pendingMap || typeof pendingMap.get !== 'function' || typeof sessionId !== 'string') return null
      try {
        const entry = pendingMap.get(sessionId)
        return entry && typeof entry === 'object' && entry.kind === 'approval' ? entry : null
      } catch {
        return null
      }
    }

    function approvalReasonCandidates(pending) {
      const out = []
      if (pending && typeof pending.reason === 'string') out.push(pending.reason.trim())
      if (pending && pending.displayReason && typeof pending.displayReason === 'object') {
        for (const value of Object.values(pending.displayReason)) {
          if (typeof value === 'string') out.push(value.trim())
        }
      }
      return out.filter(function (text) { return text.length > 0 })
    }

    function describeDecisionEffects(pending) {
      if (!pending || typeof pending !== 'object') return { kind: 'unknown', mode: '' }
      const candidates = approvalReasonCandidates(pending)
      for (const text of candidates) {
        if (/^Auto review(?:\s|$)/i.test(text)) return { kind: 'auto-review', mode: '' }
      }
      for (const text of candidates) {
        const escalation = /^escalate sandbox to\s+([A-Za-z0-9_-]+)/i.exec(text)
        if (escalation) return { kind: 'escalation', mode: escalation[1] }
      }
      return { kind: 'generic', mode: '' }
    }

    function localizedApprovalReason(pending, locale) {
      if (!pending) return ''
      if (typeof pending.reason === 'string' && pending.reason.trim().length > 0) return pending.reason
      const display = pending.displayReason
      if (display && typeof display === 'object') {
        const keys = locale === 'zh' ? ['zh', 'en'] : ['en', 'zh']
        for (const key of keys) {
          if (typeof display[key] === 'string' && display[key].trim().length > 0) return display[key]
        }
        for (const value of Object.values(display)) {
          if (typeof value === 'string' && value.trim().length > 0) return value
        }
      }
      return ''
    }

    function buildExplainRequest(input) {
      const { context, sessionId, locale, pending } = input || {}
      if (!context) return null
      const lang = locale === 'zh' ? 'zh' : 'en'
      const req = {
        sessionId: typeof sessionId === 'string' ? sessionId : '',
        callId: context.callId,
        toolName: context.toolName,
        argsRaw: truncateText(context.argsRaw, TEXT_LIMITS.argsRaw),
        reasoning: truncateText(context.reasoning, TEXT_LIMITS.reasoning),
        assistantText: truncateText(context.assistantText, TEXT_LIMITS.assistantText),
        approvalReason: truncateText(localizedApprovalReason(pending, lang), TEXT_LIMITS.approvalReason),
        locale: lang,
      }
      if (Number.isInteger(context.turn) && Number.isInteger(context.step)) {
        req.step = {
          turn: context.turn,
          step: context.step,
          callPath: Array.isArray(context.callPath) ? context.callPath.slice(0, TEXT_LIMITS.callPathItems) : [],
        }
      }
      return req
    }

    function previewArgs(toolName, argsRaw) {
      const raw = typeof argsRaw === 'string' ? argsRaw : ''
      let text = raw
      if (raw.length > 0) {
        try {
          const value = JSON.parse(raw)
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            if ((toolName === 'pwsh' || toolName === 'bash') && typeof value.command === 'string') text = value.command
            else if (toolName === 'terminal_send' && typeof value.text === 'string') text = value.text
            else text = JSON.stringify(value)
          }
        } catch {
          // Leave the raw arguments as the preview.
        }
      }
      text = text.replace(/\s+/g, ' ').trim()
      return text.length > TEXT_LIMITS.preview ? text.slice(0, TEXT_LIMITS.preview - 1) + '…' : text
    }

    function isExplainResult(value) {
      if (value === null || typeof value !== 'object') return false
      if (typeof value.summary !== 'string' || value.summary.trim().length === 0) return false
      if (!Array.isArray(value.ifAllowed) || !Array.isArray(value.ifDenied) || !Array.isArray(value.uncertainties)) return false
      if (!value.ifAllowed.every(function (item) { return typeof item === 'string' })) return false
      if (!value.ifDenied.every(function (item) { return typeof item === 'string' })) return false
      if (!value.uncertainties.every(function (item) { return typeof item === 'string' })) return false
      return value.confidence === 'low' || value.confidence === 'medium' || value.confidence === 'high'
    }

    function prettyArgs(argsRaw) {
      const raw = typeof argsRaw === 'string' ? argsRaw : ''
      if (raw.length === 0) return ''
      try {
        const value = JSON.parse(raw)
        if (value !== null && typeof value === 'object') return JSON.stringify(value, null, 2)
      } catch {
        // Not JSON: show the raw arguments.
      }
      return raw
    }

    function summarizeReasoning(text, max = 220) {
      const normalized = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
      if (normalized.length <= max) return normalized
      let cut = -1
      for (const mark of ['。', '！', '？', '.', '!', '?', '；', ';']) {
        const index = normalized.lastIndexOf(mark, max - 1)
        if (index > cut) cut = index
      }
      if (cut >= Math.floor(max * 0.5)) return normalized.slice(0, cut + 1)
      return normalized.slice(0, max - 1) + '…'
    }

    const NS = 'approvalInsight'

    const dictionaries = {
      zh: {
        showEvidence: '查看依据',
        collapse: '收起',
        position: '第 {turn} 轮 · 第 {step} 步',
        contextUnavailable: '该调用位于尚未加载的历史中，无法显示步骤上下文。',
        reasoningTitle: '这一步的思考',
        noReasoning: '本步骤未记录可见的思考内容。',
        assistantTitle: '助手说明',
        callTitle: '调用内容',
        viewFullContent: '查看完整内容',
        hideFullContent: '收起完整内容',
        effectsTitle: '放行与拒绝',
        allowLabel: '允许一次',
        denyLabel: '拒绝',
        'allow.escalation': '本次调用会以更高的沙箱权限（{mode}）执行；仅限本次调用，不是长期授权。',
        'allow.auto-review': '人工覆盖 Auto review 的本次拒绝，并按该模式（Full access）执行本次调用；仅限本次调用，不是长期授权。',
        'allow.generic': '仅本次调用放行；具体权限以本次审批请求为准，不是长期授权。',
        'allow.unknown': '仅本次调用放行；无法读取本次审批类型，请以上方的原始提示为准。',
        deny: '本次调用不会执行；模型会收到 rejected 结果并继续；已经发生的操作不会回滚。',
        aiButton: 'AI 解读后果（推测）',
        aiConsent: '会调用当前会话的模型一次，并发送上述步骤信息；结果是推测，不是保证。',
        aiLoading: '正在解读…',
        aiDone: '已解读（推测）',
        aiRetry: '重试 AI 解读',
        aiError: 'AI 解读失败',
        aiResultLabel: 'AI 解读（推测，不是执行结果保证）',
        aiSummary: '概述',
        aiIfAllowed: '允许后可能发生',
        aiIfDenied: '拒绝后',
        aiUncertainties: '无法确定',
        aiConfidence: '置信度：{level}',
        'confidence.low': '低',
        'confidence.medium': '中',
        'confidence.high': '高',
        aiModel: '模型：{model}',
      },
      en: {
        showEvidence: 'View evidence',
        collapse: 'Hide',
        position: 'Turn {turn} · Step {step}',
        contextUnavailable: 'This call is outside the loaded history, so its step context is unavailable.',
        reasoningTitle: 'Reasoning in this step',
        noReasoning: 'No visible reasoning was recorded for this step.',
        assistantTitle: 'Assistant text',
        callTitle: 'Call details',
        viewFullContent: 'View full content',
        hideFullContent: 'Hide full content',
        effectsTitle: 'Allow once vs. reject',
        allowLabel: 'Allow once',
        denyLabel: 'Reject',
        'allow.escalation': 'This call runs with the wider sandbox permission ({mode}); this grant applies to this call only, not as a lasting authorization.',
        'allow.auto-review': 'Overrides the Auto review denial for this call and runs it under that mode (Full access). This grant applies to this call only, not as a lasting authorization.',
        'allow.generic': 'Grants this call only, within the scope of this approval request; not a lasting authorization.',
        'allow.unknown': 'Grants this call only. The approval type could not be read; rely on the original prompt above.',
        deny: 'This call will not execute. The model receives a rejected result and continues; actions that already happened are not rolled back.',
        aiButton: 'Explain consequences with AI (speculative)',
        aiConsent: 'Calls the current session’s model once with the step information above. The answer is a guess, not a guarantee.',
        aiLoading: 'Explaining…',
        aiDone: 'Explained (speculative)',
        aiRetry: 'Retry AI explanation',
        aiError: 'AI explanation failed',
        aiResultLabel: 'AI explanation (speculative; not a guarantee)',
        aiSummary: 'Summary',
        aiIfAllowed: 'Possible if allowed',
        aiIfDenied: 'If rejected',
        aiUncertainties: 'Uncertainties',
        aiConfidence: 'Confidence: {level}',
        'confidence.low': 'low',
        'confidence.medium': 'medium',
        'confidence.high': 'high',
        aiModel: 'Model: {model}',
      },
    }

    const STYLE = [
      '.dsh-approval-insight-root { display: flex; flex-direction: column; gap: 8px; margin-top: 2px; color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-family-ui, system-ui, -apple-system, "Segoe UI", sans-serif); font-size: 13px; line-height: 20px; word-break: normal; }',
      '.dsh-approval-insight-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }',
      '.dsh-approval-insight-where { color: var(--dsw-alias-label-secondary); font-weight: 500; }',
      '.dsh-approval-insight-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; line-height: 18px; padding: 2px 9px; cursor: pointer; }',
      '.dsh-approval-insight-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent); }',
      '.dsh-approval-insight-btn:disabled { opacity: .55; cursor: default; }',
      '.dsh-approval-insight-btn:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 2px; }',
      '.dsh-approval-insight-link { appearance: none; border: 0; padding: 0; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }',
      '.dsh-approval-insight-link:focus-visible { outline: 2px solid var(--dsw-alias-label-primary); outline-offset: 2px; border-radius: 2px; }',
      '.dsh-approval-insight-full { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }',
      '.dsh-approval-insight-preview { color: var(--dsw-alias-label-tertiary); font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 12px; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '.dsh-approval-insight-details { display: flex; flex-direction: column; gap: 10px; border-top: 1px solid var(--dsw-alias-border-l2); padding-top: 10px; margin-top: 2px; }',
      '.dsh-approval-insight-details[hidden] { display: none !important; }',
      '.dsh-approval-insight-section-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; line-height: 18px; }',
      '.dsh-approval-insight-text { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; overflow-wrap: anywhere; }',
      '.dsh-approval-insight-pre { margin: 4px 0 0; padding: 8px 10px; max-height: 180px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); color: var(--dsw-alias-label-secondary); font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 12px; line-height: 18px; }',
      '.dsh-approval-insight-muted { margin: 4px 0 0; color: var(--dsw-alias-label-tertiary); }',
      '.dsh-approval-insight-effect { padding: 8px 10px; border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent); }',
      '.dsh-approval-insight-effect + .dsh-approval-insight-effect { margin-top: 6px; }',
      '.dsh-approval-insight-effect-name { font-weight: 600; color: var(--dsw-alias-label-primary); }',
      '.dsh-approval-insight-effect p { margin: 2px 0 0; }',
      '.dsh-approval-insight-ai { border-top: 1px dashed var(--dsw-alias-border-l2); padding-top: 10px; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }',
      '.dsh-approval-insight-ai-result { box-sizing: border-box; width: 100%; margin-top: 6px; padding: 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); }',
      '.dsh-approval-insight-ai-tag { display: block; margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary); }',
      '.dsh-approval-insight-ai-result ul { margin: 2px 0 0; padding-left: 18px; }',
      '.dsh-approval-insight-ai-result li { margin: 0 0 2px; }',
      '.dsh-approval-insight-ai-meta { margin-top: 6px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }',
      '.dsh-approval-insight-error { margin: 6px 0 0; color: var(--dsw-alias-state-error-primary); }',
    ].join('\n')

    function createDetailComponent(localeService, pendingSource) {
      const subscribePending = function (listener) { return pendingSource.subscribe(listener) }
      const getPendingSnapshot = function () { return pendingSource.getSnapshot() }
      const subscribeLocale = function (listener) { return localeService.subscribe(listener) }
      const getLocaleSnapshot = function () { return localeService.getSnapshot() }
      const EMPTY_AI = { key: null, status: 'idle', result: null, model: '', error: '' }

      function listSection(t, title, items) {
        if (!Array.isArray(items) || items.length === 0) return null
        return React.createElement('div', null,
          React.createElement('div', { className: 'dsh-approval-insight-section-title' }, title),
          React.createElement('ul', null, items.map(function (item, index) {
            return React.createElement('li', { key: index }, String(item))
          }))
        )
      }

      return function ApprovalInsightDetail(props) {
        const callId = props.callId
        const sessionId = props.sessionId
        const t = props.t
        const snapshot = props.useChat(function (value) { return value })
        const pendingMap = React.useSyncExternalStore(subscribePending, getPendingSnapshot)
        const localeSnapshot = React.useSyncExternalStore(subscribeLocale, getLocaleSnapshot)
        const locale = localeSnapshot && localeSnapshot.active === 'zh' ? 'zh' : 'en'
        const pending = pickPendingApproval(pendingMap, sessionId)
        const context = React.useMemo(function () { return extractToolContext(snapshot, callId) }, [snapshot, callId])
        const effect = React.useMemo(function () { return describeDecisionEffects(pending) }, [pending])
        const requestKey = (pending && pending.key ? pending.key : 'no-pending') + '|' + (callId || '') + '|' + effect.kind
        const [expanded, setExpanded] = React.useState(false)
        const [showFull, setShowFull] = React.useState(false)
        const [ai, setAi] = React.useState(EMPTY_AI)
        const controllerRef = React.useRef(null)
        const cacheRef = React.useRef(new Map())
        const reactId = typeof React.useId === 'function' ? React.useId() : ''
        const safeId = String(reactId || callId || 'call').replace(/[^A-Za-z0-9_-]/g, '')
        const detailsId = 'dsh-approval-insight-details-' + safeId

        React.useEffect(function () {
          setExpanded(false)
          setShowFull(false)
          const cached = cacheRef.current.get(requestKey)
          setAi(cached
            ? { key: requestKey, status: 'done', result: cached.result, model: cached.model, error: '' }
            : { key: requestKey, status: 'idle', result: null, model: '', error: '' })
          return function () {
            const controller = controllerRef.current
            if (controller !== null) {
              controller.abort()
              controllerRef.current = null
            }
          }
        }, [requestKey])

        const aiView = ai.key === requestKey ? ai : EMPTY_AI
        const status = aiView.status
        const result = aiView.result

        function runExplain() {
          if (!context || status === 'loading' || status === 'done') return
          const cached = cacheRef.current.get(requestKey)
          if (cached) {
            setAi({ key: requestKey, status: 'done', result: cached.result, model: cached.model, error: '' })
            return
          }
          const body = buildExplainRequest({ context: context, sessionId: sessionId, locale: locale, pending: pending })
          if (!body) return
          const controller = new AbortController()
          controllerRef.current = controller
          setAi({ key: requestKey, status: 'loading', result: null, model: '', error: '' })
          fetch('/approval-insight/api/explain', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal,
          }).then(async function (response) {
            let payload = null
            try { payload = await response.json() } catch { payload = null }
            if (!response.ok || !payload || payload.ok !== true) {
              const message = payload && typeof payload.error === 'string' && payload.error.length > 0
                ? payload.error
                : 'HTTP ' + response.status
              throw new Error(message)
            }
            if (!isExplainResult(payload.result) || typeof payload.model !== 'string') throw new Error('Invalid response')
            return { result: payload.result, model: payload.model }
          }).then(function (data) {
            if (controllerRef.current !== controller) return
            cacheRef.current.set(requestKey, data)
            setAi({ key: requestKey, status: 'done', result: data.result, model: data.model, error: '' })
          }).catch(function (error) {
            if (controller.signal.aborted || controllerRef.current !== controller) return
            setAi({
              key: requestKey,
              status: 'error',
              result: null,
              model: '',
              error: error && typeof error.message === 'string' ? error.message : 'Request failed',
            })
          }).finally(function () {
            if (controllerRef.current === controller) controllerRef.current = null
          })
        }

        const whereText = context && context.turn !== null && context.step !== null
          ? t('position', { turn: context.turn, step: context.step }) + (context.callPath.filter(Boolean).length > 0 ? ' · ' + context.callPath.filter(Boolean).join(' → ') : '')
          : t('contextUnavailable')
        const preview = context ? previewArgs(context.toolName, context.argsRaw) : ''
        const allowText = t('allow.' + effect.kind, { mode: effect.mode || '' })
        const denyText = t('deny')
        const aiLabel = status === 'loading' ? t('aiLoading') : status === 'done' ? t('aiDone') : status === 'error' ? t('aiRetry') : t('aiButton')

        const detailsChildren = []
        if (context) {
          const summary = summarizeReasoning(context.reasoning)
          const fullParts = []
          if (context.reasoning) {
            fullParts.push(React.createElement('div', { key: 'reasoning-full' },
              React.createElement('div', { className: 'dsh-approval-insight-section-title' }, t('reasoningTitle')),
              React.createElement('div', { className: 'dsh-approval-insight-text' }, context.reasoning)
            ))
          }
          if (context.assistantText) {
            fullParts.push(React.createElement('div', { key: 'assistant' },
              React.createElement('div', { className: 'dsh-approval-insight-section-title' }, t('assistantTitle')),
              React.createElement('div', { className: 'dsh-approval-insight-text' }, context.assistantText)
            ))
          }
          fullParts.push(React.createElement('div', { key: 'call' },
            React.createElement('div', { className: 'dsh-approval-insight-section-title' }, t('callTitle')),
            React.createElement('pre', { className: 'dsh-approval-insight-pre' }, prettyArgs(context.argsRaw))
          ))
          detailsChildren.push(React.createElement('div', { key: 'reasoning' },
            React.createElement('div', { className: 'dsh-approval-insight-section-title' }, t('reasoningTitle')),
            summary
              ? React.createElement('div', { className: 'dsh-approval-insight-text' }, summary)
              : React.createElement('p', { className: 'dsh-approval-insight-muted' }, t('noReasoning')),
            React.createElement('button', {
              type: 'button',
              className: 'dsh-approval-insight-link',
              'aria-expanded': showFull,
              onClick: function () { setShowFull(function (value) { return !value }) },
            }, t(showFull ? 'hideFullContent' : 'viewFullContent')),
            showFull ? React.createElement('div', { className: 'dsh-approval-insight-full' }, fullParts) : null
          ))
        }
        detailsChildren.push(React.createElement('div', { key: 'effects' },
          React.createElement('div', { className: 'dsh-approval-insight-section-title' }, t('effectsTitle')),
          React.createElement('div', { className: 'dsh-approval-insight-effect' },
            React.createElement('div', { className: 'dsh-approval-insight-effect-name' }, t('allowLabel')),
            React.createElement('p', null, allowText)
          ),
          React.createElement('div', { className: 'dsh-approval-insight-effect' },
            React.createElement('div', { className: 'dsh-approval-insight-effect-name' }, t('denyLabel')),
            React.createElement('p', null, denyText)
          )
        ))

        if (context) {
          let resultView = null
          if (status === 'done' && result) {
            resultView = React.createElement('div', { className: 'dsh-approval-insight-ai-result' },
              React.createElement('span', { className: 'dsh-approval-insight-ai-tag' }, t('aiResultLabel')),
              React.createElement('div', null,
                React.createElement('div', { className: 'dsh-approval-insight-section-title' }, t('aiSummary')),
                React.createElement('p', { className: 'dsh-approval-insight-text' }, result.summary)
              ),
              listSection(t, t('aiIfAllowed'), result.ifAllowed),
              listSection(t, t('aiIfDenied'), result.ifDenied),
              listSection(t, t('aiUncertainties'), result.uncertainties),
              React.createElement('div', { className: 'dsh-approval-insight-ai-meta' },
                t('aiConfidence', { level: t('confidence.' + result.confidence) }) + ' · ' + t('aiModel', { model: aiView.model }))
            )
          }
          detailsChildren.push(React.createElement('div', { key: 'ai', className: 'dsh-approval-insight-ai' },
            React.createElement('button', {
              type: 'button',
              className: 'dsh-approval-insight-btn',
              onClick: runExplain,
              disabled: status === 'loading' || status === 'done',
              'aria-busy': status === 'loading' ? true : undefined,
            }, aiLabel),
            React.createElement('p', { className: 'dsh-approval-insight-muted' }, t('aiConsent')),
            status === 'loading' ? React.createElement('p', { className: 'dsh-approval-insight-muted' }, t('aiLoading')) : null,
            status === 'error' ? React.createElement('p', { className: 'dsh-approval-insight-error', role: 'alert' }, t('aiError') + ': ' + aiView.error) : null,
            resultView
          ))
        }

        return React.createElement('div', { className: 'dsh-approval-insight-root' },
          React.createElement('style', null, STYLE),
          React.createElement('div', { className: 'dsh-approval-insight-head' },
            React.createElement('span', { className: 'dsh-approval-insight-where' }, whereText),
            React.createElement('button', {
              type: 'button',
              className: 'dsh-approval-insight-link',
              'aria-expanded': expanded,
              'aria-controls': detailsId,
              onClick: function () { setExpanded(function (value) { return !value }) },
            }, t(expanded ? 'collapse' : 'showEvidence'))
          ),
          preview ? React.createElement('div', { className: 'dsh-approval-insight-preview', title: preview }, preview) : null,
          React.createElement('div', { id: detailsId, className: 'dsh-approval-insight-details', hidden: !expanded }, detailsChildren)
        )
      }
    }

    function apply(ctx) {
      ctx.effect(function () { return ctx.locale.register(NS, dictionaries) }, 'dsh-approval-insight: locale')
      const localeService = ctx.locale
      const pendingSource = ctx.uiSession.pendingInteractions
      const Detail = createDetailComponent(localeService, pendingSource)
      ctx.slots.inject('conversation.approval.detail', function () {
        return ctx.slots.register({
          name: 'conversation.approval.detail',
          priority: -100,
          locale: NS,
        }, Detail)
      })
    }

    return {
      name: 'dsh-approval-insight',
      inject: ['slots', 'locale', 'uiSession'],
      apply,
      __test: {
        truncateText,
        extractToolContext,
        pickPendingApproval,
        describeDecisionEffects,
        buildExplainRequest,
        previewArgs,
        dictionaries,
        isExplainResult,
        prettyArgs,
        summarizeReasoning,
      },
    }
  },
})