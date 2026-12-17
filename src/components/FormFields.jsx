import { useEffect, useRef, useState } from "react";
import {
  isEmpty,
  anyEntryKeys,
  anyRuleMet,
  keyExcluded,
  safeFormatPattern,
} from "../lib/validation";
import { hasOwn, isSafePlistKey } from "../lib/parse";
import { FieldLabel } from "./FieldLabel";
import { isTyped } from "../lib/plistValue";
import { isSecretKeyName } from "../lib/secrets";
import { rangelistOptionLabel } from "../lib/rangelistLabels";
import {
  anyMapSummary,
  defaultAnyKeyName,
  humanizeSchemaNoun,
  inferAnyEntryNoun,
  inferAnyKeyLabel,
  inferAnyStringValueLabel,
  inferRangelistFromContent,
} from "../lib/anyDictLabels";

export { anyMapSummary };

const TYPE_MAP = {
  "<string>": "text",
  "<integer>": "number",
  "<real>": "number",
  "<boolean>": "checkbox",
  "<date>": "date",
  "<data>": "textarea",
  "<dictionary>": "dict",
  "<array>": "array",
};
export const getInputType = kd => TYPE_MAP[kd.type || "<string>"] || "text";

export function isSecretKey(keyDef) {
  return isSecretKeyName(keyDef?.key || "", keyDef?.title || "");
}

function SecretTextInput({
  value,
  onChange,
  inputType = "text",
  min,
  max,
  pattern,
  rows,
  multiline = false,
}) {
  const [revealed, setRevealed] = useState(false);
  const toggle = (
    <button
      type="button"
      className="reveal-btn"
      onClick={() => setRevealed(r => !r)}
      data-tip={revealed ? "Hide this secret value." : "Show this secret value."}
      aria-pressed={revealed}
      aria-label={revealed ? "Hide value" : "Reveal value"}
    >
      {revealed ? "Hide" : "Reveal"}
    </button>
  );
  if (multiline) {
    return (
      <div className="secret-field">
        <textarea
          value={value ?? ""}
          onChange={e => onChange(e.target.value)}
          rows={rows || 3}
          autoComplete="off"
          spellCheck={false}
          className={revealed ? undefined : "secret-masked"}
          style={revealed ? undefined : { WebkitTextSecurity: "disc" }}
        />
        {toggle}
      </div>
    );
  }
  return (
    <div className="secret-field">
      <input
        type={revealed ? inputType : "password"}
        value={value ?? ""}
        autoComplete="off"
        spellCheck={false}
        onChange={e =>
          onChange(
            inputType === "number" ? Number(e.target.value) : e.target.value,
          )
        }
        min={min}
        max={max}
        pattern={pattern}
      />
      {toggle}
    </div>
  );
}

// Whether a value differs from the key's default (i.e. the key is "set" and
// will be written to the exported profile). Mirrors the omission rules in
// lib/plist.js entryLines.
function isDefaultValue(value, def) {
  if (typeof def === "boolean") return value === def || value === String(def);
  // eslint-disable-next-line eqeqeq
  return value == def;
}

export function keyIsSet(keyDef, value) {
  if (value === undefined || value === null || value === "") return false;
  if (keyDef?.default !== undefined && isDefaultValue(value, keyDef.default))
    return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

/** Show Unset for set values, empty optional dicts ({}), and empty arrays. */
export function keyCanUnset(keyDef, value) {
  if (keyDef?.presence === "required") return false;
  if (keyIsSet(keyDef, value)) return true;
  if (
    keyDef?.type === "<dictionary>" &&
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value)
  )
    return true;
  return keyDef?.type === "<array>" && Array.isArray(value);
}

// Reset a key to its schema default — or remove it entirely when it has no
// default — so the exported profile carries no key at all.
export function unsetKeyValue(values, keyDef) {
  const next = { ...values };
  if (keyDef?.default !== undefined) next[keyDef.key] = keyDef.default;
  else delete next[keyDef.key];
  return next;
}

