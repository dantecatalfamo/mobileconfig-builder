export function isEmpty(v) {
  return (
    v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)
  );
}

// Keys of a dict value that aren't named in the schema, i.e. the entries
// matched by a wildcard ANY sub-key.
export function anyEntryKeys(keys, values, extraKnown = []) {
  const known = new Set([...(keys || []).map(k => k.key), ...extraKnown]);
  return Object.keys(values || {}).filter(k => !known.has(k));
}

function collectMissing(keys, values, parentLabel) {
  const missing = [];
  for (const k of keys || []) {
    if (!k.key) continue;
    if (k.key === "ANY") {
      // ANY matches any number of arbitrarily-named entries; "required"
      // means at least one.
      const entries = anyEntryKeys(keys, values);
      if (k.presence === "required" && !entries.length)
        missing.push(k.title || parentLabel || "At least one entry");
      if (k.type === "<dictionary>" && Array.isArray(k.subkeys))
        for (const e of entries)
          if (values[e] != null)
            missing.push(...collectMissing(k.subkeys, values[e], e));
      continue;
    }
    const v = values?.[k.key];
    if (k.presence === "required" && isEmpty(v)) missing.push(k.title || k.key);
    if (k.type === "<dictionary>" && v != null && Array.isArray(k.subkeys))
      missing.push(...collectMissing(k.subkeys, v, k.title || k.key));
  }
  return missing;
}

// Soft schema constraints for set values: rangelist, numeric range, format.
function collectInvalid(keys, values) {
  const bad = [];
  for (const k of keys || []) {
    if (!k.key || k.key === "ANY") continue;
    const v = values?.[k.key];
    if (isEmpty(v)) continue;
    const label = k.title || k.key;
    if (Array.isArray(k.rangelist) && k.rangelist.length) {
      const allowed = new Set(k.rangelist.map(String));
      if (typeof v !== "object" && !allowed.has(String(v)))
        bad.push(`${label} (not in allowed list)`);
    }
    if (
      k.range &&
      (k.type === "<integer>" || k.type === "<real>") &&
      typeof v !== "object"
    ) {
      const n = Number(v);
      if (!Number.isNaN(n)) {
        if (typeof k.range.min === "number" && n < k.range.min)
          bad.push(`${label} (below minimum ${k.range.min})`);
        if (typeof k.range.max === "number" && n > k.range.max)
          bad.push(`${label} (above maximum ${k.range.max})`);
      }
    }
    if (k.format && typeof v === "string" && String(k.format).length <= 200) {
      try {
        if (!new RegExp(k.format).test(v)) bad.push(`${label} (format)`);
      } catch {
        // Ignore invalid format patterns from a bad schema/PFM.
      }
    }
    if (k.type === "<dictionary>" && v != null && Array.isArray(k.subkeys))
      bad.push(...collectInvalid(k.subkeys, v));
  }
  return bad;
}

export function validateMDM(schemasData, meta, payloads) {
  const metaErrors = [];
  if (!meta.displayName?.trim()) metaErrors.push("Display Name is required");
  if (!meta.identifier?.trim()) metaErrors.push("Identifier is required");
  const payloadErrors = {};
  for (const p of payloads) {
    const keys = schemasData.profiles[p.profileId]?.payloadkeys;
    const errs = [
      ...collectMissing(keys, p.values),
      ...collectInvalid(keys, p.values),
    ];
    if (errs.length) payloadErrors[p.id] = errs;
  }
  return { metaErrors, payloadErrors };
}

export function validateDeclarative(schemasData, declarations) {
  const errors = {};
  for (const d of declarations) {
    const keys = schemasData.declarations[d.declarationId]?.payloadkeys;
    const errs = [];
    if (!d.identifier?.trim()) errs.push("Identifier is required");
    errs.push(
      ...collectMissing(keys, d.values),
      ...collectInvalid(keys, d.values),
    );
    if (errs.length) errors[d.id] = errs;
  }
  return errors;
}
