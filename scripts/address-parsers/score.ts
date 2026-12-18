import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { safeParse, type ParserName } from "./adapters.js";
import { expectedFromCounty, FIELDS, type CommonParse, type Field } from "./canonical.js";
import { messyVariant } from "./messy.js";

export const PARSERS: ParserName[] = ["current", "parse-address", "pelias"];

export const SAMPLE_CSV = fileURLToPath(
  new URL("../../data/test/jackson-addresses-1000.csv", import.meta.url),
);

export interface BulkCase {
  id: number;
  category: string;
  variant: "clean" | "messy";
  input: string;
  expected: CommonParse;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export function loadBulkCases(path = SAMPLE_CSV): BulkCase[] {
  const [header, ...lines] = readFileSync(path, "utf8").trim().split("\n");
  const cols = parseCsvLine(header);
  const idx = (name: string) => cols.indexOf(name);
  const cases: BulkCase[] = [];
  for (const line of lines) {
    const row = parseCsvLine(line);
    const id = Number(row[idx("id")]);
    const raw = row[idx("site_address_raw")];
    const zip = row[idx("zip")] || null;
    const category = row[idx("category")];
    const expected = expectedFromCounty(raw, zip);
    cases.push({ id, category, variant: "clean", input: row[idx("input")], expected });
    const messy = messyVariant(raw.replace(/\s+/g, " "), zip ?? "", id * 7919);
    cases.push({
      id, category, variant: "messy", input: messy.input,
      expected: { ...expected, zip: messy.zipKept ? expected.zip : null },
    });
  }
  return cases;
}

export interface Miss {
  parser: ParserName;
  testCase: BulkCase;
  field: Field;
  got: string | null;
  want: string | null;
}

export interface Tally {
  total: number;
  allFields: number;
  byField: Record<Field, number>;
}

const emptyTally = (): Tally => ({
  total: 0,
  allFields: 0,
  byField: Object.fromEntries(FIELDS.map((f) => [f, 0])) as Record<Field, number>,
});

export function scoreBulk(cases: BulkCase[]) {
  const tallies = new Map<string, Tally>(); // `${parser}|${variant}|${category}`
  const misses: Miss[] = [];
  const bump = (key: string, ok: Record<Field, boolean>) => {
    const t = tallies.get(key) ?? emptyTally();
    t.total++;
    for (const f of FIELDS) if (ok[f]) t.byField[f]++;
    if (FIELDS.every((f) => ok[f])) t.allFields++;
    tallies.set(key, t);
  };

  for (const parser of PARSERS) {
    for (const c of cases) {
      const got = safeParse(parser, c.input);
      const ok = Object.fromEntries(
        FIELDS.map((f) => [f, (got[f] ?? null) === (c.expected[f] ?? null)]),
      ) as Record<Field, boolean>;
      bump(`${parser}|${c.variant}|*`, ok);
      bump(`${parser}|${c.variant}|${c.category}`, ok);
      for (const f of FIELDS) {
        if (!ok[f]) misses.push({ parser, testCase: c, field: f, got: got[f], want: c.expected[f] });
      }
    }
  }
  return { tallies, misses };
}

export const pct = (n: number, d: number) => (d === 0 ? "-" : `${((100 * n) / d).toFixed(1)}%`);
