// Radio flasher (ultraedge.app/update): WebUSB -> STM32 ROM DFU (0483:df11), for the radios in lib/radios.js.
// Flow: connect (read-only: the radio's flash names the radio), fetch the release file for that radio from the folder
// staged beside the page (lib/catalog.js; a file picked by hand overrides it), then erase, write, read back.
// Bench only (?bench; release firmware has no such request): a radio that is switched on can be asked to restart into update mode over Web Serial (ADR-0076, lib/ueproto.js):
// the pilot holds ENTER on the radio, the serial port goes, and the ROM DFU shows up with the cable untouched.
// No leave request is ever sent (lib/dfuse.js): the session ends with unplug, then the power button.
import { DfuSe, parseLayout, flashImage } from './lib/dfuse.js';
import { findIdentity, compareIdentity } from './lib/identity.js';
import { UpdateRequest } from './lib/ueproto.js';
import { SUPPORTED } from './lib/radios.js';
import { steadySleep } from './lib/timer.js';
import { parseManifest, entryFor, downloadProblem, keepForRetry } from './lib/catalog.js';

const FLASH_BASE = 0x08000000;
const USB_STATES = {
  '0483:df11': 'dfu',
  '0483:5740': 'The radio is switched on in serial mode. Unplug it, switch it off and plug it in again.',
  '0483:5720': 'The radio is in SD card or bootloader mode. Unplug, switch it off, plug in again, then connect.',
  '1209:4f54': 'The radio is switched on in joystick mode. Unplug it, switch it off, plug it in again, then connect.',
};

const $ = (id) => document.getElementById(id);
const hex = (n, w = 4) => n.toString(16).padStart(w, '0');
const t0 = performance.now();
function log(msg) {
  $('log').textContent += `${((performance.now() - t0) / 1000).toFixed(2).padStart(8)}  ${msg}\n`;
}
function note(el, cls, text) { el.className = 'note ' + cls; el.textContent = text; }

const dfuSleep = steadySleep(() => new Worker(new URL('./lib/timer-worker.js', import.meta.url)));
const S = { image: null, imageId: null, manual: false, releaseFor: null, manifest: null, dev: null, dfu: null, layout: null, radioId: null, busy: false };

if (!navigator.usb) $('unsupported').hidden = false;

