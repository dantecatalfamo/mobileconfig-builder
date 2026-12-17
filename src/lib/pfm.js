// Convert an iMazing Profile Editor / ProfileManifests PFM (Preference
// Manifest File) into the builder's schema shape (the same shape
// scripts/update-schemas.js produces from Apple's device-management YAML),
// so a manifest from DigiDNA/ProfileManifests — including a user's own
// locally overridden/custom manifest — can be imported at runtime and its
// domain used like any built-in payload.
//
// Field mapping (PFM -> builder schema):
//   pfm_domain                    -> profile id + payload.payloadtype
//   pfm_title / pfm_description   -> title / description
//   pfm_documentation_url         -> schema documentationUrl
//   pfm_platforms + pfm_<os>_min  -> payload.supportedOS
//   pfm_name                      -> key
//   pfm_title                     -> title
//   pfm_type                      -> type ("<string>", "<integer>", ...)
//   pfm_description               -> content
//   pfm_documentation_url         -> documentationUrl (http/https only)
//   pfm_require "always"          -> presence "required" (else "optional")
//   pfm_default                   -> default
//   pfm_range_list                -> rangelist
//   pfm_range_list_titles         -> rangelistTitles (parallel labels)
//   pfm_range_min / pfm_range_max -> range {min,max}
//   pfm_format                    -> format
//   pfm_<os>_min/_deprecated      -> supportedOS (per key)
//   pfm_subkeys                   -> subkeys (recursive; nameless entries
//                                    under an <array> are item schemas)
//   PFC_SegmentedControl_*        -> keyGroups [{title, keys}] (the control's
//   pfm_segments                    pfm_segments menus, in pfm_range_list_titles
//                                    order; dotted keypaths group under their
//                                    top-level key). Rendered as collapsible
//                                    sections in the payload form.
//   pfm_imazing_indentation_level -> indent (visual nesting of child keys)
//   pfm_hidden                    -> hidden (not shown unless set/required)
//   pfm_conditionals              -> conditionals (key required while a rule's
//                                    target conditions all match)
//   pfm_exclude / pfm_excluded    -> excludes / excludeAlways (key omitted
//                                    from the export while a rule matches)
//
// Not carried over: pfm_value_copy / pfm_value_processor (computed keys),
// and iMazing's Managed Client hosting choice — imported domains export as
// ordinary top-level payloads, like the built-in catalog. Conditions that
// target another domain (pfm_domain) or the transient PFC_* selector
// values can't be evaluated from this payload and never fire.
//
// The seven standard Payload* header keys are dropped at the top level:
// the builder generates PayloadType/PayloadVersion/PayloadUUID/
// PayloadIdentifier itself and its form already has PayloadDisplayName /
// PayloadDescription fields (PayloadOrganization exists at profile level).
// Top-level PFC_* keys are ProfileCreator/iMazing GUI selectors, not real
// payload keys, so they are dropped too — except PFC_SegmentedControl_*
// keys, which are consumed above as keyGroups instead.

import {
  parsePlistNode,
  isSafePlistKey,
  isSafePfmDomain,
  MAX_PLIST_CHARS,
} from "./parse";
import { isTyped } from "./plistValue";
import { safeFormatPattern } from "./validation";

const MAX_PFM_DOWNLOAD_CHARS = 2 * 1024 * 1024;
const MAX_GITHUB_TREE_CHARS = 8 * 1024 * 1024;
const MAX_DEFAULT_PFM_FILES = 300;

