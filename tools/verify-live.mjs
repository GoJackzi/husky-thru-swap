// Headless live check: same gRPC-web code path as the web page.
import { getHeight, getAccount, decodePool, decodeTokenAmount, quoteSwap,
  buildSwapInstruction, bytesToHex } from "../web/thru.js";

const POOL = "taMeJhNhLUujy7FGvCX4IsGc7uNpsJacWwrverrfJGAxtv";
const VAULT_ONE = "taSHLYPFesgwQyhKgHLBwToMPn61BHRKOtY5IHPAonwaVH";
const VAULT_TWO = "taz0LL4mCCv1cEx2g7UDvbZ_J4CkXVz7oBsM1ffX8LzRvU";

console.log("height:", await getHeight());
const pool = decodePool((await getAccount(POOL)).data);
console.log("pool:", JSON.stringify(pool, (k, v) => typeof v === "bigint" ? v.toString() : v, 2));
if (!pool?.isInitialized || pool.swapFeeBps !== 30) throw new Error("pool mismatch");
const r1 = decodeTokenAmount((await getAccount(VAULT_ONE)).data).amount;
const r2 = decodeTokenAmount((await getAccount(VAULT_TWO)).data).amount;
console.log("reserves: WTHRU raw", r1.toString(), "HUSKY raw", r2.toString());
if (r1 <= 0n || r2 <= 0n) throw new Error("empty reserves");
const q = quoteSwap({ amountIn: 3n, reserveIn: 90n, reserveOut: 90000000n, swapFeeBps: 30 });
if (q.amountOut !== 2903225n) throw new Error("quote mismatch vs live swap");
console.log("quote sanity OK (3 WTHRU -> 2.903225 HUSKY at seed reserves, matches live swap)");
const { bytes } = buildSwapInstruction({
  feePayer: "tagxZM0C0t4Ta4wr3H7bUM11FU7VUi2CBlltWm2uRxJ17U",
  ammProgram: "taAMMx8gG44RcOyRqNYZ55pDaAJoGS0R8kPYxBN96sO8kD",
  tokenProgram: "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1",
  pool: POOL, lpMint: "tac7VNvA_-ELclDGcwY9SylRK5NvgCbbA7xXqHnWM5n_Iu",
  userInputAccount: "taQRcNtvTanoTeBjO457QyB2Xvg9q8X6C57qR4aW0EHJVo",
  userOutputAccount: "taqG6iS4RKL1cjuQn-MATAL7zNSxbsLvqYe__5rQOOiYu4",
  vaultInput: VAULT_ONE, vaultOutput: VAULT_TWO,
  mints: ["tafHKrDiuT82jF-aWYs5t1HLIoLiNeduKAfUEm2cNORmd2",
          "taosHbUx-c5ejv91a3vxly7aIGJ7S3rlNBE4HmTxDxUBLr"],
  amountIn: 3n, minAmountOut: 2800000n,
});
if (bytesToHex(bytes) !== "0300000002000000030008000400090005000a00030000000000000080b92a0000000000")
  throw new Error("swap instruction hex does not match on-chain swap tx");
console.log("swap instruction hex matches on-chain tx tsXLMJjgXZO0OtAGb1fzamf8QXvKicmdm9psBWatx4k4LlZn2KzKcLbRoAgUfP8rJGAx86rZ8PWkZY0FoUbbCHAh3o");
// Reverse direction (flip button): HUSKY -> WTHRU must build with input/
// output accounts and vaults swapped, amounts in the right slots.
const revQuote = quoteSwap({ amountIn: 2903225n, reserveIn: 87096675n, reserveOut: 93n, swapFeeBps: 30 });
if (revQuote.amountOut <= 0n || revQuote.amountOut >= 93n) throw new Error("reverse quote insane");
const rev = buildSwapInstruction({
  feePayer: "tagxZM0C0t4Ta4wr3H7bUM11FU7VUi2CBlltWm2uRxJ17U",
  ammProgram: "taAMMx8gG44RcOyRqNYZ55pDaAJoGS0R8kPYxBN96sO8kD",
  tokenProgram: "taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1",
  pool: POOL, lpMint: "tac7VNvA_-ELclDGcwY9SylRK5NvgCbbA7xXqHnWM5n_Iu",
  userInputAccount: "taqG6iS4RKL1cjuQn-MATAL7zNSxbsLvqYe__5rQOOiYu4",
  userOutputAccount: "taQRcNtvTanoTeBjO457QyB2Xvg9q8X6C57qR4aW0EHJVo",
  vaultInput: VAULT_TWO, vaultOutput: VAULT_ONE,
  mints: ["tafHKrDiuT82jF-aWYs5t1HLIoLiNeduKAfUEm2cNORmd2",
          "taosHbUx-c5ejv91a3vxly7aIGJ7S3rlNBE4HmTxDxUBLr"],
  amountIn: 2903225n, minAmountOut: (revQuote.amountOut * 99n) / 100n,
});
{
  const v = new DataView(rev.bytes.buffer, rev.bytes.byteOffset, rev.bytes.byteLength);
  const idx = (i) => v.getUint16(4 + i * 2, true);
  if (v.getUint32(0, true) !== 3) throw new Error("reverse variant mismatch");
  if (rev.accountList[idx(2)] !== "taqG6iS4RKL1cjuQn-MATAL7zNSxbsLvqYe__5rQOOiYu4")
    throw new Error("reverse user-input index mismatch");
  if (rev.accountList[idx(3)] !== "taQRcNtvTanoTeBjO457QyB2Xvg9q8X6C57qR4aW0EHJVo")
    throw new Error("reverse user-output index mismatch");
  if (rev.accountList[idx(4)] !== VAULT_TWO || rev.accountList[idx(5)] !== VAULT_ONE)
    throw new Error("reverse vault index mismatch");
  if (v.getBigUint64(20, true) !== 2903225n) throw new Error("reverse amount_in mismatch");
  if (v.getBigUint64(28, true) !== (revQuote.amountOut * 99n) / 100n)
    throw new Error("reverse min_amount_out mismatch");
}
console.log(`reverse HUSKY->WTHRU quote + instruction OK (2.903225 HUSKY -> ${revQuote.amountOut} WTHRU raw at current reserves)`);
console.log("verify-live OK ✓");
