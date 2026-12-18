/**
 * Scores the current parser, @sroussey/parse-address and pelias-parser on the
 * 1,000-address Jackson sample (clean county format + a messy typed variant of each).
 *
 *   npm run parsers:compare
 *
 * Prints a scorecard and writes every miss to data/test/parser-misses.csv.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FIELDS } from "./address-parsers/canonical.js";
import { loadBulkCases, PARSERS, pct, scoreBulk } from "./address-parsers/score.js";

const cases = loadBulkCases();
const started = performance.now();
const { tallies, misses } = scoreBulk(cases);
const ms = performance.now() - started;

for (const variant of ["clean", "messy"] as const) {
  console.log(`\n== ${variant} input (${cases.filter((c) => c.variant === variant).length} addresses) ==`);
  console.table(
    Object.fromEntries(
      PARSERS.map((p) => {
        const t = tallies.get(`${p}|${variant}|*`)!;
        return [p, {
          "all 5 fields": pct(t.allFields, t.total),
          ...Object.fromEntries(FIELDS.map((f) => [f, pct(t.byField[f], t.total)])),
        }];
      }),
    ),
  );
}

const categories = [...new Set(cases.map((c) => c.category))];
console.log("\n== street name correct, by category (clean / messy) ==");
console.table(
  Object.fromEntries(
    categories.map((cat) => [
      cat,
      Object.fromEntries(
        PARSERS.map((p) => {
          const c = tallies.get(`${p}|clean|${cat}`)!;
          const m = tallies.get(`${p}|messy|${cat}`)!;
          return [p, `${pct(c.byField.streetCore, c.total)} / ${pct(m.byField.streetCore, m.total)}`];
        }),
      ),
    ]),
  ),
);

const q = (x: unknown) => {
  const s = String(x ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const out = fileURLToPath(new URL("../data/test/parser-misses.csv", import.meta.url));
writeFileSync(
  out,
  ["parser,id,category,variant,field,input,got,want"]
    .concat(misses.map((m) =>
      [m.parser, m.testCase.id, m.testCase.category, m.testCase.variant, m.field, m.testCase.input, m.got, m.want]
        .map(q).join(","),
    ))
    .join("\n") + "\n",
);
console.log(`\n${misses.length} field misses written to ${out} (${ms.toFixed(0)} ms for ${cases.length * PARSERS.length} parses)`);
