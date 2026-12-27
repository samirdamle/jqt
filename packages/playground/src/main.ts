import type { Mode } from "@jqt/core";
import suite01 from "../../../conformance/cases/01-references-paths.json";
import suite02 from "../../../conformance/cases/02-projection.json";
import suite03 from "../../../conformance/cases/03-query-operators.json";
import suite04 from "../../../conformance/cases/04-missing-types-errors.json";
import suite05 from "../../../conformance/cases/05-stdlib.json";
import suite06 from "../../../conformance/cases/06-extensions-budgets.json";
import suite07 from "../../../conformance/cases/07-pack-stats.json";
import suite08 from "../../../conformance/cases/08-conditionals-symbols.json";
import suite09 from "../../../conformance/cases/09-shorthand-operators.json";
import suite10 from "../../../conformance/cases/10-recursive-descent.json";
import suite11 from "../../../conformance/cases/11-everyday-functions.json";
import packStatsManifest from "../../../docs/spec/pack-stats-v1.json";
import stdlibManifest from "../../../docs/spec/stdlib-v1.json";
import {
  buildConformanceCase,
  decodeStateHash,
  encodeStateHash,
  explainError,
  filterGallery,
  formatBytes,
  formatCategoryLabel,
  formatInferredType,
  formatShortLabel,
  type GalleryCase,
  type SchemaView,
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
  ...(suite08.cases as GalleryCase[]),
  ...(suite09.cases as GalleryCase[]),
  ...(suite10.cases as GalleryCase[]),
  ...(suite11.cases as GalleryCase[]),
];

const GALLERY_FILTERS = [
  { id: "featured", label: "Featured" },
  { id: "all", label: `All (${ALL_CASES.length})` },
  { id: "references-paths", label: formatCategoryLabel("references-paths") },
  { id: "projection", label: formatCategoryLabel("projection") },
  { id: "query-operators", label: formatCategoryLabel("query-operators") },
  { id: "missing-types-errors", label: formatCategoryLabel("missing-types-errors") },
  { id: "stdlib", label: formatCategoryLabel("stdlib") },
  { id: "stats-pack", label: formatCategoryLabel("stats-pack") },
  { id: "conditionals-symbols", label: formatCategoryLabel("conditionals-symbols") },
  { id: "shorthand-operators", label: formatCategoryLabel("shorthand-operators") },
  { id: "recursive-descent", label: formatCategoryLabel("recursive-descent") },
  { id: "everyday-functions", label: formatCategoryLabel("everyday-functions") },
  { id: "errors", label: "Errors" },
];

