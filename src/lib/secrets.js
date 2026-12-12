// Shared secret-key heuristics for form masking and preview redaction.

const SECRET_KEY_RE =
  /password|passphrase|passcode|sharedsecret|preshared|passwd|\bpsk\b|secret$|token$/i;

// Policy / UI flags and non-secret lists that contain "password" in the name.
const SECRET_EXCLUDE_RE =
  /autofill|allowpassword|force.*password|askforpassword|dontallow|disable.*password|passwordsharing|passwordproximity|passwordchange|passwordreset|passwordpolicy|passwordentry|synclocalpassword|outgoingpasswordsame|authenticationmethod|passwordsitem|^passwords$|safaripasswordautofill/i;

export function isSecretKeyName(key = "", title = "") {
  const name = `${key} ${title}`.trim();
  if (!name) return false;
  if (SECRET_EXCLUDE_RE.test(name.replace(/\s+/g, ""))) return false;
  return SECRET_KEY_RE.test(name);
}

/** Redact secret string/data values in a plist XML preview (export stays intact). */
export function redactPlistSecrets(xml) {
  const text = String(xml || "");
  // <key>Name</key> then optional whitespace then <string>…</string> or <data>…</data>
  return text.replace(
    /<key>([^<]+)<\/key>(\s*)<(string|data)>([\s\S]*?)<\/\3>/gi,
    (full, key, ws, tag, _val) => {
      if (!isSecretKeyName(key)) return full;
      return `<key>${key}</key>${ws}<${tag}>••••••••</${tag}>`;
    },
  );
}