/** Short label for a collapsed array-of-dict row (PPPC IdentityDict, etc.). */
function dictItemSummary(item, itemSchema) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return "";
  const parts = [];
  const idKeys = [
    "Identifier",
    "BundleIdentifier",
    "Name",
    "PayloadDisplayName",
    "Title",
    "SSID_STR",
    "UserName",
    "AccountDescription",
    "Label",
  ];
  for (const k of idKeys) {
    const v = item[k];
    if (v != null && v !== "" && typeof v !== "object") {
      parts.push(String(v));
      break;
    }
  }
  if (item.Authorization != null && item.Authorization !== "")
    parts.push(String(item.Authorization));
  else if (item.Allowed === true || item.Allowed === "true") parts.push("Allow");
  else if (item.Allowed === false || item.Allowed === "false")
    parts.push("Deny");
  if (!parts.length && itemSchema?.subkeys) {
    for (const sk of itemSchema.subkeys) {
      const v = item[sk.key];
      if (v == null || v === "" || typeof v === "object") continue;
      parts.push(String(v));
      if (parts.length >= 2) break;
    }
  }
  return parts.join(" · ");
}

function dictItemHasValues(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  return Object.values(item).some(v => v != null && v !== "");
}

function ArrayDictItem({
  itemSchema,
  value,
  onChange,
  onRemove,
  showErrors,
  payloadSupportedOS,
  domain,
}) {
  const [open, setOpen] = useState(() => !dictItemHasValues(value));
  const missingRequired =
    !!showErrors &&
    (itemSchema?.subkeys || []).some(sk => {
      if (keyExcluded(sk, value, domain)) return false;
      const required =
        sk.presence === "required" ||
        anyRuleMet(sk.conditionals, value, domain);
      return required && isEmpty(value?.[sk.key]);
    });
  // Expand when validation first reports missing required keys, but still
  // let the user collapse the row afterward.
  useEffect(() => {
    if (missingRequired) setOpen(true);
  }, [missingRequired]);
  const expanded = open;
  const title = itemSchema?.title || itemSchema?.key || "Item";
  const summary = dictItemSummary(value, itemSchema) || `New ${title}`;

  return (
    <div className={`array-dict-item${expanded ? "" : " is-collapsed"}`}>
      <div
        className="array-dict-header"
        onClick={() => setOpen(s => !s)}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen(s => !s);
          }
        }}
      >
        <span className="array-dict-collapse-arrow">
          {expanded ? "▼" : "▶"}
        </span>
        <span className="array-dict-summary" title={summary}>
          <span className="array-dict-summary-title">{title}</span>
          <span className="array-dict-summary-detail">{summary}</span>
        </span>
        <button
          type="button"
          className="rm-btn"
          onClick={e => {
            e.stopPropagation();
            onRemove();
          }}
          data-tip="Remove this item."
        >
          ×
        </button>
      </div>
      {expanded && (
        <div className="array-dict-body">
          <DictField
            keyDef={itemSchema}
            value={value}
            onChange={onChange}
            showErrors={showErrors}
            payloadSupportedOS={payloadSupportedOS}
            domain={domain}
          />
        </div>
      )}
    </div>
  );
}

let arrayRowSeq = 0;
const nextArrayRowId = () => `row-${++arrayRowSeq}`;

