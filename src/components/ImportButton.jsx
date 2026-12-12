import { useRef } from "react";

export function ImportButton({
  onImport,
  onImportFiles,
  accept,
  label,
  multiple = false,
  tip,
}) {
  const inputRef = useRef(null);

  const handleChange = async e => {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length) return;
    if (multiple && onImportFiles) {
      await onImportFiles(files);
      return;
    }
    const text = await files[0].text();
    onImport(text, files[0].name);
  };

  return (
    <>
      <button
        className="import-btn"
        data-tip={tip}
        onClick={() => inputRef.current?.click()}
      >
        {label}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        onChange={handleChange}
        style={{ display: "none" }}
      />
    </>
  );
}
