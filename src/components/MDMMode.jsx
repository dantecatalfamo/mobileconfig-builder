import { useState, useMemo, useRef, useEffect } from "react";
import { generateMobileconfig } from "../lib/plist";
import {
  parseMobileconfig,
  assertFileSize,
  identityString,
  newUpperUUID,
  makePayloadIdentifier,
  MAX_PAYLOADS,
  MAX_UNKNOWN_PFM_FETCH,
  MAX_MCX_HOSTED_DOMAINS,
} from "../lib/parse";
import {
  parsePfmManifest,
  mergePfmSchemas,
  fetchDefaultPfmFiles,
  fetchPfmFilesForDomains,
  DEFAULT_PFM_SOURCE,
} from "../lib/pfm";
import { validateMDM } from "../lib/validation";
import { recordMilestone } from "../lib/milestones";
import { buildDefaultValues } from "../lib/schema";
import { LabelWithHelp } from "./FieldLabel";
import { ItemForm } from "./ItemForm";
import { ItemPicker } from "./ItemPicker";
import { PreviewPanel } from "./PreviewPanel";
import { ImportButton } from "./ImportButton";
import { ImportWarnings } from "./ImportWarnings";

const DEFAULT_META = {
  displayName: "",
  identifier: "com.example.profile",
  organization: "",
  description: "",
  scope: "System",
  removalDisallowed: false,
  uuid: "",
};
const MDM_ACCEPT =
  ".mobileconfig,application/x-apple-aspen-config,application/xml,text/xml";
const PFM_ACCEPT = ".plist,application/xml,text/xml";

// Managed Client (MCX) preferences host per-domain settings as
// { Forced: [{ mcx_preference_settings: {...} }] } (iMazing/MCXToProfile).
function mcxContent(payload) {
  const c = payload?.values?.PayloadContent;
  return c && typeof c === "object" && !Array.isArray(c) ? c : {};
}

// All Forced entries merge (later keys win). Domains using Once/Always, or
// a Forced entry without settings, return null so they stay wrapped in the
// MCX payload rather than losing sections on unwrap.
function mcxDomainSettings(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    return null;
  const isSettings = v => v && typeof v === "object" && !Array.isArray(v);
  const hasContent = name =>
    Array.isArray(entry[name]) && entry[name].length > 0;
  // Unknown keys anywhere in the entry would be lost on unwrap — bail
  // out and leave the domain wrapped in the MCX payload.
  const SECTION_KEYS = new Set([
    "Forced",
    "Once",
    "Always",
    "mcx_preference_settings",
  ]);
  if (Object.keys(entry).some(k => !SECTION_KEYS.has(k))) return null;
  if (hasContent("Once") || hasContent("Always")) return null;
  if (Array.isArray(entry.Forced) && entry.Forced.length) {
    const merged = {};
    for (const f of entry.Forced) {
      if (!isSettings(f?.mcx_preference_settings)) return null;
      if (Object.keys(f).some(k => k !== "mcx_preference_settings"))
        return null;
      Object.assign(merged, f.mcx_preference_settings);
    }
    return merged;
  }
  return isSettings(entry.mcx_preference_settings)
    ? entry.mcx_preference_settings
    : null;
}

function takenIdentifiers(payloads) {
  return new Set(
    (payloads || []).map(p => p.payloadIdentifier).filter(Boolean),
  );
}

function assignPayloadIdentity(p, profileIdentifier, taken) {
  const payloadUUID = identityString(p.payloadUUID) || newUpperUUID();
  let payloadIdentifier = identityString(p.payloadIdentifier);
  if (!payloadIdentifier) {
    payloadIdentifier = makePayloadIdentifier(
      profileIdentifier,
      p.payloadType,
      payloadUUID,
    );
  }
  while (taken.has(payloadIdentifier)) {
    payloadIdentifier = makePayloadIdentifier(
      profileIdentifier,
      p.payloadType,
      newUpperUUID(),
    );
  }
  taken.add(payloadIdentifier);
  if (
    payloadUUID === p.payloadUUID &&
    payloadIdentifier === p.payloadIdentifier
  )
    return p;
  return { ...p, payloadUUID, payloadIdentifier };
}

