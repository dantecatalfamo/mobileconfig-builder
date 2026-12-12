import { useCallback, useState } from "react";
import { FieldLabel } from "./FieldLabel";
import { AnyEntries, FieldInput, keyIsSet, unsetKeyValue } from "./FormFields";
import { anyEntryKeys } from "../lib/validation";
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
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [showUnused, setShowUnused] = useState(true);
  const anyDef = payloadkeys?.find(k => k.key === "ANY");
  const namedKeys = (payloadkeys || []).filter(k => k.key !== "ANY");
  const knownKeys = [
    ...namedKeys.map(k => k.key),
    "PayloadDisplayName",
    "PayloadDescription",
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
          {description && <p className="payload-desc">{description}</p>}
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
            {namedKeys
              .filter(
                keyDef =>
                  showUnused ||
                  keyDef.presence === "required" ||
                  keyIsSet(keyDef, values[keyDef.key]),
              )
              .map(keyDef => {
                const isMissing = errors.includes(keyDef.title || keyDef.key);
                return (
                  <div
                    key={keyDef.key}
                    className={`field ${keyDef.presence === "required" ? "required-field" : ""} ${isMissing ? "field-missing" : ""}`}
                  >
                    <FieldLabel
                      title={keyDef.title}
                      keyName={keyDef.key}
                      description={keyDef.content}
                      required={keyDef.presence === "required"}
                      supportedOS={keyDef.supportedOS}
                      payloadSupportedOS={payloadSupportedOS}
                      defaultVal={keyDef.default}
                      onUnset={
                        keyDef.presence !== "required" &&
                        keyIsSet(keyDef, values[keyDef.key])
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
                    />
                  </div>
                );
              })}
            {anyDef &&
              (showUnused ||
                anyEntryKeys([], values, knownKeys).length > 0) && (
                <div className="field">
                  <FieldLabel
                    title={anyDef.title || "Additional keys"}
                    description={anyDef.content}
                  />
                  <AnyEntries
                    anyDef={anyDef}
                    knownKeys={knownKeys}
                    value={values}
                    onChange={onChange}
                    showErrors={showErrors}
                    payloadSupportedOS={payloadSupportedOS}
                    missing={
                      showErrors &&
                      anyDef.presence === "required" &&
                      !anyEntryKeys([], values, knownKeys).length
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
