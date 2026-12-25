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

    function pendingReasonText(pending) {
      const parts = []
      if (pending && typeof pending.reason === 'string') parts.push(pending.reason)
      if (pending && pending.displayReason && typeof pending.displayReason === 'object') {
        for (const value of Object.values(pending.displayReason)) {
          if (typeof value === 'string') parts.push(value)
        }
      }
      return parts.join('\n')
    }

    function describeDecisionEffects(pending) {
      if (!pending || typeof pending !== 'object') return { kind: 'unknown', mode: '' }
      const text = pendingReasonText(pending)
      const escalation = /escalate sandbox to\s+([A-Za-z0-9_-]+)/i.exec(text)
      if (escalation) return { kind: 'escalation', mode: escalation[1] }
      if (/auto[\s-]?review/i.test(text)) return { kind: 'auto-review', mode: '' }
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

    function apply(ctx) {
      void ctx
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
      },
    }
  },
})