const COMPARE_SNIPPETS = [
  {
    id: "filter-mask",
    label: "Filter, mask & profit",
    jqt: `{
  "?": {
    "&&": [
      { "category": { "==": "Electronics" } },
      { "inStock": { "==": true } },
      { "price": { ">": "@cost" } }
    ]
  },
  "=": {
    "...": ["name", "brand", "price"],
    "sku": { "$mask": { "value": "@sku", "keepStart": 2, "keepEnd": 2, "mask": "***" } },
    "profit": { "$subtract": ["@price", "@cost"] }
  }
}`,
    otherLabel: "jq",
    other: `select(.category == "Electronics" and .inStock and .price > .cost)
| {
    name,
    brand,
    price,
    sku: (.sku[:2] + "***" + .sku[-2:]),
    profit: (.price - .cost)
  }`,
  },
  {
    id: "missing-vs-null",
    label: "Missing vs. null",
    jqt: `{
  "?": { "x": { "$exists": false } },
  "=": { "...": ["id"] }
}`,
    otherLabel: "jq",
    other: `# In jq, .x == null matches both missing and null.
# You must check has("x") | not:
select(has("x") | not) | { id }`,
  },
  {
    id: "nested-root",
    label: "Nested $map + root @@",
    jqt: `{
  "=": {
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
    otherLabel: "GraphQL",
    other: `# GraphQL needs a server schema and resolvers.
# It picks fields, but cannot mask values or
# join root fields on raw JSON in the client:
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
let activeSchemaView: SchemaView = "shape";
let activeGalleryFilter = "featured";
let activePickerFilter = "featured";
let activeCaseId: string | null = null;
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
        message: `Query stopped after ${WORKER_TIMEOUT_MS}ms.`,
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
    const typeLabel = execution === "batch" ? "Output type (per item)" : "Output type";
    const typeJson = formatInferredType(
      lastResponse.inferredShape ?? "any",
      lastResponse.inferredSchema ?? {},
      activeSchemaView,
    );
    outputPanel.innerHTML = `
      <div class="trace-list">
        <div class="trace-row"><span>Query format</span><strong style="color:var(--ok-text)">PASS</strong></div>
        <div class="trace-row"><span>Key safety check</span><strong style="color:var(--ok-text)">PASS</strong></div>
        <div class="trace-row"><span>Regex &amp; limits</span><strong style="color:var(--ok-text)">PASS</strong></div>
        <div class="trace-row"><span>Mode / Input</span><span class="mono">${mode} / ${execution === "batch" ? "list" : "one item"}</span></div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 8px;">
        <span style="font-size:12px;font-weight:600;color:var(--muted)">${typeLabel}</span>
        <fieldset class="segmented reset-fieldset" aria-label="Output type format">
          <button type="button" data-schema-view="shape" class="seg-btn${activeSchemaView === "shape" ? " active" : ""}">Shape</button>
          <button type="button" data-schema-view="jsonSchema" class="seg-btn${activeSchemaView === "jsonSchema" ? " active" : ""}">JSON Schema</button>
        </fieldset>
      </div>
      <pre class="output-pre">${escapeHtml(typeJson)}</pre>
    `;
    outputPanel.querySelectorAll<HTMLButtonElement>("[data-schema-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.schemaView;
        if (next === "shape" || next === "jsonSchema") {
          activeSchemaView = next;
          renderResult();
        }
      });
    });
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
        ${traceRows || '<p class="muted">Switch to One item mode with a "?" filter to see each step.</p>'}
        ${provRows ? `<h4 style="margin:12px 0 4px;font-size:12px;color:var(--muted)">Where each field came from</h4>${provRows}` : ""}
      </div>
    `;
    return;
  }

  if (lastResponse.kind === "noMatch") {
    outputPanel.innerHTML =
      '<p class="muted">This item did not match the <code>?</code> filter.</p>';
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
    const isActive = btn.dataset.tab === activeTab;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
}

function syncActiveCaseHighlight(): void {
  document.querySelectorAll<HTMLButtonElement>(".compact-tile").forEach((tile) => {
    const isActive = activeCaseId !== null && tile.dataset.caseId === activeCaseId;
    tile.classList.toggle("active", isActive);
    tile.setAttribute("aria-pressed", String(isActive));
  });
  document.querySelectorAll<HTMLButtonElement>(".example-card").forEach((card) => {
    const isActive = activeCaseId !== null && card.dataset.caseId === activeCaseId;
    card.classList.toggle("active", isActive);
    card.setAttribute("aria-pressed", String(isActive));
  });
}

function renderCompactPicker(): void {
  const filterRow = document.getElementById("pg-filters") as HTMLFieldSetElement;
  filterRow.innerHTML = GALLERY_FILTERS.map(
    (f) =>
      `<button type="button" class="chip${f.id === activePickerFilter ? " active" : ""}" data-pg-filter="${f.id}">${escapeHtml(f.label)}</button>`,
  ).join("");
  filterRow.querySelectorAll<HTMLButtonElement>(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      activePickerFilter = btn.dataset.pgFilter ?? "featured";
      renderCompactPicker();
    });
  });

  const filtered = filterGallery(ALL_CASES, activePickerFilter);
  const tileRow = document.getElementById("pg-tiles") as HTMLFieldSetElement;
  tileRow.innerHTML = filtered
    .map((tc) => {
      const isActive = activeCaseId !== null && tc.id === activeCaseId;
      return `<button type="button" class="compact-tile${isActive ? " active" : ""}" data-case-id="${escapeHtml(tc.id)}" aria-pressed="${isActive}">${escapeHtml(formatShortLabel(tc))}</button>`;
    })
    .join("");
  tileRow.querySelectorAll<HTMLButtonElement>(".compact-tile").forEach((tile) => {
    tile.addEventListener("click", () => {
      const tc = ALL_CASES.find((c) => c.id === tile.dataset.caseId);
      if (tc) loadCase(tc, false);
    });
  });
}

function loadCase(tc: GalleryCase, scrollToPlayground = true): void {
  inputEditor.value = JSON.stringify(tc.input, null, 2);
  queryEditor.value = JSON.stringify(tc.query, null, 2);
  mode = tc.mode;
  execution = tc.execution;
  activeCaseId = tc.id;

  const visibleInPicker = filterGallery(ALL_CASES, activePickerFilter).some((c) => c.id === tc.id);
  if (!visibleInPicker) {
    activePickerFilter = tc.category;
    renderCompactPicker();
  }

  syncSegmentButtons();
  syncActiveCaseHighlight();
  runEvaluation();

  if (scrollToPlayground) {
    document.getElementById("playground")?.scrollIntoView({ behavior: "smooth" });
  } else {
    const activeTile = document.querySelector<HTMLButtonElement>(
      `.compact-tile[data-case-id="${CSS.escape(tc.id)}"]`,
    );
    activeTile?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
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
            ? '<span class="status-pill status-warn">No match</span>'
            : '<span class="status-pill status-ok">Match</span>';
      const isActive = activeCaseId !== null && tc.id === activeCaseId;
      return `
        <button type="button" class="example-card${isActive ? " active" : ""}" data-case-id="${escapeHtml(tc.id)}" aria-pressed="${isActive}">
          <div class="example-meta"><span>${escapeHtml(formatCategoryLabel(tc.category))}</span>${badge}</div>
          <h3>${escapeHtml(tc.title ?? tc.id)}</h3>
          ${tc.summary ? `<p>${escapeHtml(tc.summary)}</p>` : ""}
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
    <div class="snippet-box"><h4>JQT</h4><pre><code>${escapeHtml(active.jqt)}</code></pre></div>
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
    showToast("Too large to share in a link");
    return;
  }
  window.history.replaceState(null, "", hash);
  try {
    await navigator.clipboard.writeText(window.location.href);
    showToast("Link copied");
  } catch {
    showToast("Link updated in the address bar");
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
    showToast("Test JSON copied");
  } catch {
    showToast("Fix invalid JSON first");
  }
});