/** Read a fetch Response body, aborting once it exceeds maxChars. */
async function readCappedText(res, maxChars, label) {
  const cl = Number(res.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > maxChars) {
    throw new Error(
      `${label} is too large (${Math.round(cl / 1024 / 1024)} MiB).`,
    );
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (text.length > maxChars) {
      throw new Error(
        `${label} is too large (${Math.round(text.length / 1024 / 1024)} MiB).`,
      );
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxChars) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new Error(
        `${label} is too large (${Math.round(received / 1024 / 1024)} MiB).`,
      );
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8").decode(buf);
}

// iMazing Profile Editor's default manifest source: DigiDNA's fork of
// ProfileManifests. `branch` is pinned to a commit SHA of imazing_standard
// (supply-chain: rebuild to refresh). Scoped to managed-preferences
// categories (apps + Apple preference domains): ManifestsApple is excluded
// because those payload types are already covered by Apple's official
// schemas in this builder and should not be overridden by PFMs, and the
// ManagedPreferencesDeveloper demo manifests are not production payloads.
export const DEFAULT_PFM_SOURCE = {
  repo: "DigiDNA/ProfileManifests",
  // Pinned tip of imazing_standard as of 2026-12-11
  branch: "c1d025439b588949ce7e7e1ac10aacd70ea6c6b4",
  pathPrefixes: [
    "Manifests/ManagedPreferencesApple/",
    "Manifests/ManagedPreferencesApplications/",
  ],
};

// Download every PFM in the default GitHub repository (tree listing via the
// GitHub API, files via raw.githubusercontent.com) as File objects named by
// basename, ready for the same import path as locally picked files.
// Throws with a fallback hint on network/HTTP failures (offline, rate
// limits, browsers that block external fetches).
export async function fetchDefaultPfmFiles({
  onProgress,
  source = DEFAULT_PFM_SOURCE,
} = {}) {
  const treeUrl = `https://api.github.com/repos/${source.repo}/git/trees/${source.branch}?recursive=1`;
  let treeRes;
  try {
    treeRes = await fetch(treeUrl, {
      headers: { Accept: "application/vnd.github+json" },
    });
  } catch (e) {
    throw new Error(
      `could not reach the GitHub API (${e.message}). Use “PFM from File(s)” to import manifest files instead.`,
    );
  }
  if (!treeRes.ok) {
    throw new Error(
      `GitHub tree request failed (HTTP ${treeRes.status}). Use “PFM from File(s)” instead.`,
    );
  }
  const treeText = await readCappedText(
    treeRes,
    MAX_GITHUB_TREE_CHARS,
    "GitHub tree listing",
  );
  let tree;
  try {
    tree = JSON.parse(treeText);
  } catch {
    throw new Error("GitHub tree listing was not valid JSON.");
  }
  const paths = (tree.tree || [])
    .filter(
      e =>
        e.type === "blob" &&
        source.pathPrefixes.some(prefix => e.path.startsWith(prefix)) &&
        e.path.endsWith(".plist"),
    )
    .map(e => e.path)
    .sort()
    .slice(0, MAX_DEFAULT_PFM_FILES);
  if (!paths.length) {
    throw new Error(
      `no PFM manifests found under ${source.pathPrefixes.join(" or ")} in ${source.repo}@${source.branch}.`,
    );
  }

  const files = [];
  let done = 0;
  const queue = [...paths];
  const worker = async () => {
    while (queue.length) {
      const path = queue.shift();
      const url = `https://raw.githubusercontent.com/${source.repo}/${source.branch}/${path}`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`download failed for ${path} (HTTP ${res.status}).`);
      }
      let text;
      try {
        text = await readCappedText(res, MAX_PFM_DOWNLOAD_CHARS, path);
      } catch {
        done++;
        onProgress?.(done, paths.length);
        continue;
      }
      files.push(
        new File([text], path.split("/").pop(), { type: "text/xml" }),
      );
      done++;
      onProgress?.(done, paths.length);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(8, paths.length) }, worker),
  );
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