// ---- 1. firmware: the release staged beside the page, or a file picked by hand
const sha256Hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => hex(b, 2)).join('');
function showImage(name, sha, from) {
  $('fileInfo').textContent =
    `${from}: ${name}\nFor: ${S.imageId.flavour ?? 'unknown radio'} · UltraEdge ${S.imageId.ueVersion ?? '?'} (${S.imageId.ueGit ?? '?'}) · ${S.image.length.toLocaleString()} bytes\nSHA-256 ${sha}`;
}
async function loadManifest() {
  try {
    const r = await fetch('firmware/manifest.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    S.manifest = parseManifest(await r.json());
    note($('releaseInfo'), '', `Current release: UltraEdge ${S.manifest.version} (${S.manifest.git}). The page fetches the file for your radio once it has identified it.`);
    log(`manifest ${S.manifest.version} ${S.manifest.git} radios ${Object.keys(S.manifest.radios).join(',')}`);
  } catch (e) {
    S.manifest = null; $('ownFile').open = true;
    note($('releaseInfo'), 'warn', 'This page has no release files. Pick the firmware file yourself below.');
    log('manifest: ' + e.message);
  }
}
// The release file for the radio just identified. Every failure leaves S.image empty and says why.
async function useRelease() {
  if (S.manual) return;
  // After a cut-off write the flash may name no radio any more. The file fetched for this radio earlier in this
  // page session is kept, so the retry needs no file from the pilot; judge() then asks for the confirmation.
  if (keepForRetry(S.radioId, !!S.image, S.releaseFor)) {
    log(`release: flash names no radio, keeping the file fetched for ${S.releaseFor}`);
    if (!$('fileInfo').textContent.includes('Kept from before')) $('fileInfo').textContent += `\nKept from before: the radio's flash no longer names a radio.`;
    return;
  }
  S.image = null; S.imageId = null; S.releaseFor = null; $('fileInfo').textContent = '';
  if (!S.manifest || !S.radioId) return;
  const flavour = S.radioId.flavour;
  if (!flavour) { $('fileInfo').textContent = 'The radio\'s flash does not name one radio, so the page cannot choose a file. Pick it yourself below.'; $('ownFile').open = true; return; }
  const entry = entryFor(S.manifest, flavour);
  if (!entry) { $('fileInfo').textContent = `This page has no UltraEdge file for "${flavour}".`; return; }
  try {
    $('fileInfo').textContent = `Fetching UltraEdge ${S.manifest.version} for ${SUPPORTED[flavour]?.name ?? flavour}…`;
    const r = await fetch('firmware/' + entry.file, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const sha = await sha256Hex(bytes), id = findIdentity(bytes);
    const problem = downloadProblem(S.manifest, flavour, entry, bytes, sha, id);
    log(`release ${entry.file} ${bytes.length} B sha256 ${sha} id ${JSON.stringify(id)} ${problem ?? 'ok'}`);
    if (problem) { $('fileInfo').textContent = problem + ' Nothing will be written. Reload the page and try again.'; return; }
    S.image = bytes; S.imageId = id; S.releaseFor = flavour; showImage(entry.file, sha, 'Release file, checked');
  } catch (e) {
    log('release fetch: ' + e.message);
    $('fileInfo').textContent = 'Could not fetch the firmware file (' + e.message + '). Check the internet connection and reload the page.';
  }
}
async function fileChosen() {
  const f = $('file').files[0];
  S.manual = !!f; $('clearFile').hidden = !f;
  if (f) {
    S.releaseFor = null;
    S.image = new Uint8Array(await f.arrayBuffer());
    S.imageId = findIdentity(S.image);
    const sha = await sha256Hex(S.image);
    showImage(f.name, sha, 'Your file');
    log(`file ${f.name} ${S.image.length} B sha256 ${sha} id ${JSON.stringify(S.imageId)}`);
  } else await useRelease();
  judge();
}
$('file').addEventListener('change', fileChosen);
$('clearFile').addEventListener('click', () => { $('file').value = ''; fileChosen(); });

// ---- 2. radio
async function readDescriptors(dev) {
  const cfg = await dev.controlTransferIn({ requestType: 'standard', recipient: 'device', request: 6, value: 0x0200, index: 0 }, 1024);
  const b = new Uint8Array(cfg.data.buffer, cfg.data.byteOffset, cfg.data.byteLength);
  const alts = []; let transferSize = 2048;
  for (let i = 0; i + 1 < b.length && b[i] > 0; i += b[i]) {
    if (b[i + 1] === 4) alts.push({ intf: b[i + 2], alt: b[i + 3], cls: b[i + 5], sub: b[i + 6], iName: b[i + 8] });
    if (b[i + 1] === 0x21 && b[i] >= 7) transferSize = b[i + 5] | (b[i + 6] << 8);
  }
  for (const a of alts.filter((x) => x.cls === 0xfe && x.sub === 1 && x.iName)) {
    const s = await dev.controlTransferIn({ requestType: 'standard', recipient: 'device', request: 6, value: 0x0300 | a.iName, index: 0x0409 }, 255);
    a.name = new TextDecoder('utf-16le').decode(new Uint8Array(s.data.buffer, s.data.byteOffset + 2, s.data.byteLength - 2));
  }
  return { alts, transferSize };
}

// Opens the radio in update mode and reads its flash. `pick` returns the USB device: the browser's picker on a
// click, or the device this page was already allowed to use when the radio has just restarted by itself.
async function connectRadio(pick) {
  if (S.busy) return;
  S.busy = true; setButtons();
  S.dfu = null; S.radioId = null; S.layout = null;
  try {
    if (S.dev?.opened) await S.dev.close().catch(() => {});
    const dev = await pick();
    const id = `${hex(dev.vendorId)}:${hex(dev.productId)}`;
    log(`picked ${id} "${dev.productName}" serial ${dev.serialNumber}`);
    if (USB_STATES[id] !== 'dfu') { $('radioInfo').textContent = USB_STATES[id] ?? 'Not a radio in update mode.'; return; }
    await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(1);
    const { alts, transferSize } = await readDescriptors(dev);
    const flash = alts.find((a) => a.name?.startsWith('@Internal Flash'));
    if (!flash) throw new Error('The radio does not offer its internal flash over DFU.');
    log(`dfu intf ${flash.intf} alt ${flash.alt} xfer ${transferSize} "${flash.name}"`);
    await dev.claimInterface(flash.intf);
    await dev.selectAlternateInterface(flash.intf, flash.alt);
    const ctl = { requestType: 'class', recipient: 'interface', index: flash.intf };
    const io = {
      out: async (request, value, data) => {
        const r = await dev.controlTransferOut({ ...ctl, request, value }, data);
        if (r.status !== 'ok') throw new Error('USB transfer ' + r.status);
      },
      in: async (request, value, length) => {
        const r = await dev.controlTransferIn({ ...ctl, request, value }, length);
        if (r.status !== 'ok') throw new Error('USB transfer ' + r.status);
        return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      },
    };
    S.dev = dev; S.layout = parseLayout(flash.name); S.dfu = new DfuSe(io, { transferSize, sleep: dfuSleep });
    const size = S.layout.sectors.reduce((n, s) => n + s.size, 0);
    $('radioInfo').textContent = 'Reading the radio…';
    const start = performance.now();
    const back = await S.dfu.read(FLASH_BASE, size, (a, b) => { $('radioInfo').textContent = `Reading the radio… ${Math.round((100 * a) / b)} %`; });
    S.radioId = { ...findIdentity(back), flashSize: size };
    log(`read ${size} B in ${Math.round(performance.now() - start)} ms id ${JSON.stringify(S.radioId)}`);
    $('radioInfo').textContent = S.radioId.flavours.length
      ? `Radio: ${S.radioId.flavours.join(', ')} · UltraEdge ${S.radioId.ueVersion ?? 'not found'} (${S.radioId.ueGit ?? '?'}) · flash ${size / 1024} KB`
      : `The radio's flash names no EdgeTX radio · flash ${size / 1024} KB`;
    await useRelease();
  } catch (e) {
    if (e.name !== 'NotFoundError') { $('radioInfo').textContent = 'Could not read the radio: ' + e.message; log('connect error: ' + e.message); }
  } finally { S.busy = false; setButtons(); judge(); }
}
$('connect').addEventListener('click', () => connectRadio(() => navigator.usb.requestDevice({
  filters: Object.keys(USB_STATES).map((k) => ({ vendorId: parseInt(k.slice(0, 4), 16), productId: parseInt(k.slice(5), 16) })),
})));
function setButtons() {
  $('connect').disabled = S.busy || !navigator.usb;
  $('restart').disabled = S.busy || !navigator.usb || !navigator.serial;
}

// ---- 2a. a radio that is switched on: ask it to restart into update mode (Web Serial)
const RESTART_SAYS = {
  'no-reply': 'The radio did not answer. Set its USB mode to Serial (VCP) and try again, or switch it off and plug it in.',
  'old-firmware': 'This radio\'s firmware cannot restart into update mode by itself. Unplug it, switch it off, plug it in again, then connect.',
  'declined': 'Not confirmed on the radio, so nothing was changed. Try again and hold ENTER when the radio asks.',
  'refused-live': 'The radio refused: a model may be flying. Switch the receiver off and try again.',
  'refused-usb': 'The radio refused: it only restarts on a USB cable that also powers it.',
  'silent': 'The radio stopped answering. Unplug it, switch it off, plug it in again, then connect.',
  'port-lost': 'The cable or the radio went before the radio was asked. Plug it in and try again.',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function dfuDeviceAllowed(waitMs) {   // the ROM DFU takes under a second to appear after the restart
  for (const end = performance.now() + waitMs; performance.now() < end; await sleep(250)) {
    const d = (await navigator.usb.getDevices()).find((x) => x.vendorId === 0x0483 && x.productId === 0xdf11);
    if (d) return d;
  }
  return null;
}
$('restart').addEventListener('click', async () => {
  if (S.busy) return;
  const info = $('restartInfo');
  let port;
  try { port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x0483, usbProductId: 0x5740 }] }); }
  catch (e) { if (e.name !== 'NotFoundError') note(info, 'error', 'Could not open the radio\'s serial port: ' + e.message); return; }
  S.busy = true; setButtons(); note(info, '', 'Asking the radio…');
  const req = new UpdateRequest(); let writer, reader, timer, lost = false;
  const now = () => performance.now();
  const send = (frames) => { for (const f of frames) writer.write(f).catch(() => { lost = true; }); };
  try {
    await port.open({ baudRate: 115200 });
    writer = port.writable.getWriter(); reader = port.readable.getReader();
    send(req.start(now())); log('restart: HELLO sent');
    let shown = '';
    timer = setInterval(() => {
      send(req.tick(now()));
      if (req.state === 'done') reader.cancel().catch(() => {});
    }, 100);
    while (req.state !== 'done' && !lost) {
      let r;
      try { r = await reader.read(); } catch { lost = true; break; }   // the port went: the restart, or the cable
      if (r.done) { lost = lost || req.state !== 'done'; break; }
      send(req.onBytes(r.value, now()));
      if (req.state !== shown) {
        shown = req.state; log(`restart: ${shown}${req.caps != null ? ' caps 0x' + hex(req.caps, 8) : ''}`);
        if (shown === 'asking') note(info, 'warn', 'The radio is asking "Update firmware?". Hold ENTER on the radio now. EXIT cancels.');
      }
    }
  } catch (e) { log('restart error: ' + e.message); lost = true; }
  clearInterval(timer);
  if (lost) req.portLost();
  try { reader?.releaseLock(); writer?.releaseLock(); await port.close(); } catch { /* the port is already gone */ }
  log(`restart: result ${req.result}${req.reason != null ? ' reason ' + req.reason : ''}`);
  S.busy = false; setButtons();
  if (req.result !== 'restarted') {
    note(info, req.result === 'declined' ? 'warn' : 'error', RESTART_SAYS[req.result] ?? `The radio refused (reason ${req.reason}).`);
    return;
  }
  note(info, '', 'Waiting for the radio in update mode… Keep the cable in.');
  const dev = await dfuDeviceAllowed(8000);
  if (dev) { note(info, 'ok', 'The radio is in update mode.'); log('restart: DFU device already allowed, connecting'); await connectRadio(async () => dev); }
  else note(info, 'ok', 'The radio\'s serial port went. If you held ENTER, the radio is now in update mode with its screen off: click "Connect and identify" and pick "STM32 BOOTLOADER". If the cable came out, plug it in and start again.');
});