export function ArrayField({
  keyDef,
  value = [],
  onChange,
  showErrors,
  payloadSupportedOS,
  domain,
}) {
  const idsRef = useRef([]);
  if (keyDef.subkeys === null) {
    return (
      <span className="dict-empty">
        <em>Nested items not configurable (recursive schema)</em>
      </span>
    );
  }
  // Be tolerant of imported scalars where the schema expects an array (Apple
  // SAN keys, for example, accept "string or array of strings").
  const arr = Array.isArray(value)
    ? value
    : value === undefined || value === null || value === ""
      ? []
      : [value];
  const itemSchema = keyDef.subkeys?.[0];
  const itemIsDic = itemSchema?.type === "<dictionary>";
  const itemIsArr = itemSchema?.type === "<array>";
  if (idsRef.current.length > arr.length)
    idsRef.current = idsRef.current.slice(0, arr.length);
  while (idsRef.current.length < arr.length)
    idsRef.current.push(nextArrayRowId());
  const add = () => {
    idsRef.current = [...idsRef.current, nextArrayRowId()];
    onChange([...arr, itemIsDic ? {} : itemIsArr ? [] : ""]);
  };
  const remove = i => {
    idsRef.current = idsRef.current.filter((_, idx) => idx !== i);
    onChange(arr.filter((_, idx) => idx !== i));
  };
  const update = (i, v) => onChange(arr.map((x, idx) => (idx === i ? v : x)));
  return (
    <div className="array-field">
      {arr.map((item, i) =>
        itemIsDic ? (
          <div
            key={idsRef.current[i]}
            className="array-item array-item-dict"
          >
            <ArrayDictItem
              itemSchema={itemSchema}
              value={item}
              onChange={v => update(i, v)}
              onRemove={() => remove(i)}
              showErrors={showErrors}
              payloadSupportedOS={payloadSupportedOS}
              domain={domain}
            />
          </div>
        ) : (
          <div key={idsRef.current[i]} className="array-item">
            {itemIsArr ? (
              <div className="array-dict-item">
                {itemSchema.subkeys?.length ? (
                  <ArrayField
                    keyDef={itemSchema}
                    value={Array.isArray(item) ? item : []}
                    onChange={v => update(i, v)}
                    showErrors={showErrors}
                    payloadSupportedOS={payloadSupportedOS}
                    domain={domain}
                  />
                ) : (
                  <span className="dict-empty">
                    <em>Nested items not configurable (recursive schema)</em>
                  </span>
                )}
              </div>
            ) : item != null && typeof item === "object" ? (
              <ReadOnlyValue value={item} />
            ) : itemSchema?.rangelist ? (
              <select
                value={item ?? ""}
                onChange={e => {
                  const raw = e.target.value;
                  if (raw === "") return update(i, raw);
                  if (
                    itemSchema.type === "<integer>" ||
                    itemSchema.type === "<real>"
                  ) {
                    const num = Number(raw);
                    return update(i, Number.isNaN(num) ? raw : num);
                  }
                  update(i, raw);
                }}
                aria-label={humanizeSchemaNoun(itemSchema, "Value")}
              >
                <option value="">— select —</option>
                {itemSchema.rangelist.map(opt => {
                  const raw = String(opt);
                  const label = rangelistOptionLabel(itemSchema, opt);
                  return (
                    <option
                      key={raw}
                      value={raw}
                      title={label !== raw ? raw : undefined}
                    >
                      {label}
                    </option>
                  );
                })}
              </select>
            ) : (
              <input
                type="text"
                value={item}
                placeholder={humanizeSchemaNoun(itemSchema, "Value")}
                onChange={e => update(i, e.target.value)}
              />
            )}
            <button
              className="rm-btn"
              onClick={() => remove(i)}
              data-tip="Remove this item."
            >
              ×
            </button>
          </div>
        ),
      )}
      <button className="add-btn" onClick={add}>
        + Add {humanizeSchemaNoun(itemSchema, "item")}
      </button>
    </div>
  );
}

export function DictField({
  keyDef,
  value = {},
  onChange,
  showErrors,
  payloadSupportedOS,
  domain,
}) {
  const subkeys = keyDef.subkeys || [];
  const anyDef = subkeys.find(sk => sk.key === "ANY");
  const named = subkeys.filter(sk => sk.key !== "ANY");
  if (!subkeys.length)
    return (
      <div className="dict-empty">
        <em>No sub-keys defined</em>
      </div>
    );
  return (
    <div className="dict-field">
      {named.map(sk => {
        const excluded = keyExcluded(sk, value, domain);
        const required =
          !excluded &&
          (sk.presence === "required" ||
            anyRuleMet(sk.conditionals, value, domain));
        const isMissing = showErrors && required && isEmpty(value[sk.key]);
        return (
          <div
            key={sk.key}
            className={`sub-field ${required ? "required-field" : ""} ${isMissing ? "field-missing" : ""} ${excluded ? "field-excluded" : ""}`}
          >
            <FieldLabel
              title={sk.title}
              keyName={sk.key}
              description={sk.content}
              required={required}
              supportedOS={sk.supportedOS}
              payloadSupportedOS={payloadSupportedOS}
              defaultVal={sk.default}
              onUnset={
                keyCanUnset(sk, value[sk.key])
                  ? () => onChange(unsetKeyValue(value, sk))
                  : undefined
              }
            />
            <FieldInput
              keyDef={sk}
              value={value[sk.key]}
              onChange={v => onChange({ ...value, [sk.key]: v })}
              showErrors={showErrors}
              payloadSupportedOS={payloadSupportedOS}
              domain={domain}
            />
          </div>
        );
      })}
      {anyDef && (
        <AnyEntries
          parentKeyDef={keyDef}
          anyDef={anyDef}
          knownKeys={named.map(sk => sk.key)}
          value={value}
          onChange={onChange}
          showErrors={showErrors}
          payloadSupportedOS={payloadSupportedOS}
          domain={domain}
          missing={
            showErrors &&
            anyDef.presence === "required" &&
            !anyEntryKeys(named, value).length
          }
        />
      )}
    </div>
  );
}

