import { useState, useMemo, useRef, useEffect, Fragment } from "react";

const titleCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

// Apple payloads (com.apple.* plus bare Apple domains like ".GlobalPreferences"
// and "loginwindow") are grouped before third-party ones in the picker.
function isAppleSchema(id, schema) {
  const type =
    schema?.payload?.payloadtype || schema?.payload?.declarationtype || id;
  return (
    type.startsWith("com.apple.") ||
    type.startsWith(".") ||
    type === "loginwindow"
  );
}

export function ItemPicker({ schemas, onAdd, label }) {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef(null);

  // Sort by the displayed title (what the user scans for), case-insensitively
  // with natural numbers; fall back to the id/payload type for ties. Plain
  // id sorting buries names under ASCII order (uppercase ids first, bare
  // ids like "ManagedInstalls" before every "com.*").
  const ids = useMemo(
    () =>
      Object.keys(schemas).sort((a, b) => {
        const ta = schemas[a]?.title || a;
        const tb = schemas[b]?.title || b;
        return titleCollator.compare(ta, tb) || titleCollator.compare(a, b);
      }),
    [schemas],
  );
  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    const matches = ids.filter(id => {
      const title = schemas[id]?.title || "";
      return id.toLowerCase().includes(q) || title.toLowerCase().includes(q);
    });
    // Apple group first, then third-party; ids is already title-sorted, so
    // a stable partition keeps each group alphabetical by title.
    return [
      ...matches.filter(id => isAppleSchema(id, schemas[id])),
      ...matches.filter(id => !isAppleSchema(id, schemas[id])),
    ];
  }, [ids, search, schemas]);

  // Reset active index when results change
  useEffect(() => {
    setActiveIdx(0);
  }, [filtered]);

  // Scroll active item into view
  useEffect(() => {
    const el = listRef.current?.querySelectorAll(".picker-item")[activeIdx];
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  const handlePick = id => {
    onAdd(id);
    setSearch("");
    setOpen(false);
  };

  const handleKeyDown = e => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx(i => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx(i => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && filtered[activeIdx]) {
      handlePick(filtered[activeIdx]);
    } else if (e.key === "Escape") {
      setOpen(false);
      setSearch("");
    }
  };

  return (
    <div className="payload-picker">
      <button
        className="add-payload-btn"
        onClick={() => setOpen(o => !o)}
        data-tip="Search by display name or payload type, then select one to add."
        data-tip-align="end"
      >
        {open ? "✕ Cancel" : `＋ ${label}`}
      </button>
      {open && (
        <div className="picker-panel">
          <div className="picker-header">
            <button className="picker-close" onClick={() => { setOpen(false); setSearch(""); }}>✕ Cancel</button>
          </div>
          <input
            autoFocus
            type="text"
            placeholder={`Search ${label.toLowerCase()}…`}
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={handleKeyDown}
            className="picker-search"
          />
          <div className="picker-list" ref={listRef}>
            {filtered.map((id, i) => {
              const apple = isAppleSchema(id, schemas[id]);
              const prevApple =
                i > 0 && isAppleSchema(filtered[i - 1], schemas[filtered[i - 1]]);
              return (
                <Fragment key={id}>
                  {apple && !prevApple && (
                    <div className="picker-group">Apple</div>
                  )}
                  {!apple && (i === 0 || prevApple) && (
                    <div className="picker-group">Third-party</div>
                  )}
                  <button
                    className={`picker-item ${i === activeIdx ? "active" : ""}`}
                    onMouseEnter={() => setActiveIdx(i)}
                    onClick={() => handlePick(id)}
                  >
                    <span className="picker-title">{schemas[id]?.title || id}</span>
                    <span className="picker-id">
                      {schemas[id]?.payload?.declarationtype ||
                        schemas[id]?.payload?.payloadtype ||
                        id}
                    </span>
                  </button>
                </Fragment>
              );
            })}
            {!filtered.length && <div className="picker-empty">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}