// Fetch just the manifests for the given domains from the default repo
// (files are named <domain>.plist under the source prefixes), instead of
// the whole set — used to resolve unknown payload types/MCX domains on
// profile import without downloading every manifest. Returns the files
// found; domains with no manifest in the repo are reported as missing.
export async function fetchPfmFilesForDomains(
  domains,
  { source = DEFAULT_PFM_SOURCE, onProgress } = {},
) {
  const wanted = [...new Set((domains || []).filter(Boolean))];
  const files = [];
  const missing = [];
  const unreachable = [];
  let done = 0;
  const total = wanted.length;
  const fetchOne = async domain => {
    try {
      // Domains come from the imported profile itself — only allow plain
      // reverse-DNS names into the request path.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(domain)) {
        missing.push(domain);
        return;
      }
      const name = `${domain}.plist`;
      let saw404 = false;
      let sawError = false;
      for (const prefix of source.pathPrefixes) {
        const url = `https://raw.githubusercontent.com/${source.repo}/${source.branch}/${prefix}${name}`;
        try {
          const res = await fetch(url);
          if (!res.ok) {
            saw404 = true;
            continue;
          }
          const text = await readCappedText(res, MAX_PFM_DOWNLOAD_CHARS, name);
          files.push(new File([text], name, { type: "text/xml" }));
          return;
        } catch {
          sawError = true;
        }
      }
      // A clean 404 from every prefix is final; any network/body error is
      // transient — the caller retries those on the next import.
      (saw404 && !sawError ? missing : unreachable).push(domain);
    } finally {
      done++;
      onProgress?.(done, total);
    }
  };
  const queue = [...wanted];
  await Promise.all(
    Array.from({ length: Math.min(4, Math.max(1, wanted.length)) }, async () => {
      while (queue.length) await fetchOne(queue.shift());
    }),
  );
  return { files, missing, unreachable };
}

const TYPE_MAP = {
  string: "<string>",
  integer: "<integer>",
  int: "<integer>",
  boolean: "<boolean>",
  bool: "<boolean>",
  real: "<real>",
  float: "<real>",
  array: "<array>",
  dictionary: "<dictionary>",
  dict: "<dictionary>",
  date: "<date>",
  data: "<data>",
};

const HEADER_KEYS = new Set([
  "PayloadType",
  "PayloadUUID",
  "PayloadIdentifier",
  "PayloadVersion",
  "PayloadDescription",
  "PayloadDisplayName",
  "PayloadOrganization",
]);

const OS_FIELDS = [
  { os: "macOS", min: "pfm_macos_min", deprecated: "pfm_macos_deprecated" },
  { os: "iOS", min: "pfm_ios_min", deprecated: "pfm_ios_deprecated" },
  { os: "tvOS", min: "pfm_tvos_min", deprecated: "pfm_tvos_deprecated" },
];

function supportedOsFrom(obj, platforms) {
  const out = {};
  for (const { os, min, deprecated } of OS_FIELDS) {
    if (platforms && !platforms.includes(os)) continue;
    const entry = {};
    if (obj[min] != null && obj[min] !== "") entry.introduced = String(obj[min]);
    if (obj[deprecated] != null && obj[deprecated] !== "")
      entry.deprecated = String(obj[deprecated]);
    if (Object.keys(entry).length) out[os] = entry;
  }
  return Object.keys(out).length ? out : undefined;
}

function coerceDefault(type, value) {
  if (isTyped(value)) return value.value;
  if (type === "<boolean>") {
    if (value === "true" || value === 1) return true;
    if (value === "false" || value === 0) return false;
  }
  if ((type === "<integer>" || type === "<real>") && typeof value === "string") {
    const n = Number(value);
    if (!Number.isNaN(n)) return type === "<integer>" ? Math.trunc(n) : n;
  }
  return value;
}

const unwrapScalar = v => (isTyped(v) ? v.value : v);

// Keep only plain scalars (string/number/boolean) from a condition value
// list; caps keep a hostile manifest from smuggling huge rule sets in.
function sanitizeScalarList(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = [];
  for (const item of raw.slice(0, 50)) {
    const v = unwrapScalar(item);
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean")
      out.push(v);
  }
  return out.length ? out : undefined;
}