navigator.usb?.addEventListener('disconnect', (ev) => {
  if (ev.device !== S.dev) return;
  log('radio unplugged');
  S.dev = null; S.dfu = null; S.radioId = null;
  if (!S.busy) { $('radioInfo').textContent = 'Radio unplugged.'; judge(); }
});

// ---- 3. may we write?
function judge() {
  const v = $('verdict'); let ok = false; $('unknownRow').hidden = true;
  if (!S.dfu || !S.radioId) note(v, '', 'Connect the radio first.');
  else if (!S.image) note(v, '', 'No firmware file yet: see step 1.');
  else {
    const radio = SUPPORTED[S.imageId.flavour];
    const cmp = compareIdentity(S.radioId, S.imageId);
    if (cmp === 'image-unknown') note(v, 'error', 'This file does not say which radio it is for. It will not be written.');
    else if (!radio) note(v, 'error', `This page does not update this radio ("${S.imageId.flavour}").`);
    else if (S.radioId.flashSize !== radio.flashSize) note(v, 'error', `This is not a ${radio.name}: its flash is ${S.radioId.flashSize / 1024} KB.`);
    else if (S.image.length > radio.flashSize) note(v, 'error', 'The file is larger than the radio\'s flash.');
    else if (cmp === 'mismatch') note(v, 'error', `Wrong file: the radio is "${S.radioId.flavours.join(', ')}", the file is for "${S.imageId.flavour}". It will not be written.`);
    else if (cmp === 'unknown') { note(v, 'warn', 'The radio could not be identified from its flash.'); $('unknownRow').hidden = false; ok = $('unknownOk').checked; }
    else {
      const same = S.radioId.ueVersion && S.radioId.ueVersion === S.imageId.ueVersion && S.radioId.ueGit === S.imageId.ueGit;
      note(v, 'ok', same ? `${radio.name}: UltraEdge ${S.imageId.ueVersion} is already on the radio. Updating writes it again.`
        : `Ready: ${radio.name}, UltraEdge ${S.radioId.ueVersion ?? '?'} → ${S.imageId.ueVersion ?? '?'}.`);
      ok = true;
    }
  }
  $('flash').disabled = !ok || S.busy;
}
$('unknownOk').addEventListener('change', judge);

