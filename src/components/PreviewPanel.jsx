import { useMemo, useState } from "react";
import { redactJsonSecrets, redactPlistSecrets } from "../lib/secrets";

export function PreviewPanel({ content, filename }) {
  const [copied, setCopied] = useState(false);
  const [showSecrets, setShowSecrets] = useState(false);
  const isPlist =
    typeof content === "string" &&
    (content.includes("<plist") || content.includes("PayloadContent"));
  const isJson =
    !isPlist &&
    typeof content === "string" &&
    (String(filename || "").endsWith(".json") ||
      /^\s*[\[{]/.test(content));
  const canRedact = isPlist || isJson;
  const display = useMemo(() => {
    if (!canRedact || showSecrets) return content;
    return isPlist ? redactPlistSecrets(content) : redactJsonSecrets(content);
  }, [content, canRedact, isPlist, showSecrets]);
  const copy = () => {
    // Copy matches what is on screen (redacted unless secrets are shown).
    navigator.clipboard.writeText(display);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="preview-panel">
      <div className="preview-header">
        <span className="preview-title">Preview · {filename}</span>
        <div className="preview-actions">
          {canRedact && (
            <button
              type="button"
              className={showSecrets ? "preview-secrets-on" : undefined}
              onClick={() => setShowSecrets(s => !s)}
              data-tip={
                showSecrets
                  ? "Hide passwords and tokens in this preview."
                  : "Show passwords and tokens in this preview (Download is always full)."
              }
            >
              {showSecrets ? "Hide secrets" : "Show secrets"}
            </button>
          )}
          <button onClick={copy}>{copied ? "✓ Copied" : "Copy"}</button>
        </div>
      </div>
      <pre className="preview-code">{display}</pre>
    </div>
  );
}