function emptyValueFor(type) {
  if (type === "<dictionary>") return {};
  if (type === "<array>") return [];
  if (type === "<boolean>") return false;
  return "";
}

// Editor for the arbitrarily-named entries a wildcard ANY sub-key allows:
// each entry gets an editable key name and a value input typed from anyDef.
// Dictionary maps like AllowedSystemExtensions (team ID → bundle IDs) get
// explicit key/value labels inferred from Apple schema content.
export function AnyEntries({
  parentKeyDef,
  anyDef,
  knownKeys,
  value = {},
  onChange,
  showErrors,
  payloadSupportedOS,
  domain,
  missing,
}) {
  const entries = anyEntryKeys([], value, knownKeys);
  const keyLabel = inferAnyKeyLabel(parentKeyDef, anyDef);
  const entryNoun = anyDef.title || inferAnyEntryNoun(keyLabel);
  const isArrayValue = anyDef.type === "<array>";
  const stringValueLabel =
    anyDef.type === "<string>"
      ? inferAnyStringValueLabel(parentKeyDef, anyDef)
      : null;
  const arrayChildNoun =
    isArrayValue && Array.isArray(anyDef.subkeys) && anyDef.subkeys[0]
      ? humanizeSchemaNoun(anyDef.subkeys[0], "item")
      : null;
  const valueKeyDef = (() => {
    const base = {
      ...anyDef,
      key: anyDef.key,
      title: undefined,
      presence: "required",
    };
    if (anyDef.type === "<array>" && Array.isArray(anyDef.subkeys)) {
      const softRange = inferRangelistFromContent(
        parentKeyDef?.content,
        anyDef?.content,
      );
      return {
        ...base,
        subkeys: anyDef.subkeys.map(sk => ({
          ...sk,
          title: humanizeSchemaNoun(sk, sk.title || sk.key || "item"),
          rangelist:
            sk.rangelist ||
            (sk.type === "<string>" ? softRange : undefined) ||
            undefined,
        })),
      };
    }
    return base;
  })();
  const rename = (from, to) => {
    if (to === from || !isSafePlistKey(to)) return;
    if (hasOwn(value, to) || knownKeys.includes(to))
      return;
    onChange(
      Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k === from ? to : k, v]),
      ),
    );
  };
  const remove = k => {
    const next = { ...value };
    delete next[k];
    onChange(next);
  };
  const add = () => {
    const name = defaultAnyKeyName(keyLabel, value, knownKeys);
    onChange({ ...value, [name]: emptyValueFor(anyDef.type) });
  };
  return (
    <div className={`any-entries ${missing ? "field-missing" : ""}`}>
      {entries.map((k, i) => (
        <div
          key={i}
          className={`any-entry${isArrayValue ? " any-entry--map" : ""}`}
        >
          <div className="any-entry-head">
            <label className="any-key-wrap">
              <span className="any-key-label">{keyLabel}</span>
              <input
                className="any-key-input"
                type="text"
                value={k}
                placeholder={keyLabel}
                aria-label={keyLabel}
                onChange={e => rename(k, e.target.value)}
              />
            </label>
            <button
              className="rm-btn"
              onClick={() => remove(k)}
              data-tip="Remove this entry."
            >
              ×
            </button>
          </div>
          <div
            className={`any-entry-value${isArrayValue ? " any-entry-children" : ""}`}
          >
            {stringValueLabel && (
              <span className="any-value-label">{stringValueLabel}</span>
            )}
            {isArrayValue && arrayChildNoun && (
              <span className="any-value-label any-children-label">
                {arrayChildNoun}
                {Array.isArray(value[k]) && value[k].length !== 1 ? "s" : ""}
              </span>
            )}
            <FieldInput
              keyDef={{ ...valueKeyDef, key: k }}
              value={value[k]}
              onChange={v => onChange({ ...value, [k]: v })}
              showErrors={showErrors}
              payloadSupportedOS={payloadSupportedOS}
              domain={domain}
            />
          </div>
        </div>
      ))}
      <button className="add-btn" onClick={add}>
        + Add {entryNoun}
      </button>
    </div>
  );
}

