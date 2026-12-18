import { createRequire } from "node:module";
import addressParser from "@sroussey/parse-address";
import {
  extractStreetSignature,
  parseInputAddressParts,
} from "../../src/geocoder.js";
import {
  canonicalCity,
  canonicalState,
  canonicalStreetCore,
  canonicalZip,
  numberKey,
  type CommonParse,
} from "./canonical.js";

export type ParserName = "current" | "parse-address" | "pelias";
export type Adapter = (input: string) => CommonParse;

const require = createRequire(import.meta.url);
// pelias-parser ships CommonJS without types.
const PeliasAddressParser = require("pelias-parser/parser/AddressParser");
const PeliasTokenizer = require("pelias-parser/tokenization/Tokenizer");
const pelias = new PeliasAddressParser();

const EMPTY: CommonParse = { number: null, streetCore: "", city: null, state: null, zip: null };

/** The hand-rolled parser in src/geocoder.ts. */
const current: Adapter = (input) => {
  const parts = parseInputAddressParts(input);
  const sig = extractStreetSignature(parts.streetLine || input);
  return {
    number: numberKey(sig.houseNumber),
    streetCore: canonicalStreetCore(sig.coreTokens.join(" ")),
    city: canonicalCity(parts.city),
    state: canonicalState(parts.state),
    zip: canonicalZip(parts.zip),
  };
};

/** @sroussey/parse-address (TS fork of Geo::StreetAddress::US). */
const parseAddress: Adapter = (input) => {
  const r = addressParser.parseLocation(input);
  if (!r) return EMPTY;
  const street = [r.prefix, r.street, r.type, r.suffix].filter(Boolean).join(" ");
  return {
    number: numberKey(r.number),
    streetCore: canonicalStreetCore(street),
    city: canonicalCity(r.city),
    state: canonicalState(r.state),
    zip: canonicalZip(r.postal_code),
  };
};

/** Pelias AddressParser (classification + solver; best-scoring solution). */
const peliasAdapter: Adapter = (input) => {
  const t = new PeliasTokenizer(input);
  pelias.classify(t);
  pelias.solve(t);
  const pairs: Array<{ classification: { label: string }; span: { body: string } }> =
    t.solution?.[0]?.pair ?? [];
  const get = (label: string) => pairs.find((p) => p.classification.label === label)?.span.body;
  return {
    number: numberKey(get("housenumber")),
    streetCore: canonicalStreetCore(get("street")),
    city: canonicalCity(get("locality")),
    state: canonicalState(get("region")),
    zip: canonicalZip(get("postcode")),
  };
};

export const ADAPTERS: Record<ParserName, Adapter> = {
  current,
  "parse-address": parseAddress,
  pelias: peliasAdapter,
};

/** A parser that throws counts as a miss on every field rather than aborting a run. */
export function safeParse(name: ParserName, input: string): CommonParse {
  try {
    return ADAPTERS[name](input);
  } catch {
    return EMPTY;
  }
}
