// Which radio is this image (or this flash read-back) for?
// EdgeTX stamps "edgetx-<flavour>-<version> (<git>)" into the bootloader and the application;
// UltraEdge adds "UE <version>  git <hash>". The ROM DFU reports no radio identity, so these
// strings, read from flash before any write, are the wrong-radio guard.

export function findIdentity(bytes) {
  const text = new TextDecoder('latin1').decode(bytes);
  const flavours = new Set();
  for (const m of text.matchAll(/edgetx-([a-z0-9+]+)-[0-9A-Za-z.\-]+ \([0-9a-f]{8}\)/g)) flavours.add(m[1]);
  const ue = /UE (\d[0-9A-Za-z.\-]*) {1,2}git ([0-9a-f]{8})/.exec(text);
  return {
    flavours: [...flavours],
    flavour: flavours.size === 1 ? [...flavours][0] : null,
    ueVersion: ue ? ue[1] : null,
    ueGit: ue ? ue[2] : null,
  };
}

// 'match' | 'mismatch' | 'unknown' (the radio's flash names no EdgeTX flavour, or several).
export function compareIdentity(radio, image) {
  if (!image.flavour) return 'image-unknown';
  if (radio.flavours.length === 0) return 'unknown';
  if (radio.flavour === image.flavour) return 'match';
  return 'mismatch';
}
