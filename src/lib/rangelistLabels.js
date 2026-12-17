/**
 * Human labels for schema rangelist options.
 *
 * Apple device-management YAML only puts enum values in `rangelist` and
 * documents names in markdown `content` (`- \`0\`: None` or `- \`0\` - Always: …`).
 * PFM manifests may supply a parallel `pfm_range_list_titles` array, mapped to
 * `rangelistTitles` by pfm.js.
 */

/** @returns {Record<string, string>} */
export function labelsFromContent(content) {
  const map = Object.create(null);
  if (typeof content !== "string" || !content) return map;
  // Bullet lines: - `0`: None   or   - `0` - Always: …
  const re =
    /^[ \t]*[-*][ \t]*[`'"]([^`'"]+)[`'"][ \t]*[:：—–-][ \t]*(.+)$/gm;
  let m;
  while ((m = re.exec(content)) !== null) {
    const key = m[1].trim();
    let label = m[2].trim().replace(/\s+/g, " ");
    label = label.replace(/\.$/, "");
    if (key && label) map[key] = label;
  }
  return map;
}

/** Display string for one rangelist option (label when known, else raw value). */
export function rangelistOptionLabel(keyDef, opt) {
  const key = String(opt);
  const titles = keyDef?.rangelistTitles;
  if (Array.isArray(titles) && Array.isArray(keyDef?.rangelist)) {
    const i = keyDef.rangelist.findIndex(v => String(v) === key);
    if (i >= 0 && titles[i] != null) {
      const t = String(titles[i]).trim();
      if (t) return t;
    }
  }
  const fromContent = labelsFromContent(keyDef?.content);
  if (fromContent[key]) return fromContent[key];
  return key;
}
