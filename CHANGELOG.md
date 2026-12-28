# Changelog

## 0.1.1 — 2026-12-28

- Compatibility update for DeepSeek Harness `0.4.0-rc.1`: `engines.dsh` is now `^0.4.0-rc.1`; the host admission injection uses the `connection:authentication` Cordis key (v0.4.0-alpha.1 associate-key guide). Client approval detail slot, chat snapshot shape, pending approval shape and `ctx.llm.stream` options were rechecked and need no change.

## 0.1.0 — 2026-12-25

- Initial release: step evidence in approval detail, summary-first reasoning with a full-content link, and on-demand AI consequence explanation.
