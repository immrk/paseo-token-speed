export interface ProtoField {
  field: number;
  wireType: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export function readVarint(
  buf: Uint8Array,
  offset: number,
): { value: bigint; nextOffset: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;

  while (pos < buf.length && shift < 70n) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
  }

  return null;
}

export function decodeFields(buf: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let pos = 0;

  while (pos < buf.length) {
    const tagRes = readVarint(buf, pos);
    if (!tagRes) break;
    pos = tagRes.nextOffset;

    const tag = tagRes.value;
    const field = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (field <= 0) break;

    if (wireType === 0) {
      const valRes = readVarint(buf, pos);
      if (!valRes) break;
      pos = valRes.nextOffset;
      fields.push({ field, wireType, varint: valRes.value });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) break;
      pos += 8;
      fields.push({ field, wireType });
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, pos);
      if (!lenRes) break;
      const len = Number(lenRes.value);
      pos = lenRes.nextOffset;
      if (len < 0 || pos + len > buf.length) break;
      const slice = buf.subarray(pos, pos + len);
      pos += len;
      fields.push({ field, wireType, bytes: slice });
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) break;
      pos += 4;
      fields.push({ field, wireType });
    } else {
      break;
    }
  }

  return fields;
}

export function decodePackedVarints(buf: Uint8Array): number[] {
  const values: number[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const res = readVarint(buf, pos);
    if (!res) break;
    pos = res.nextOffset;
    values.push(Number(res.value));
  }
  return values;
}

export function decodeUtf8(buf: Uint8Array): string {
  return utf8Decoder.decode(buf);
}

export function varintToSignedNumber(value: bigint): number {
  return Number(BigInt.asIntN(64, value));
}

export function decodeDurationOrTimestampMs(buf: Uint8Array): number | null {
  const fields = decodeFields(buf);
  let seconds = 0;
  let nanos = 0;
  let hasAny = false;

  for (const f of fields) {
    if (f.wireType !== 0 || f.varint === undefined) continue;
    if (f.field === 1) {
      seconds = varintToSignedNumber(f.varint);
      hasAny = true;
    } else if (f.field === 2) {
      nanos = varintToSignedNumber(f.varint);
      hasAny = true;
    }
  }

  if (!hasAny) return null;
  const ms = seconds * 1000 + nanos / 1e6;
  return Number.isFinite(ms) ? ms : null;
}
