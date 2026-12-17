// Shared secret-key heuristics for form masking and preview redaction.

const SECRET_KEY_RE =
  /password|passphrase|passcode|sharedsecret|preshared|passwd|\bpsk\b|secret$|token$|privatekey|\bpin\b|\bchallenge\b|identity(?:certificate|data|key|password|p12|pkcs)/i;

// Policy / UI flags and non-secret lists that contain "password" in the name.
const SECRET_EXCLUDE_RE =
  /autofill|allowpassword|force.*password|askforpassword|dontallow|disable.*password|passwordsharing|passwordproximity|passwordchange|passwordreset|passwordpolicy|passwordentry|synclocalpassword|outgoingpasswordsame|authenticationmethod|passwordsitem|^passwords$|safaripasswordautofill/i;

export function isSecretKeyName(key = "", title = "") {
  const name = `${key} ${title}`.trim();
  if (!name) return false;
  if (SECRET_EXCLUDE_RE.test(name.replace(/\s+/g, ""))) return false;
  return SECRET_KEY_RE.test(name);
}

function redactSecretValue(v) {
  if (v == null) return v;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean")
    return "••••••••";
  if (Array.isArray(v) && v.every(x => x == null || typeof x !== "object"))
    return v.map(x => (x == null ? x : "••••••••"));
  return "••••••••";
}

function isCertDataBlob(v) {
  // Plist-typed <data> only — a JSON string named PayloadContent is often
  // a filename or nested payload, not a PKCS12 blob.
  return !!(v && typeof v === "object" && v.$plistType === "<data>");
}

function redactJsonValue(value) {
  if (Array.isArray(value)) return value.map(redactJsonValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isSecretKeyName(k)) out[k] = redactSecretValue(v);
      else if (k === "PayloadContent" && isCertDataBlob(v))
        out[k] = "••••••••";
      else if (
        k === "PayloadContent" &&
        Array.isArray(v) &&
        v.length &&
        v.every(x => typeof x === "string" || isCertDataBlob(x))
      )
        out[k] = v.map(() => "••••••••");
      else out[k] = redactJsonValue(v);
    }
    return out;
  }
  return value;
}

/** Redact secret string values in a DDM JSON preview (export stays intact). */
export function redactJsonSecrets(jsonText) {
  try {
    return JSON.stringify(redactJsonValue(JSON.parse(String(jsonText || ""))), null, 2);
  } catch {
    return String(jsonText || "");
  }
}

const CERT_DATA_KEYS =
  /^(PayloadContent|PayloadCertificate|IdentityData|IdentityCertificate)$/i;

/** Redact secret string/data values in a plist XML preview (export stays intact). */
export function redactPlistSecrets(xml) {
  const text = String(xml || "");
  // <key>Name</key> then optional whitespace then <string>…</string> or <data>…</data>
  let out = text.replace(
    /<key>([^<]+)<\/key>(\s*)<(string|data)>([\s\S]*?)<\/\3>/gi,
    (full, key, ws, tag, _val) => {
      if (isSecretKeyName(key))
        return `<key>${key}</key>${ws}<${tag}>••••••••</${tag}>`;
      if (tag.toLowerCase() === "data" && CERT_DATA_KEYS.test(String(key).trim()))
        return `<key>${key}</key>${ws}<${tag}>••••••••</${tag}>`;
      return full;
    },
  );
  // PEM / identity arrays: <key>PayloadContent</key><array><data>…</data>…
  out = out.replace(
    /<key>PayloadContent<\/key>(\s*)<array>([\s\S]*?)<\/array>/gi,
    (full, ws, inner) => {
      if (/<dict/i.test(inner) || !/<data>/i.test(inner)) return full;
      const redacted = inner.replace(
        /<data>[\s\S]*?<\/data>/gi,
        "<data>••••••••</data>",
      );
      return `<key>PayloadContent</key>${ws}<array>${redacted}</array>`;
    },
  );
  return out;
}