const PHASES = { erase: 'Erasing', write: 'Writing', verify: 'Checking' };
$('flash').addEventListener('click', async () => {
  if (S.busy) return;
  S.busy = true; $('flash').disabled = true; setButtons(); $('file').disabled = true; $('clearFile').disabled = true;
  $('progress').hidden = false; $('keepIn').hidden = false; note($('result'), '', '');
  const leaveGuard = (e) => { e.preventDefault(); e.returnValue = ''; };
  addEventListener('beforeunload', leaveGuard);
  // A hidden tab can be slowed or put to sleep by the browser, and a sleeping computer drops the USB link.
  const tabShown = () => {
    $('hiddenTab').hidden = document.visibilityState === 'visible' && !wasHidden;
    if (document.visibilityState !== 'visible') { wasHidden = true; document.title = 'Keep this tab open: updating the radio'; log('tab hidden during the update'); }
    else { document.title = title; keepAwake(); }
  };
  const title = document.title; let wasHidden = false, lock = null;
  const keepAwake = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; } };
  document.addEventListener('visibilitychange', tabShown); tabShown();
  try {
    log(`flash start ${S.image.length} B at 0x${hex(FLASH_BASE, 8)}`);
    const t = await flashImage(S.dfu, S.layout, FLASH_BASE, S.image, {
      now: () => performance.now(),
      onPhase: (p, a, b) => {
        $('phase').textContent = p === 'erase' ? `${PHASES[p]}… block ${a} of ${b}` : `${PHASES[p]}… ${Math.round((100 * a) / b)} %`;
        $('bar').value = a / b;
      },
    });
    log(`flash ok: erase ${Math.round(t.erase)} ms, write ${Math.round(t.write)} ms, verify ${Math.round(t.verify)} ms`);
    $('phase').textContent = `Done in ${Math.round((t.erase + t.write + t.verify) / 1000)} s (erase ${(t.erase / 1000).toFixed(1)} s, write ${(t.write / 1000).toFixed(1)} s, check ${(t.verify / 1000).toFixed(1)} s).`;
    note($('result'), 'ok', `UltraEdge ${S.imageId.ueVersion ?? ''} is on the radio and checked. Unplug the cable, then press the power button.`);
  } catch (e) {
    log('flash error: ' + e.message);
    note($('result'), 'error', `${e.message} The radio is not damaged: switch it off, plug it in again and retry. Use Copy log for diagnostics.`);
  } finally {
    removeEventListener('beforeunload', leaveGuard); $('keepIn').hidden = true; $('hiddenTab').hidden = true;
    document.removeEventListener('visibilitychange', tabShown); document.title = title; lock?.release().catch(() => {});
    S.busy = false; setButtons(); $('file').disabled = false; $('clearFile').disabled = false; judge();
  }
});

$('copyLog').addEventListener('click', () => navigator.clipboard.writeText($('log').textContent));
setButtons();
loadManifest();
$('switchedOn').hidden = !new URLSearchParams(location.search).has('bench');
log(`page loaded, WebUSB ${navigator.usb ? 'available' : 'missing'}, Web Serial ${navigator.serial ? 'available' : 'missing'}, ${navigator.userAgent}`);
