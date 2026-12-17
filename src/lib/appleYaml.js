// Shared Apple device-management YAML → builder catalog conversion.
// Used by scripts/update-schemas.js (Node) and the in-session GitHub fetch.

/**
 * Break YAML anchor shared-reference cycles by always producing a fresh clone
 * for every node. Uses a call-stack WeakSet: objects currently being visited
 * are in the set; after cloning all children we remove them, so sibling
 * branches get a full copy.
 *
 * When a cycle is detected, rather than immediately returning null, we re-enter
 * with a fresh stack (up to maxRecursion times). This unrolls the cycle by one
 * extra level, so back-referenced subkey definitions are populated one level
 * deeper before finally terminating with null.
 */
export function deref(obj, maxRecursion = 1) {
  function walk(o, stack, depth) {
    if (o === null || typeof o !== "object") return o;
    if (stack.has(o)) {
      if (depth < maxRecursion) return walk(o, new WeakSet(), depth + 1);
      return null;
    }
    stack.add(o);
    const result = Array.isArray(o)
      ? o.map(v => walk(v, stack, depth))
      : Object.fromEntries(
          Object.entries(o).map(([k, v]) => [k, walk(v, stack, depth)]),
        );
    stack.delete(o);
    return result;
  }
  return walk(obj, new WeakSet(), 0);
}

export function ingestParsedYaml(data) {
  if (!data || !data.payload || !data.payloadkeys) return null;
  const clean = deref(data);
  JSON.stringify(clean);
  return clean;
}

function findKey(payloadkeys, key) {
  return (payloadkeys || []).find(k => k.key === key) || null;
}

const AE_RECEIVER_KEYS = new Set([
  "AEReceiverIdentifier",
  "AEReceiverIdentifierType",
  "AEReceiverCodeRequirement",
]);

const AUTH_STANDARD_USER = "AllowStandardUserToSetSystemService";
const AUTH_STANDARD_USER_SERVICES = new Set([
  "ListenEvent",
  "ScreenCapture",
]);

export function applyLocalPatches(profiles) {
  const scep = profiles["com.apple.security.scep"];
  if (scep) {
    const content = findKey(scep.payloadkeys, "PayloadContent");
    if (content?.subkeys) {
      if (!findKey(content.subkeys, "ExtendedKeyUsage")) {
        const ekuField = {
          key: "ExtendedKeyUsage",
          title: "Extended Key Usage",
          type: "<array>",
          presence: "optional",
          content:
            "An array of OID strings the device requests as the certificate's extended key usages (e.g. `1.3.6.1.5.5.7.3.2` for TLS client auth). Local override — not in Apple's upstream SCEP YAML.",
          subkeys: [{ key: "OID", title: "OID", type: "<string>" }],
        };
        const after = content.subkeys.findIndex(k => k.key === "Key Usage");
        if (after >= 0) content.subkeys.splice(after + 1, 0, ekuField);
        else content.subkeys.push(ekuField);
      }

      const san = findKey(content.subkeys, "SubjectAltName");
      if (san?.subkeys) {
        for (const sk of san.subkeys) {
          if (sk.type === "<string>") {
            const origTitle = sk.title;
            const origKey = sk.key;
            const origContent = sk.content;
            sk.type = "<array>";
            sk.content = origContent
              ? `${origContent} Accepts one or more values.`
              : "Accepts one or more values.";
            sk.subkeys = [
              { key: origKey, title: origTitle, type: "<string>" },
            ];
          }
        }
      }
    }
  }

  const pppc = profiles["com.apple.TCC.configuration-profile-policy"];
  const services = findKey(pppc?.payloadkeys, "Services");
  for (const service of services?.subkeys || []) {
    const identity = findKey(service?.subkeys, "IdentityDict");
    if (!identity?.subkeys) continue;
    if (service?.key !== "AppleEvents") {
      identity.subkeys = identity.subkeys.filter(
        sk => !AE_RECEIVER_KEYS.has(sk.key),
      );
    }
    if (!AUTH_STANDARD_USER_SERVICES.has(service?.key)) {
      const auth = findKey(identity.subkeys, "Authorization");
      if (Array.isArray(auth?.rangelist)) {
        auth.rangelist = auth.rangelist.filter(v => v !== AUTH_STANDARD_USER);
      }
    }
  }
}

export function yamlDocsToBundle({
  profiles,
  declarations,
  common,
  topLevel,
  declarationBase,
  appleLicense = "",
  appleOSVersion,
}) {
  applyLocalPatches(profiles);
  return {
    _meta: {
      generatedAt: new Date().toISOString(),
      profileCount: Object.keys(profiles).length,
      declarationCount: Object.keys(declarations).length,
      source: "https://github.com/apple/device-management",
      ...(appleOSVersion ? { appleOSVersion } : {}),
    },
    _appleLicense: appleLicense,
    commonPayloadKeys: deref(common?.payloadkeys ?? []),
    topLevel: deref(topLevel?.payloadkeys ?? []),
    declarationBase: deref(declarationBase?.payloadkeys ?? []),
    profiles,
    declarations,
  };
}
