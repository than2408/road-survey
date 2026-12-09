// Shared by the embedded mobile HTML and PC. No CDN or Node dependencies.
export function createFieldBundleTools() {
  const MAX_PHOTO = 25 * 1024 * 1024;
  const MAX_PART = 64 * 1024 * 1024;
  const MAX_JSON = 4 * 1024 * 1024;
  const enc = () => new TextEncoder();
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  function crc(bytes, c = 0xffffffff) { for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8); return c >>> 0; }
  async function checksum(blob) {
    let c = 0xffffffff;
    for (let p = 0; p < blob.size; p += 1048576) c = crc(new Uint8Array(await blob.slice(p, p + 1048576).arrayBuffer()), c);
    return (c ^ 0xffffffff) >>> 0;
  }
  function sha256Bytes(bytes) {
    const K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    const len = bytes.length;
    const bitLen = len * 8;
    const padLen = ((len + 9 + 63) & ~63);
    const padded = new Uint8Array(padLen);
    padded.set(bytes);
    padded[len] = 0x80;
    const dv = new DataView(padded.buffer);
    dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(padLen - 4, bitLen >>> 0, false);
    const W = new Uint32Array(64);
    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = ((W[i-15] >>> 7) | (W[i-15] << 25)) ^ ((W[i-15] >>> 18) | (W[i-15] << 14)) ^ (W[i-15] >>> 3);
        const s1 = ((W[i-2] >>> 17) | (W[i-2] << 15)) ^ ((W[i-2] >>> 19) | (W[i-2] << 13)) ^ (W[i-2] >>> 10);
        W[i] = (W[i-16] + s0 + W[i-7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return [...H].map(v => v.toString(16).padStart(8, '0')).join('');
  }
  async function sha(blob) {
    const buf = await blob.arrayBuffer();
    if (globalThis.crypto?.subtle) {
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return sha256Bytes(new Uint8Array(buf));
  }
  function component(value) {
    const s = String(value || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
    if (!s || s === '.' || s === '..') throw Error('ชื่อหน่วยหรือภาพว่าง');
    if (s.length > 120 || enc().encode(s).length > 240) throw Error('ชื่อหน่วยยาวเกินชื่อไฟล์ที่รองรับ กรุณาตรวจชื่อก่อนส่งออก: ' + s);
    return /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s) ? '_' + s : s;
  }
  function safePath(path) {
    if (typeof path !== 'string' || path.length > 220 || path.includes('\\') || path.startsWith('/') || path.split('/').some(p => component(p) !== p)) throw Error('พาธภาพไม่ปลอดภัยหรือยาวเกินกำหนด: ' + path);
    return path;
  }
  function photoMime(blobBytes) {
    const b = blobBytes;
    if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
    if ([137,80,78,71,13,10,26,10].every((v,i) => b[i] === v)) return 'image/png';
    if (String.fromCharCode(...b.slice(0,4)) === 'RIFF' && String.fromCharCode(...b.slice(8,12)) === 'WEBP') return 'image/webp';
    throw Error('ไฟล์นี้ไม่ใช่ JPEG/PNG/WebP ที่รองรับ');
  }
  async function imageType(blob) { if (!blob.size || blob.size > MAX_PHOTO) throw Error('ภาพต้องมีขนาดไม่เกิน 25 MB'); return photoMime(new Uint8Array(await blob.slice(0, 16).arrayBuffer())); }
  function fromDataUrl(data) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(data || '');
    if (!m) throw Error('อ่านภาพเก่าไม่สำเร็จ');
    const raw = atob(m[2]); const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Blob([bytes], { type: 'image/' + (m[1] === 'jpg' ? 'jpeg' : m[1]) });
  }
  async function zip(entries) {
    const seen = new Set(); const chunks = []; const dirs = []; let offset = 0; let dirSize = 0;
    if (entries.length > 4000) throw Error('จำนวนไฟล์ในชุดมากเกินไป');
    for (const { path, blob } of entries) {
      safePath(path); const key = path.toLowerCase(); if (seen.has(key)) throw Error('ชื่อไฟล์ซ้ำ: ' + path); seen.add(key);
      const name = enc().encode(path); const sum = await checksum(blob);
      const h = new Uint8Array(30 + name.length); const v = new DataView(h.buffer);
      v.setUint32(0,0x04034b50,true); v.setUint16(4,20,true); v.setUint16(6,0x800,true); v.setUint16(12,33,true);
      v.setUint32(14,sum,true); v.setUint32(18,blob.size,true); v.setUint32(22,blob.size,true); v.setUint16(26,name.length,true); h.set(name,30);
      const d = new Uint8Array(46 + name.length); const w = new DataView(d.buffer);
      w.setUint32(0,0x02014b50,true); w.setUint16(4,20,true); w.setUint16(6,20,true); w.setUint16(8,0x800,true); w.setUint16(14,33,true);
      w.setUint32(16,sum,true); w.setUint32(20,blob.size,true); w.setUint32(24,blob.size,true); w.setUint16(28,name.length,true); w.setUint32(42,offset,true); d.set(name,46);
      chunks.push(h,blob); dirs.push(d); dirSize += d.length; offset += h.length + blob.size;
      if (offset > MAX_PART + 8 * 1024 * 1024) throw Error('ชุดส่งออกใหญ่เกินกำหนด');
    }
    const end = new Uint8Array(22); const e = new DataView(end.buffer); e.setUint32(0,0x06054b50,true);
    e.setUint16(8,entries.length,true); e.setUint16(10,entries.length,true); e.setUint32(12,dirSize,true); e.setUint32(16,offset,true);
    return new Blob([...chunks,...dirs,end], { type: 'application/zip' });
  }
  async function unzip(file) {
    if (file.size < 22 || file.size > MAX_PART + 8 * 1024 * 1024) throw Error('ขนาด ZIP ไม่ถูกต้องหรือใหญ่เกิน 72 MB');
    const tail = new DataView(await file.slice(-22).arrayBuffer());
    if (tail.getUint32(0,true) !== 0x06054b50 || tail.getUint16(4,true) || tail.getUint16(6,true) || tail.getUint16(20,true)) throw Error('รองรับเฉพาะ ZIP จากชุดสำรวจรุ่นใหม่');
    const count = tail.getUint16(10,true), size = tail.getUint32(12,true), start = tail.getUint32(16,true);
    if (!count || count > 4000 || count !== tail.getUint16(8,true) || size > 2 * 1024 * 1024 || start + size !== file.size - 22) throw Error('สารบัญ ZIP ไม่ถูกต้อง');
    const bytes = new Uint8Array(await file.slice(start,start+size).arrayBuffer()); const d = new DataView(bytes.buffer); const map = new Map(); const seen = new Set(); let p = 0; let expectedOffset = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > size || d.getUint32(p,true) !== 0x02014b50) throw Error('สารบัญ ZIP เสีย');
      const len = d.getUint16(p+28,true), extra = d.getUint16(p+30,true), comment = d.getUint16(p+32,true);
      if (p+46+len+extra+comment > size) throw Error('ชื่อไฟล์ ZIP เสีย');
      const name = new TextDecoder('utf-8',{fatal:true}).decode(bytes.slice(p+46,p+46+len)); safePath(name);
      if (seen.has(name.toLowerCase())) throw Error('ชื่อไฟล์ซ้ำใน ZIP'); seen.add(name.toLowerCase());
      const offset = d.getUint32(p+42,true), n = d.getUint32(p+24,true), sum = d.getUint32(p+16,true);
      if (d.getUint16(p+8,true) !== 0x800 || d.getUint16(p+10,true) || d.getUint16(p+34,true) || d.getUint32(p+20,true) !== n || offset !== expectedOffset || offset+30+len+n > start || n > MAX_PHOTO) throw Error('รูปแบบหรือขนาดไฟล์ใน ZIP ไม่ถูกต้อง');
      const local = new DataView(await file.slice(offset,offset+30).arrayBuffer());
      if (local.byteLength !== 30 || local.getUint32(0,true) !== 0x04034b50 || local.getUint16(6,true) !== 0x800 || local.getUint16(8,true) || local.getUint32(14,true) !== sum || local.getUint32(18,true) !== n || local.getUint32(22,true) !== n || local.getUint16(26,true) !== len || local.getUint16(28,true)) throw Error('หัวไฟล์ ZIP ไม่ตรงสารบัญ');
      const localName = new TextDecoder('utf-8',{fatal:true}).decode(await file.slice(offset+30,offset+30+len).arrayBuffer());
      if (localName !== name) throw Error('ชื่อไฟล์ ZIP ไม่ตรงสารบัญ');
      const blob = file.slice(offset+30+len,offset+30+len+n);
      map.set(name,{ blob, async verify() { if (await checksum(blob) !== sum) throw Error('ไฟล์เสีย: ' + name); return blob; } });
      expectedOffset = offset+30+len+n; p += 46+len+extra+comment;
    }
    if (p !== size || expectedOffset !== start || !map.has('survey.json')) throw Error('ZIP มีข้อมูลไม่ครบ');
    return map;
  }
  return { MAX_PHOTO, MAX_PART, MAX_JSON, component, safePath, imageType, photoMime, fromDataUrl, sha, checksum, zip, unzip };
}
