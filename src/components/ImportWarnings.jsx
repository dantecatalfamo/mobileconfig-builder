export function ImportWarnings({ warnings, onClose, tone = "warning" }) {
  if (!warnings || !warnings.length) return null;
  const info = tone === "info";
  return (
    <div className={`import-warnings${info ? " import-warnings--info" : ""}`}>
      <div className="import-warnings-header">
        <span className="import-warnings-title">
          Import notes ({warnings.length})
        </span>
        <button
          className="import-warnings-close"
          onClick={onClose}
          aria-label={
            info ? "Dismiss import notice" : "Dismiss import warnings"
          }
        >
          ×
        </button>
      </div>
      <ul className="import-warnings-list">
        {warnings.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </div>
  );
}