export function MDMMode({ schemasData }) {
  const [meta, setMeta] = useState(() => ({
    ...DEFAULT_META,
    uuid: newUpperUUID(),
  }));
  const [payloads, setPayloads] = useState([]);
  const [showPreview, setShowPreview] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [touched, setTouched] = useState(false);
  const [warnings, setWarnings] = useState([]);
  // Success/info summary from a PFM import. Kept separate from `warnings`
  // so a clean import doesn't render in the amber warning box.
  const [importNotice, setImportNotice] = useState("");
  // Payload schemas registered at runtime from imported PFM manifests
  // (iMazing Profile Editor / ProfileManifests), merged over the built-in
  // Apple catalog.
  const [customSchemas, setCustomSchemas] = useState({});
  // Latest registered schemas, updated synchronously on registration so
  // serialized registerPfmFiles runs always merge over current state.
  const customSchemasRef = useRef({});
  const registerChain = useRef(Promise.resolve());
  const [pfmStatus, setPfmStatus] = useState("");
  // Shown while a .mobileconfig import auto-fetches unknown domains' PFMs.
  const [importStatus, setImportStatus] = useState("");
  const importBusy = !!(importStatus || pfmStatus);
  const mergedSchemasData = useMemo(
    () =>
      Object.keys(customSchemas).length
        ? {
            ...schemasData,
            profiles: { ...schemasData.profiles, ...customSchemas },
          }
        : schemasData,
    [schemasData, customSchemas],
  );
  const [dragActive, setDragActive] = useState(false);
  const dragCounter = useRef(0);
  // Domains already auto-resolved against the default PFM set this session
  // (see handleImport), and whether the full default set was loaded via the
  // toolbar button.
  const attemptedDomains = useRef(new Set());
  const defaultSetLoaded = useRef(false);

  const hasContent =
    payloads.length > 0 ||
    meta.displayName !== DEFAULT_META.displayName ||
    meta.identifier !== DEFAULT_META.identifier ||
    meta.organization !== DEFAULT_META.organization ||
    meta.description !== DEFAULT_META.description;

  const handleImport = async text => {
    if (text instanceof Error) {
      setWarnings([`Import failed: ${text.message}`]);
      setImportNotice("");
      return;
    }
    setImportStatus("Importing profile…");
    try {
      await new Promise(r => setTimeout(r, 0));
      if (
        hasContent &&
        !confirm("Replace the current profile with the imported one?")
      )
        return;
      let r = parseMobileconfig(text, mergedSchemasData);
      let custom = customSchemasRef.current;
      const mcxDomains = parsed => [
        ...new Set(
          parsed.payloads
            .filter(
              p => p.profileId === "com.apple.ManagedClient.preferences",
            )
            .flatMap(p =>
              Object.keys(mcxContent(p)).slice(0, MAX_MCX_HOSTED_DOMAINS),
            ),
        ),
      ];
      // Resolve payload types this catalog doesn't know — skipped top-level
      // payloads, plus domains hosted inside Managed Client preferences —
      // by fetching just those domains' manifests from the default repo
      // (once per domain per session), then re-parse with them merged in.
      const unresolved = [
        ...(r.unknownPayloadTypes || []),
        ...mcxDomains(r).filter(d => !custom[d]),
      ];
      let needed = [
        ...new Set(
          unresolved.filter(
            d =>
              !custom[d] &&
              !defaultSetLoaded.current &&
              !attemptedDomains.current.has(d),
          ),
        ),
      ];
      let autoProblems = [];
      if (needed.length > MAX_UNKNOWN_PFM_FETCH) {
        autoProblems.push(
          `Only the first ${MAX_UNKNOWN_PFM_FETCH} of ${needed.length} unknown payload types were fetched from GitHub.`,
        );
        needed = needed.slice(0, MAX_UNKNOWN_PFM_FETCH);
      }
      const unreachable = [];
      if (needed.length) {
        const statusFor = (done, total) =>
          total === 1
            ? `Resolving schema for ${needed[0]}…`
            : `Resolving schemas from GitHub… ${done}/${total}`;
        setImportStatus(statusFor(0, needed.length));
        try {
          const { files, unreachable: unreached } =
            await fetchPfmFilesForDomains(needed, {
              onProgress: (done, total) =>
                setImportStatus(statusFor(done, total)),
            });
          unreachable.push(...unreached);
          // Only domains the repo answered for count as attempted —
          // network failures retry on the next import.
          for (const d of needed)
            if (!unreached.includes(d)) attemptedDomains.current.add(d);
          if (files.length) {
            setImportStatus(
              files.length === 1
                ? "Registering schema…"
                : `Registering schemas… (${files.length})`,
            );
            const reg = await registerPfmFiles(files);
            autoProblems = [...autoProblems, ...reg.problems];
            if (reg.importedIds.length) {
              custom = customSchemasRef.current;
              r = parseMobileconfig(text, {
                ...schemasData,
                profiles: { ...schemasData.profiles, ...custom },
              });
            }
          }
        } catch {
          // Keep the first parse; the notices below explain the gaps.
        }
      }
      // Show MCX-hosted domains that have a registered PFM schema as
      // top-level payloads with PFM fields, in place of the MCX wrapper.
      const notices = [];
      const unwrapped = [];
      const payloads = [];
      for (const p of r.payloads) {
        if (
          p.profileId !== "com.apple.ManagedClient.preferences" ||
          p.values?.PayloadEnabled === false
        ) {
          payloads.push(p);
          continue;
        }
        const content = { ...mcxContent(p) };
        for (const domain of Object.keys(content)) {
          const settings = mcxDomainSettings(content[domain]);
          if (custom[domain] && settings) {
            const schema = custom[domain];
            // Builder-managed identity keys must not be clobbered by
            // whatever the hosted settings happen to carry.
            const clean = { ...settings };
            for (const k of [
              "PayloadType",
              "PayloadUUID",
              "PayloadIdentifier",
              "PayloadVersion",
            ])
              delete clean[k];
            const payloadType = schema.payload?.payloadtype || domain;
            const payloadUUID = newUpperUUID();
            payloads.push({
              id: crypto.randomUUID(),
              profileId: domain,
              payloadType,
              values: {
                ...buildDefaultValues(schema.payloadkeys),
                ...clean,
              },
              payloadUUID,
              payloadIdentifier: makePayloadIdentifier(
                r.meta.identifier,
                payloadType,
                payloadUUID,
              ),
            });
            delete content[domain];
            unwrapped.push(domain);
          }
        }
        if (Object.keys(content).length)
          payloads.push({
            ...p,
            values: { ...p.values, PayloadContent: content },
          });
      }
      if (unwrapped.length)
        notices.push(
          `Unwrapped from Managed Client preferences and shown with PFM fields: ${unwrapped.join(", ")}. These export as top-level payloads.`,
        );
      const stillUnknown = mcxDomains({ payloads }).filter(d => !custom[d]);
      if (stillUnknown.length)
        notices.push(
          `Managed Client preferences contains ${stillUnknown.join(", ")}, which has no registered PFM schema yet — import its manifest with “PFM from File(s)…” (e.g. from ~/Documents/imazing-manifests), then re-import this profile to edit it with PFM fields.`,
        );
      if (unreachable.length)
        notices.push(
          `Couldn't reach GitHub to resolve ${unreachable.join(", ")} — they'll be retried on the next import.`,
        );
      setMeta(r.meta);
      setPayloads(payloads);
      setWarnings([...r.warnings, ...autoProblems]);
      setImportNotice(notices.join(" "));
      setTouched(true);
    } catch (e) {
      setWarnings([`Import failed: ${e.message}`]);
      setImportNotice("");
    } finally {
      setImportStatus("");
    }
  };

  // Import one or more PFM manifests: convert each to a payload schema,
  // merge it over the built-in catalog (PFM keys win per key), and — for
  // small batches — add the imported payload(s) to the current profile.
  // Large batches (e.g. a whole manifests folder) only register the types
  // in the picker, so the editor isn't flooded with hundreds of forms.
  // Convert PFM files, merge them over the catalog, and register the
  // result; callers decide what payloads to add/show, and mobileconfig
  // import re-reads customSchemasRef to re-resolve types synchronously.
  // Serialized so concurrent registrations (full-set load + targeted
  // fetch) merge over the latest state, never a stale render snapshot.
  const registerPfmFiles = (files, { confirmBuiltinOverrides = true } = {}) => {
    const run = async () => {
      const problems = [];
      const parsed = [];
      const MAX_PFM_FILES = 300;
      const MAX_PFM_BYTES = 2 * 1024 * 1024;
      const batch = files.slice(0, MAX_PFM_FILES);
      if (files.length > MAX_PFM_FILES) {
        problems.push(
          `Only the first ${MAX_PFM_FILES} of ${files.length} files were imported.`,
        );
      }
      for (const file of batch) {
        if (typeof file.size === "number" && file.size > MAX_PFM_BYTES) {
          problems.push(
            `${file.name}: file too large (${Math.round(file.size / 1024)} KiB) — limit is ${MAX_PFM_BYTES / 1024 / 1024} MiB.`,
          );
          continue;
        }
        let text;
        try {
          text = await file.text();
        } catch {
          problems.push(`${file.name}: could not read file.`);
          continue;
        }
        try {
          const { id, schema, warnings } = parsePfmManifest(text, file.name);
          parsed.push({ id, schema, warnings, fileName: file.name });
        } catch (e) {
          problems.push(`${file.name}: ${e.message}`);
        }
      }
      // Confirm before a local/custom PFM replaces a built-in Apple catalog
      // entry. Default GitHub set skips this (pinned ManagedPreferences only).
      const wouldOverride = [
        ...new Set(
          parsed
            .map(p => p.id)
            .filter(id => Object.prototype.hasOwnProperty.call(schemasData.profiles, id)),
        ),
      ];
      let skipOverrides = false;
      if (confirmBuiltinOverrides && wouldOverride.length) {
        const listed = wouldOverride.slice(0, 20).join(", ");
        const more =
          wouldOverride.length > 20
            ? ` …(+${wouldOverride.length - 20} more)`
            : "";
        skipOverrides = !confirm(
          `PFM import would override built-in schema(s):\n${listed}${more}\n\nOK to override? Cancel skips those domains.`,
        );
      }
      const nextCustom = { ...customSchemasRef.current };
      const mergedProfiles = { ...schemasData.profiles, ...nextCustom };
      const importedIds = [];
      for (const { id, schema, warnings, fileName } of parsed) {
        if (
          skipOverrides &&
          Object.prototype.hasOwnProperty.call(schemasData.profiles, id)
        ) {
          problems.push(
            `${fileName}: skipped override of built-in "${id}".`,
          );
          continue;
        }
        const base = nextCustom[id] || schemasData.profiles[id] || null;
        nextCustom[id] = mergePfmSchemas(base, schema);
        mergedProfiles[id] = nextCustom[id];
        if (!importedIds.includes(id)) importedIds.push(id);
        for (const w of warnings || []) problems.push(`${fileName}: ${w}`);
      }
      if (importedIds.length) {
        customSchemasRef.current = nextCustom;
        setCustomSchemas(nextCustom);
      }
      return { mergedProfiles, importedIds, problems };
    };
    const result = registerChain.current.then(run, run);
    registerChain.current = result.catch(() => {});
    return result;
  };

  const handleImportPfmFiles = async (files, opts) => {
    const n = files?.length || 0;
    setPfmStatus(
      n <= 1 ? "Registering schema…" : `Registering schemas… (${n})`,
    );
    try {
      const { mergedProfiles, importedIds, problems } =
        await registerPfmFiles(files, opts);
      let notice = "";
      if (importedIds.length) {
        setTouched(true);
        if (importedIds.length <= 5) {
          setPayloads(ps => {
            const taken = takenIdentifiers(ps);
            const toAdd = importedIds.slice(
              0,
              Math.max(0, MAX_PAYLOADS - ps.length),
            );
            return [
              ...ps,
              ...toAdd.map(id => {
                const payloadType =
                  mergedProfiles[id]?.payload?.payloadtype || id;
                const payloadUUID = newUpperUUID();
                return assignPayloadIdentity(
                  {
                    id: crypto.randomUUID(),
                    profileId: id,
                    payloadType,
                    values: buildDefaultValues(
                      mergedProfiles[id]?.payloadkeys,
                    ),
                    payloadUUID,
                  },
                  meta.identifier,
                  taken,
                );
              }),
            ];
          });
          notice = `Imported PFM manifest(s) — added payload(s): ${importedIds.join(", ")}.`;
        } else {
          notice = `Imported ${importedIds.length} PFM manifest(s) — payload type(s) registered; add them with “Add Payload”.`;
        }
      }
      setWarnings(problems);
      setImportNotice(notice);
      return importedIds.length;
    } finally {
      setPfmStatus("");
    }
  };

  // Default PFM import: download iMazing's default manifest set from
  // GitHub (DigiDNA/ProfileManifests) and register it like picked files.
  const handleImportDefaultPfms = async () => {
    setPfmStatus("Loading PFMs from GitHub…");
    try {
      const files = await fetchDefaultPfmFiles({
        onProgress: (done, total) =>
          setPfmStatus(`Loading PFMs from GitHub… ${done}/${total}`),
      });
      const imported = await handleImportPfmFiles(files, {
        confirmBuiltinOverrides: false,
      });
      // Only mark loaded once manifests actually registered — a failed
      // load/parse must leave targeted fetching available.
      if (imported > 0) defaultSetLoaded.current = true;
    } catch (e) {
      setPfmStatus("");
      setWarnings([`Default PFM load failed: ${e.message}`]);
      setImportNotice("");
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
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    const pfmFiles = [];
    let mobileconfigText = null;
    const sizeProblems = [];
    for (const file of files) {
      try {
        assertFileSize(file);
      } catch (err) {
        sizeProblems.push(`${file.name}: ${err.message}`);
        continue;
      }
      const text = await file.text().catch(() => null);
      if (text == null) continue;
      const name = file.name.toLowerCase();
      // Content wins: require pfm_domain for PFM. A profile saved as .plist
      // (PayloadContent) must not take the PFM path.
      if (/<key>pfm_domain<\/key>/.test(text)) {
        pfmFiles.push(file);
      } else if (
        mobileconfigText == null &&
        (/<key>PayloadContent<\/key>/.test(text) ||
          /<key>PayloadType<\/key>/.test(text) ||
          name.endsWith(".mobileconfig") ||
          name.endsWith(".plist") ||
          name.endsWith(".xml"))
      ) {
        mobileconfigText = text;
      }
    }
    if (mobileconfigText != null) await handleImport(mobileconfigText);
    if (pfmFiles.length) await handleImportPfmFiles(pfmFiles);
    if (sizeProblems.length && mobileconfigText == null && !pfmFiles.length) {
      setWarnings(sizeProblems);
      setImportNotice("");
    }
  };

  const addPayload = id => {
    if (payloads.length >= MAX_PAYLOADS) {
      setWarnings([
        `Payload limit reached (${MAX_PAYLOADS}). Remove a payload before adding another.`,
      ]);
      return;
    }
    const schema = mergedSchemasData.profiles[id];
    const payloadType = schema?.payload?.payloadtype || id;
    setTouched(true);
    setPayloads(ps => {
      if (ps.length >= MAX_PAYLOADS) return ps;
      const taken = takenIdentifiers(ps);
      const payloadUUID = newUpperUUID();
      return [
        ...ps,
        assignPayloadIdentity(
          {
            id: crypto.randomUUID(),
            profileId: id,
            payloadType,
            values: buildDefaultValues(schema?.payloadkeys),
            payloadUUID,
          },
          meta.identifier,
          taken,
        ),
      ];
    });
  };
  const updatePayload = (id, values) => {
    setTouched(true);
    setPayloads(ps => ps.map(p => (p.id === id ? { ...p, values } : p)));
  };
  const removePayload = id => {
    setTouched(true);
    setPayloads(ps => ps.filter(p => p.id !== id));
  };

  const { metaErrors, payloadErrors } = useMemo(
    () => validateMDM(mergedSchemasData, meta, payloads),
    [mergedSchemasData, meta, payloads],
  );
  const isValid = !metaErrors.length && !Object.keys(payloadErrors).length;
  useEffect(() => {
    if (isValid && showErrors) setShowErrors(false);
  }, [isValid, showErrors]);

  useEffect(() => {
    setMeta(m => (identityString(m.uuid) ? m : { ...m, uuid: newUpperUUID() }));
    setPayloads(ps => {
      const taken = new Set();
      let changed = false;
      const next = ps.map(p => {
        const assigned = assignPayloadIdentity(p, meta.identifier, taken);
        if (assigned !== p) changed = true;
        return assigned;
      });
      return changed ? next : ps;
    });
  }, [payloads, meta.identifier, meta.uuid]);

  const identitiesReady =
    !!identityString(meta.uuid) &&
    payloads.every(
      p =>
        identityString(p.payloadUUID) && identityString(p.payloadIdentifier),
    );

  const plistOutput = useMemo(() => {
    if (!isValid || !identitiesReady) return null;
    return generateMobileconfig(
      mergedSchemasData,
      meta,
      payloads.map(p => ({
        profileId: p.profileId,
        payloadType: p.payloadType,
        values: p.values,
        payloadUUID: p.payloadUUID,
        payloadIdentifier: p.payloadIdentifier,
      })),
    );
  }, [isValid, identitiesReady, mergedSchemasData, meta, payloads]);

  const filename = `${(meta.identifier || "profile").replace(/[^a-zA-Z0-9.-]/g, "_")}.mobileconfig`;
  const totalErrors =
    metaErrors.length +
    Object.values(payloadErrors).reduce((n, e) => n + e.length, 0);

  const handleDownload = () => {
    setTouched(true);
    if (!isValid) {
      setShowErrors(true);
      return;
    }
    // identitiesReady gates plistOutput; never Blob([null]) → file "null".
    if (!plistOutput) return;
    const blob = new Blob([plistOutput], {
      type: "application/x-apple-aspen-config",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    recordMilestone("mobileconfig-generated");
  };

  const setMetaField = (k, v) => {
    setTouched(true);
    setMeta(m => ({ ...m, [k]: v }));
  };
  const hasMetaError = f =>
    showErrors &&
    metaErrors.some(e => e.toLowerCase().includes(f.toLowerCase()));

  return (
    <>
      <div className="mode-toolbar">
        <div className="mode-toolbar-inner">
          <div className="mode-toolbar-left">
            <span className="payload-count">
              {payloads.length} payload{payloads.length !== 1 ? "s" : ""}
            </span>
            <ImportButton
              onImport={handleImport}
              accept={MDM_ACCEPT}
              label="Import .mobileconfig"
              tip="Open an existing unsigned XML .mobileconfig — e.g. from iMazing — and edit its payloads. Signed profiles must be unwrapped first."
              disabled={importBusy}
              busyLabel={importStatus || undefined}
            />
            <button
              className="import-btn"
              onClick={handleImportDefaultPfms}
              disabled={importBusy}
              style={
                importBusy ? { opacity: 0.65, cursor: "wait" } : undefined
              }
              data-tip={`Load the default iMazing Profile Editor manifests from github.com/${DEFAULT_PFM_SOURCE.repo} (pinned ${DEFAULT_PFM_SOURCE.branch.slice(0, 12)}…)`}
            >
              {pfmStatus || "Import PFM Manifest(s)"}
            </button>
            <ImportButton
              onImportFiles={handleImportPfmFiles}
              accept={PFM_ACCEPT}
              label="PFM from File(s)…"
              tip="Import custom or override PFM manifest(s) (e.g. from ~/Documents/imazing-manifests)"
              multiple
              disabled={importBusy}
            />
          </div>
          <div className="mode-toolbar-right">
            <button
              className={`preview-toggle ${showPreview ? "active" : ""}`}
              onClick={() => setShowPreview(s => !s)}
              disabled={!plistOutput}
              data-tip="Toggle the live-generated XML preview; it updates as you edit."
            >
              {showPreview ? "Hide Preview" : "Preview XML"}
            </button>
            <button
              className={`download-header-btn ${!touched ? "btn-neutral" : isValid ? "btn-valid" : "btn-invalid"}`}
              onClick={handleDownload}
              data-tip-align="end"
              data-tip={
                touched && !isValid
                  ? `${totalErrors} required field${totalErrors !== 1 ? "s" : ""} missing`
                  : `Download ${filename}`
              }
            >
              Download .mobileconfig
              {touched && !isValid && totalErrors > 0 && (
                <span className="error-badge">{totalErrors}</span>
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
          {(dragActive || importStatus || pfmStatus) && (
            <div
              className={`import-drop-overlay${importStatus || pfmStatus ? " import-busy-overlay" : ""}`}
            >
              <div className="import-drop-message">
                {importStatus ||
                  pfmStatus ||
                  "Drop .mobileconfig or PFM manifest(s) to import"}
              </div>
            </div>
          )}
          {importNotice && (
            <ImportWarnings
              tone="info"
              warnings={[importNotice]}
              onClose={() => setImportNotice("")}
            />
          )}
          <ImportWarnings
            warnings={warnings}
            onClose={() => setWarnings([])}
          />
          {/* Profile identity */}
          <div
            className={`meta-form ${showErrors && metaErrors.length ? "has-errors" : ""}`}
          >
            <h2>Profile Identity</h2>
            {showErrors && metaErrors.length > 0 && (
              <div className="meta-errors">
                {metaErrors.map(e => (
                  <span key={e} className="payload-error-tag">
                    {e}
                  </span>
                ))}
              </div>
            )}
            <div className="meta-grid">
              <div
                className={`field ${hasMetaError("Display") ? "field-missing" : ""}`}
              >
                <LabelWithHelp
                  label="Display Name"
                  required
                  help="The human-readable name shown to users when they view or install this profile on their device."
                />
                <input
                  type="text"
                  value={meta.displayName}
                  onChange={e => setMetaField("displayName", e.target.value)}
                  placeholder="My Corporate Profile"
                />
              </div>
              <div
                className={`field ${hasMetaError("Identifier") ? "field-missing" : ""}`}
              >
                <LabelWithHelp
                  label="Identifier"
                  required
                  help={
                    <>
                      A reverse-DNS style string that uniquely identifies this
                      profile (e.g. <code>com.acme.wifi.corporate</code>). Used
                      by the OS to match against existing installed profiles for
                      updates.
                    </>
                  }
                />
                <input
                  type="text"
                  value={meta.identifier}
                  onChange={e => setMetaField("identifier", e.target.value)}
                  placeholder="com.example.profile"
                />
              </div>
              <div className="field">
                <LabelWithHelp
                  label="Organization"
                  help="The name of the organization that created this profile. Shown to users during installation."
                />
                <input
                  type="text"
                  value={meta.organization}
                  onChange={e => setMetaField("organization", e.target.value)}
                  placeholder="Acme Corp"
                />
              </div>
              <div className="field">
                <LabelWithHelp
                  label="Description"
                  help="A short explanation of what this profile does. Shown on the profile detail screen in Settings."
                />
                <input
                  type="text"
                  value={meta.description}
                  onChange={e => setMetaField("description", e.target.value)}
                  placeholder="Profile description"
                />
              </div>
              <div className="field">
                <LabelWithHelp
                  label="Scope"
                  help={
                    <>
                      <strong>System</strong> applies the profile device-wide.{" "}
                      <strong>User</strong> applies it only to the currently
                      logged-in user (macOS only).
                    </>
                  }
                />
                <select
                  value={meta.scope}
                  onChange={e => setMetaField("scope", e.target.value)}
                >
                  <option value="System">System</option>
                  <option value="User">User</option>
                </select>
              </div>
              <div className="field field-toggle">
                <LabelWithHelp
                  label="Removal Disallowed"
                  help="When enabled, users cannot manually remove this profile from their device. Requires MDM supervision or enrollment to take effect."
                />
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={meta.removalDisallowed}
                    onChange={e =>
                      setMetaField("removalDisallowed", e.target.checked)
                    }
                  />
                  <span className="toggle-slider" />
                </label>
              </div>
            </div>
          </div>

          {/* Payloads */}
          <div className="payloads-section">
            <div className="payloads-header">
              <h2>Payloads</h2>
              <ItemPicker
                schemas={mergedSchemasData.profiles}
                onAdd={addPayload}
                label="Add Payload"
              />
            </div>
            {!payloads.length && (
              <div className="empty-state">
                <p>No payloads added yet.</p>
                <p className="empty-hint">
                Click <strong>＋ Add Payload</strong> to choose from{" "}
                {Object.keys(mergedSchemasData.profiles).length} MDM payload
                types, or import a .mobileconfig / PFM manifest above.
                </p>
              </div>
            )}
            {payloads.map(p => {
              const schema = mergedSchemasData.profiles[p.profileId];
              return (
                <ItemForm
                  key={p.id}
                  badge={p.payloadType}
                  title={schema?.title}
                  description={schema?.description}
                  documentationUrl={schema?.documentationUrl}
                  payloadkeys={schema?.payloadkeys}
                  keyGroups={schema?.keyGroups}
                  domain={p.profileId}
                  values={p.values}
                  onChange={v => updatePayload(p.id, v)}
                  onRemove={() => removePayload(p.id)}
                  errors={showErrors ? payloadErrors[p.id] || [] : []}
                  showErrors={showErrors}
                  payloadSupportedOS={schema?.payload?.supportedOS}
                />
              );
            })}
          </div>
        </div>

        {showPreview && plistOutput && (
          <div className="preview-pane">
            <PreviewPanel content={plistOutput} filename={filename} />
          </div>
        )}
      </main>
    </>
  );
}
