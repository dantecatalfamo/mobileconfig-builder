import { typedValue, isTyped } from "./plistValue";

const FORBIDDEN_PLIST_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_DOMAIN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Reject keys that can pollute object prototypes or break catalog maps. */
export function isSafePlistKey(key) {
  if (typeof key !== "string" || key.length === 0) return false;
  if (FORBIDDEN_PLIST_KEYS.has(key)) return false;
  if (/[\u0000-\u001f]/.test(key)) return false;
  return true;
}

/** PFM / reverse-DNS payload domains allowed into the catalog. */
export function isSafePfmDomain(domain) {
  return (
    typeof domain === "string" &&
    SAFE_DOMAIN_RE.test(domain) &&
    !FORBIDDEN_PLIST_KEYS.has(domain)
  );
}

export const MAX_PLIST_CHARS = 5 * 1024 * 1024; // 5 MiB text
export const MAX_PLIST_DEPTH = 40;
export const MAX_PAYLOADS = 200;
export const MAX_UNKNOWN_PFM_FETCH = 25;
export const MAX_MCX_HOSTED_DOMAINS = 50;

export function hasOwn(obj, key) {
  return obj != null && Object.prototype.hasOwnProperty.call(obj, key);
}

export function newUpperUUID() {
  return crypto.randomUUID().toUpperCase();
}

/** Reject oversized File objects before reading their contents. */
export function assertFileSize(file, max = MAX_PLIST_CHARS) {
  if (file && typeof file.size === "number" && file.size > max) {
    throw new Error(
      `file too large (${Math.round(file.size / 1024 / 1024)} MiB) — limit is ${max / 1024 / 1024} MiB.`,
    );
  }
}

function sanitizeJsonValue(value, depth = 0) {
  if (depth > MAX_PLIST_DEPTH) {
    throw new Error(
      `JSON nesting exceeds ${MAX_PLIST_DEPTH} levels — file rejected.`,
    );
  }
  if (Array.isArray(value))
    return value.map(v => sanitizeJsonValue(v, depth + 1));
  if (value && typeof value === "object") {
    const obj = Object.create(null);
    for (const [k, v] of Object.entries(value)) {
      if (!isSafePlistKey(k)) continue;
      obj[k] = sanitizeJsonValue(v, depth + 1);
    }
    return obj;
  }
  return value;
}

export function identityString(v) {
  if (typeof v !== "string") return "";
  const s = v.trim();
  if (!s) return "";
  if (/[\u0000-\u001f]/.test(s)) return "";
  return s.length > 256 ? s.slice(0, 256) : s;
}

/** Unique PayloadIdentifier for a newly added payload (profile.domain.UUID). */
export function makePayloadIdentifier(profileIdentifier, payloadType, uuid) {
  const profile = identityString(profileIdentifier) || "profile";
  const type = identityString(payloadType) || "payload";
  const id = identityString(uuid) || newUpperUUID();
  return `${profile}.${type}.${id}`;
}

export function parsePlistNode(node, depth = 0) {
  if (depth > MAX_PLIST_DEPTH) {
    throw new Error(
      `property list nesting exceeds ${MAX_PLIST_DEPTH} levels — file rejected.`,
    );
  }
  const tag = node.tagName;
  switch (tag) {
    case "true":
      return true;
    case "false":
      return false;
    case "integer":
      return parseInt(node.textContent, 10);
    case "real":
      return parseFloat(node.textContent);
    case "string":
      return node.textContent;
    case "date":
      return typedValue("<date>", node.textContent);
    case "data":
      return typedValue("<data>", node.textContent.replace(/\s+/g, ""));
    case "array": {
      const items = [];
      for (const child of node.children)
        items.push(parsePlistNode(child, depth + 1));
      return items;
    }
    case "dict": {
      // null-prototype map so attacker-controlled keys cannot touch Object.prototype
      const obj = Object.create(null);
      const children = Array.from(node.children);
      for (let i = 0; i < children.length; i++) {
        if (children[i].tagName !== "key") continue;
        const k = children[i].textContent;
        const v = children[i + 1];
        if (!v) break;
        if (isSafePlistKey(k)) obj[k] = parsePlistNode(v, depth + 1);
        i++;
      }
      return obj;
    }
  }
  return null;
}

// Unwrap typed values where the schema already says <data>/<date>, so form
// fields get plain strings; leave them wrapped everywhere else.
function unwrapTyped(value, keyDef) {
  if (isTyped(value))
    return keyDef?.type === value.$plistType ? value.value : value;
  if (Array.isArray(value)) {
    const item = keyDef?.type === "<array>" ? keyDef.subkeys?.[0] : undefined;
    return value.map(v => unwrapTyped(v, item));
  }
  if (value && typeof value === "object") {
    return unwrapDict(
      value,
      keyDef?.type === "<dictionary>" ? keyDef.subkeys : [],
    );
  }
  return value;
}

function unwrapDict(obj, subkeys) {
  const byKey = Object.create(null);
  for (const s of subkeys || []) {
    if (s.key) byKey[s.key] = s;
  }
  const out = Object.create(null);
  for (const [k, v] of Object.entries(obj)) {
    const def =
      (k !== "ANY" && hasOwn(byKey, k) && byKey[k]) || byKey.ANY || null;
    out[k] = unwrapTyped(v, def);
  }
  return out;
}

