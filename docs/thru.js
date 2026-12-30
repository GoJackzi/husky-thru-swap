// Minimal Thru Betanet read client over gRPC-web (no dependencies).
//
// The public RPC at https://rpc.betanet.thru.org speaks native gRPC and
// gRPC-web+proto (verified 2026-12-15: Connect JSON returns 415, gRPC-web
// returns 200 with permissive CORS). This module hand-encodes the two
// QueryService calls the swap page needs:
//
//   thru.services.v1.QueryService/GetHeight   -> { f1: height, f2: height }
//   thru.services.v1.QueryService/GetAccount  -> request  { f1: { f1: pubkey32 } }
//                                                response { f2: meta, f3: { f1: data } }
//
// Thru addresses are "ta" + base64url(pubkey32 || checksum), where the
// checksum byte is the sum of the pubkey bytes mod 256 (verified against
// five live Betanet addresses).

export const RPC_URL = "https://rpc.betanet.thru.org";

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function base64UrlEncode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64URL[a >> 2];
    out += B64URL[((a & 3) << 4) | (b >> 4)];
    if (i + 1 < bytes.length) out += B64URL[((b & 15) << 2) | (c >> 6)];
    if (i + 2 < bytes.length) out += B64URL[c & 63];
  }
  return out;
}

export function base64UrlDecode(text) {
  const clean = text.replace(/=+$/, "");
  const bytes = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B64URL.indexOf(ch);
    if (v < 0) throw new Error(`invalid base64url character: ${ch}`);
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

/** "ta..." address -> 32-byte pubkey (checksum verified). */
export function addressToPubkey(address) {
  if (!address.startsWith("ta")) throw new Error(`not a Thru address: ${address}`);
  const raw = base64UrlDecode(address.slice(2));
  if (raw.length !== 33) throw new Error(`bad address length: ${address}`);
  const pubkey = raw.slice(0, 32);
  const sum = pubkey.reduce((s, b) => (s + b) & 0xff, 0);
  if (sum !== raw[32]) throw new Error(`bad address checksum: ${address}`);
  return pubkey;
}

/** 32-byte pubkey -> "ta..." address. */
export function pubkeyToAddress(pubkey) {
  const sum = pubkey.reduce((s, b) => (s + b) & 0xff, 0);
  const raw = new Uint8Array(33);
  raw.set(pubkey.slice(0, 32));
  raw[32] = sum;
  return "ta" + base64UrlEncode(raw);
}

// ---- protobuf wire helpers (only what QueryService needs) ----

function encodeVarint(value) {
  let v = BigInt(value);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return new Uint8Array(out);
}

function encodeBytesField(fieldNumber, data) {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(data.length);
  const out = new Uint8Array(tag.length + len.length + data.length);
  out.set(tag, 0);
  out.set(len, tag.length);
  out.set(data, tag.length + len.length);
  return out;
}

/** Parse a protobuf message into { fieldNumber: [values] }.
 * Varints become BigInt, length-delimited fields become Uint8Array. */
export function parseMessage(buf) {
  const fields = {};
  let i = 0;
  const readVarint = () => {
    let v = 0n;
    let shift = 0n;
    for (;;) {
      const b = buf[i++];
      v |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return v;
      shift += 7n;
    }
  };
  while (i < buf.length) {
    const tag = readVarint();
    const num = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    let value;
    if (wire === 0) {
      value = readVarint();
    } else if (wire === 2) {
      const len = Number(readVarint());
      value = buf.slice(i, i + len);
      i += len;
    } else if (wire === 1) {
      value = buf.slice(i, i + 8);
      i += 8;
    } else if (wire === 5) {
      value = buf.slice(i, i + 4);
      i += 4;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
    (fields[num] ??= []).push(value);
  }
  return fields;
}

async function grpcWebCall(method, requestBytes) {
  const frame = new Uint8Array(5 + requestBytes.length);
  frame[0] = 0; // uncompressed data frame
  new DataView(frame.buffer).setUint32(1, requestBytes.length, false);
  frame.set(requestBytes, 5);
  const res = await fetch(`${RPC_URL}/thru.services.v1.QueryService/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/grpc-web+proto",
      "X-Grpc-Web": "1",
    },
    body: frame,
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  let offset = 0;
  let message = null;
  let trailer = "";
  while (offset + 5 <= buf.length) {
    const flag = buf[offset];
    const len = new DataView(buf.buffer, buf.byteOffset + offset + 1, 4).getUint32(0, false);
    const payload = buf.slice(offset + 5, offset + 5 + len);
    if (flag & 0x80) trailer = new TextDecoder().decode(payload);
    else message = payload;
    offset += 5 + len;
  }
  const status = /grpc-status:\s*(\d+)/.exec(trailer);
  if (status && status[1] !== "0") {
    const msg = /grpc-message:\s*(.*)/.exec(trailer);
    throw new Error(`${method}: grpc-status ${status[1]} ${msg ? msg[1].trim() : ""}`);
  }
  if (!message) throw new Error(`${method}: empty response`);
  return parseMessage(message);
}

/** Current Betanet block height (slot). */
export async function getHeight() {
  const fields = await grpcWebCall("GetHeight", new Uint8Array(0));
  return Number(fields[1][0]);
}

/** Raw account data + last-updated slot for a "ta..." address, or null. */
export async function getAccount(address) {
  const pubkey = addressToPubkey(address);
  const request = encodeBytesField(1, encodeBytesField(1, pubkey));
  let fields;
  try {
    fields = await grpcWebCall("GetAccount", request);
  } catch (err) {
    if (/grpc-status 5/.test(err.message)) return null; // NOT_FOUND
    throw err;
  }
  const dataField = fields[3]?.[0];
  const data = dataField ? parseMessage(dataField)[1]?.[0] ?? new Uint8Array(0) : new Uint8Array(0);
  const metaField = fields[2]?.[0];
  const slot = metaField ? Number(parseMessage(metaField)[8]?.[0] ?? 0n) : 0;
  return { data, slot };
}



// ---- AMM pool / token decoders ----
// Pool account (204 bytes, verified against live Betanet pools 2026-12-20):
// type u8=1, is_initialized u8, locked_lp_supply u64, swap_fee_bps u16,
// then 6 pubkeys: swap_pool_authority, mint_one, mint_two, vault_one,
// vault_two, lp_mint. Token account (74 bytes): type u8=2, mint 32B,
// owner 32B, amount u64 LE at offset 65.

function readU64Big(buf, offset) {
  return new DataView(buf.buffer, buf.byteOffset + offset, 8).getBigUint64(0, true);
}

export function decodePool(data) {
  if (!data || data.length !== 204 || data[0] !== 1) return null;
  const pk = (o) => pubkeyToAddress(data.slice(o, o + 32));
  return {
    isInitialized: data[1] !== 0,
    lockedLpSupply: readU64Big(data, 2),
    swapFeeBps: new DataView(data.buffer, data.byteOffset + 10, 2).getUint16(0, true),
    swapPoolAuthority: pk(12),
    mintOne: pk(44),
    mintTwo: pk(76),
    vaultOne: pk(108),
    vaultTwo: pk(140),
    lpMint: pk(172),
  };
}

export function decodeTokenAmount(data) {
  if (!data || data.length !== 74 || data[0] !== 2) return null;
  return {
    mint: pubkeyToAddress(data.slice(1, 33)),
    owner: pubkeyToAddress(data.slice(33, 65)),
    amount: readU64Big(data, 65),
  };
}

/** Constant-product exact-in quote, same math as @thru/programs/amm
 * quoteAmmSwapExactIn (fee taken from input, integer floor). */
export function quoteSwap({ amountIn, reserveIn, reserveOut, swapFeeBps }) {
  amountIn = BigInt(amountIn); reserveIn = BigInt(reserveIn); reserveOut = BigInt(reserveOut);
  if (amountIn <= 0n) throw new Error("amount must be positive");
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error("pool has no liquidity");
  const feeAmount = (amountIn * BigInt(swapFeeBps)) / 10000n;
  const amountInAfterFee = amountIn - feeAmount;
  if (amountInAfterFee <= 0n) throw new Error("amount is fully consumed by fees");
  const amountOut = (amountInAfterFee * reserveOut) / (reserveIn + amountInAfterFee);
  return { amountIn, feeAmount, amountInAfterFee, amountOut };
}

function comparePubkeys(a, b) {
  const x = addressToPubkey(a), y = addressToPubkey(b);
  for (let i = 0; i < 32; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** Transaction account list: [fee payer, program, read-write sorted
 * ascending by pubkey bytes, read-only sorted ascending]. */
export function accountList({ feePayer, program, readWrite, readOnly }) {
  const rw = [...readWrite].sort(comparePubkeys);
  const ro = [...readOnly].sort(comparePubkeys);
  return { list: [feePayer, program, ...rw, ...ro], readWrite: rw, readOnly: ro };
}

/** Build an AMM swap instruction (variant 3). Field order matches
 * @thru/programs/amm AmmSwapInstruction: 8 account indexes (u16 LE),
 * amount_in u64, min_amount_out u64, prefixed by variant u32.
 * Verified byte-for-byte against the live husky swap tx 2026-12-20. */
export function buildSwapInstruction({ feePayer, ammProgram, tokenProgram, pool, lpMint,
  userInputAccount, userOutputAccount, vaultInput, vaultOutput, mints,
  amountIn, minAmountOut, getAccountIndex }) {
  const readWrite = [pool, userInputAccount, userOutputAccount, vaultInput, vaultOutput, lpMint, ...mints];
  const { list, readWrite: rw, readOnly: ro } =
    accountList({ feePayer, program: ammProgram, readWrite, readOnly: [tokenProgram] });
  const idx = getAccountIndex ?? ((a) => list.indexOf(a));
  const instr = new Uint8Array(36);
  const view = new DataView(instr.buffer);
  view.setUint32(0, 3, true);
  const fields = [pool, feePayer, userInputAccount, userOutputAccount,
    vaultInput, vaultOutput, lpMint, tokenProgram];
  fields.forEach((a, i) => view.setUint16(4 + i * 2, idx(a), true));
  view.setBigUint64(20, BigInt(amountIn), true);
  view.setBigUint64(28, BigInt(minAmountOut), true);
  return { bytes: instr, readWrite: rw, readOnly: ro, accountList: list };
}

export function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
