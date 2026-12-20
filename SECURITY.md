# Security Policy

JQT evaluates declarative queries over untrusted JSON payloads. Safety is enforced structurally across both the specification and `@jqt/core`.

## Built-in Security Controls

1. **No arbitrary code execution:** `@jqt/core` contains zero `eval`, `new Function`, or host expression evaluation.
2. **Prototype-pollution prevention:** Property names `"__proto__"`, `"constructor"`, and `"prototype"` are rejected with `FORBIDDEN_KEY` in paths, queries, projections, and output keys (even in `lenient` mode). All property checks use `Object.hasOwn`.
3. **ReDoS-safe regex matching:** The `~` operator uses pure-JS `re2js` (linear-time RE2 subset; backreferences and lookarounds are rejected with `INVALID_REGEX`).
4. **Deterministic resource budgets:** Every evaluation enforces configurable `maxDepth` (64), `maxSteps` (100,000), `maxTimeoutMs` (100 ms), and `maxOutputBytes` (10 MiB). Budget violations always raise `BUDGET_EXCEEDED`, even in `lenient` mode.
5. **Isolated host extensions:** Extensions must use the `$ext.<namespace>.<name>` namespace, cannot override built-in `Core` or `Standard` names, and have uncaught throws or non-JSON return values wrapped as `EXTENSION_ERROR`.
6. **Pure, non-mutating core:** Evaluation never mutates input documents. Non-finite numbers (`NaN`, `Infinity`) are rejected with `INVALID_NUMBER`.
7. **Browser playground privacy:** The GitHub Pages playground runs `@jqt/core` 100% locally inside a Web Worker. User JSON never leaves the browser.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories for `samirdamle/jqt` rather than opening a public issue. Include:
- Affected package/version or commit hash.
- Minimal JQT query and JSON input reproducing the issue.
- Expected vs. actual behavior.
