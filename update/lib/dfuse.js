// DfuSe (ST's DFU 1.1a extension) host for the STM32 ROM bootloader, 0483:df11.
// Transport-free: `io` supplies the two control transfers, so the same code runs over WebUSB
// and against the simulated radio in test/.
//   io.out(request, value, bytes)  -> Promise<void>        class/interface OUT
//   io.in(request, value, length)  -> Promise<Uint8Array>  class/interface IN
//
// Rule from the bench (UltraEdge 3.x FACTS, 2026-12-12): never send the leave request to a
// TX16S. It hung the radio until the battery was disconnected. This file has no leave call;
// a session ends with the pilot unplugging the cable.

export const REQ = { DNLOAD: 1, UPLOAD: 2, GETSTATUS: 3, CLRSTATUS: 4, GETSTATE: 5, ABORT: 6 };
export const STATE = { IDLE: 2, DNLOAD_SYNC: 3, DNBUSY: 4, DNLOAD_IDLE: 5, UPLOAD_IDLE: 9, ERROR: 10 };

const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "@Internal Flash  /0x08000000/04*016Kg,01*064Kg,07*128Kg" -> { name, sectors[] }
export function parseLayout(str) {
  if (!str || str[0] !== '@') throw new Error('Not a DfuSe memory description: ' + str);
  const parts = str.slice(1).split('/');
  const name = parts[0].trim();
  const sectors = [];
  for (let i = 1; i + 1 < parts.length; i += 2) {
    let addr = parseInt(parts[i], 16);
    for (const seg of parts[i + 1].split(',')) {
      const m = /^\s*(\d+)\*(\d+)(.)([a-g])\s*$/.exec(seg);
      if (!m) throw new Error('Bad DfuSe segment: ' + seg);
      const size = parseInt(m[2], 10) * (m[3] === 'K' ? 1024 : m[3] === 'M' ? 1048576 : 1);
      const bits = m[4].charCodeAt(0) - 96;
      for (let n = 0; n < parseInt(m[1], 10); n++) {
        sectors.push({ start: addr, size, readable: !!(bits & 1), erasable: !!(bits & 2), writable: !!(bits & 4) });
        addr += size;
      }
    }
  }
  return { name, sectors };
}

export function sectorsFor(layout, addr, length) {
  const end = addr + length;
  const hit = layout.sectors.filter((s) => s.start < end && s.start + s.size > addr);
  const covered = hit.reduce((n, s) => n + Math.min(end, s.start + s.size) - Math.max(addr, s.start), 0);
  if (covered !== length) throw new Error('The image does not fit the flash layout');
  const bad = hit.find((s) => !s.erasable || !s.writable);
  if (bad) throw new Error('Flash sector at 0x' + bad.start.toString(16) + ' is not writable');
  return hit;
}

export class DfuSe {
  constructor(io, { transferSize = 2048, sleep = defaultSleep } = {}) {
    this.io = io;
    this.xfer = transferSize;
    this.sleep = sleep;
  }

  async getStatus() {
    const b = await this.io.in(REQ.GETSTATUS, 0, 6);
    if (b.length < 6) throw new Error('Short status reply from the radio');
    return { status: b[0], poll: b[1] | (b[2] << 8) | (b[3] << 16), state: b[4] };
  }

  // Bring the device to dfuIDLE whatever it was doing.
  async toIdle() {
    for (let i = 0; i < 6; i++) {
      const st = await this.getStatus();
      if (st.state === STATE.IDLE) return;
      if (st.state === STATE.ERROR) await this.io.out(REQ.CLRSTATUS, 0, new Uint8Array(0));
      else await this.io.out(REQ.ABORT, 0, new Uint8Array(0));
    }
    throw new Error('The radio did not return to idle');
  }

  // One download request and its two-step status poll. The ROM starts the operation on the
  // first status read and reports how long to wait.
  async download(block, bytes, what) {
    await this.io.out(REQ.DNLOAD, block, bytes);
    let st = await this.getStatus();
    for (let i = 0; st.state === STATE.DNBUSY; i++) {
      if (i > 200) throw new Error(what + ': the radio stayed busy');
      await this.sleep(st.poll);
      st = await this.getStatus();
    }
    if (st.state !== STATE.DNLOAD_IDLE || st.status !== 0) {
      throw new Error(`${what} failed (status ${st.status}, state ${st.state})`);
    }
  }

  setAddress(addr) { return this.download(0, new Uint8Array([0x21, ...le32(addr)]), 'Set address'); }
  eraseSector(addr) { return this.download(0, new Uint8Array([0x41, ...le32(addr)]), 'Erase'); }

  async read(addr, length, onProgress = () => {}) {
    await this.toIdle();
    await this.setAddress(addr);
    await this.toIdle();
    const out = new Uint8Array(length);
    let done = 0;
    for (let block = 2; done < length; block++) {
      const want = Math.min(this.xfer, length - done);
      const b = await this.io.in(REQ.UPLOAD, block, want);
      if (b.length !== want) throw new Error('Short read from the radio at ' + done);
      out.set(b, done);
      done += want;
      onProgress(done, length);
    }
    await this.toIdle();
    return out;
  }

  async erase(sectors, onProgress = () => {}) {
    await this.toIdle();
    for (let i = 0; i < sectors.length; i++) {
      await this.eraseSector(sectors[i].start);
      onProgress(i + 1, sectors.length);
    }
    await this.toIdle();
  }

  async write(addr, data, onProgress = () => {}) {
    if (Math.ceil(data.length / this.xfer) > 0xfffd) throw new Error('Image too large for one address window');
    await this.toIdle();
    await this.setAddress(addr);
    let done = 0;
    for (let block = 2; done < data.length; block++) {
      const chunk = data.subarray(done, done + this.xfer);
      await this.download(block, chunk, 'Write');
      done += chunk.length;
      onProgress(done, data.length);
    }
    await this.toIdle();
  }
}

// Erase, program and read back one image. Returns the time each phase took, in ms.
export async function flashImage(dfu, layout, addr, image, { onPhase = () => {}, now = () => Date.now() } = {}) {
  const sectors = sectorsFor(layout, addr, image.length);
  const t = {};
  let t0 = now();
  await dfu.erase(sectors, (a, b) => onPhase('erase', a, b));
  t.erase = now() - t0; t0 = now();
  await dfu.write(addr, image, (a, b) => onPhase('write', a, b));
  t.write = now() - t0; t0 = now();
  const back = await dfu.read(addr, image.length, (a, b) => onPhase('verify', a, b));
  t.verify = now() - t0;
  for (let i = 0; i < image.length; i++) {
    if (back[i] !== image[i]) throw new Error('Verify failed at offset 0x' + i.toString(16) + '. The radio is still in DFU: flash again.');
  }
  return t;
}
