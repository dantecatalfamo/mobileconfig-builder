import { useState, useMemo, useRef, useEffect } from "react";
import { generateDeclarationJSON } from "../lib/serialize";
import {
  parseDeclarationJSON,
  assertFileSize,
  MAX_PAYLOADS,
} from "../lib/parse";
import { anyRuleMet, keyExcluded, validateDeclarative } from "../lib/validation";
import { recordMilestone } from "../lib/milestones";
import { buildDefaultValues } from "../lib/schema";
import { FieldLabel, LabelWithHelp } from "./FieldLabel";
import { FieldInput, keyCanUnset, unsetKeyValue } from "./FormFields";
import { ItemPicker } from "./ItemPicker";
import { PreviewPanel } from "./PreviewPanel";
import { OsSupportTable } from "./OsSupportTable";
import { ImportButton } from "./ImportButton";
import { ImportWarnings } from "./ImportWarnings";

const DDM_ACCEPT = ".json,application/json";

export function DeclarativeMode({ schemasData }) {
  const [declarations, setDeclarations] = useState([]);
  const [showPreview, setShowPreview] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [touched, setTouched] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState(new Set());
  const [warnings, setWarnings] = useState([]);
  const [importStatus, setImportStatus] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const dragCounter = useRef(0);
  const importBusy = !!importStatus;

  const handleImport = async text => {
    if (text instanceof Error) {
      setWarnings([`Import failed: ${text.message}`]);
      return;
    }
    setImportStatus("Importing declarations…");
    try {
      await new Promise(r => setTimeout(r, 0));
      if (
        declarations.length > 0 &&
        !confirm("Replace the current declarations with the imported ones?")
      )
        return;
      const r = parseDeclarationJSON(text, schemasData);
      setDeclarations(r.declarations);
      setWarnings(r.warnings);
      setTouched(true);
    } catch (e) {
      setWarnings([`Import failed: ${e.message}`]);
    } finally {
      setImportStatus("");
    }
  };

  const onDragEnter = e => {
    e.preventDefault();
    if (!e.dataTransfer?.types?.includes("Files")) return;
    dragCounter.current++;
    setDragActive(true);
  };
  const onDragOver = e => {
    e.preventDefault();
  };
  const onDragLeave = e => {
    e.preventDefault();
    dragCounter.current--;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setDragActive(false);
    }
  };
  const onDrop = async e => {
    e.preventDefault();
    dragCounter.current = 0;
    setDragActive(false);
    if (importBusy) return;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      assertFileSize(file);
      const text = await file.text();
      await handleImport(text);
    } catch (err) {
      await handleImport(err);
    }
  };

  const toggleCollapsed = id =>
    setCollapsedIds(s => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const addDeclaration = id => {
    if (declarations.length >= MAX_PAYLOADS) {
      setWarnings([
        `Declaration limit reached (${MAX_PAYLOADS}). Remove a declaration before adding another.`,
      ]);
      return;
    }
    setTouched(true);
    setDeclarations(ds => {
      if (ds.length >= MAX_PAYLOADS) return ds;
      return [
        ...ds,
        {
          id: crypto.randomUUID(),
          declarationId: id,
          identifier: crypto.randomUUID(),
          serverToken: crypto.randomUUID(),
          values: buildDefaultValues(schemasData.declarations[id]?.payloadkeys),
        },
      ];
    });
  };
  const updateDeclaration = (id, patch) => {
    setTouched(true);
    setDeclarations(ds => ds.map(d => (d.id === id ? { ...d, ...patch } : d)));
  };
  const removeDeclaration = id => {
    setTouched(true);
    setDeclarations(ds => ds.filter(d => d.id !== id));
  };

  const declErrors = useMemo(
    () => validateDeclarative(schemasData, declarations),
    [schemasData, declarations],
  );
  const isValid = !Object.keys(declErrors).length && declarations.length > 0;
  useEffect(() => {
    if (isValid && showErrors) setShowErrors(false);
  }, [isValid, showErrors]);

  const jsonOutput = useMemo(() => {
    if (!declarations.length) return null;
    return JSON.stringify(
      generateDeclarationJSON(schemasData, declarations),
      null,
      2,
    );
  }, [schemasData, declarations]);

  const totalErrors = Object.values(declErrors).reduce(
    (n, e) => n + e.length,
    0,
  );

  const handleDownload = () => {
    setTouched(true);
    if (!isValid) {
      setShowErrors(true);
      return;
    }
    if (!jsonOutput) return;
    const blob = new Blob([jsonOutput], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "declarations.json";
    a.click();
    URL.revokeObjectURL(url);
    recordMilestone("declarations-generated");
  };

  return (
    <>
      <div className="mode-toolbar">
        <div className="mode-toolbar-inner">
          <div className="mode-toolbar-left">
            <span className="payload-count">
              {declarations.length} declaration
              {declarations.length !== 1 ? "s" : ""}
            </span>
            <ImportButton
              onImport={handleImport}
              accept={DDM_ACCEPT}
              label="Import JSON"
              tip="Open an existing declarations JSON file and edit its declarations here."
              disabled={importBusy}
              busyLabel={importStatus || undefined}
            />
            <span className="decl-note">
              Declarative Device Management · outputs JSON
            </span>
          </div>
          <div className="mode-toolbar-right">
            <button
              className={`preview-toggle ${showPreview ? "active" : ""}`}
              onClick={() => setShowPreview(s => !s)}
              disabled={!jsonOutput}
              data-tip="Toggle the live-generated JSON preview; it updates as you edit."
            >
              {showPreview ? "Hide Preview" : "Preview JSON"}
            </button>
            <button
              className={`download-header-btn ${!touched ? "btn-neutral" : isValid ? "btn-valid" : "btn-invalid"}`}
              onClick={handleDownload}
              data-tip-align="end"
              data-tip={
                touched && !isValid && totalErrors > 0
                  ? `${totalErrors} required field${totalErrors !== 1 ? "s" : ""} missing`
                  : "Download declarations.json"
              }
            >
              Download declarations.json
              {touched && !isValid && totalErrors > 0 && (
                <span className="error-badge">{totalErrors}</span>
              )}
              {touched && !isValid && !declarations.length && (
                <span className="error-badge">!</span>
              )}
            </button>
          </div>
        </div>
      </div>

      <main className="app-main">
        <div
          className={`editor-pane ${showPreview ? "with-preview" : ""} ${dragActive ? "drag-active" : ""}`}
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          {(dragActive || importStatus) && (
            <div
              className={`import-drop-overlay${importStatus ? " import-busy-overlay" : ""}`}
            >
              <div className="import-drop-message">
                {importStatus || "Drop declarations JSON to import"}
              </div>
            </div>
          )}
          <ImportWarnings
            warnings={warnings}
            onClose={() => setWarnings([])}
          />
          <div className="payloads-section">
            <div className="payloads-header">
              <h2>Declarations</h2>
              <ItemPicker
                schemas={schemasData.declarations}
                onAdd={addDeclaration}
                label="Add Declaration"
              />
            </div>

            {!declarations.length && (
              <div className="empty-state">
                <p>No declarations added yet.</p>
                <p className="empty-hint">
                  Click <strong>＋ Add Declaration</strong> to choose from{" "}
                  {Object.keys(schemasData.declarations).length} declaration
                  types across configurations, activations, and assets.
                </p>
              </div>
            )}

            {declarations.map(d => {
              const schema = schemasData.declarations[d.declarationId];
              const declType =
                schema?.payload?.declarationtype || d.declarationId;
              const collapsed = collapsedIds.has(d.id);
              const errs = declErrors[d.id] || [];
              return (
                <div
                  key={d.id}
                  className={`payload-form ${showErrors && errs.length ? "has-errors" : ""}`}
                >
                  <div
                    className="payload-form-header"
                    onClick={() => toggleCollapsed(d.id)}
                    style={{ cursor: "pointer" }}
                  >
                    <div>
                      <span className="payload-collapse-arrow">
                        {collapsed ? "▶" : "▼"}
                      </span>
                      <span
                        className={`payload-type-badge badge-decl-${schema?._category || "other"}`}
                      >
                        {declType}
                      </span>
                      {schema?.title && (
                        <span className="payload-title">{schema.title}</span>
                      )}
                    </div>
                    <div className="payload-form-header-right">
                      {showErrors && errs.length > 0 && (
                        <span className="payload-error-count">
                          {errs.length} required field
                          {errs.length !== 1 ? "s" : ""} missing
                        </span>
                      )}
                      <button
                        className="rm-payload-btn"
                        onClick={e => {
                          e.stopPropagation();
                          removeDeclaration(d.id);
                        }}
                        data-tip="Remove this declaration from the set."
                        data-tip-align="end"
                      >
                        Remove
                      </button>
                    </div>
                  </div>

                  {!collapsed && (
                    <>
                      {schema?.description && (
                        <p className="payload-desc">{schema.description}</p>
                      )}
                      <OsSupportTable
                        payloadSupportedOS={schema?.payload?.supportedOS}
                        payloadkeys={schema?.payloadkeys}
                      />

                      {showErrors && errs.length > 0 && (
                        <div className="payload-errors">
                          <span className="payload-errors-label">
                            Required:
                          </span>
                          {errs.map(e => (
                            <span key={e} className="payload-error-tag">
                              {e}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Declaration identity fields */}
                      <div className="fields decl-identity-fields">
                        <div
                          className={`field ${showErrors && !d.identifier?.trim() ? "field-missing" : ""}`}
                        >
                          <LabelWithHelp
                            label="Identifier"
                            required
                            help={
                              <>
                                A string that uniquely identifies this
                                declaration within your declaration set. Must be
                                stable across updates — the OS uses it to match
                                the declaration to its previously installed
                                version. A UUID is a safe default (pre-filled),
                                but a human-readable reverse-DNS string like{" "}
                                <code>com.acme.wifi.corp</code> works too and is
                                easier to reference from activations.
                              </>
                            }
                          />
                          <input
                            type="text"
                            value={d.identifier}
                            onChange={e =>
                              updateDeclaration(d.id, {
                                identifier: e.target.value,
                              })
                            }
                            placeholder="Unique identifier (UUID recommended)"
                          />
                        </div>
                        <div
                          className={`field ${showErrors && !d.serverToken?.trim() ? "field-missing" : ""}`}
                        >
                          <LabelWithHelp
                            label="Server Token"
                            required
                            help={
                              <>
                                An opaque string the server uses to indicate a
                                specific revision of this declaration. The
                                device compares this to its cached copy — if the
                                tokens differ, it re-applies the declaration.
                                Change this value every time you update the
                                declaration's payload. A new UUID (pre-filled)
                                or an incrementing value like <code>v2</code>{" "}
                                both work.
                              </>
                            }
                          />
                          <input
                            type="text"
                            value={d.serverToken}
                            onChange={e =>
                              updateDeclaration(d.id, {
                                serverToken: e.target.value,
                              })
                            }
                            placeholder="Revision token"
                          />
                        </div>
                      </div>

                      {/* Payload-specific keys */}
                      <div className="fields">
                        {(schema?.payloadkeys || []).map(keyDef => {
                          const excluded = keyExcluded(
                            keyDef,
                            d.values,
                            d.declarationId,
                          );
                          const required =
                            !excluded &&
                            (keyDef.presence === "required" ||
                              anyRuleMet(
                                keyDef.conditionals,
                                d.values,
                                d.declarationId,
                              ));
                          const isMissing =
                            showErrors &&
                            errs.includes(keyDef.title || keyDef.key);
                          return (
                            <div
                              key={keyDef.key}
                              className={`field ${required ? "required-field" : ""} ${isMissing ? "field-missing" : ""} ${excluded ? "field-excluded" : ""}`}
                              data-tip={
                                excluded
                                  ? "Excluded from the exported declaration while its manifest condition is met. Change the related key to include it again."
                                  : undefined
                              }
                            >
                              <FieldLabel
                                title={keyDef.title}
                                keyName={keyDef.key}
                                description={keyDef.content}
                                required={required}
                                supportedOS={keyDef.supportedOS}
                                payloadSupportedOS={
                                  schema?.payload?.supportedOS
                                }
                                defaultVal={keyDef.default}
                                onUnset={
                                  keyCanUnset(keyDef, d.values[keyDef.key])
                                    ? () =>
                                        updateDeclaration(d.id, {
                                          values: unsetKeyValue(
                                            d.values,
                                            keyDef,
                                          ),
                                        })
                                    : undefined
                                }
                              />
                              <FieldInput
                                keyDef={keyDef}
                                value={d.values[keyDef.key]}
                                onChange={v =>
                                  updateDeclaration(d.id, {
                                    values: { ...d.values, [keyDef.key]: v },
                                  })
                                }
                                showErrors={showErrors}
                                payloadSupportedOS={
                                  schema?.payload?.supportedOS
                                }
                                domain={d.declarationId}
                              />
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {showPreview && jsonOutput && (
          <div className="preview-pane">
            <PreviewPanel content={jsonOutput} filename="declarations.json" />
          </div>
        )}
      </main>
    </>
  );
}
