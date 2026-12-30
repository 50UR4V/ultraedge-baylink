// Which release file is for this radio, and is the downloaded file really that one?
// The manifest is written by scripts/radio-flasher-stage.py beside the page (firmware/manifest.json): a browser page
// may not fetch GitHub release files itself (the file host sends no cross-origin permission; checked 2026-12-12).
//   { "version": "1.3.1", "git": "7df47432", "radios": { "tx16s": { "file": "...bin", "size": 1692884, "sha256": "…" } } }

const FILE_OK = /^[A-Za-z0-9][A-Za-z0-9._+-]*\.bin$/;   // a plain name in the firmware folder, nothing that walks out of it

// Returns the manifest, or throws with a sentence for the pilot.
export function parseManifest(m) {
  const bad = (why) => { throw new Error('The firmware list on this page is damaged (' + why + ').'); };
  if (!m || typeof m !== 'object') bad('not a list');
  if (!/^\d+\.\d+\.\d+$/.test(m.version ?? '')) bad('version');
  if (!/^[0-9a-f]{8}$/.test(m.git ?? '')) bad('git');
  if (!m.radios || typeof m.radios !== 'object') bad('radios');
  const radios = {};
  for (const [flavour, e] of Object.entries(m.radios)) {
    if (!/^[a-z0-9+]+$/.test(flavour)) bad('radio name');
    if (!FILE_OK.test(e?.file ?? '')) bad('file name');
    if (!Number.isInteger(e.size) || e.size <= 0) bad('size');
    if (!/^[0-9a-f]{64}$/.test(e.sha256 ?? '')) bad('checksum');
    radios[flavour] = { file: e.file, size: e.size, sha256: e.sha256 };
  }
  return { version: m.version, git: m.git, radios };
}

export function entryFor(manifest, flavour) {
  return (flavour && Object.hasOwn(manifest.radios, flavour)) ? manifest.radios[flavour] : null;
}

// The downloaded bytes against the manifest line and against what the image says about itself.
// `identity` is findIdentity(bytes). Returns null when all is well, else a sentence.
export function downloadProblem(manifest, flavour, entry, bytes, sha256Hex, identity) {
  if (bytes.length !== entry.size) return `The download is incomplete (${bytes.length} of ${entry.size} bytes).`;
  if (sha256Hex !== entry.sha256) return 'The downloaded file failed its checksum.';
  if (identity.flavour !== flavour) return `The downloaded file says it is for "${identity.flavour ?? 'no radio'}", not "${flavour}".`;
  if (identity.ueVersion !== manifest.version || identity.ueGit !== manifest.git)
    return `The downloaded file is UltraEdge ${identity.ueVersion ?? '?'} (${identity.ueGit ?? '?'}), not ${manifest.version} (${manifest.git}).`;
  return null;
}

// A write that was cut off can leave a flash that names no radio. The release file this page fetched and checked for
// the radio earlier in the session is then kept for the retry (the page asks the pilot to confirm the radio).
// Not kept: when the flash names any radio (the file is chosen again for it), or nothing was fetched before.
export function keepForRetry(radioId, haveImage, releaseFor) {
  return !!(radioId && radioId.flavours.length === 0 && haveImage && releaseFor);
}
