# Approval insight

[GitHub repository](https://github.com/o-O-0-0/dsh-approval-insight) · [Issues](https://github.com/o-O-0-0/dsh-approval-insight/issues)

A DeepSeek Harness (DSH) plugin that adds context to approval cards: where the pending call sits in the conversation, a concise summary of the visible reasoning in that step, and what Allow once / Reject mean. An optional, clearly-labelled AI explanation of consequences is available on demand.

It does not change approval policy, approval decisions, or any button on the approval card. It only contributes the approval-detail slot that DSH already renders below the reason.

## What you get

- **Step evidence**: `Turn N · Step M` and the call chain (for example `run_code → pwsh`), plus a one-line preview of the arguments.
- **Summary first**: the expanded view shows a bounded auto-excerpt (≤ 220 chars) of the visible reasoning in this step. The underlined **View full content** link reveals the complete visible reasoning, assistant text, and pretty-printed arguments only when clicked.
- **Accurate decision wording**: Allow once / Reject rules are selected from the current pending approval: sandbox escalation (with the requested mode), an Auto review denial being overridden, a generic tool approval, or an unknown case which makes no claim about permissions.
- **Optional AI explanation**: the **Explain consequences with AI (speculative)** button calls the current session’s own model once and returns a structured summary: possible if allowed, if rejected, uncertainties, and confidence. The result is labelled as a guess, not a guarantee, and is never fetched automatically.
- **Bilingual UI**: Simplified Chinese and English, following DSH’s language setting.

## Requirements

- DeepSeek Harness `0.4.0-rc.1` (the version this update was verified against; the manifest declares `engines.dsh: ^0.4.0-rc.1`). The client relies on DSH client slots and internal session data that may change in later releases. DSH 0.3.x is no longer declared after the `connection:authentication` Cordis key migration.
- No npm runtime dependencies and no build step. Node.js 22+ is only needed to run the tests.

## Install

From a checkout of this repository:

1. In DSH open **Plugins → Add plugin**, choose this folder (or the equivalent local-plugin entry), then enable it if it is not already enabled.
2. Reload the DSH window once so the browser bundle is fetched.

Alternatively use the DSH CLI to add this directory to your profile (use the profile name that serves your window, e.g. `desktop`):

```sh
dsh plugin --profile desktop add /absolute/path/to/dsh-approval-insight
```

To install from the public repository instead, clone it and pass that checkout folder to the same command:

```sh
git clone https://github.com/o-O-0-0/dsh-approval-insight
dsh plugin --profile desktop add ./dsh-approval-insight
```

No profile files need to be edited by hand.

## Use

Open any normal approval card (for example a sandbox-escalation approval or a tool approval). The plugin contributes below the approval reason:

1. The step line, preview, and a **View evidence** underlined link.
2. Click **View evidence** to see the step summary and the Allow once vs. Reject rules.
3. Click the underlined **View full content** link to reveal the raw visible reasoning, assistant text and arguments.
4. If you want a concrete reading of the consequences, click **Explain consequences with AI (speculative)**. This spends one model call. You can retry after an error; a successful result is cached for that pending approval only.

Allow / Reject remain DSH’s own buttons. The plugin adds none of its own authority controls.

### What the AI call does

- It runs only after a click, through the host route `POST /approval-insight/api/explain`.
- The host uses `ctx.sessions.get(sessionId).requestHeader().config` to select the current session’s provider and model. There is no model override in this version.
- The request contains only this call’s tool name, arguments, step position/call chain, visible reasoning, assistant text and the current approval reason, capped before sending. No full transcript or system prompt is sent.
- The host request is admitted through DSH’s `connection.admit` path and fails closed; there is no CORS, no persistence, and no logging of the payload or answer.
- `timeoutMs` in the plugin config bounds the model call (default 30000 ms, clamped 1000–120000).

## Configuration

```yaml
- id: approval-insight
  name: dsh-approval-insight
  config:
    timeoutMs: 30000
```

## Limitations

- The plugin shows only reasoning / assistant text that is already visible in the loaded conversation. It does not reveal hidden chain-of-thought.
- The official Auto review reviewer reasoning and risk level are discarded by Auto review and are not available to a detail-slot plugin. The card title’s review reason is still the one DSH gives it.
- The summary is a deterministic excerpt of the reasoning, not a model-written paraphrase. Full text remains one click away.
- If the call is outside the loaded Chat snapshot (for example paged-out history), the plugin says the step context is unavailable and still shows the decision rules.
- The AI explanation is speculation produced by the same session model (not an independent reviewer). Treat it as a reading aid, never as a guarantee or a security decision.
- Long approval reason text in the headline is rendered by DSH itself; this plugin does not replace the stock approval card or its result handling.
- Developed against DSH `0.4.0-rc.1`; newer DSH internals may need an update.

## Development

```sh
node --test
```

Tests cover request validation, strict AI-output parsing, stream text assembly, the explainer with a fake LLM, client context extraction from Chat nodes, decision classification, request truncation, and the concise-summary helper. The design note is in [`docs/superpowers/specs/2026-12-25-approval-insight-design.md`](docs/superpowers/specs/2026-12-25-approval-insight-design.md).

## Privacy and security

- No data is stored or logged by this plugin. Results live in the mounted approval detail component only.
- The HTTP route exists only on the DSH host and is admitted through the host connection service. It never calls an external endpoint directly; the configured DSH LLM adapter makes the model request.
- The model prompt treats tool arguments, reasoning and approval text as untrusted data, not instructions.

## License

MIT. See [LICENSE](LICENSE).
