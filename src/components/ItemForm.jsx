import { useCallback, useState } from "react";
import { FieldLabel } from "./FieldLabel";
import {
  AnyEntries,
  FieldInput,
  anyMapSummary,
  keyCanUnset,
  keyIsSet,
  unsetKeyValue,
} from "./FormFields";
import { keyFamilyBreakLabel } from "../lib/anyDictLabels";
import { anyEntryKeys, anyRuleMet, keyExcluded } from "../lib/validation";
import { OsSupportTable } from "./OsSupportTable";

export function ItemForm({
  title,
  badge,
  description,
  payloadkeys,
  values,
  onChange,
  onRemove,
  errors,
  showErrors,
  payloadSupportedOS,
  keyGroups,
  documentationUrl,
  domain,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [showUnused, setShowUnused] = useState(true);
  const [groupOpen, setGroupOpen] = useState({});
  const anyDef = payloadkeys?.find(k => k.key === "ANY");
  const namedKeys = (payloadkeys || []).filter(k => k.key !== "ANY");
  const knownKeys = [
    ...namedKeys.map(k => k.key),
    "PayloadDisplayName",
    "PayloadDescription",
    "PayloadUUID",
    "PayloadIdentifier",
    "PayloadType",
    "PayloadVersion",
  ];
  const handleChange = useCallback(
    (key, val) => onChange({ ...values, [key]: val }),
    [values, onChange],
  );
  const handleUnset = useCallback(
    keyDef => onChange(unsetKeyValue(values, keyDef)),
    [values, onChange],
  );
  const unusedCount = namedKeys.filter(
    k => k.presence !== "required" && !keyIsSet(k, values[k.key]),
  ).length;
  const anyEntries = anyEntryKeys([], values, knownKeys);
  // Hidden keys (PFM pfm_hidden) stay out of the way until they hold a
  // value or are required; everything else follows the Hide-unused toggle.
  // Empty optional dicts ({}) stay visible so Unset can collapse them.
  const isVisibleKey = k =>
    keyIsSet(k, values[k.key]) ||
    keyCanUnset(k, values[k.key]) ||
    k.presence === "required" ||
    (showUnused && !k.hidden);
  // Segment groups (PFM pfm_segments): the first group claiming a key
  // wins, and keys keep manifest order inside each section. Sections
  // default open per payloadHasValues below.
  const assignedGroup = new Map();
  (keyGroups || []).forEach((g, gi) => {
    for (const kn of g.keys || [])
      if (!assignedGroup.has(kn)) assignedGroup.set(kn, gi);
  });
  const sections = (keyGroups || [])
    .map((g, gi) => ({
      gi,
      title: g.title,
      keys: namedKeys.filter(
        k => assignedGroup.get(k.key) === gi && isVisibleKey(k),
      ),
      allKeys: namedKeys.filter(k => assignedGroup.get(k.key) === gi),
    }))
    .filter(s => s.keys.length);
  const ungroupedKeys = namedKeys.filter(
    k => !assignedGroup.has(k.key) && isVisibleKey(k),
  );
  // Payloads with any configured values (e.g. imported profiles) open
  // with every section expanded; otherwise only the first section and
  // sections with missing required keys open.
  const payloadHasValues = namedKeys.some(k => keyIsSet(k, values[k.key]));
  const sectionHasContent = s =>
    s.gi === 0 ||
    payloadHasValues ||
    s.allKeys.some(k => errors.includes(k.title || k.key));
  const isSectionOpen = s =>
    groupOpen[s.gi] !== undefined ? groupOpen[s.gi] : sectionHasContent(s);

  const renderKeyField = (keyDef, prevKeyDef) => {
    const isMissing = errors.includes(keyDef.title || keyDef.key);
    const excluded = keyExcluded(keyDef, values, domain);
    const required =
      !excluded &&
      (keyDef.presence === "required" ||
        anyRuleMet(keyDef.conditionals, values, domain));
    const breakLabel = keyFamilyBreakLabel(prevKeyDef?.key, keyDef.key);
    const summary = anyMapSummary(keyDef, values[keyDef.key]);
    return (
      <div key={keyDef.key}>
        {breakLabel && (
          <div className="field-family-break" role="separator">
            <span className="field-family-break-label">{breakLabel}</span>
          </div>
        )}
        <div
          className={`field ${required ? "required-field" : ""} ${isMissing ? "field-missing" : ""} ${excluded ? "field-excluded" : ""}`}
          style={
            keyDef.indent
              ? { marginLeft: `${keyDef.indent * 28}px` }
              : undefined
          }
          data-tip={
            excluded
              ? "Excluded from the exported profile while its manifest condition is met. Change the related key to include it again."
              : undefined
          }
        >
          <FieldLabel
            title={keyDef.title}
            keyName={keyDef.key}
            description={keyDef.content}
            required={required}
            supportedOS={keyDef.supportedOS}
            payloadSupportedOS={payloadSupportedOS}
            defaultVal={keyDef.default}
            documentationUrl={keyDef.documentationUrl}
            summary={summary || undefined}
            onUnset={
              keyCanUnset(keyDef, values[keyDef.key])
                ? () => handleUnset(keyDef)
                : undefined
            }
          />
          <FieldInput
            keyDef={keyDef}
            value={values[keyDef.key]}
            onChange={v => handleChange(keyDef.key, v)}
            showErrors={showErrors}
            payloadSupportedOS={payloadSupportedOS}
            domain={domain}
          />
        </div>
      </div>
    );
  };

  return (
    <div className={`payload-form ${errors.length > 0 ? "has-errors" : ""}`}>
      <div
        className="payload-form-header"
        onClick={() => setCollapsed(s => !s)}
        style={{ cursor: "pointer" }}
      >
        <div>
          <span className="payload-collapse-arrow">
            {collapsed ? "▶" : "▼"}
          </span>
          <span className="payload-type-badge">{badge}</span>
          {title && <span className="payload-title">{title}</span>}
        </div>
        <div className="payload-form-header-right">
          {errors.length > 0 && (
            <span className="payload-error-count">
              {errors.length} required field{errors.length !== 1 ? "s" : ""}{" "}
              missing
            </span>
          )}
          {namedKeys.length > 0 && (
            <button
              className="show-unused-btn"
              onClick={e => {
                e.stopPropagation();
                setShowUnused(s => !s);
              }}
              data-tip="Hide keys with no value set, or show every key including unset ones."
            >
              {showUnused ? "Hide unused" : `Show unused (${unusedCount})`}
            </button>
          )}
          {sections.length > 1 && (
            <button
              className="show-unused-btn"
              onClick={e => {
                e.stopPropagation();
                const expand = !sections.every(isSectionOpen);
                setGroupOpen(
                  Object.fromEntries(
                    (keyGroups || []).map((_, gi) => [gi, expand]),
                  ),
                );
              }}
              data-tip="Expand or collapse all key groups in this payload."
            >
              {sections.every(isSectionOpen) ? "Collapse all" : "Expand all"}
            </button>
          )}
          <button
            className="rm-payload-btn"
            onClick={e => {
              e.stopPropagation();
              onRemove();
            }}
            data-tip="Remove this payload from the profile."
            data-tip-align="end"
          >
            Remove
          </button>
        </div>
      </div>
      {!collapsed && (
        <>
          {(description || documentationUrl) && (
            <p className="payload-desc">
              {description}
              {documentationUrl && (
                <>
                  {description ? " " : ""}
                  <a
                    className="payload-doc-link"
                    href={documentationUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Documentation ↗
                  </a>
                </>
              )}
            </p>
          )}
          <OsSupportTable
            payloadSupportedOS={payloadSupportedOS}
            payloadkeys={payloadkeys}
          />
          {errors.length > 0 && (
            <div className="payload-errors">
              <span className="payload-errors-label">Required:</span>
              {errors.map(e => (
                <span key={e} className="payload-error-tag">
                  {e}
                </span>
              ))}
            </div>
          )}
          <div className="fields">
            <div className="field">
              <FieldLabel
                title="Display Name"
                keyName="PayloadDisplayName"
                description="A human-readable name shown for this individual payload in Settings. Optional — distinct from the profile-level Display Name."
                onUnset={
                  values.PayloadDisplayName
                    ? () => handleUnset({ key: "PayloadDisplayName" })
                    : undefined
                }
              />
              <input
                type="text"
                value={values.PayloadDisplayName ?? ""}
                onChange={e =>
                  handleChange("PayloadDisplayName", e.target.value)
                }
                placeholder={title || "Payload display name"}
              />
            </div>
            <div className="field">
              <FieldLabel
                title="Description"
                keyName="PayloadDescription"
                description="A short description of this individual payload. Optional — distinct from the profile-level Description."
                onUnset={
                  values.PayloadDescription
                    ? () => handleUnset({ key: "PayloadDescription" })
                    : undefined
                }
              />
              <input
                type="text"
                value={values.PayloadDescription ?? ""}
                onChange={e =>
                  handleChange("PayloadDescription", e.target.value)
                }
                placeholder="Payload description"
              />
            </div>
            {!payloadkeys?.length && (
              <p className="no-keys">No configurable keys for this payload.</p>
            )}
            {sections.map(s => {
              const open = isSectionOpen(s);
              const setCount = s.allKeys.filter(k =>
                keyIsSet(k, values[k.key]),
              ).length;
              return (
                <div className="key-group" key={s.gi}>
                  <button
                    type="button"
                    className="key-group-header"
                    onClick={() =>
                      setGroupOpen(o => ({ ...o, [s.gi]: !open }))
                    }
                    data-tip="Show or hide this group of keys."
                  >
                    <span className="key-group-arrow">
                      {open ? "▼" : "▶"}
                    </span>
                    <span className="key-group-title">{s.title}</span>
                    {setCount > 0 && (
                      <span className="key-group-count">{setCount} set</span>
                    )}
                  </button>
                  {open && (
                    <div className="key-group-fields">
                      {s.keys.map((k, i) =>
                        renderKeyField(k, i > 0 ? s.keys[i - 1] : null),
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {ungroupedKeys.map((k, i) =>
              renderKeyField(k, i > 0 ? ungroupedKeys[i - 1] : null),
            )}
            {anyDef &&
              (anyEntries.length > 0 || (showUnused && !anyDef.hidden)) && (
                <div className="field">
                <FieldLabel
                  title={anyDef.title || "Additional keys"}
                  description={anyDef.content}
                  documentationUrl={anyDef.documentationUrl}
                />
                <AnyEntries
                  anyDef={anyDef}
                  knownKeys={knownKeys}
                  value={values}
                  onChange={onChange}
                  showErrors={showErrors}
                  payloadSupportedOS={payloadSupportedOS}
                  domain={domain}
                  missing={
                    showErrors &&
                    anyDef.presence === "required" &&
                    !anyEntries.length
                  }
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
