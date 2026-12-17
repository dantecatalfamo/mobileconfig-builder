import { hasOwn } from "./parse";

/** Human labels for Apple schema dictionary `ANY` keys and array item nouns. */

function schemaText(...parts) {
  return parts
    .filter(p => typeof p === "string" && p)
    .join("\n")
    .toLowerCase();
}

function splitCamel(name) {
  if (!name || typeof name !== "string") return "";
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    // UISystem → UI System; keep short acronyms intact
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Human field title: prefer schema title, else spaced CamelCase key. */
export function displayFieldTitle(title, keyName) {
  if (typeof title === "string" && title.trim()) return title.trim();
  return splitCamel(keyName) || keyName || "";
}

function stripItemSuffix(name) {
  if (!name || typeof name !== "string") return "";
  return name.replace(/(FromUI)?Items?$/i, "").replace(/Item$/i, "");
}

/**
 * Label for the editable dictionary key in an ANY entry
 * (e.g. Team Identifier for AllowedSystemExtensions).
 */
export function inferAnyKeyLabel(parentKeyDef, anyDef) {
  const text = schemaText(
    parentKeyDef?.content,
    anyDef?.content,
    parentKeyDef?.key,
    parentKeyDef?.title,
  );
  if (/team\s*identifiers?/.test(text)) return "Team Identifier";
  if (/ietf bcp 47|language \(for example/.test(text)) return "Language";
  if (/localized description/.test(text)) return "Language";
  if (/http header/.test(text)) return "Header Name";
  if (/access right/.test(text)) return "Access Right";
  if (/preference domains?/.test(text)) return "Preference Domain";
  if (/bundle identifier of the managed app extension/.test(text))
    return "Extension Identifier";
  return "Key";
}

/** Noun for "+ Add …" on the ANY entry list itself. */
export function inferAnyEntryNoun(keyLabel) {
  switch (keyLabel) {
    case "Team Identifier":
      return "Team Identifier";
    case "Language":
      return "Language";
    case "Header Name":
      return "Header";
    case "Access Right":
      return "Access Right";
    case "Preference Domain":
      return "Preference Domain";
    case "Extension Identifier":
      return "Extension";
    default:
      return "entry";
  }
}

/** Label above a string ANY value (key → string maps). */
export function inferAnyStringValueLabel(parentKeyDef, anyDef) {
  const text = schemaText(
    parentKeyDef?.content,
    anyDef?.content,
    parentKeyDef?.key,
  );
  if (/http header/.test(text)) return "Value";
  if (/access right/.test(text) && /group/.test(text)) return "Group";
  if (/localized|language|consenttext|description/.test(text)) return "Text";
  return "Value";
}

/**
 * Short noun for array item add buttons / placeholders.
 * Prefer title, then content cues, then a cleaned schema key.
 */
export function humanizeSchemaNoun(keyDef, fallback = "item") {
  if (!keyDef) return fallback;
  if (keyDef.title) return keyDef.title;
  const key = keyDef.key || "";
  // Prefer spaced CamelCase for whole-dict add buttons (*SystemExtensions,
  // *ExtensionTypes) so Removable/NonRemovable stay distinct — and so we
  // don't match "team identifier" in the prose as the noun.
  if (
    /ExtensionTypes$/i.test(key) ||
    /SystemExtensions$/i.test(key) ||
    /KernelExtensions$/i.test(key)
  )
    return splitCamel(key) || key;
  const content = keyDef.content || "";
  const cues = [
    [/bundle\s*id(?:entifier)?/i, "Bundle Identifier"],
    [/kernel extension/i, "Bundle Identifier"],
    [/system extension type|permitted system extension type/i, "Extension Type"],
    [/identifier/i, "Identifier"],
  ];
  for (const [re, label] of cues) {
    if (re.test(content)) return label;
  }
  const stripped = stripItemSuffix(key);
  if (stripped && stripped !== key) {
    const words = splitCamel(stripped).split(/\s+/).filter(Boolean);
    if (words.length >= 3) return words.slice(-2).join(" ");
    if (words.length) return words.join(" ");
  }
  return splitCamel(key) || fallback;
}

/**
 * Compact summary for dictionary maps (team → [bundles]), e.g. "1 team · 1 bundle".
 */
export function anyMapSummary(parentKeyDef, value) {
  if (!parentKeyDef || parentKeyDef.type !== "<dictionary>") return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const anyDef = (parentKeyDef.subkeys || []).find(sk => sk.key === "ANY");
  if (!anyDef || anyDef.type !== "<array>") return null;
  const entries = Object.keys(value);
  if (!entries.length) return null;
  const keyLabel = inferAnyKeyLabel(parentKeyDef, anyDef);
  const itemNoun = humanizeSchemaNoun(
    anyDef.subkeys?.[0],
    "item",
  );
  const childCount = entries.reduce(
    (n, k) => n + (Array.isArray(value[k]) ? value[k].length : 0),
    0,
  );
  const keyUnit =
    keyLabel === "Team Identifier"
      ? "team"
      : keyLabel === "Language"
        ? "language"
        : "key";
  const childUnit =
    itemNoun === "Bundle Identifier"
      ? "bundle"
      : itemNoun === "Extension Type"
        ? "type"
        : "item";
  const plural = (n, u) => `${n} ${u}${n === 1 ? "" : "s"}`;
  return `${plural(entries.length, keyUnit)} · ${plural(childCount, childUnit)}`;
}

/** Soft section break label when ungrouped Apple keys change family. */
export function keyFamilyBreakLabel(prevKey, currKey) {
  if (!prevKey || !currKey) return null;
  const family = key => {
    if (/^NonRemovableFromUI/i.test(key)) return "Non-removable from UI";
    if (/^NonRemovable/i.test(key)) return "Non-removable";
    if (/^Removable/i.test(key)) return "Removable";
    if (/^Allowed/i.test(key)) return "Allowed";
    return null;
  };
  const a = family(prevKey);
  const b = family(currKey);
  if (!a || !b || a === b) return null;
  return b;
}

/**
 * Soft rangelist from backtick-quoted enum values in schema prose.
 * Only sentences that enumerate allowed types/values — not backticks that
 * merely name other keys (e.g. `RemovableSystemExtensions`).
 */
export function inferRangelistFromContent(...texts) {
  const blob = texts.filter(t => typeof t === "string" && t).join("\n");
  if (!blob) return undefined;
  // "The allowed extension types are `A`, `B`, and `C`."
  const enumChunks = [];
  const enumRe =
    /(?:allowed\s+(?:\w+\s+){0,4}types?|allowed values?)\s+(?:are\s+|:\s*)([^.]+)/gi;
  let m;
  while ((m = enumRe.exec(blob)) !== null) enumChunks.push(m[1]);
  if (!enumChunks.length) return undefined;
  const opts = enumChunks.flatMap(chunk =>
    [...chunk.matchAll(/`([A-Za-z][A-Za-z0-9]+)`/g)].map(x => x[1]),
  );
  const uniq = [...new Set(opts)];
  return uniq.length >= 2 ? uniq : undefined;
}

/** Placeholder / starter name when adding a new ANY key. */
export function defaultAnyKeyName(keyLabel, value, knownKeys) {
  const bases = {
    "Team Identifier": "TEAMID",
    Language: "en",
    "Header Name": "X-Custom-Header",
    "Access Right": "right",
    "Preference Domain": "domain",
    "Extension Identifier": "extension",
  };
  let name = bases[keyLabel] || "key";
  const taken = k => hasOwn(value, k) || knownKeys.includes(k);
  if (!taken(name)) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name}${i}`;
    if (!taken(candidate)) return candidate;
  }
}