export function parseMobileconfig(xml, schemasData) {
  const text = String(xml || "");
  if (text.length > MAX_PLIST_CHARS) {
    throw new Error(
      `profile is too large (${Math.round(text.length / 1024 / 1024)} MiB) — limit is ${MAX_PLIST_CHARS / 1024 / 1024} MiB.`,
    );
  }
  if (text.trimStart().startsWith("bplist")) {
    throw new Error(
      "Binary .mobileconfig / plist is not supported — convert to XML first (plutil -convert xml1 <file>). Signed CMS-wrapped profiles must be unwrapped first.",
    );
  }
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error(
      "Invalid XML. Signed .mobileconfig files (CMS-wrapped) are not supported — please supply the unsigned profile.",
    );
  }
  const root = doc.querySelector("plist > dict");
  if (!root) throw new Error("Not a property list: missing <plist><dict>.");
  const data = parsePlistNode(root);
  if (!data || typeof data !== "object")
    throw new Error("Root dictionary could not be parsed.");

  const scopeRaw = identityString(data.PayloadScope);
  const meta = {
    displayName: identityString(data.PayloadDisplayName),
    identifier: identityString(data.PayloadIdentifier),
    organization:
      typeof data.PayloadOrganization === "string"
        ? data.PayloadOrganization
        : "",
    description:
      typeof data.PayloadDescription === "string"
        ? data.PayloadDescription
        : "",
    scope: scopeRaw === "User" || scopeRaw === "System" ? scopeRaw : "System",
    removalDisallowed: data.PayloadRemovalDisallowed === true,
    uuid: identityString(data.PayloadUUID) || newUpperUUID(),
  };

  const warnings = [];
  const unknownPayloadTypes = [];
  let rawPayloads = Array.isArray(data.PayloadContent)
    ? data.PayloadContent
    : [];
  if (rawPayloads.length > MAX_PAYLOADS) {
    warnings.push(
      `Only the first ${MAX_PAYLOADS} of ${rawPayloads.length} payloads were imported.`,
    );
    rawPayloads = rawPayloads.slice(0, MAX_PAYLOADS);
  }
  const payloads = [];
  const profiles = schemasData?.profiles || {};
  const seenIdentifiers = new Set();
  for (const entry of rawPayloads) {
    if (!entry || typeof entry !== "object") continue;
    const payloadType = entry.PayloadType;
    if (!payloadType) {
      warnings.push("Payload missing PayloadType — skipped.");
      continue;
    }
    if (!hasOwn(profiles, payloadType)) {
      warnings.push(`Unknown payload type "${payloadType}" — skipped.`);
      unknownPayloadTypes.push(payloadType);
      continue;
    }
    const values = unwrapDict(entry, profiles[payloadType].payloadkeys);
    delete values.PayloadType;
    delete values.PayloadVersion;
    delete values.PayloadUUID;
    delete values.PayloadIdentifier;
    const payloadUUID = identityString(entry.PayloadUUID) || newUpperUUID();
    let payloadIdentifier = identityString(entry.PayloadIdentifier);
    if (!payloadIdentifier) {
      payloadIdentifier = makePayloadIdentifier(
        meta.identifier,
        payloadType,
        payloadUUID,
      );
    }
    while (seenIdentifiers.has(payloadIdentifier)) {
      const previous = payloadIdentifier;
      payloadIdentifier = makePayloadIdentifier(
        meta.identifier,
        payloadType,
        newUpperUUID(),
      );
      warnings.push(
        `Duplicate PayloadIdentifier "${previous}" — using "${payloadIdentifier}" for ${payloadType}.`,
      );
    }
    seenIdentifiers.add(payloadIdentifier);
    payloads.push({
      id: crypto.randomUUID(),
      profileId: payloadType,
      payloadType,
      values,
      payloadUUID,
      payloadIdentifier,
    });
  }

  return { meta, payloads, warnings, unknownPayloadTypes };
}

export function parseDeclarationJSON(jsonString, schemasData) {
  const text = String(jsonString || "");
  if (text.length > MAX_PLIST_CHARS) {
    throw new Error(
      `declarations JSON is too large (${Math.round(text.length / 1024 / 1024)} MiB) — limit is ${MAX_PLIST_CHARS / 1024 / 1024} MiB.`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid JSON: ${e.message}`);
  }
  parsed = sanitizeJsonValue(parsed);
  let array = Array.isArray(parsed) ? parsed : [parsed];

  const typeToId = Object.create(null);
  for (const [key, schema] of Object.entries(schemasData.declarations || {})) {
    const t = schema?.payload?.declarationtype;
    if (t && isSafePlistKey(t)) typeToId[t] = key;
  }

  const warnings = [];
  if (array.length > MAX_PAYLOADS) {
    warnings.push(
      `Only the first ${MAX_PAYLOADS} of ${array.length} declarations were imported.`,
    );
    array = array.slice(0, MAX_PAYLOADS);
  }
  const declarations = [];
  for (const entry of array) {
    if (!entry || typeof entry !== "object") continue;
    const type = entry.Type;
    if (!type) {
      warnings.push("Declaration missing Type — skipped.");
      continue;
    }
    if (!hasOwn(typeToId, type)) {
      warnings.push(`Unknown declaration type "${type}" — skipped.`);
      continue;
    }
    const declId = typeToId[type];
    const payload =
      entry.Payload && typeof entry.Payload === "object" && !Array.isArray(entry.Payload)
        ? entry.Payload
        : Object.create(null);
    declarations.push({
      id: crypto.randomUUID(),
      declarationId: declId,
      identifier: identityString(entry.Identifier) || crypto.randomUUID(),
      serverToken: identityString(entry.ServerToken) || crypto.randomUUID(),
      values: payload,
    });
  }

  return { declarations, warnings };
}