// Structured imported value the form can't edit; exported unchanged.
function ReadOnlyValue({ value }) {
  const text = isTyped(value)
    ? `${value.$plistType} ${value.value}`
    : JSON.stringify(value, null, 2);
  return (
    <div className="any-value">
      <pre>{text}</pre>
      <span className="dict-empty">
        <em>Imported value — preserved as-is, not editable here</em>
      </span>
    </div>
  );
}

export function FieldInput({
  keyDef,
  value,
  onChange,
  showErrors,
  payloadSupportedOS,
  domain,
}) {
  const inputType = getInputType(keyDef);
  const type = keyDef.type || "<string>";
  // Structured values with no editable schema (<any>, or imported data whose
  // shape differs from the schema) are shown read-only and exported as-is.
  if (
    value != null &&
    typeof value === "object" &&
    (isTyped(value) ||
      !(
        (inputType === "array" && Array.isArray(value)) ||
        (inputType === "dict" && !Array.isArray(value))
      ))
  )
    return <ReadOnlyValue value={value} />;
  if (keyDef.rangelist)
    return (
      <select
        value={value ?? ""}
        onChange={e => {
          const raw = e.target.value;
          if (raw === "") return onChange(raw);
          if (keyDef.type === "<integer>" || keyDef.type === "<real>") {
            const num = Number(raw);
            return onChange(Number.isNaN(num) ? raw : num);
          }
          onChange(raw);
        }}
      >
        <option value="">— select —</option>
        {keyDef.rangelist.map(opt => {
          const raw = String(opt);
          const label = rangelistOptionLabel(keyDef, opt);
          return (
            <option
              key={raw}
              value={raw}
              title={label !== raw ? raw : undefined}
            >
              {label}
            </option>
          );
        })}
      </select>
    );
  if (inputType === "checkbox")
    return (
      <label className="toggle">
        <input
          type="checkbox"
          checked={value === true || value === "true"}
          onChange={e => onChange(e.target.checked)}
        />
        <span className="toggle-slider" />
      </label>
    );
  if (inputType === "array")
    return (
      <ArrayField
        keyDef={keyDef}
        value={value}
        onChange={onChange}
        showErrors={showErrors}
        payloadSupportedOS={payloadSupportedOS}
        domain={domain}
      />
    );
  if (inputType === "dict") {
    if (keyDef.presence !== "required" && value == null)
      return (
        <button
          className="add-btn add-btn--section"
          onClick={() => onChange({})}
        >
          + Add {keyDef.title || humanizeSchemaNoun(keyDef, keyDef.key)}
        </button>
      );
    // Optional dicts are cleared via FieldLabel Unset — no orphan Remove.
    return (
      <DictField
        keyDef={keyDef}
        value={value ?? {}}
        onChange={onChange}
        showErrors={showErrors}
        payloadSupportedOS={payloadSupportedOS}
        domain={domain}
      />
    );
  }
  if (inputType === "textarea" || type === "<data>") {
    if (isSecretKey(keyDef))
      return (
        <SecretTextInput
          multiline
          value={value}
          onChange={onChange}
          rows={3}
        />
      );
    return (
      <textarea
        value={value ?? ""}
        onChange={e => onChange(e.target.value)}
        rows={3}
        placeholder={keyDef.title || keyDef.key}
      />
    );
  }
  if (isSecretKey(keyDef) && (inputType === "text" || type === "<string>"))
    return (
      <SecretTextInput
        value={value}
        onChange={onChange}
        inputType="text"
        min={keyDef.range?.min}
        max={keyDef.range?.max}
        pattern={safeFormatPattern(keyDef.format) || undefined}
      />
    );
  return (
    <input
      type={inputType}
      value={value ?? ""}
      onChange={e =>
        onChange(
          inputType === "number" ? Number(e.target.value) : e.target.value,
        )
      }
      min={keyDef.range?.min}
      max={keyDef.range?.max}
      pattern={safeFormatPattern(keyDef.format) || undefined}
    />
  );
}
