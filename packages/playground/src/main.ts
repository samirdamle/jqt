import type { Mode } from "@jqt/core";
import suite01 from "../../../conformance/cases/01-references-paths.json";
import suite02 from "../../../conformance/cases/02-projection.json";
import suite03 from "../../../conformance/cases/03-query-operators.json";
import suite04 from "../../../conformance/cases/04-missing-types-errors.json";
import suite05 from "../../../conformance/cases/05-stdlib.json";
import suite06 from "../../../conformance/cases/06-extensions-budgets.json";
import suite07 from "../../../conformance/cases/07-pack-stats.json";
import packStatsManifest from "../../../docs/spec/pack-stats-v1.json";
import stdlibManifest from "../../../docs/spec/stdlib-v1.json";
import {
  buildConformanceCase,
  decodeStateHash,
  encodeStateHash,
  explainError,
  filterGallery,
  formatBytes,
  type GalleryCase,
  suggestQuickFixes,
} from "./helpers.js";
import type { WorkerRequest, WorkerResponse } from "./worker.js";

const ALL_CASES: GalleryCase[] = [
  ...(suite01.cases as GalleryCase[]),
  ...(suite02.cases as GalleryCase[]),
  ...(suite03.cases as GalleryCase[]),
  ...(suite04.cases as GalleryCase[]),
  ...(suite05.cases as GalleryCase[]),
  ...(suite06.cases as GalleryCase[]),
  ...(suite07.cases as GalleryCase[]),
];

const GALLERY_FILTERS = [
  { id: "featured", label: "Featured" },
  { id: "all", label: `All (${ALL_CASES.length})` },
  { id: "references-paths", label: "References & Paths" },
  { id: "projection", label: "Projection" },
  { id: "query-operators", label: "Query Operators" },
  { id: "missing-types-errors", label: "Missing & Types" },
  { id: "stdlib", label: "Stdlib" },
  { id: "stats-pack", label: "Stats Pack" },
  { id: "errors", label: "Try Breaking It" },
];

const COMPARE_SNIPPETS = [
  {
    id: "filter-mask",
    label: "Filter, mask & margin",
    jqt: `{
  "?": {
    "&": [
      { "dept": { "=": "DEV" } },
      { "price": { "$gt": "@cost" } }
    ]
  },
  ">": {
    "=": ["name"],
    "email": { "$mask": { "value": "@email", "keepStart": 2, "keepEnd": 4 } },
    "margin": { "$subtract": ["@price", "@cost"] }
  }
}`,
    otherLabel: "jq equivalent",
    other: `select(.dept == "DEV" and .price > .cost)
| {
    name,
    email: (.email[:2] + "***" + .email[-4:]),
    margin: (.price - .cost)
  }`,
  },
  {
    id: "missing-vs-null",
    label: "Missing vs. null",
    jqt: `{
  "?": { "x": { "$exists": false } },
  ">": { "=": ["id"] }
}`,
    otherLabel: "jq note",
    other: `# In jq: .x == null matches BOTH missing and explicit null.
# Must explicitly guard with has("x") | not:
select(has("x") | not) | { id }`,
  },
  {
    id: "nested-root",
    label: "Nested $map + root @@",
    jqt: `{
  ">": {
    "rows": {
      "$map": {
        "input": "@orders",
        "as": "order",
        "value": {
          "id": "@order.id",
          "currency": "@@[\\"default.currency\\"]"
        }
      }
    }
  }
}`,
    otherLabel: "GraphQL contrast",
    other: `# GraphQL requires a server schema and resolvers.
# It selects/aliases fields, but cannot perform
# arbitrary client-side root joins or masks:
query {
  orders {
    id
    currency: defaultCurrency # needs server resolver
  }
}`,
  },
];

const WORKER_TIMEOUT_MS = 300;

let mode: Mode = "strict";
let execution: "document" | "batch" = "batch";
let activeTab: "output" | "trace" | "validator" = "output";
let activeGalleryFilter = "featured";
let activeCompareId = COMPARE_SNIPPETS[0]?.id ?? "filter-mask";
let activeStdlibCat = "All";
let requestSeq = 0;
let lastResponse: WorkerResponse | null = null;
let debounceTimer: number | undefined;
let timeoutTimer: number | undefined;

const inputEditor = document.getElementById("input-editor") as HTMLTextAreaElement;
const queryEditor = document.getElementById("query-editor") as HTMLTextAreaElement;
const outputPanel = document.getElementById("output-panel") as HTMLDivElement;
const statusPill = document.getElementById("status-pill") as HTMLSpanElement;
const telemetryText = document.getElementById("telemetry-text") as HTMLSpanElement;
const toastEl = document.getElementById("toast") as HTMLDivElement;

function createWorker(): Worker {
  return new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
}

let worker = createWorker();

