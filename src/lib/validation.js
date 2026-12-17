const MAX_FORMAT_LEN = 200;

/** Drop hostile or invalid PFM/schema format strings before compiling a RegExp. */
export function safeFormatPattern(format) {
  if (format == null) return null;
  const s = String(format);
  if (!s || s.length > MAX_FORMAT_LEN) return null;
  if ((s.match(/[*+?]|\{\d+,?\d*\}/g) || []).length > 8) return null;
  if (/[*+?][*+?{]/.test(s)) return null;
  if (/\((?:[^()]*[+*?{][^()]*)\)[+*?{]/.test(s)) return null;
  if (/(?:\.\*){3,}|(?:\.\+){3,}/.test(s)) return null;
  // a*a*a*a*a* / a?a?a?a?a? — many quantified atoms in a row (ReDoS-ish).
  if (/([^|*+?{}()[\]\\\s][*+?]){5,}/.test(s)) return null;
  if (/\{\d{3,}/.test(s)) return null;
  try {
    // eslint-disable-next-line no-new
    new RegExp(s);
    return s;
  } catch {
    return null;
  }
}

export function safeFormatRegExp(format) {
  const s = safeFormatPattern(format);
  if (!s) return null;
  try {
    return new RegExp(s);
  } catch {
    return null;
  }
}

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

// PFM dependent-key rules (pfm_conditionals / pfm_exclude), sanitized by
// lib/pfm.js into { conditions: [{ target, domain?, rangeList?,
// nRangeList?, containsAny?, nContainsAny?, present?, valueEmpty? }] }.
// A rule fires when ALL its conditions match (AND); a rule list fires when
// ANY rule fires (OR). Targets resolve against the sibling values at the
// same level; dotted targets walk nested dicts. Conditions naming another
// domain can't be evaluated from this payload's values, so they never fire.
function resolveTarget(values, target) {
  let cur = values;
  for (const part of String(target).split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function scalarEq(a, b) {
  return String(a) === String(b);
}

function conditionMet(cond, values, domain) {
  if (cond.domain && cond.domain !== domain) return false;
  const v = resolveTarget(values, cond.target);
  const present = v !== undefined && v !== null && v !== "";
  if ("present" in cond && present !== cond.present) return false;
  if ("valueEmpty" in cond && isEmpty(v) !== cond.valueEmpty) return false;
  if (
    cond.rangeList &&
    !(present && cond.rangeList.some(x => scalarEq(x, v)))
  )
    return false;
  // n_range_list also matches an unset target (the documented way to say
  // "fires unless the target holds one of these values").
  if (cond.nRangeList && present && cond.nRangeList.some(x => scalarEq(x, v)))
    return false;
  const arr = Array.isArray(v) ? v : present ? [v] : [];
  if (
    cond.containsAny &&
    !arr.some(x => cond.containsAny.some(y => scalarEq(y, x)))
  )
    return false;
  if (
    cond.nContainsAny &&
    arr.some(x => cond.nContainsAny.some(y => scalarEq(y, x)))
  )
    return false;
  return true;
}

export function anyRuleMet(rules, values, domain) {
  if (!rules?.length) return false;
  return rules.some(
    r =>
      r?.conditions?.length > 0 &&
      r.conditions.every(c => conditionMet(c, values || {}, domain)),
  );
}

// A schema key is excluded from the export when the PFM says so
// unconditionally (pfm_excluded) or when an exclusion rule fires.
export function keyExcluded(keyDef, values, domain) {
  return (
    !!keyDef?.excludeAlways || anyRuleMet(keyDef?.excludes, values, domain)
  );
}

function collectMissing(keys, values, parentLabel, domain) {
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
            missing.push(...collectMissing(k.subkeys, values[e], e, domain));
      continue;
    }
    const v = values?.[k.key];
    const excluded = keyExcluded(k, values, domain);
    const conditionallyRequired =
      !excluded && anyRuleMet(k.conditionals, values, domain);
    if (
      !excluded &&
      (k.presence === "required" || conditionallyRequired) &&
      isEmpty(v)
    )
      missing.push(k.title || k.key);
    if (!excluded && k.type === "<dictionary>" && v != null && Array.isArray(k.subkeys))
      missing.push(...collectMissing(k.subkeys, v, k.title || k.key, domain));
    if (!excluded && k.type === "<array>" && Array.isArray(v) && k.subkeys?.length) {
      const itemSchema = k.subkeys[0];
      if (
        itemSchema?.type === "<dictionary>" &&
        Array.isArray(itemSchema.subkeys)
      ) {
        v.forEach((item, i) => {
          if (item != null && typeof item === "object" && !Array.isArray(item))
            missing.push(
              ...collectMissing(
                itemSchema.subkeys,
                item,
                `${k.title || k.key}[${i}]`,
                domain,
              ),
            );
        });
      }
    }
  }
  return missing;
}

// Soft schema constraints for set values: rangelist, numeric range, format.
function invalidConstraints(k, v, label) {
  const bad = [];
  if (isEmpty(v)) return bad;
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
  if (k.format && typeof v === "string") {
    const re = safeFormatRegExp(k.format);
    if (re && !re.test(v)) bad.push(`${label} (format)`);
  }
  return bad;
}

function collectInvalidNested(k, v, domain) {
  const bad = [];
  if (k.type === "<dictionary>" && v != null && Array.isArray(k.subkeys))
    bad.push(...collectInvalid(k.subkeys, v, domain));
  if (k.type === "<array>" && Array.isArray(v) && k.subkeys?.length) {
    const itemSchema = k.subkeys[0];
    if (
      itemSchema?.type === "<dictionary>" &&
      Array.isArray(itemSchema.subkeys)
    ) {
      for (const item of v) {
        if (item != null && typeof item === "object" && !Array.isArray(item))
          bad.push(...collectInvalid(itemSchema.subkeys, item, domain));
      }
    } else if (itemSchema) {
      v.forEach((item, i) => {
        if (!isEmpty(item))
          bad.push(
            ...invalidConstraints(
              itemSchema,
              item,
              `${k.title || k.key || "item"}[${i}]`,
            ),
          );
      });
    }
  }
  return bad;
}

function collectInvalid(keys, values, domain) {
  const bad = [];
  for (const k of keys || []) {
    if (!k.key) continue;
    if (k.key === "ANY") {
      const entries = anyEntryKeys(keys, values);
      for (const e of entries) {
        const v = values?.[e];
        if (isEmpty(v)) continue;
        bad.push(...invalidConstraints(k, v, e));
        bad.push(...collectInvalidNested(k, v, domain));
      }
      continue;
    }
    if (keyExcluded(k, values, domain)) continue;
    const v = values?.[k.key];
    if (isEmpty(v)) continue;
    bad.push(...invalidConstraints(k, v, k.title || k.key));
    bad.push(...collectInvalidNested(k, v, domain));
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
      ...collectMissing(keys, p.values, undefined, p.profileId),
      ...collectInvalid(keys, p.values, p.profileId),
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
    if (!d.serverToken?.trim()) errs.push("Server Token is required");
    errs.push(
      ...collectMissing(keys, d.values, undefined, d.declarationId),
      ...collectInvalid(keys, d.values, d.declarationId),
    );
    if (errs.length) errors[d.id] = errs;
  }
  return errors;
}
