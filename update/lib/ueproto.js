// The part of the UltraEdge companion protocol the flasher needs: HELLO, keepalive, and MSG_ENTER_UPDATE (ADR-0076).
// Transport-free, so node can test it. The frame format is the firmware's (protocol.cpp):
//   0x7E, then byte-stuffed VER TYPE SEQ LEN_L LEN_H PAYLOAD CRC_L CRC_H; CRC16-CCITT over VER..PAYLOAD.

export const PROTO_VERSION = 4;
export const MSG = { HELLO: 0x01, HELLO_ACK: 0x02, HEARTBEAT: 0x03, ENTER_UPDATE: 0x58, ACK: 0x70, NACK: 0x71 };
export const CAP_ENTER_UPDATE = 1 << 26;
export const UPDATE_MAGIC = 0x55454655;
const SOF = 0x7e, ESC = 0x7d, ESC_XOR = 0x20, ROLE_PHONE = 1;
const NACK = { NOT_ATTACHED: 5, UNSAFE: 10, UNSUPPORTED: 13, DECLINED: 19 };

export const HELLO_WAIT_MS = 3000;   // the radio answers in well under a second
export const ASK_WAIT_MS = 35000;    // the radio's question runs 30 s, then it declines by itself
export const KEEPALIVE_MS = 250;     // the radio drops the link after 1 s of silence, and with it the question

export function crc16(bytes, crc = 0xffff) {
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export function encodeFrame(type, seq, payload = []) {
  const body = [PROTO_VERSION, type, seq & 0xff, payload.length & 0xff, payload.length >> 8, ...payload];
  const c = crc16(body);
  const out = [SOF];
  for (const b of [...body, c & 0xff, c >> 8]) {
    if (b === SOF || b === ESC) out.push(ESC, b ^ ESC_XOR); else out.push(b);
  }
  return Uint8Array.from(out);
}

const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
export const helloFrame = (seq) => encodeFrame(MSG.HELLO, seq, [PROTO_VERSION, ...u32(0), ROLE_PHONE, ...u32(0)]);
export const enterUpdateFrame = (seq) => encodeFrame(MSG.ENTER_UPDATE, seq, u32(UPDATE_MAGIC));
export const heartbeatFrame = (seq) => encodeFrame(MSG.HEARTBEAT, seq);

// Bytes in, whole checked frames out. A bad frame is dropped; the next 0x7E starts over.
export class FrameDecoder {
  #buf = []; #in = false; #esc = false;
  feed(bytes) {
    const out = [];
    for (let b of bytes) {
      if (b === SOF) { this.#buf = []; this.#in = true; this.#esc = false; continue; }
      if (!this.#in) continue;
      if (b === ESC) { this.#esc = true; continue; }
      if (this.#esc) { b ^= ESC_XOR; this.#esc = false; }
      this.#buf.push(b);
      if (this.#buf.length < 5) continue;
      const need = 5 + (this.#buf[3] | (this.#buf[4] << 8)) + 2;
      if (need > 5 + 512 + 2) { this.#in = false; continue; }
      if (this.#buf.length < need) continue;
      const body = this.#buf.slice(0, -2);
      if (crc16(body) === (this.#buf[need - 2] | (this.#buf[need - 1] << 8)) && body[0] === PROTO_VERSION)
        out.push({ type: body[1], seq: body[2], payload: Uint8Array.from(body.slice(5)) });
      this.#in = false;
    }
    return out;
  }
}

// One "restart into update mode" request, as a state machine the page drives with bytes and time.
//   state: 'hello' -> 'asking' -> done; `result` once done:
//   'no-reply' (nothing speaks the protocol on this port), 'old-firmware' (no update command in this build),
//   'declined', 'refused-live', 'refused-usb', 'refused' (+ reason), 'silent' (no answer to the request).
// A restart has no reply: the port just goes. The page reports that with portLost().
export class UpdateRequest {
  static SEQ = 0x42;
  state = 'idle'; result = null; reason = null; caps = null;
  #dec = new FrameDecoder(); #seq = 1; #t0 = 0; #lastTx = 0;

  start(now) {
    this.state = 'hello'; this.#t0 = now; this.#lastTx = now;
    return [helloFrame(this.#seq++)];
  }
  #done(result, reason = null) { this.state = 'done'; this.result = result; this.reason = reason; return []; }

  // Bytes from the radio. Returns the frames to send in answer.
  onBytes(bytes, now) {
    const tx = [];
    for (const f of this.#dec.feed(bytes)) {
      if (this.state === 'hello' && f.type === MSG.HELLO_ACK && f.payload.length >= 10) {
        const p = f.payload;
        this.caps = (p[6] | (p[7] << 8) | (p[8] << 16) | (p[9] << 24)) >>> 0;
        if (!(this.caps & CAP_ENTER_UPDATE)) return this.#done('old-firmware');
        this.state = 'sent'; this.#t0 = now; this.#lastTx = now;
        tx.push(enterUpdateFrame(UpdateRequest.SEQ));
      } else if ((this.state === 'sent' || this.state === 'asking') && f.payload[0] === UpdateRequest.SEQ) {
        if (f.type === MSG.ACK && this.state === 'sent') { this.state = 'asking'; this.#t0 = now; }
        else if (f.type === MSG.NACK) {
          const r = f.payload[1];
          if (r === NACK.DECLINED) return this.#done('declined');
          if (r === NACK.UNSAFE) return this.#done('refused-live');
          if (r === NACK.UNSUPPORTED) return this.#done('refused-usb');
          return this.#done('refused', r);
        }
      }
    }
    return tx;
  }

  // Call a few times a second. Returns the frames to send (the keepalive).
  tick(now) {
    if (this.state === 'idle' || this.state === 'done') return [];
    if (this.state === 'hello' && now - this.#t0 > HELLO_WAIT_MS) return this.#done('no-reply');
    if (this.state === 'sent' && now - this.#t0 > HELLO_WAIT_MS) return this.#done('silent');
    if (this.state === 'asking' && now - this.#t0 > ASK_WAIT_MS) return this.#done('declined');
    if (this.state !== 'hello' && now - this.#lastTx >= KEEPALIVE_MS) {
      this.#lastTx = now; this.#seq = (this.#seq % 250) + 1;
      return [heartbeatFrame(this.#seq)];
    }
    return [];
  }

  // The serial port went away. True when that is the restart we asked for.
  portLost() {
    const restarted = this.state === 'asking';
    if (this.state !== 'done') this.#done(restarted ? 'restarted' : 'port-lost');
    return restarted;
  }
}