function attachWorkerHandlers(): void {
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const resp = event.data;
    if (resp.id !== requestSeq) return;
    if (timeoutTimer !== undefined) {
      window.clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }
    lastResponse = resp;
    renderResult();
  };
}

attachWorkerHandlers();

function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2200);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function runEvaluation(): void {
  requestSeq += 1;
  const reqId = requestSeq;
  if (timeoutTimer !== undefined) window.clearTimeout(timeoutTimer);
  timeoutTimer = window.setTimeout(() => {
    if (reqId !== requestSeq) return;
    worker.terminate();
    worker = createWorker();
    attachWorkerHandlers();
    lastResponse = {
      id: reqId,
      kind: "error",
      error: {
        code: "BUDGET_EXCEEDED",
        phase: "eval",
        path: "$",
        message: `Web Worker terminated after ${WORKER_TIMEOUT_MS}ms timeout.`,
      },
    };
    renderResult();
  }, WORKER_TIMEOUT_MS);

  const req: WorkerRequest = {
    id: reqId,
    queryText: queryEditor.value,
    inputText: inputEditor.value,
    mode,
    execution,
  };
  worker.postMessage(req);
}

function scheduleEval(): void {
  if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(runEvaluation, 120);
}

function renderResult(): void {
  if (!lastResponse) return;

  if (lastResponse.kind === "error") {
    const err = lastResponse.error;
    statusPill.textContent = err.code;
    statusPill.className = "status-pill status-err";
    telemetryText.textContent = `Phase: ${err.phase} · Path: ${err.path}`;
    const fixes = suggestQuickFixes(queryEditor.value, err);
    const fixButtons = fixes
      .map(
        (f, i) =>
          `<button type="button" class="quickfix-btn" data-fix-idx="${i}">${escapeHtml(f.label)}</button>`,
      )
      .join("");
    outputPanel.innerHTML = `
      <div class="error-card">
        <div class="error-head">
          <span class="error-code">${escapeHtml(err.code)}</span>
          <span class="error-meta">${escapeHtml(err.phase)}</span>
          <span class="error-meta mono">${escapeHtml(err.path)}</span>
        </div>
        <p class="error-msg">${escapeHtml(err.message)}</p>
        <p class="error-hint">${escapeHtml(explainError(err))}</p>
        ${fixButtons ? `<div class="quickfix-row">${fixButtons}</div>` : ""}
      </div>
    `;
    outputPanel.querySelectorAll<HTMLButtonElement>(".quickfix-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.fixIdx);
        const fix = fixes[idx];
        if (fix) {
          queryEditor.value = fix.updatedQuery;
          runEvaluation();
        }
      });
    });
    return;
  }

  const tel = lastResponse.telemetry;
  telemetryText.textContent = `${tel.elapsedMs.toFixed(2)} ms · ${tel.steps} steps · ${formatBytes(tel.outputBytes)}`;

  if (lastResponse.kind === "noMatch") {
    statusPill.textContent = "No match";
    statusPill.className = "status-pill status-warn";
  } else {
    statusPill.textContent = "Valid";
    statusPill.className = "status-pill status-ok";
  }

  if (activeTab === "validator") {
    outputPanel.innerHTML = `
      <div class="trace-list">
        <div class="trace-row"><span>Schema &amp; syntax</span><strong style="color:var(--ok-text)">PASS</strong></div>
        <div class="trace-row"><span>Security key guard</span><strong style="color:var(--ok-text)">PASS</strong></div>
        <div class="trace-row"><span>RE2 regex &amp; budgets</span><strong style="color:var(--ok-text)">PASS</strong></div>
        <div class="trace-row"><span>Mode / Execution</span><span class="mono">${mode} / ${execution}</span></div>
      </div>
    `;
    return;
  }

  if (activeTab === "trace") {
    const traceRows = lastResponse.trace
      .map(
        (t) =>
          `<div class="trace-row"><span class="mono">${escapeHtml(t.path)} ${escapeHtml(t.op)}</span><strong style="color:${t.passed ? "var(--ok-text)" : "var(--err-text)"}">${t.passed ? "PASS" : "FAIL"}</strong></div>`,
      )
      .join("");
    const provEntries =
      lastResponse.kind === "match" ? Object.entries(lastResponse.provenance) : [];
    const provRows = provEntries
      .map(
        ([key, kind]) =>
          `<div class="trace-row"><span class="mono">${escapeHtml(key)}</span><span class="error-meta">${escapeHtml(kind)}</span></div>`,
      )
      .join("");
    outputPanel.innerHTML = `
      <div class="trace-list">
        ${traceRows || '<p class="muted">Switch to Document mode with a "?" query to inspect per-clause trace.</p>'}
        ${provRows ? `<h4 style="margin:12px 0 4px;font-size:12px;color:var(--muted)">Output Provenance</h4>${provRows}` : ""}
      </div>
    `;
    return;
  }

  if (lastResponse.kind === "noMatch") {
    outputPanel.innerHTML =
      '<p class="muted">Document did not match the <code>?</code> predicate (non-match sentinel).</p>';
    return;
  }
  outputPanel.innerHTML = `<pre class="output-pre">${escapeHtml(JSON.stringify(lastResponse.output, null, 2))}</pre>`;
}