// pfm_conditionals / pfm_exclude -> sanitized rule lists for lib/validation.
// Rules need at least one usable target condition; conditional rules also
// need pfm_require (without it the rule does nothing, per the format docs).
function sanitizeConditions(rawRules, { requireRule }) {
  if (!Array.isArray(rawRules)) return undefined;
  const rules = [];
  for (const rule of rawRules.slice(0, 8)) {
    if (!rule || typeof rule !== "object") continue;
    if (requireRule && typeof unwrapScalar(rule.pfm_require) !== "string")
      continue;
    if (!Array.isArray(rule.pfm_target_conditions)) continue;
    const conditions = [];
    for (const c of rule.pfm_target_conditions.slice(0, 8)) {
      if (!c || typeof c !== "object") continue;
      const target =
        c.pfm_target != null ? String(unwrapScalar(c.pfm_target)) : "";
      // Dotted KVC path (Dict.Key): every segment must be a safe key name.
      if (!target.split(".").every(part => isSafePlistKey(part))) continue;
      const cond = { target };
      const dom =
        c.pfm_domain != null ? String(unwrapScalar(c.pfm_domain)) : "";
      if (dom && isSafePfmDomain(dom)) cond.domain = dom;
      const rangeList = sanitizeScalarList(c.pfm_range_list);
      if (rangeList) cond.rangeList = rangeList;
      const nRangeList = sanitizeScalarList(c.pfm_n_range_list);
      if (nRangeList) cond.nRangeList = nRangeList;
      const containsAny = sanitizeScalarList(c.pfm_contains_any);
      if (containsAny) cond.containsAny = containsAny;
      const nContainsAny = sanitizeScalarList(c.pfm_n_contains_any);
      if (nContainsAny) cond.nContainsAny = nContainsAny;
      if (typeof unwrapScalar(c.pfm_present) === "boolean")
        cond.present = c.pfm_present;
      if (typeof unwrapScalar(c.pfm_value_empty) === "boolean")
        cond.valueEmpty = c.pfm_value_empty;
      // A condition with no matcher carries no information.
      if (
        cond.rangeList ||
        cond.nRangeList ||
        cond.containsAny ||
        cond.nContainsAny ||
        "present" in cond ||
        "valueEmpty" in cond
      )
        conditions.push(cond);
    }
    if (conditions.length) rules.push({ conditions });
  }
  return rules.length ? rules : undefined;
}

// PFC_SegmentedControl_* subkeys -> top-level key groups. Menu order comes
// from pfm_range_list_titles (then any leftover pfm_segments keys); keypath
// lists are reduced to their top-level key for grouping.
function extractKeyGroups(rawSubkeys) {
  const groups = [];
  for (const sk of rawSubkeys || []) {
    if (!sk || typeof sk !== "object") continue;
    const name =
      sk.pfm_name != null ? String(unwrapScalar(sk.pfm_name)) : "";
    if (!name.startsWith("PFC_")) continue;
    const segs = sk.pfm_segments;
    if (!segs || typeof segs !== "object" || Array.isArray(segs)) continue;
    const titles = [];
    if (Array.isArray(sk.pfm_range_list_titles))
      for (const t of sk.pfm_range_list_titles.slice(0, 16)) {
        const title = String(unwrapScalar(t));
        if (
          Object.prototype.hasOwnProperty.call(segs, title) &&
          !titles.includes(title)
        )
          titles.push(title);
      }
    for (const t of Object.keys(segs))
      if (!titles.includes(t)) titles.push(t);
    for (const title of titles.slice(0, 16)) {
      const rawKeys = segs[title];
      if (!Array.isArray(rawKeys)) continue;
      const keys = [];
      for (const kp of rawKeys.slice(0, 200)) {
        const top = String(unwrapScalar(kp)).split(".")[0].trim();
        if (top && isSafePlistKey(top) && !keys.includes(top)) keys.push(top);
      }
      if (keys.length) groups.push({ title: title.slice(0, 80), keys });
    }
    if (groups.length >= 16) break;
  }
  return groups.slice(0, 16);
}

