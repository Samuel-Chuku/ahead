#!/usr/bin/env node
// Checks that the test counts we publish (README.md and the landing page) are the ones the suites really have, so a
// number on the site is always the number anyone gets by running the tests.
// Usage: node tools/check-claims.mjs   (needs Foundry, and `make install`)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (cmd, args, cwd = ".") => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 26 });

/** Foundry tests in files whose path does (or doesn't) start with test/fork/. */
function forgeCount(fork) {
  const out = run("forge", ["test", "--list", "--json"], "contracts");
  const byFile = JSON.parse(out.slice(out.indexOf("{")));
  let n = 0;
  for (const [file, contracts] of Object.entries(byFile)) {
    if (file.includes("test/fork/") !== fork) continue;
    for (const tests of Object.values(contracts)) n += tests.length;
  }
  return n;
}
function vitestCount(...projects) {
  const out = run("pnpm", ["--filter", "agent", "--silent", "exec", "vitest", "list", "--no-static-parse", "--json", ...projects.flatMap((p) => ["--project", p])]);
  return JSON.parse(out.slice(out.indexOf("["))).length;
}
function webCount() {
  const out = run("node", ["--test", "--test-reporter=tap", "src/**/*.test.ts"], "web");
  return Number(/^# tests (\d+)$/m.exec(out)[1]);
}

const unit = forgeCount(false);
const readme = "README.md";
const claims = [
  // [what, the real count, file, the claim's pattern]
  ["contract tests (tests table)", unit, readme, /\| `make test` \| (\d+) tests/],
  ["contract tests (criteria)", unit, readme, /\*\*Code quality\*\* \| (\d+) contract tests/],
  ["contract tests (provenance)", unit, readme, /all (\d+) contract tests/],
  ["contract tests (landing page)", unit, "web/src/components/landing/Landing.tsx", /(\d+) contract tests/],
  ["contract fork tests", forgeCount(true), readme, /\| `make test-fork` \| (\d+) tests/],
  ["agent tests", vitestCount("unit", "anvil"), readme, /\| `pnpm --filter agent test` \| (\d+) tests/],
  ["web tests", webCount(), readme, /\| `pnpm --filter web test` \| (\d+) tests/],
  ["simulator tests", vitestCount("sim"), readme, /\| `make test-sim` \| (\d+) tests/],
];

let wrong = 0;
for (const [what, real, file, pattern] of claims) {
  const said = pattern.exec(readFileSync(file, "utf8"))?.[1];
  const ok = said === String(real);
  if (!ok) wrong++;
  console.log(`${ok ? "✓" : "✗"} ${what}: ${real}${ok ? "" : `, but ${file} says ${said ?? "nothing"}`}`);
}
process.exit(wrong ? 1 : 0);