function syncSegmentButtons(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-exec]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.exec === execution);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === activeTab);
  });
}

function loadCase(tc: GalleryCase): void {
  inputEditor.value = JSON.stringify(tc.input, null, 2);
  queryEditor.value = JSON.stringify(tc.query, null, 2);
  mode = tc.mode;
  execution = tc.execution;
  syncSegmentButtons();
  runEvaluation();
  document.getElementById("playground")?.scrollIntoView({ behavior: "smooth" });
}

function renderGallery(): void {
  const filterRow = document.getElementById("gallery-filters") as HTMLDivElement;
  filterRow.innerHTML = GALLERY_FILTERS.map(
    (f) =>
      `<button type="button" class="chip${f.id === activeGalleryFilter ? " active" : ""}" data-filter="${f.id}">${escapeHtml(f.label)}</button>`,
  ).join("");
  filterRow.querySelectorAll<HTMLButtonElement>(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeGalleryFilter = btn.dataset.filter ?? "featured";
      renderGallery();
    });
  });

  const search = (document.getElementById("gallery-search") as HTMLInputElement).value;
  const filtered = filterGallery(ALL_CASES, activeGalleryFilter, search);
  const grid = document.getElementById("gallery-grid") as HTMLDivElement;
  grid.innerHTML = filtered
    .map((tc) => {
      const badge =
        tc.expected.kind === "error"
          ? `<span class="status-pill status-err">${escapeHtml(tc.expected.code)}</span>`
          : tc.expected.kind === "noMatch"
            ? '<span class="status-pill status-warn">noMatch</span>'
            : '<span class="status-pill status-ok">match</span>';
      return `
        <button type="button" class="example-card" data-case-id="${escapeHtml(tc.id)}">
          <div class="example-meta"><span>${escapeHtml(tc.category)}</span>${badge}</div>
          <h3>${escapeHtml(tc.id)}</h3>
          <p>${escapeHtml(tc.description)}</p>
        </button>
      `;
    })
    .join("");
  grid.querySelectorAll<HTMLButtonElement>(".example-card").forEach((card) => {
    card.addEventListener("click", () => {
      const tc = ALL_CASES.find((c) => c.id === card.dataset.caseId);
      if (tc) loadCase(tc);
    });
  });
}

function renderCompare(): void {
  const tabs = document.getElementById("compare-tabs") as HTMLDivElement;
  const panels = document.getElementById("compare-panels") as HTMLDivElement;
  tabs.innerHTML = COMPARE_SNIPPETS.map(
    (s) =>
      `<button type="button" class="chip${s.id === activeCompareId ? " active" : ""}" data-cmp="${s.id}">${escapeHtml(s.label)}</button>`,
  ).join("");
  tabs.querySelectorAll<HTMLButtonElement>(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeCompareId = btn.dataset.cmp ?? COMPARE_SNIPPETS[0]?.id ?? "";
      renderCompare();
    });
  });
  const active = COMPARE_SNIPPETS.find((s) => s.id === activeCompareId) ?? COMPARE_SNIPPETS[0];
  if (!active) return;
  panels.innerHTML = `
    <div class="snippet-box"><h4>JQT (Pure JSON)</h4><pre><code>${escapeHtml(active.jqt)}</code></pre></div>
    <div class="snippet-box"><h4>${escapeHtml(active.otherLabel)}</h4><pre><code>${escapeHtml(active.other)}</code></pre></div>
  `;
}

function renderStdlib(): void {
  const search = (document.getElementById("stdlib-search") as HTMLInputElement).value
    .trim()
    .toLowerCase();
  const grid = document.getElementById("stdlib-grid") as HTMLDivElement;
  const allFns = [...stdlibManifest.functions, ...packStatsManifest.functions];
  const items = allFns.filter((fn) => {
    if (activeStdlibCat !== "All" && fn.category !== activeStdlibCat) return false;
    if (!search) return true;
    return fn.name.toLowerCase().includes(search) || fn.group.toLowerCase().includes(search);
  });
  grid.innerHTML = items
    .map(
      (fn) => `
        <article class="fn-card">
          <div class="fn-head">
            <code class="fn-name">${escapeHtml(fn.name)}</code>
            <span class="fn-cat ${escapeHtml(fn.category)}">${escapeHtml(fn.category)}</span>
          </div>
          <p class="fn-meta">${escapeHtml(fn.group)} · ${escapeHtml(fn.paramForm)} → ${escapeHtml(fn.returns)}</p>
        </article>
      `,
    )
    .join("");
}

