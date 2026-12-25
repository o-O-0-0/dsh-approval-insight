# Approval Insight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A self-contained, open-source-ready DSH bundle that adds an expandable evidence panel to the stock approval card and, only on user click, a labelled AI explanation of allow/deny consequences.

**Architecture:** Pure JavaScript ESM DSH bundle with a Host half and a Web-Client module; zero runtime dependencies, no build step. The client shadows the single `conversation.approval.detail` slot (lower priority) and derives context from `useChat` plus the current pending approval from `uiSession.pendingInteractions`. The host adds one admitted `POST /approval-insight/api/explain` prefix route that uses `ctx.llm.stream` with the session’s own provider/model and validates strict JSON.

**Tech Stack:** JavaScript ESM, React from the DSH module loader, Node built-in `node:test`, CSS theme tokens (--dsw-alias-*), no npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-25-approval-insight-design.md`

## Global Constraints

- Work only in D:\newProjectOfWebsite\plugins\dsh-approval-insight (independent git repo; parent repo locally ignores it). Do not edit the parent website.
- Never fork or modify official Auto review; never alter permission decisions; no agent tool; no new session event type.
- No runtime dependencies, no build step. Client is a `window.__ModuleLoader__.load({ id, factory(require) { ... } })` factory.
- First version always uses the session’s current provider/model for AI explanation; no explainModel override.
- UI bilingual zh/en; metadata meta.title/meta.description bilingual; MIT; package name dsh-approval-insight; version 0.1.0; engines.dsh = ^0.3.0-rc.5.
- No persistence of reasoning/args/AI answers; no content logging; AI call only on click; AI result labelled speculation.
- Show only conversation-visible reasoning/text; never claim access to Auto review hidden reasoning or risk.

## Review Focus

- Same callId, two approval types: Auto review approval then sandbox-escalation approval. Key state/caching on the current pending approval key + callId; allow wording must follow the pending reason.
- Missing/stale Chat lookup (callId not in loaded snapshot, no reasoning): explicit fallback, never crash.
- Missing pending approval object: never assert “current permissions”; show unknown-type wording.
- Malformed model output/provider failure: user-visible error, never a half consequence list.
- Auth/input abuse: unauthenticated, non-POST, bad JSON, oversize body, unknown session, or no provider/model must fail with designed statuses and no LLM call.

---

### Task 1: Package scaffold and installable metadata

**Files:** create package.json, cordis.patch.yml, locale/en.json, locale/zh.json, .gitignore, LICENSE, icon.svg, stub index.js and client.js.

**Interfaces:** host exports name, inject = ["webServer","sessions","llm"], apply(ctx, config). Client module returns { name, inject: ["slots","locale","uiSession"], apply(ctx) }.

- [ ] package.json: name dsh-approval-insight, version 0.1.0, license MIT, type module, engines.dsh ^0.3.0-rc.5, exports ., ./client, ./locale/*.json, ./icon; dsh.bundle.patch ./cordis.patch.yml; dsh.client { platform: "web", immediately: true }; files includes runtime + docs + locale + icon + LICENSE + READMEs.
- [ ] cordis.patch.yml: insert row id approval-insight, name dsh-approval-insight, config { timeoutMs: 30000 }.
- [ ] locale en/zh: meta.title Approval insight / 审批洞察; meta.description explains expandable context + on-click AI consequences (speculation; uses current session model; no external endpoint; does not change approval policy). Omit meta.detail unless a valid detail doc is shipped.
- [ ] Original icon.svg (shield + magnifier), MIT LICENSE, .gitignore.
- [ ] Stub host/client so syntax passes; verify node --check and JSON.parse manifest/locales.
- [ ] Commit: chore: scaffold approval insight plugin (commit design + plan too; set repo-local git identity).

### Task 2: Host pure logic

**Files:** create lib/explain.js, test/explain.test.mjs.

**Interfaces:**
- LIMITS (body 256 KiB, argsRaw 32768 chars, reasoning 12288, assistantText 6144, approvalReason 4096).
- validateExplainRequest(raw) -> normalized { sessionId, callId, toolName, argsRaw, turn?, step?, callPath: string[], reasoning, assistantText, approvalReason, locale: "zh"|"en" }; throws ExplainInputError { code, message }.
- buildExplainPrompt(req) -> { system, messages: [{ role: "user", content: [{ type: "text", text }] }] }; strict JSON schema { summary, ifAllowed[], ifDenied[], uncertainties[], confidence: low|medium|high }; treat input as data; no approve/reject advice; language follows locale.
- parseExplainResult(text) -> validated result; throws ExplainOutputError on non-JSON, extra/missing fields, wrong types, empty/overlong values.
- readTextStream(iterable) -> Promise<string>: supports block-start / text-delta / reasoning-delta / block-end / finish; drops reasoning; concatenates text; block-end authoritative; requires finish reason.kind === "stop"; throws otherwise.
- createExplainer({ sessions, llm, timeoutMs }) -> async (raw, { signal } = {}) => { result, model }: validate → sessions.get(sessionId).requestHeader()?.config provider/model (else 409 error) → ctx.llm.stream({ provider, model, system, messages, temperature: 0, sessionId, purpose: "approval-insight", signal }) → readTextStream → parse. Timeout aborts; no payload logging.

- [ ] Write failing tests in test/explain.test.mjs: validation types/limits, prompt schema/boundaries/locale, parse cases, readTextStream cases (reasoning ignored, block-end authoritative, error/aborted/missing finish reject), createExplainer with fake sessions+llm (model/provider passed, no-route rejects before llm.stream).
- [ ] Run node --test test/explain.test.mjs; expect FAIL (module missing).
- [ ] Implement lib/explain.js minimally.
- [ ] Run node --test test/explain.test.mjs; expect PASS.
- [ ] Commit: feat: add explain helpers.

### Task 3: Host index.js route and admission

**Files:** modify index.js; add test/host.test.mjs for exported pure helpers if useful.

**Interfaces:**
- apply(ctx, config): normalize timeoutMs (default 30000; integer clamp 1000..120000); build explainer; admission gate via ctx.inject(["connection","connection.authentication"], …)/ctx.get("connection"), admit(req) → peer only; fail-closed on missing/throwing/unknown identity; register prefix /approval-insight with ctx.webServer.register({kind:"prefix", path:"/approval-insight", handler}); dispose via ctx.effect.
- Handler path: accept after stripping optional /api and /approval-insight prefixes; only POST /api/explain; response JSON content-type + cache-control no-store. Statuses: 405 non-POST; 413 oversize; 400 bad input; 401/403/503 gate; 404 session; 409 no route; 504 timeout; 502 provider/parse; 200 { ok:true, result, model }.
- Abort LLM on timeout or response close before end; clear timers. No payload logging, no CORS, no static files, no tool.

- [ ] Write small failing tests for exported pure helpers (admissionFacts, normaliseTimeout; e.g. facts has method/headers/url, timeout clamps). If handler-level fake tests are cheap, add; otherwise manual E2E later.
- [ ] Implement route + gate (mirror reviewed ai-review trust pattern) using explain helpers.
- [ ] node --check index.js; node --test PASS.
- [ ] Commit: feat: add explain endpoint.

### Task 4: Client pure helpers and tests

**Files:** modify client.js (module loader factory + __test exports); create test/client.test.mjs.

**Interfaces:**
- extractToolContext(snapshot, callId): scan nodes.values() for kind “tool-call” → data.root, recurse subCalls; returns { callId, toolName, argsRaw, turn, step, callPath, reasoning, assistantText } or null. argsRaw from block.argsRaw or block.call?.argsRaw; callPath root→leaf names; find assistant-step nodes with same turn/step using snapshot.order; join reasoning blocks and text blocks separately.
- pickPendingApproval(pendingMap, sessionId): current approval (kind “approval”) or null.
- describeDecisionEffects(pending): { kind: escalation|auto-review|generic|unknown, allow: string[], deny: string[] }; escalation matches /escalate sandbox to ([A-Za-z0-9-]+)/i in reason/displayReason → mention mode; auto-review matches /auto review/i → mention override under that mode; generic for other pending approvals; unknown null → no “current permissions” claim. Deny text always: not executed; model gets rejected; completed actions not rolled back. Allow always limited to this call.
- buildExplainRequest({ context, sessionId, locale, pending }): only protocol fields, truncation caps + marker.
- previewArgs(toolName, argsRaw): shell command / terminal_send text / else compact JSON; single line bounded.
- __test exports available after evaluating client.js with fake window.__ModuleLoader__ and stub require("react").

- [ ] Write failing test/client.test.mjs for root + nested call chains, missing call, step filtering, empty reasoning, decision kinds (and same callId different pending), truncation.
- [ ] Run node --test test/client.test.mjs; expect FAIL.
- [ ] Implement helpers and pass tests.
- [ ] Commit: feat: derive approval context in client.

### Task 5: Approval detail UI

**Files:** modify client.js, locale files/client UI dictionaries.

**Interfaces:**
- Module inject ["slots","locale","uiSession"]; apply registers locale NS approvalInsight (zh+en) and ctx.slots.inject("conversation.approval.detail", () => ctx.slots.register({ name: "conversation.approval.detail", priority: -100, locale: NS }, ApprovalInsightDetail)).
- Component props callId, sessionId, useChat, t. Snapshot via useChat(s => s); pending via React.useSyncExternalStore on uiSession.pendingInteractions observable; derive context/pending/effects; state key pending.key + "|" + callId resets.
- Collapsed row: 第 {turn} 轮 · 第 {step} 步 · {chain}; preview; button 查看依据/收起 with aria-expanded/aria-controls. Missing context → “该调用位于尚未加载的历史中，无法显示步骤上下文” + rules.
- Expanded: 这一步的思考 (or explicit none), 助手说明 (if text), 调用内容 (pretty/scroll bounded), 允许一次 / 拒绝 from describeDecisionEffects, AI 解读后果（推测） button + line that it calls current session model and spends one model call.
- AI button: disable while loading; POST /approval-insight/api/explain JSON via buildExplainRequest; AbortController on unmount/key change; success shows summary / ifAllowed / ifDenied / uncertainties / confidence + model + AI 推测 label in both locales; error localized + retry; one cached result per request key in memory; never automatic.
- Styling: <style> with prefixed classes dsh-approval-insight-*, only --dsw-alias-* tokens with fallbacks; monospace scroll box; works light/dark; no host client imports; real <button type="button">; no global key listeners; do not break ApprovalFlow Enter/Escape or its buttons.
- Keep existing command preview function equivalence for shell; do not disturb approval action semantics.

- [ ] Extend tests with a DOM-less smoke render? At minimum helper tests stay green and a synthetic module-load smoke test ensures apply is a function and factory doesn’t throw without rendering. If cheap, render static markup with a lightweight React stub.
- [ ] Implement UI + copy; node --check client.js; node --test PASS.
- [ ] Commit: feat: add approval context detail UI.

### Task 6: Open-source docs and metadata

**Files:** README.md, README.zh.md, CHANGELOG.md (optional), docs/assets screenshot after verification, locale meta detail only if shipping preview.

- [ ] Bilingual README: features, verified screenshot (only after real verification), install via Plugins → Add plugin/local path/CLI, timeoutMs config, privacy/security, limitations (no hidden Auto review reasoning/risk; AI speculative; only visible reasoning; fixed session model; fallback when callId/context missing), uninstall, dev (node --test).
- [ ] Ensure meta.description accurate and concise; no absolute local paths or credentials in repo.
- [ ] Commit docs.

### Task 7: Install and verify end-to-end

- [ ] plugin_manager install_bundle with absolute plugin dir; inspect application/warnings; list_bundles shows installed + enabled; do not hand-edit profile.
- [ ] Confirm new client loads (new session/reload); watch for slot crash via browser/CUA if possible.
- [ ] Trigger a harmless approval in an ask-mode session (e.g. sql_exec create temp table in in-memory SQLite). Verify live: step row, preview, expanded reasoning/text/args, accurate allow/deny rules, AI button loading + structured result; verify original reject/allow flow still works without approving harmful ops. Use CUA only after loading computer-use skill.
- [ ] Capture screenshot for docs/assets (if verified); record exact evidence commands/output.
- [ ] If UI cannot be controlled, state precisely what remains unverified; do not claim visual success from installation alone.
- [ ] Final node --test; git status; commit fixes. Report repo path, tests, residual risks.
