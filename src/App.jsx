import { useEffect, useMemo, useState } from "react";
import { MDMMode } from "./components/MDMMode";
import { DeclarativeMode } from "./components/DeclarativeMode";
import schemasData from "./schemas.json";
import { initTooltips } from "./lib/tooltip";
import {
  compareDottedVersion,
  fetchLiveAppleSchemaVersion,
} from "./lib/appleSchemaFreshness";
import { fetchAppleReleaseCatalog } from "./lib/appleSchemaFetch";

export default function App() {
  const [mode, setMode] = useState("mdm");
  const [liveCatalog, setLiveCatalog] = useState(null);
  const [schemaStale, setSchemaStale] = useState(null);
  const [schemaFetchStatus, setSchemaFetchStatus] = useState("");
  const [schemaFetchError, setSchemaFetchError] = useState("");

  const catalog = liveCatalog || schemasData;
  const catalogOS = catalog._meta?.appleOSVersion || "";
  const bakedAppleOS = schemasData._meta?.appleOSVersion || "";

  const staleTip = useMemo(() => {
    if (!schemaStale) return "";
    const session = catalogOS || bakedAppleOS || "the baked catalog";
    return `GitHub release is ${schemaStale.live}; this session is ${session}. Loads MDM and DDM YAML until reload.`;
  }, [schemaStale, catalogOS, bakedAppleOS]);

  useEffect(() => {
    initTooltips();
  }, []);

  useEffect(() => {
    const session = catalogOS || bakedAppleOS;
    if (!session) return undefined;
    const ac = new AbortController();
    (async () => {
      try {
        const { live, commitsUrl } = await fetchLiveAppleSchemaVersion({
          signal: ac.signal,
        });
        if (compareDottedVersion(live, session) > 0) {
          setSchemaStale({ baked: session, live, commitsUrl });
        } else {
          setSchemaStale(null);
        }
      } catch {
        /* offline / blocked / parse miss — leave the footer unchanged */
      }
    })();
    return () => ac.abort();
  }, [catalogOS, bakedAppleOS]);

  const handleLoadAppleSchemas = async () => {
    if (schemaFetchStatus || !schemaStale) return;
    setSchemaFetchError("");
    setSchemaFetchStatus("Listing Apple schemas…");
    try {
      const bundle = await fetchAppleReleaseCatalog({
        onProgress: (done, total) =>
          setSchemaFetchStatus(
            total <= 1
              ? "Downloading Apple schema…"
              : `Downloading Apple schemas… ${done}/${total}`,
          ),
      });
      setSchemaFetchStatus("Registering Apple schemas…");
      setLiveCatalog(bundle);
      const loaded = bundle._meta?.appleOSVersion || "";
      if (
        schemaStale?.live &&
        loaded &&
        compareDottedVersion(schemaStale.live, loaded) <= 0
      ) {
        setSchemaStale(null);
      }
    } catch (e) {
      setSchemaFetchError(
        e?.message || "Could not load Apple schemas from GitHub.",
      );
    } finally {
      setSchemaFetchStatus("");
    }
  };

  return (
    <div className="app">
      {schemaFetchStatus && (
        <div className="import-drop-overlay import-busy-overlay app-schema-busy">
          <div className="import-drop-message">{schemaFetchStatus}</div>
        </div>
      )}
      <header className="app-header">
        <div className="header-inner">
          <div className="logo">
            <span className="logo-icon">⚙</span>
            <span className="logo-text">
              mobileconfig <span className="logo-sub">builder</span>
            </span>
          </div>
          <div className="mode-switcher">
            <button
              className={`mode-btn ${mode === "mdm" ? "active" : ""}`}
              onClick={() => setMode("mdm")}
              data-tip="Classic configuration profiles built from per-payload forms, exported as .mobileconfig."
            >
              MDM Profiles
            </button>
            <button
              className={`mode-btn ${mode === "declarative" ? "active" : ""}`}
              onClick={() => setMode("declarative")}
              data-tip="Declarative Device Management declarations exported as JSON, no profile payloads."
            >
              Declarative
            </button>
          </div>
        </div>
      </header>

      {mode === "mdm" ? (
        <MDMMode schemasData={catalog} />
      ) : (
        <DeclarativeMode schemasData={catalog} />
      )}

      <footer className="app-footer app-footer-compact">
        <div className="footer-info">
          <div className="footer-left">
            <span>© Dante Catalfamo</span>
            <span className="footer-sep">·</span>
            <a
              href="https://github.com/dantecatalfamo/mobileconfig-builder/blob/master/LICENSE"
              target="_blank"
              rel="noopener noreferrer"
            >
              AGPL-3.0
            </a>
            <span className="footer-sep">·</span>
            <a
              href="https://github.com/dantecatalfamo/mobileconfig-builder"
              target="_blank"
              rel="noopener noreferrer"
            >
              Source
            </a>
            {catalog._appleLicense && (
              <>
                <span className="footer-sep">·</span>
                <details className="license-details license-details-inline">
                  <summary>
                    {catalogOS
                      ? `Apple schemas ${catalogOS} (MIT)`
                      : "Apple schemas (MIT)"}
                  </summary>
                  <pre className="license-text">{catalog._appleLicense}</pre>
                </details>
              </>
            )}
            {(schemaStale || schemaFetchStatus) && (
              <>
                <span className="footer-sep">·</span>
                <button
                  type="button"
                  className="footer-schema-btn schema-stale"
                  disabled={!!schemaFetchStatus}
                  onClick={handleLoadAppleSchemas}
                  data-tip={staleTip}
                >
                  {schemaFetchStatus || !schemaStale
                    ? "Loading…"
                    : `Load Apple schema ${schemaStale.live}`}
                </button>
              </>
            )}
            {schemaFetchError && (
              <>
                <span className="footer-sep">·</span>
                <span className="footer-schema-error">{schemaFetchError}</span>
              </>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
