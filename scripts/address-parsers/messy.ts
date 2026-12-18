/**
 * Turns a clean county address into something a person might type, using a
 * seeded RNG so every run produces the same variants.
 */

const TYPE_WORDS: Record<string, string> = {
  ST: "Street", DR: "Drive", RD: "Road", AVE: "Avenue", LN: "Lane", CIR: "Circle",
  CT: "Court", BLVD: "Boulevard", PL: "Place", PKWY: "Parkway", CV: "Cove",
  TRL: "Trail", HWY: "Highway", TER: "Terrace", SQ: "Square",
};
const DIR_WORDS: Record<string, string> = {
  N: "North", S: "South", E: "East", W: "West",
  NE: "Northeast", NW: "Northwest", SE: "Southeast", SW: "Southwest",
};

export function mulberry32(seed: number): () => number {
  let s = seed;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const titleCase = (s: string) =>
  s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

export interface MessyVariant {
  input: string;
  zipKept: boolean;
}

export function messyVariant(siteAddress: string, zip: string, seed: number): MessyVariant {
  const rnd = mulberry32(seed);
  const tokens = siteAddress.trim().split(/\s+/);
  const last = tokens.length - 1;

  const expandType = rnd() < 0.6;
  const expandDir = rnd() < 0.5;
  const street = tokens
    .map((tok, i) => {
      if (expandType && i === last && TYPE_WORDS[tok]) return TYPE_WORDS[tok];
      if (expandDir && (i === 1 || i === last) && DIR_WORDS[tok] && tokens.length > 2) {
        return DIR_WORDS[tok];
      }
      return tok;
    })
    .join(" ");

  const unit = rnd() < 0.15 ? ` Apt ${1 + Math.floor(rnd() * 20)}` : "";
  const state = rnd() < 0.2 ? "Mississippi" : "MS";
  const zipKept = rnd() >= 0.2;
  const commas = rnd() >= 0.4;
  const casing = rnd();

  let out = commas
    ? `${street}${unit}, Jackson, ${state}${zipKept ? ` ${zip}` : ""}`
    : `${street}${unit} Jackson ${state}${zipKept ? ` ${zip}` : ""}`;

  if (casing < 0.4) out = out.toLowerCase();
  else if (casing < 0.8) out = titleCase(out);

  return { input: out, zipKept };
}
