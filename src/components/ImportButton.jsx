import { useRef } from "react";
import { assertFileSize } from "../lib/parse";

export function ImportButton({
  onImport,
  onImportFiles,
  accept,
  label,
  multiple = false,
  tip,
  disabled = false,
  busyLabel,
}) {
  const inputRef = useRef(null);

  const handleChange = async e => {
    if (disabled) {
      e.target.value = "";
      return;
    }
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length) return;
    if (multiple && onImportFiles) {
      await onImportFiles(files);
      return;
    }
    try {
      assertFileSize(files[0]);
      const text = await files[0].text();
      await onImport(text, files[0].name);
    } catch (err) {
      await onImport(err, files[0].name);
    }
  };

  return (
    <>
      <button
        className="import-btn"
        data-tip={tip}
        disabled={disabled}
        style={disabled ? { opacity: 0.65, cursor: "wait" } : undefined}
        onClick={() => inputRef.current?.click()}
      >
        {busyLabel || label}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={handleChange}
        style={{ display: "none" }}
      />
    </>
  );
}
