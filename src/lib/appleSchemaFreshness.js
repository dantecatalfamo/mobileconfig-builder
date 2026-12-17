// Compare the baked Apple device-management catalog to GitHub `release`.
// README OS table only — not the seed_* branches. Failures are silent
// (offline, CSP, rate limits); the footer stays as-is.

const README_URL =
  "https://raw.githubusercontent.com/apple/device-management/release/README.md";
const MAX_README_CHARS = 256 * 1024;
const RELEASE_COMMITS_URL =
  "https://github.com/apple/device-management/commits/release";

export function parseAppleReadmeOSVersions(text) {
  const map = Object.create(null);
  const re =
    /\|\s*(iOS|macOS|tvOS|visionOS|watchOS)\s*\|\s*([\d.]+)\s*\|/gi;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    map[m[1].toLowerCase()] = m[2];
  }
  return map;
}

export function compareDottedVersion(a, b) {
  const pa = String(a || "")
    .split(".")
    .map(n => parseInt(n, 10) || 0);
  const pb = String(b || "")
    .split(".")
    .map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

export function liveVersionFromReadme(text) {
  const versions = parseAppleReadmeOSVersions(text);
  return versions.macos || versions.ios || Object.values(versions)[0] || "";
}

export async function fetchLiveAppleSchemaVersion({ signal } = {}) {
  const res = await fetch(README_URL, {
    headers: { Accept: "text/plain" },
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    throw new Error(`README HTTP ${res.status}`);
  }
  const len = Number(res.headers.get("content-length") || 0);
  if (len > MAX_README_CHARS) {
    throw new Error("README too large");
  }
  const text = await res.text();
  if (text.length > MAX_README_CHARS) {
    throw new Error("README too large");
  }
  const live = liveVersionFromReadme(text);
  if (!live) throw new Error("no OS version in README");
  return { live, commitsUrl: RELEASE_COMMITS_URL };
}