// Documentation links come from untrusted manifests: http/https only,
// so a crafted manifest can't smuggle javascript:/data: hrefs into the page.
function safeHttpUrl(v) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 2048) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function convertSubkey(sk, { topLevel = false, arrayItem = false, warnings }) {
  if (!sk || typeof sk !== "object") return null;
  const name =
    sk.pfm_name != null && sk.pfm_name !== "" ? String(sk.pfm_name) : null;

  if (topLevel && name) {
    if (HEADER_KEYS.has(name)) return null;
    if (name.startsWith("PFC_")) return null;
  }
  if (name && !isSafePlistKey(name)) {
    warnings?.push(`Dropped unsafe key name "${name}".`);
    return null;
  }

  const type = TYPE_MAP[sk.pfm_type] || "<string>";
  if (sk.pfm_type && !TYPE_MAP[sk.pfm_type]) {
    warnings.push(
      `Unknown PFM type "${sk.pfm_type}" for key "${name || "(array item)"}" — treated as string.`,
    );
  }

  const out = {};
  if (name) out.key = name;
  else if (!arrayItem) out.key = "ANY";
  out.title = sk.pfm_title || name || out.key || "Item";
  out.type = type;
  out.presence =
    sk.pfm_require === "always" || sk.pfm_require === "always-nested"
      ? "required"
      : "optional";
  if (sk.pfm_description) out.content = String(sk.pfm_description);
  const docUrl = safeHttpUrl(
    sk.pfm_documentation_url || sk.pfm_documentation,
  );
  if (docUrl) out.documentationUrl = docUrl;

  if ("pfm_default" in sk) {
    const def = coerceDefault(type, sk.pfm_default);
    if (def !== "") out.default = def;
  }
  if (Array.isArray(sk.pfm_range_list) && sk.pfm_range_list.length) {
    const rangelist = sanitizeScalarList(sk.pfm_range_list);
    if (rangelist) {
      out.rangelist = rangelist;
      const originalLen = Math.min(sk.pfm_range_list.length, 50);
      // Titles stay aligned only when no non-scalars were dropped.
      if (
        Array.isArray(sk.pfm_range_list_titles) &&
        sk.pfm_range_list_titles.length === sk.pfm_range_list.length &&
        rangelist.length === originalLen
      ) {
        out.rangelistTitles = sk.pfm_range_list_titles
          .slice(0, rangelist.length)
          .map(t => String(unwrapScalar(t)).slice(0, 200));
      }
    }
  }
  const range = {};
  if (typeof sk.pfm_range_min === "number") range.min = sk.pfm_range_min;
  if (typeof sk.pfm_range_max === "number") range.max = sk.pfm_range_max;
  if (Object.keys(range).length) out.range = range;
  const format = safeFormatPattern(sk.pfm_format);
  if (format) out.format = format;

  const supportedOS = supportedOsFrom(sk, null);
  if (supportedOS) {
    // A per-key supervised flag (PFM value is boolean true when present).
    if (sk.pfm_supervised === true)
      for (const entry of Object.values(supportedOS)) entry.supervised = true;
    out.supportedOS = supportedOS;
  }

  const indent = Number.parseInt(
    unwrapScalar(sk.pfm_imazing_indentation_level),
    10,
  );
  if (Number.isInteger(indent) && indent > 0) out.indent = Math.min(indent, 4);
  const hiddenFlag = unwrapScalar(sk.pfm_hidden);
  if (hiddenFlag != null && hiddenFlag !== "" && hiddenFlag !== false)
    out.hidden = true;
  if (unwrapScalar(sk.pfm_excluded) === true) out.excludeAlways = true;
  const conditionals = sanitizeConditions(sk.pfm_conditionals, {
    requireRule: true,
  });
  if (conditionals) out.conditionals = conditionals;
  const excludes = sanitizeConditions(sk.pfm_exclude, { requireRule: false });
  if (excludes) out.excludes = excludes;

  if (Array.isArray(sk.pfm_subkeys) && sk.pfm_subkeys.length) {
    const subkeys = sk.pfm_subkeys
      .map(sub =>
        convertSubkey(sub, {
          topLevel: false,
          arrayItem: type === "<array>",
          warnings,
        }),
      )
      .filter(Boolean);
    if (subkeys.length) out.subkeys = subkeys;
  }
  return out;
}

