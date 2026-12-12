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
//   pfm_platforms + pfm_<os>_min  -> payload.supportedOS
//   pfm_name                      -> key
//   pfm_title                     -> title
//   pfm_type                      -> type ("<string>", "<integer>", ...)
//   pfm_description               -> content
//   pfm_require "always"          -> presence "required" (else "optional")
//   pfm_default                   -> default
//   pfm_range_list                -> rangelist
//   pfm_range_min / pfm_range_max -> range {min,max}
//   pfm_format                    -> format
//   pfm_<os>_min/_deprecated      -> supportedOS (per key)
//   pfm_subkeys                   -> subkeys (recursive; nameless entries
//                                    under an <array> are item schemas)
//
// Not carried over (v1): pfm_hidden (keys stay visible/editable so nothing
// silently drops from the exported profile), pfm_exclude / pfm_conditionals
// (dependent-key logic), pfm_value_copy / pfm_value_processor (computed
// keys), and iMazing's Managed Client hosting choice — imported domains
// export as ordinary top-level payloads, like the built-in catalog.
//
// The seven standard Payload* header keys are dropped at the top level:
// the builder generates PayloadType/PayloadVersion/PayloadUUID/
// PayloadIdentifier itself and its form already has PayloadDisplayName /
// PayloadDescription fields (PayloadOrganization exists at profile level).
// Top-level PFC_* keys are ProfileCreator/iMazing GUI selectors, not real
// payload keys, so they are dropped too.

import {
  parsePlistNode,
  isSafePlistKey,
  isSafePfmDomain,
  MAX_PLIST_CHARS,
} from "./parse";
import { isTyped } from "./plistValue";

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
  const tree = await treeRes.json();
  const paths = (tree.tree || [])
    .filter(
      e =>
        e.type === "blob" &&
        source.pathPrefixes.some(prefix => e.path.startsWith(prefix)) &&
        e.path.endsWith(".plist"),
    )
    .map(e => e.path)
    .sort();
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
      const text = await res.text();
      files.push(new File([text], path.split("/").pop(), { type: "text/xml" }));
      done++;
      onProgress?.(done, paths.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, paths.length) }, worker));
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
  { source = DEFAULT_PFM_SOURCE } = {},
) {
  const wanted = [...new Set((domains || []).filter(Boolean))];
  const files = [];
  const missing = [];
  const unreachable = [];
  const fetchOne = async domain => {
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
        const text = await res.text();
        files.push(new File([text], name, { type: "text/xml" }));
        return;
      } catch {
        sawError = true;
      }
    }
    // A clean 404 from every prefix is final; any network/body error is
    // transient — the caller retries those on the next import.
    (saw404 && !sawError ? missing : unreachable).push(domain);
  };
  const queue = [...wanted];
  await Promise.all(
    Array.from(
      { length: Math.min(4, Math.max(1, wanted.length)) },
      async () => {
        while (queue.length) await fetchOne(queue.shift());
      },
    ),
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
    if (obj[min] != null && obj[min] !== "")
      entry.introduced = String(obj[min]);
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
  if (
    (type === "<integer>" || type === "<real>") &&
    typeof value === "string"
  ) {
    const n = Number(value);
    if (!Number.isNaN(n)) return type === "<integer>" ? Math.trunc(n) : n;
  }
  return value;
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

  if ("pfm_default" in sk) {
    const def = coerceDefault(type, sk.pfm_default);
    if (def !== "") out.default = def;
  }
  if (Array.isArray(sk.pfm_range_list) && sk.pfm_range_list.length)
    out.rangelist = sk.pfm_range_list;
  const range = {};
  if (typeof sk.pfm_range_min === "number") range.min = sk.pfm_range_min;
  if (typeof sk.pfm_range_max === "number") range.max = sk.pfm_range_max;
  if (Object.keys(range).length) out.range = range;
  if (sk.pfm_format) out.format = String(sk.pfm_format);

  const supportedOS = supportedOsFrom(sk, null);
  if (supportedOS) {
    // A per-key supervised flag (PFM value is boolean true when present).
    if (sk.pfm_supervised === true)
      for (const entry of Object.values(supportedOS)) entry.supervised = true;
    out.supportedOS = supportedOS;
  }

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
  const payloadkeys = (Array.isArray(pfm.pfm_subkeys) ? pfm.pfm_subkeys : [])
    .map(sk => convertSubkey(sk, { topLevel: true, warnings }))
    .filter(Boolean);
  if (!payloadkeys.length) {
    throw new Error(`"${domain}" defines no configurable keys.`);
  }

  const platforms = Array.isArray(pfm.pfm_platforms) ? pfm.pfm_platforms : null;
  const supportedOS = supportedOsFrom(pfm, platforms);
  const schema = {
    title: pfm.pfm_title || domain,
    description: pfm.pfm_description || "",
    payload: {
      payloadtype: domain,
      ...(supportedOS ? { supportedOS } : {}),
    },
    payloadkeys,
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
  return {
    ...existing,
    title: incoming.title || existing.title,
    description: incoming.description || existing.description,
    payload: {
      ...existing.payload,
      ...incoming.payload,
      supportedOS: {
        ...(existing.payload?.supportedOS || {}),
        ...(incoming.payload?.supportedOS || {}),
      },
    },
    payloadkeys,
  };
}
