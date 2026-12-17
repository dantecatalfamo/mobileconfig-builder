// Download Apple device-management YAML from GitHub `release` and build the
// same catalog shape as scripts/update-schemas.js. Session-only — does not
// write the baked SPA. Official `release` only (not seed_*).

import yaml from "js-yaml";
import { ingestParsedYaml, yamlDocsToBundle } from "./appleYaml";
import { liveVersionFromReadme } from "./appleSchemaFreshness";

const REPO = "apple/device-management";
const BRANCH = "release";
const TREE_URL = `https://api.github.com/repos/${REPO}/git/trees/${BRANCH}?recursive=1`;
const RAW = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;

const MAX_TREE_CHARS = 8 * 1024 * 1024;
const MAX_FILE_CHARS = 2 * 1024 * 1024;
const MAX_FILES = 400;

async function readCappedText(res, maxChars, label) {
  const cl = Number(res.headers.get("content-length"));
  if (Number.isFinite(cl) && cl > maxChars) {
    throw new Error(
      `${label} is too large (${Math.round(cl / 1024 / 1024)} MiB).`,
    );
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (text.length > maxChars) {
      throw new Error(
        `${label} is too large (${Math.round(text.length / 1024 / 1024)} MiB).`,
      );
    }
    return text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (text.length > maxChars) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new Error(
        `${label} is too large (${Math.round(text.length / 1024 / 1024)} MiB).`,
      );
    }
  }
  text += decoder.decode();
  return text;
}

function declarationCategory(path) {
  // declarative/declarations/configurations/foo.yaml → configurations
  const parts = path.split("/");
  const i = parts.indexOf("declarations");
  if (i >= 0 && parts[i + 1] && parts[i + 1] !== parts.at(-1)) {
    return parts[i + 1];
  }
  return "other";
}

function wantedPaths(tree) {
  const paths = [];
  for (const e of tree.tree || []) {
    if (e.type !== "blob" || !e.path) continue;
    const p = e.path;
    if (p === "README.md" || p === "LICENSE.txt") {
      paths.push(p);
      continue;
    }
    if (p === "mdm/profiles/CommonPayloadKeys.yaml") {
      paths.push(p);
      continue;
    }
    if (p === "mdm/profiles/TopLevel.yaml") {
      paths.push(p);
      continue;
    }
    if (
      p.startsWith("mdm/profiles/") &&
      p.endsWith(".yaml") &&
      p.split("/")[2]?.startsWith("com.apple.")
    ) {
      paths.push(p);
      continue;
    }
    if (p.startsWith("declarative/declarations/") && p.endsWith(".yaml")) {
      paths.push(p);
    }
  }
  return [...new Set(paths)].sort().slice(0, MAX_FILES);
}

async function fetchText(path, { signal } = {}) {
  const res = await fetch(`${RAW}${path}`, {
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    throw new Error(`${path} HTTP ${res.status}`);
  }
  return readCappedText(res, MAX_FILE_CHARS, path);
}

/**
 * @param {{ onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} [opts]
 * @returns {Promise<object>} schemasData-shaped bundle
 */
export async function fetchAppleReleaseCatalog({
  onProgress,
  signal,
} = {}) {
  const treeRes = await fetch(TREE_URL, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
    signal,
  });
  if (!treeRes.ok) {
    throw new Error(
      `GitHub tree request failed (HTTP ${treeRes.status}). Try again later.`,
    );
  }
  const treeText = await readCappedText(
    treeRes,
    MAX_TREE_CHARS,
    "GitHub tree listing",
  );
  let tree;
  try {
    tree = JSON.parse(treeText);
  } catch {
    throw new Error("GitHub tree listing was not valid JSON.");
  }
  const paths = wantedPaths(tree);
  if (!paths.some(p => p.startsWith("mdm/profiles/com.apple."))) {
    throw new Error("no Apple MDM profile YAML found on GitHub release.");
  }

  const texts = Object.create(null);
  let done = 0;
  const queue = [...paths];
  const worker = async () => {
    while (queue.length) {
      const path = queue.shift();
      texts[path] = await fetchText(path, { signal });
      done++;
      onProgress?.(done, paths.length);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(8, paths.length) }, worker),
  );

  const profiles = Object.create(null);
  const declarations = Object.create(null);
  let common;
  let topLevel;
  let declarationBase;
  let appleLicense = "";
  let appleOSVersion;

  for (const path of paths) {
    const text = texts[path];
    if (path === "README.md") {
      appleOSVersion = liveVersionFromReadme(text) || undefined;
      continue;
    }
    if (path === "LICENSE.txt") {
      appleLicense = String(text || "").trim();
      continue;
    }
    let data;
    try {
      data = yaml.load(text);
    } catch (e) {
      throw new Error(`${path}: ${e.message || "invalid YAML"}`);
    }
    if (path === "mdm/profiles/CommonPayloadKeys.yaml") {
      common = data;
      continue;
    }
    if (path === "mdm/profiles/TopLevel.yaml") {
      topLevel = data;
      continue;
    }
    if (path.endsWith("declarationbase.yaml")) {
      declarationBase = data;
      continue;
    }
    let clean;
    try {
      clean = ingestParsedYaml(data);
    } catch (e) {
      continue;
    }
    if (!clean) continue;
    if (path.startsWith("mdm/profiles/")) {
      const id = path.split("/").pop().replace(/\.yaml$/, "");
      profiles[id] = clean;
    } else if (path.startsWith("declarative/declarations/")) {
      const id = path.split("/").pop().replace(/\.yaml$/, "");
      clean._category = declarationCategory(path);
      declarations[id] = clean;
    }
  }

  const n = Object.keys(profiles).length;
  if (!n) {
    throw new Error("no usable Apple profile YAML in the GitHub release dump.");
  }

  return yamlDocsToBundle({
    profiles,
    declarations,
    common,
    topLevel,
    declarationBase,
    appleLicense,
    appleOSVersion,
  });
}