inputEditor.addEventListener("input", () => {
  if (activeCaseId !== null) {
    activeCaseId = null;
    syncActiveCaseHighlight();
  }
  scheduleEval();
});
queryEditor.addEventListener("input", () => {
  if (activeCaseId !== null) {
    activeCaseId = null;
    syncActiveCaseHighlight();
  }
  scheduleEval();
});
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
        name: "Trail Runner Pro",
        brand: "Northpeak",
        category: "Shoes",
        sku: "NP-4821-BL",
        price: 120,
        cost: 75,
        inStock: true,
      },
      {
        name: "Cloud ANC Headphones",
        brand: "Soundleaf",
        category: "Electronics",
        sku: "SL-9930-BK",
        price: 180,
        cost: 110,
        inStock: true,
      },
      {
        name: "Pocket Speaker Mini",
        brand: "Soundleaf",
        category: "Electronics",
        sku: "SL-2041-GR",
        price: 65,
        cost: 40,
        inStock: false,
      },
      {
        name: "Cotton Throw Blanket",
        brand: "Loom & Co",
        category: "Home",
        sku: "LC-1154-CR",
        price: 55,
        cost: 30,
        inStock: true,
      },
    ],
    null,
    2,
  );
  queryEditor.value = JSON.stringify(
    {
      $version: "1.0",
      "?": {
        "&&": [
          { category: { "==": "Electronics" } },
          { inStock: { "==": true } },
          { price: { ">": "@cost" } },
        ],
      },
      "=": {
        "...": ["name", "brand", "price"],
        sku: { $mask: { value: "@sku", keepStart: 2, keepEnd: 2, mask: "***" } },
        profit: { $subtract: ["@price", "@cost"] },
      },
    },
    null,
    2,
  );
}

initTheme();
syncSegmentButtons();
renderCompactPicker();
renderGallery();
renderCompare();
renderStdlib();
runEvaluation();