function initTheme(): void {
  const btn = document.getElementById("theme-toggle") as HTMLButtonElement;
  const label = document.getElementById("theme-label") as HTMLSpanElement;
  const syncLabel = () => {
    label.textContent = document.documentElement.dataset.theme === "dark" ? "Light" : "Dark";
  };
  syncLabel();
  btn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("jqt-theme", next);
    } catch {}
    syncLabel();
  });
}

// Wire controls
document.querySelectorAll<HTMLButtonElement>("[data-exec]").forEach((btn) => {
  btn.addEventListener("click", () => {
    execution = btn.dataset.exec === "document" ? "document" : "batch";
    syncSegmentButtons();
    runEvaluation();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    mode = btn.dataset.mode === "lenient" ? "lenient" : "strict";
    syncSegmentButtons();
    runEvaluation();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeTab = (btn.dataset.tab as typeof activeTab) ?? "output";
    syncSegmentButtons();
    renderResult();
  });
});

document.querySelectorAll<HTMLButtonElement>("[data-cat]").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeStdlibCat = btn.dataset.cat ?? "All";
    document.querySelectorAll<HTMLButtonElement>("[data-cat]").forEach((b) => {
      b.classList.toggle("active", b.dataset.cat === activeStdlibCat);
    });
    renderStdlib();
  });
});

document.getElementById("format-input")?.addEventListener("click", () => {
  try {
    inputEditor.value = JSON.stringify(JSON.parse(inputEditor.value), null, 2);
  } catch {
    showToast("Input is not valid JSON");
  }
});

document.getElementById("format-query")?.addEventListener("click", () => {
  try {
    queryEditor.value = JSON.stringify(JSON.parse(queryEditor.value), null, 2);
  } catch {
    showToast("Query is not valid JSON");
  }
});

document.getElementById("share-btn")?.addEventListener("click", async () => {
  const hash = encodeStateHash({
    input: inputEditor.value,
    query: queryEditor.value,
    mode,
    execution,
  });
  if (!hash) {
    showToast("State too large for URL share link");
    return;
  }
  window.history.replaceState(null, "", hash);
  try {
    await navigator.clipboard.writeText(window.location.href);
    showToast("Share link copied");
  } catch {
    showToast("Share link updated in URL bar");
  }
});

document.getElementById("export-btn")?.addEventListener("click", async () => {
  if (!lastResponse) return;
  try {
    const expected =
      lastResponse.kind === "error"
        ? { kind: "error" as const, code: lastResponse.error.code, phase: lastResponse.error.phase }
        : lastResponse.kind === "noMatch"
          ? { kind: "noMatch" as const }
          : { kind: "match" as const, output: lastResponse.output };
    const text = buildConformanceCase(
      { input: inputEditor.value, query: queryEditor.value, mode, execution },
      expected,
    );
    await navigator.clipboard.writeText(text);
    showToast("Conformance case JSON copied");
  } catch {
    showToast("Fix invalid JSON before exporting");
  }
});

inputEditor.addEventListener("input", scheduleEval);
queryEditor.addEventListener("input", scheduleEval);
document.getElementById("gallery-search")?.addEventListener("input", renderGallery);
document.getElementById("stdlib-search")?.addEventListener("input", renderStdlib);

// Initial state: restore from URL hash or load flagship batch example
const restored = decodeStateHash(window.location.hash);
if (restored) {
  inputEditor.value = restored.input;
  queryEditor.value = restored.query;
  mode = restored.mode;
  execution = restored.execution;
} else {
  inputEditor.value = JSON.stringify(
    [
      {
        first_name: "Ada",
        last_name: "Lovelace",
        dept: "DEV",
        email: "ada@example.com",
        price: 120,
        cost: 80,
      },
      {
        first_name: "Alan",
        last_name: "Turing",
        dept: "DEV",
        email: "alan@example.org",
        price: 95,
        cost: 90,
      },
      {
        first_name: "Sam",
        last_name: "Sales",
        dept: "SALES",
        email: "sam@example.com",
        price: 200,
        cost: 100,
      },
    ],
    null,
    2,
  );
  queryEditor.value = JSON.stringify(
    {
      $version: "1.0",
      "?": {
        "&": [{ dept: { "=": "DEV" } }, { price: { $gt: "@cost" } }],
      },
      ">": {
        "=": ["first_name", "last_name"],
        email: { $mask: { value: "@email", keepStart: 2, keepEnd: 4, mask: "***" } },
        margin: { $subtract: ["@price", "@cost"] },
      },
    },
    null,
    2,
  );
}

initTheme();
syncSegmentButtons();
renderGallery();
renderCompare();
renderStdlib();
runEvaluation();