export function pfmToSchema(pfm, filename) {
  const label = filename || "manifest";
  if (!pfm || typeof pfm !== "object" || Array.isArray(pfm)) {
    throw new Error("not a PFM manifest (root is not a dictionary).");
  }
  const domain = pfm.pfm_domain;
  if (domain == null || domain === "") {
    throw new Error("not a PFM manifest (missing pfm_domain).");
  }
  if (domain === "Configuration") {
    throw new Error(
      "this is the profile-level Configuration manifest, not a payload — the Profile Identity fields above already cover it.",
    );
  }
  if (!isSafePfmDomain(String(domain))) {
    throw new Error(
      `invalid pfm_domain "${domain}" — expected a reverse-DNS name (letters, digits, . _ -).`,
    );
  }

  const warnings = [];
  const rawSubkeys = Array.isArray(pfm.pfm_subkeys) ? pfm.pfm_subkeys : [];
  const payloadkeys = rawSubkeys
    .map(sk => convertSubkey(sk, { topLevel: true, warnings }))
    .filter(Boolean);
  if (!payloadkeys.length) {
    throw new Error(`"${domain}" defines no configurable keys.`);
  }

  const platforms = Array.isArray(pfm.pfm_platforms)
    ? pfm.pfm_platforms
    : null;
  const supportedOS = supportedOsFrom(pfm, platforms);
  const keyGroups = extractKeyGroups(rawSubkeys);
  const documentationUrl = safeHttpUrl(
    pfm.pfm_documentation_url || pfm.pfm_documentation,
  );
  const schema = {
    title: pfm.pfm_title || domain,
    description: pfm.pfm_description || "",
    ...(documentationUrl ? { documentationUrl } : {}),
    payload: {
      payloadtype: domain,
      ...(supportedOS ? { supportedOS } : {}),
    },
    payloadkeys,
    ...(keyGroups.length ? { keyGroups } : {}),
  };
  return { id: domain, schema, warnings };
}

// Parse a PFM file's XML text. Binary plists are rejected with a hint
// (PFM repositories ship XML; `plutil -convert xml1` fixes local files).
export function parsePfmManifest(xmlText, filename) {
  const text = String(xmlText || "");
  if (text.length > MAX_PLIST_CHARS) {
    throw new Error(
      `PFM is too large (${Math.round(text.length / 1024 / 1024)} MiB) — limit is ${MAX_PLIST_CHARS / 1024 / 1024} MiB.`,
    );
  }
  if (text.trimStart().startsWith("bplist")) {
    throw new Error(
      "binary plist PFMs are not supported — convert to XML first (plutil -convert xml1 <file>).",
    );
  }
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("invalid XML (not an XML property list).");
  }
  const root = doc.querySelector("plist > dict");
  if (!root) throw new Error("not a property list: missing <plist><dict>.");
  const data = parsePlistNode(root);
  return pfmToSchema(data, filename);
}

// Union an imported PFM schema into an existing catalog entry (built-in
// Apple schema, or an earlier import of the same domain — e.g. the
// per-platform/per-module manifest files that share one domain). Keys are
// unioned by name with the incoming (PFM) definition winning on conflict;
// keyless entries (array item schemas, ANY) are appended when the existing
// entry has none at that level.
export function mergePfmSchemas(existing, incoming) {
  if (!existing) return incoming;
  const byKey = new Map();
  const payloadkeys = [];
  for (const k of existing.payloadkeys || []) {
    if (k.key && !byKey.has(k.key)) {
      byKey.set(k.key, k);
      payloadkeys.push(k);
    } else if (!k.key) {
      payloadkeys.push(k);
    }
  }
  for (const k of incoming.payloadkeys || []) {
    if (k.key && byKey.has(k.key)) {
      payloadkeys[payloadkeys.indexOf(byKey.get(k.key))] = k;
      byKey.set(k.key, k);
    } else {
      if (k.key) byKey.set(k.key, k);
      payloadkeys.push(k);
    }
  }
  // Key groups merge by title (incoming wins), like payloadkeys by name.
  let keyGroups = existing.keyGroups;
  if (incoming.keyGroups?.length) {
    const byTitle = new Map(
      (existing.keyGroups || []).map(g => [g.title, g]),
    );
    for (const g of incoming.keyGroups) byTitle.set(g.title, g);
    keyGroups = [...byTitle.values()];
  }
  return {
    ...existing,
    title: incoming.title || existing.title,
    description: incoming.description || existing.description,
    documentationUrl: incoming.documentationUrl || existing.documentationUrl,
    payload: {
      ...existing.payload,
      ...incoming.payload,
      supportedOS: {
        ...(existing.payload?.supportedOS || {}),
        ...(incoming.payload?.supportedOS || {}),
      },
    },
    payloadkeys,
    ...(keyGroups?.length ? { keyGroups } : {}),
  };
}
