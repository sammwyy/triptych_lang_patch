(function (root) {
  'use strict';

  const TRIPTYCH_KEY = 501685433; // 0x1DE71CB9
  const TERMINATOR_LEN = 0xFFFFFFFF;
  const JUMP_OPS = new Set([0x0a, 0x0b, 0x0c]);

  // --- CRC32 (IEEE 802.3) ---

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes, start, end) {
    const from = start === undefined ? 0 : start;
    const to = end === undefined ? bytes.length : end;
    let crc = 0xFFFFFFFF;
    for (let i = from; i < to; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function crc32Hex(bytes) {
    return crc32(bytes).toString(16).padStart(8, '0');
  }

  // --- Binary helpers ---

  function u16At(buf, pos) {
    return (buf[pos] | (buf[pos + 1] << 8)) >>> 0;
  }

  function u32At(buf, pos) {
    return (
      (buf[pos]) |
      (buf[pos + 1] << 8) |
      (buf[pos + 2] << 16) |
      (buf[pos + 3] << 24)
    ) >>> 0;
  }

  function writeU32(buf, pos, val) {
    buf[pos] = val & 0xFF;
    buf[pos + 1] = (val >>> 8) & 0xFF;
    buf[pos + 2] = (val >>> 16) & 0xFF;
    buf[pos + 3] = (val >>> 24) & 0xFF;
  }

  // --- Zlib (RFC 1950 via native Web Streams) ---

  function ensureStreamSupport() {
    if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
      throw new Error(
        'This browser does not support CompressionStream/DecompressionStream (zlib). ' +
        'Please use a modern version of Firefox, Chrome, Edge, or Safari.'
      );
    }
  }

  async function pipeThroughStream(bytes, stream) {
    const writer = stream.writable.getWriter();
    const readPromise = new Response(stream.readable).arrayBuffer();
    await writer.write(bytes);
    await writer.close();
    return new Uint8Array(await readPromise);
  }

  async function zlibInflate(bytes) {
    ensureStreamSupport();
    try {
      return await pipeThroughStream(bytes, new DecompressionStream('deflate'));
    } catch (err) {
      throw new Error('zlib decompress failed: ' + (err && err.message ? err.message : String(err)));
    }
  }

  async function zlibDeflate(bytes) {
    ensureStreamSupport();
    try {
      return await pipeThroughStream(bytes, new CompressionStream('deflate'));
    } catch (err) {
      throw new Error('zlib compress failed: ' + (err && err.message ? err.message : String(err)));
    }
  }

  // --- CP932 (Shift-JIS / Windows-31J) ---

  const sjisDecoder = new TextDecoder('shift_jis');
  let encodeMap = null;

  function buildEncodeMap() {
    if (encodeMap) return encodeMap;
    const map = new Map();

    for (let b = 0x00; b <= 0x7F; b++) {
      map.set(String.fromCharCode(b), [b]);
    }
    map.set('\u00A5', [0x5C]);
    map.set('\u203E', [0x7E]);

    const single = new Uint8Array(1);
    for (let b = 0xA1; b <= 0xDF; b++) {
      single[0] = b;
      const ch = sjisDecoder.decode(single);
      if (ch.length === 1 && ch !== '\uFFFD' && !map.has(ch)) {
        map.set(ch, [b]);
      }
    }

    const pair = new Uint8Array(2);
    const leadRanges = [[0x81, 0x9F], [0xE0, 0xFC]];
    for (let r = 0; r < leadRanges.length; r++) {
      for (let lead = leadRanges[r][0]; lead <= leadRanges[r][1]; lead++) {
        pair[0] = lead;
        for (let trail = 0x40; trail <= 0xFC; trail++) {
          if (trail === 0x7F) continue;
          pair[1] = trail;
          const ch = sjisDecoder.decode(pair);
          if (ch.length === 1 && ch !== '\uFFFD' && !map.has(ch)) {
            map.set(ch, [lead, trail]);
          }
        }
      }
    }

    encodeMap = map;
    return map;
  }

  function cp932Decode(bytes) {
    return sjisDecoder.decode(bytes);
  }

  function cp932Encode(str) {
    const map = buildEncodeMap();
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code <= 0x7F) {
        out.push(code);
        continue;
      }
      if (code >= 0xD800 && code <= 0xDBFF) {
        throw new Error('encoding error: cannot encode ' + JSON.stringify(str) + ' as cp932');
      }
      const mapped = map.get(str[i]);
      if (!mapped) {
        throw new Error('encoding error: cannot encode ' + JSON.stringify(str) + ' as cp932');
      }
      for (let j = 0; j < mapped.length; j++) {
        out.push(mapped[j]);
      }
    }
    return new Uint8Array(out);
  }

  function sanitize(text) {
    return text
      .replace(/\u2018/g, "'")
      .replace(/\u2019/g, "'")
      .replace(/\u201c/g, '"')
      .replace(/\u201d/g, '"')
      .replace(/\u2013/g, '-')
      .replace(/\u2014/g, '\u2015')
      .replace(/\u2026/g, '...')
      .replace(/\u00a0/g, ' ');
  }

  // --- AZSys ARC container & LZSS index ---

  function unpackIndex(packed, expectedLen) {
    if (packed.length < 0x14) {
      throw new Error('format error: ARC index too small');
    }
    const storedCrc = u32At(packed, 0);
    const controlLen = u32At(packed, 4);
    const compr1Len = u32At(packed, 8);
    const compr2Len = u32At(packed, 12);
    const outputLen = u32At(packed, 0x10);

    if (
      outputLen !== expectedLen ||
      0x14 + controlLen + compr1Len + compr2Len !== packed.length ||
      crc32(packed, 0x14, packed.length) !== storedCrc
    ) {
      throw new Error('format error: invalid ARC index size or CRC');
    }

    const out = new Uint8Array(outputLen);
    let control = 0x14;
    const controlEnd = 0x14 + controlLen;
    let compr1 = controlEnd;
    const compr1End = compr1 + compr1Len;
    let compr2 = compr1End;
    let dst = 0;
    let mask = 0x80;

    while (dst < outputLen) {
      if (control >= controlEnd) {
        throw new Error('format error: truncated ARC index controls');
      }
      if ((packed[control] & mask) !== 0) {
        if (compr1 + 2 > compr1End) {
          throw new Error('format error: truncated ARC index offsets');
        }
        const raw = u16At(packed, compr1);
        compr1 += 2;
        const count = (raw >>> 13) + 3;
        const offset = (raw & 0x1FFF) + 1;
        if (offset > dst || count > outputLen - dst) {
          throw new Error('format error: invalid ARC index reference');
        }
        let src = dst - offset;
        for (let k = 0; k < count; k++) {
          out[dst++] = out[src++];
        }
      } else {
        if (compr2 >= packed.length) {
          throw new Error('format error: truncated ARC index literals');
        }
        const count = packed[compr2++] + 1;
        if (count > outputLen - dst || count > packed.length - compr2) {
          throw new Error('format error: invalid ARC index literal length');
        }
        out.set(packed.subarray(compr2, compr2 + count), dst);
        compr2 += count;
        dst += count;
      }
      mask >>>= 1;
      if (mask === 0) {
        control++;
        mask = 0x80;
      }
    }
    return out;
  }

  function packIndex(data) {
    const control = [];
    const compr2 = new Uint8Array(data.length + Math.ceil(data.length / 256));
    let c2Pos = 0;
    let pos = 0;
    let bitCount = 0;
    let curByte = 0;

    while (pos < data.length) {
      const chunk = Math.min(256, data.length - pos);
      compr2[c2Pos++] = chunk - 1;
      compr2.set(data.subarray(pos, pos + chunk), c2Pos);
      c2Pos += chunk;
      pos += chunk;

      curByte = (curByte << 1) & 0xFF;
      bitCount++;
      if (bitCount === 8) {
        control.push(curByte);
        curByte = 0;
        bitCount = 0;
      }
    }
    if (bitCount !== 0) {
      curByte = (curByte << (8 - bitCount)) & 0xFF;
      control.push(curByte);
    }

    const packed = new Uint8Array(0x14 + control.length + c2Pos);
    writeU32(packed, 0, 0);
    writeU32(packed, 4, control.length);
    writeU32(packed, 8, 0);
    writeU32(packed, 12, c2Pos);
    writeU32(packed, 0x10, data.length);
    packed.set(control, 0x14);
    packed.set(compr2.subarray(0, c2Pos), 0x14 + control.length);

    writeU32(packed, 0, crc32(packed, 0x14, packed.length));
    return packed;
  }

  class ArcArchive {
    constructor(entries, header) {
      this.entries = entries;
      this.header = header;
    }

    static load(blob) {
      if (
        blob.length < 0x30 ||
        blob[0] !== 0x41 ||
        blob[1] !== 0x52 ||
        blob[2] !== 0x43 ||
        blob[3] !== 0x1A
      ) {
        throw new Error('format error: invalid ARC signature or file too small');
      }
      const header = blob.slice(0, 0x30);
      const count = u32At(blob, 8);
      const idxLen = u32At(blob, 12);
      if (0x30 + idxLen > blob.length) {
        throw new Error('format error: truncated ARC index');
      }
      const expected = count * 0x40;
      if (!Number.isSafeInteger(expected)) {
        throw new Error('format error: invalid ARC count');
      }
      const index = unpackIndex(blob.subarray(0x30, 0x30 + idxLen), expected);
      const base = 0x30 + idxLen;
      const entries = new Array(count);

      for (let i = 0; i < count; i++) {
        const rec = index.slice(i * 0x40, (i + 1) * 0x40);
        const offset = u32At(rec, 0);
        const size = u32At(rec, 4);
        const nameRaw = rec.subarray(0x10, 0x40);
        let nameEnd = nameRaw.indexOf(0);
        if (nameEnd === -1) nameEnd = nameRaw.length;
        const name = cp932Decode(nameRaw.subarray(0, nameEnd)).trim();
        if (base + offset + size > blob.length) {
          throw new Error('format error: invalid ARC entry: ' + name);
        }
        entries[i] = {
          name,
          data: blob.slice(base + offset, base + offset + size),
          rawIndex: rec,
        };
      }

      return new ArcArchive(entries, header);
    }

    save() {
      const index = new Uint8Array(this.entries.length * 0x40);
      let bodyLen = 0;
      for (let i = 0; i < this.entries.length; i++) {
        bodyLen += this.entries[i].data.length;
      }
      const body = new Uint8Array(bodyLen);
      let bodyPos = 0;

      for (let i = 0; i < this.entries.length; i++) {
        const e = this.entries[i];
        const rec = e.rawIndex.slice();
        writeU32(rec, 0, bodyPos);
        writeU32(rec, 4, e.data.length);
        index.set(rec, i * 0x40);
        body.set(e.data, bodyPos);
        bodyPos += e.data.length;
      }

      const packedIdx = packIndex(index);
      const header = this.header.slice();
      writeU32(header, 8, this.entries.length);
      writeU32(header, 12, packedIdx.length);

      const out = new Uint8Array(header.length + packedIdx.length + body.length);
      out.set(header, 0);
      out.set(packedIdx, header.length);
      out.set(body, header.length + packedIdx.length);
      return out;
    }
  }

  // --- ASB script encryption ---

  function deriveKey(key, unpackedSize) {
    const k = BigInt((key ^ unpackedSize) >>> 0);
    const derived = k ^ (((k << 12n) | k) << 11n);
    return Number(derived & 0xFFFFFFFFn) >>> 0;
  }

  async function decryptAsb(asb, key) {
    if (
      asb.length < 12 ||
      asb[0] !== 0x41 ||
      asb[1] !== 0x53 ||
      asb[2] !== 0x42 ||
      asb[3] !== 0x1A
    ) {
      throw new Error('format error: bad ASB signature');
    }
    const packedSize = u32At(asb, 4);
    if (packedSize > asb.length - 12 || packedSize < 4) {
      throw new Error('format error: invalid ASB packed size');
    }
    const unpackedSize = u32At(asb, 8);
    const k = deriveKey(key, unpackedSize);
    const enc = asb.subarray(12, 12 + packedSize);
    const dec = new Uint8Array(enc.length);

    let i = 0;
    while (i + 4 <= enc.length) {
      writeU32(dec, i, (u32At(enc, i) - k) >>> 0);
      i += 4;
    }
    while (i < enc.length) {
      dec[i] = enc[i];
      i++;
    }

    const storedCrc = u32At(dec, 0);
    const payload = dec.subarray(4);
    if (crc32(payload) !== storedCrc) {
      throw new Error('format error: ASB CRC mismatch after decrypt');
    }
    const out = await zlibInflate(payload);
    if (out.length !== unpackedSize) {
      throw new Error('format error: ASB size mismatch');
    }
    return out;
  }

  async function encryptAsb(script, key) {
    const compressed = await zlibDeflate(script);
    const crc = crc32(compressed);

    const plain = new Uint8Array(4 + compressed.length);
    writeU32(plain, 0, crc);
    plain.set(compressed, 4);

    const k = deriveKey(key, script.length >>> 0);
    const enc = new Uint8Array(plain.length);
    let i = 0;
    while (i + 4 <= plain.length) {
      writeU32(enc, i, (u32At(plain, i) + k) >>> 0);
      i += 4;
    }
    while (i < plain.length) {
      enc[i] = plain[i];
      i++;
    }

    const out = new Uint8Array(12 + enc.length);
    out[0] = 0x41;
    out[1] = 0x53;
    out[2] = 0x42;
    out[3] = 0x1A;
    writeU32(out, 4, enc.length);
    writeU32(out, 8, script.length);
    out.set(enc, 12);
    return out;
  }

  // --- ASB bytecode parser & jump-relocating rebuilder ---

  function textOp(op) {
    switch (op) {
      case 0x04: return { kind: 'title', plen: 16 };
      case 0x29: return { kind: 'speaker', plen: 16 };
      case 0x2a: return { kind: 'text', plen: 16 };
      case 0x0d: return { kind: 'choice', plen: 16 };
      default: return null;
    }
  }

  function parseScript(raw) {
    const instrs = [];
    let pos = 0;
    while (pos < raw.length) {
      if (raw.length - pos < 8) {
        throw new Error('format error: truncated record at 0x' + pos.toString(16));
      }
      const op = u32At(raw, pos);
      const ln = u32At(raw, pos + 4);
      if (op === 0 && ln === TERMINATOR_LEN) {
        instrs.push({ start: pos, op, raw: raw.slice(pos) });
        return instrs;
      }
      if (ln < 8 || ln > raw.length - pos) {
        throw new Error(
          'format error: bad record at 0x' + pos.toString(16) +
          ': op=0x' + op.toString(16) + ' len=0x' + ln.toString(16)
        );
      }
      instrs.push({ start: pos, op, raw: raw.slice(pos, pos + ln) });
      pos += ln;
    }
    throw new Error('format error: script has no terminator record');
  }

  function readStrings(instr) {
    const meta = textOp(instr.op);
    if (!meta) return null;
    const args = instr.raw.subarray(8);
    if (instr.op === 0x29 && args.length <= 0x10) {
      return null;
    }
    let count = 1;
    if (instr.op === 0x0d) {
      if (args.length < 8) return null;
      count = u32At(args, 4);
    }
    if (meta.plen > args.length || count > args.length - meta.plen) {
      return null;
    }
    const strings = new Array(count);
    let pos = meta.plen;
    for (let i = 0; i < count; i++) {
      const end = args.indexOf(0, pos);
      if (end === -1) return null;
      strings[i] = cp932Decode(args.subarray(pos, end));
      pos = end + 1;
    }
    return { kind: meta.kind, plen: meta.plen, strings };
  }

  function rebuildInstr(instr, newStrings) {
    const info = readStrings(instr);
    if (!info) {
      throw new Error('format error: not a text record at 0x' + instr.start.toString(16));
    }
    if (newStrings.length !== info.strings.length) {
      throw new Error(
        'patch mismatch: string count mismatch at 0x' + instr.start.toString(16) +
        ': ' + newStrings.length + ' != ' + info.strings.length
      );
    }
    const encoded = new Array(newStrings.length);
    let stringsBytesLen = 0;
    for (let i = 0; i < newStrings.length; i++) {
      const b = cp932Encode(newStrings[i]);
      encoded[i] = b;
      stringsBytesLen += b.length + 1;
    }
    const totalLen = 8 + info.plen + stringsBytesLen;
    const raw = new Uint8Array(totalLen);
    writeU32(raw, 0, instr.op);
    writeU32(raw, 4, totalLen);
    raw.set(instr.raw.subarray(8, 8 + info.plen), 8);

    let pos = 8 + info.plen;
    for (let i = 0; i < encoded.length; i++) {
      raw.set(encoded[i], pos);
      pos += encoded[i].length;
      raw[pos++] = 0;
    }
    return { start: instr.start, op: instr.op, raw };
  }

  function rebuildScript(instrs) {
    const reloc = new Map();
    let totalLen = 0;
    for (let i = 0; i < instrs.length; i++) {
      reloc.set(instrs[i].start, totalLen);
      totalLen += instrs[i].raw.length;
    }

    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (let i = 0; i < instrs.length; i++) {
      const ins = instrs[i];
      if (JUMP_OPS.has(ins.op)) {
        const target = u32At(ins.raw, 8);
        if (!reloc.has(target)) {
          throw new Error(
            'patch mismatch: jump at 0x' + ins.start.toString(16) +
            ' targets 0x' + target.toString(16) + ', which is not an instruction start'
          );
        }
        const newTarget = reloc.get(target);
        if (newTarget !== target) {
          out.set(ins.raw, pos);
          writeU32(out, pos + 8, newTarget);
          pos += ins.raw.length;
          continue;
        }
      }
      out.set(ins.raw, pos);
      pos += ins.raw.length;
    }
    return out;
  }

  // --- High-level Triptych patcher ---

  function parseLanguage(grouped) {
    if (!grouped || typeof grouped !== 'object' || Array.isArray(grouped)) {
      throw new Error('invalid language JSON root');
    }
    const flat = new Map();
    const files = Object.keys(grouped);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file || file.indexOf('#') !== -1) {
        throw new Error('invalid language file entry: ' + file);
      }
      const offsets = grouped[file];
      if (!offsets || typeof offsets !== 'object' || Array.isArray(offsets)) {
        throw new Error('expected offsets object for ' + file);
      }
      const keys = Object.keys(offsets);
      for (let j = 0; j < keys.length; j++) {
        const offset = keys[j];
        if (!offset || offset.indexOf('#') !== -1) {
          throw new Error('invalid translation offset: ' + file + '#' + offset);
        }
        const value = offsets[offset];
        const id = file + '#' + offset;
        const valid =
          typeof value === 'string' ||
          (Array.isArray(value) && value.every(function (v) { return typeof v === 'string'; }));
        if (!valid) {
          throw new Error('invalid translation entry: ' + id);
        }
        flat.set(id, value);
      }
    }
    return flat;
  }

  function parseOffset(s) {
    if (typeof s !== 'string' || !s.startsWith('0x')) {
      throw new Error('format error: invalid offset: ' + s);
    }
    const val = parseInt(s.slice(2), 16);
    if (!Number.isFinite(val) || val < 0) {
      throw new Error('format error: invalid offset: ' + s);
    }
    return val;
  }

  function bytesEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function arraysEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function yieldFrame() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function inspectArchive(sourceBytes, base) {
    const size = sourceBytes.length;
    const crc = crc32Hex(sourceBytes);
    const arc = ArcArchive.load(sourceBytes);
    let asbCount = 0;
    for (let i = 0; i < arc.entries.length; i++) {
      if (arc.entries[i].name.endsWith('.asb')) asbCount++;
    }
    const matchesBase = base
      ? (size === base.source_size && crc === base.source_crc32)
      : null;
    return {
      size,
      crc32: crc,
      entryCount: arc.entries.length,
      asbCount,
      matchesBase,
    };
  }

  async function verifyArchive(bytes, onProgress) {
    const arc = ArcArchive.load(bytes);
    const asbEntries = arc.entries.filter(function (e) { return e.name.endsWith('.asb'); });
    for (let i = 0; i < asbEntries.length; i++) {
      const entry = asbEntries[i];
      const raw = await decryptAsb(entry.data, TRIPTYCH_KEY);
      parseScript(raw);
      if (onProgress && (i % 16 === 0 || i === asbEntries.length - 1)) {
        onProgress({ phase: 'verify', current: i + 1, total: asbEntries.length, file: entry.name });
        await yieldFrame();
      }
    }
    return asbEntries.length;
  }

  async function buildPatchedArchive(base, groupedTranslations, sourceBytes, onProgress) {
    const sourceCrc = crc32Hex(sourceBytes);
    if (base.source_size !== sourceBytes.length || base.source_crc32 !== sourceCrc) {
      throw new Error(
        'patch mismatch: this script.arc (size ' + sourceBytes.length + ', CRC32 ' + sourceCrc +
        ') does not match the pristine original described in _base.json (size ' +
        base.source_size + ', CRC32 ' + base.source_crc32 + '). ' +
        'Make sure you load an unpatched Triptych (2014 Download Edition) script.arc.'
      );
    }

    const translations = groupedTranslations instanceof Map
      ? groupedTranslations
      : parseLanguage(groupedTranslations);

    const known = new Set();
    const baseFiles = Object.keys(base.files);
    for (let i = 0; i < baseFiles.length; i++) {
      const file = baseFiles[i];
      const units = base.files[file];
      for (let j = 0; j < units.length; j++) {
        known.add(file + '#' + units[j].offset);
      }
    }
    for (const key of translations.keys()) {
      if (!known.has(key)) {
        throw new Error('patch mismatch: unknown translation key: ' + key);
      }
    }

    const arc = ArcArchive.load(sourceBytes);
    let patchedUnits = 0;
    let modifiedScripts = 0;
    const totalEntries = arc.entries.length;

    for (let idx = 0; idx < totalEntries; idx++) {
      const entry = arc.entries[idx];
      const units = base.files[entry.name];
      if (!units) continue;

      const raw = await decryptAsb(entry.data, TRIPTYCH_KEY);
      const instrs = parseScript(raw);
      const starts = new Map();
      for (let i = 0; i < instrs.length; i++) {
        starts.set(instrs[i].start, i);
      }

      for (let u = 0; u < units.length; u++) {
        const unit = units[u];
        const label = entry.name + '#' + unit.offset;
        const pos = parseOffset(unit.offset);
        if (!starts.has(pos)) {
          throw new Error('patch mismatch: missing instruction: ' + label);
        }
        const instrIdx = starts.get(pos);
        const info = readStrings(instrs[instrIdx]);
        if (!info) {
          throw new Error('patch mismatch: not a text record: ' + label);
        }
        if (info.kind !== unit.type) {
          throw new Error('patch mismatch: wrong record type: ' + label);
        }
        if (!translations.has(label)) continue;

        const value = translations.get(label);
        let replacements;
        if (typeof value === 'string' && info.kind !== 'choice') {
          replacements = [value];
        } else if (Array.isArray(value) && info.kind === 'choice' && value.length === info.strings.length) {
          replacements = value;
        } else {
          throw new Error('patch mismatch: wrong translation type or number of choices: ' + label);
        }

        const selected = new Array(replacements.length);
        for (let k = 0; k < replacements.length; k++) {
          const s = replacements[k];
          if (s === '' || s === info.strings[k]) {
            selected[k] = info.strings[k];
          } else {
            selected[k] = sanitize(s);
          }
        }

        for (let k = 0; k < selected.length; k++) {
          try {
            cp932Encode(selected[k]);
          } catch (_) {
            throw new Error(
              'encoding error: ' + label + ': cannot encode ' + JSON.stringify(selected[k]) + ' as CP932'
            );
          }
        }

        if (!arraysEqual(selected, info.strings)) {
          instrs[instrIdx] = rebuildInstr(instrs[instrIdx], selected);
          patchedUnits++;
        }
      }

      const updated = rebuildScript(instrs);
      if (!bytesEqual(updated, raw)) {
        entry.data = await encryptAsb(updated, TRIPTYCH_KEY);
        modifiedScripts++;
      }

      if (onProgress && (idx % 12 === 0 || idx === totalEntries - 1)) {
        onProgress({ phase: 'patch', current: idx + 1, total: totalEntries, file: entry.name });
        await yieldFrame();
      }
    }

    if (patchedUnits === 0) {
      return {
        bytes: sourceBytes.slice(),
        patchedUnits: 0,
        modifiedScripts: 0,
        totalScripts: baseFiles.length,
        outputCrc32: sourceCrc,
      };
    }

    if (onProgress) {
      onProgress({ phase: 'pack', current: 0, total: 1, file: 'script.arc' });
      await yieldFrame();
    }
    const output = arc.save();
    await verifyArchive(output, onProgress);

    return {
      bytes: output,
      patchedUnits,
      modifiedScripts,
      totalScripts: baseFiles.length,
      outputCrc32: crc32Hex(output),
    };
  }

  const api = {
    TRIPTYCH_KEY,
    TERMINATOR_LEN,
    JUMP_OPS,
    crc32,
    crc32Hex,
    zlibInflate,
    zlibDeflate,
    cp932Decode,
    cp932Encode,
    sanitize,
    unpackIndex,
    packIndex,
    ArcArchive,
    deriveKey,
    decryptAsb,
    encryptAsb,
    parseScript,
    readStrings,
    rebuildInstr,
    rebuildScript,
    parseLanguage,
    inspectArchive,
    verifyArchive,
    buildPatchedArchive,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.Tripatch = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
