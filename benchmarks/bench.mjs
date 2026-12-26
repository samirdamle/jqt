import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import { performance } from "node:perf_hooks";
import jmespath from "jmespath";
import jsonata from "jsonata";
import { compile, evaluateMany } from "../packages/core/dist/index.js";

const RUNS = 5;
const WARMUP = 2;

function hasJq() {
  const res = spawnSync("jq", ["--version"], { encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : null;
}

function makeUsers(count) {
  const depts = ["DEV", "SALES", "OPS", "DESIGN"];
  const users = [];
  for (let i = 0; i < count; i++) {
    users.push({
      id: i,
      first_name: `First${i}`,
      last_name: `Last${i}`,
      dept: depts[i % depts.length],
      salary: 70000 + ((i * 7919) % 80000),
      cost: 90000,
      email: `user${i}@example.com`,
    });
  }
  return users;
}

function makeOrders(count) {
  const orders = [];
  for (let i = 0; i < count; i++) {
    orders.push({
      id: i,
      tier: i % 2 === 0 ? "pro" : "free",
      items: [
        { sku: `A${i}`, price: 20 + (i % 50) },
        { sku: `B${i}`, price: 110 + (i % 40) },
        { sku: `C${i}`, price: 15 + (i % 10) },
      ],
    });
  }
  return orders;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    median: median(values),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

function deepEqualJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const jqVersion = hasJq();
const users = makeUsers(10_000);
const usersNdjson = users.map((u) => JSON.stringify(u)).join("\n");
const orders = makeOrders(2_000);
const ordersJson = JSON.stringify(orders);

const scenarios = [
  {
    name: "1. Filter + project + rename (10k users)",
    data: users,
    verifyBaseline: () =>
      users
        .filter((u) => u.dept === "DEV" && u.salary > 100000)
        .map((u) => ({ firstName: u.first_name, lastName: u.last_name })),
    engines: [
      {
        name: "Plain JS (ceiling)",
        run: () =>
          users
            .filter((u) => u.dept === "DEV" && u.salary > 100000)
            .map((u) => ({ firstName: u.first_name, lastName: u.last_name })),
      },
      {
        name: "@jqt/core (compiled)",
        prepare: () =>
          compile({
            "?": { dept: { "==": "DEV" }, salary: { $gt: 100000 } },
            "=": { "...": { first_name: "firstName", last_name: "lastName" } },
          }),
        run: (compiled) => evaluateMany(compiled, users),
      },
      {
        name: "jsonata 2.3.3 (compiled)",
        prepare: () =>
          jsonata(
            '$[dept="DEV" and salary>100000].{"firstName": first_name, "lastName": last_name}',
          ),
        run: (expr) => expr.evaluate(users),
      },
      {
        name: "jmespath 0.16.0",
        run: () =>
          jmespath.search(
            users,
            "[?dept=='DEV' && salary>`100000`].{firstName: first_name, lastName: last_name}",
          ),
      },
      ...(jqVersion
        ? [
            {
              name: `${jqVersion} (CLI subprocess)`,
              run: () =>
                execFileSync(
                  "jq",
                  [
                    "-c",
                    'select(.dept=="DEV" and .salary>100000) | {firstName:.first_name, lastName:.last_name}',
                  ],
                  { input: usersNdjson, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 },
                )
                  .trim()
                  .split("\n")
                  .filter(Boolean)
                  .map((l) => JSON.parse(l)),
            },
          ]
        : []),
    ],
  },
  {
    name: "2. Field-to-field + subtract (10k users)",
    data: users,
    verifyBaseline: () =>
      users
        .filter((u) => u.dept === "DEV" && u.salary > u.cost)
        .map((u) => ({ id: u.id, surplus: u.salary - u.cost })),
    engines: [
      {
        name: "Plain JS (ceiling)",
        run: () =>
          users
            .filter((u) => u.dept === "DEV" && u.salary > u.cost)
            .map((u) => ({ id: u.id, surplus: u.salary - u.cost })),
      },
      {
        name: "@jqt/core (compiled)",
        prepare: () =>
          compile({
            "?": { dept: { "==": "DEV" }, salary: { $gt: "@cost" } },
            "=": { "...": ["id"], surplus: { $subtract: ["@salary", "@cost"] } },
          }),
        run: (compiled) => evaluateMany(compiled, users),
      },
      {
        name: "jsonata 2.3.3 (compiled)",
        prepare: () =>
          jsonata('$[dept="DEV" and salary>cost].{"id": id, "surplus": salary - cost}'),
        run: (expr) => expr.evaluate(users),
      },
      ...(jqVersion
        ? [
            {
              name: `${jqVersion} (CLI subprocess)`,
              run: () =>
                execFileSync(
                  "jq",
                  [
                    "-c",
                    'select(.dept=="DEV" and .salary>.cost) | {id, surplus: (.salary - .cost)}',
                  ],
                  { input: usersNdjson, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 },
                )
                  .trim()
                  .split("\n")
                  .filter(Boolean)
                  .map((l) => JSON.parse(l)),
            },
          ]
        : []),
    ],
  },
  {
    name: "3. Nested filter + map (2k orders)",
    data: orders,
    verifyBaseline: () =>
      orders
        .filter((o) => o.tier === "pro")
        .map((o) => ({
          id: o.id,
          expensive: o.items.filter((it) => it.price > 100).map((it) => it.sku),
        })),
    engines: [
      {
        name: "Plain JS (ceiling)",
        run: () =>
          orders
            .filter((o) => o.tier === "pro")
            .map((o) => ({
              id: o.id,
              expensive: o.items.filter((it) => it.price > 100).map((it) => it.sku),
            })),
      },
      {
        name: "@jqt/core (compiled)",
        prepare: () =>
          compile({
            "?": { tier: { "==": "pro" } },
            "=": {
              "...": ["id"],
              expensive: {
                $map: {
                  input: {
                    $filter: {
                      input: "@items",
                      as: "it",
                      where: { "@it.price": { $gt: 100 } },
                    },
                  },
                  as: "hi",
                  value: "@hi.sku",
                },
              },
            },
          }),
        run: (compiled) => evaluateMany(compiled, orders),
      },
      {
        name: "jsonata 2.3.3 (compiled)",
        prepare: () => jsonata('$[tier="pro"].{"id": id, "expensive": [items[price>100].sku]}'),
        run: (expr) => expr.evaluate(orders),
      },
      ...(jqVersion
        ? [
            {
              name: `${jqVersion} (CLI subprocess)`,
              run: () =>
                JSON.parse(
                  execFileSync(
                    "jq",
                    [
                      "-c",
                      '[.[] | select(.tier=="pro") | {id, expensive: [.items[] | select(.price>100) | .sku]}]',
                    ],
                    { input: ordersJson, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 },
                  ),
                ),
            },
          ]
        : []),
    ],
  },
];

console.log(
  `Environment: Node ${process.version}, ${os.cpus().length} CPUs (${os.cpus()[0]?.model}), loadavg=${os
    .loadavg()
    .map((x) => x.toFixed(2))
    .join(",")}`,
);
console.log(
  `Protocol: ${WARMUP} warmup + ${RUNS} interleaved runs per engine (median [min–max], ms)`,
);

const results = [];

for (const sc of scenarios) {
  console.log(`\n### ${sc.name}`);
  const expected = sc.verifyBaseline();
  const prepared = sc.engines.map((e) => ({ ...e, ctx: e.prepare ? e.prepare() : undefined }));
  const timings = new Map(prepared.map((e) => [e.name, []]));

  // Equivalence check + warmup
  for (const eng of prepared) {
    for (let w = 0; w < WARMUP; w++) {
      const out = await eng.run(eng.ctx);
      if (w === 0 && !deepEqualJson(out, expected)) {
        throw new Error(`Output mismatch in ${sc.name} for ${eng.name}`);
      }
    }
  }

  // Interleaved measured runs (A, B, C, ..., A, B, C, ...)
  for (let r = 0; r < RUNS; r++) {
    for (const eng of prepared) {
      const t0 = performance.now();
      const out = await eng.run(eng.ctx);
      const dt = performance.now() - t0;
      if (!Array.isArray(out) || out.length !== expected.length) {
        throw new Error(`Work mismatch in ${sc.name} for ${eng.name}`);
      }
      timings.get(eng.name).push(dt);
    }
  }

  const row = [];
  for (const eng of prepared) {
    const s = stats(timings.get(eng.name));
    row.push({ engine: eng.name, ...s, rows: expected.length });
    console.log(
      `- ${eng.name}: ${s.median.toFixed(2)} ms median (range ${s.min.toFixed(2)}–${s.max.toFixed(2)} ms, ${expected.length} matched rows, 0 errors)`,
    );
  }
  results.push({ scenario: sc.name, rows: row });
}

if (process.argv.includes("--json")) {
  console.log(`\n${JSON.stringify(results, null, 2)}`);
}
