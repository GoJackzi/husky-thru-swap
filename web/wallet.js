import { addressToPubkey } from "./thru.js";

// Thru wallet signing via the official @thru/wallet BrowserSDK.
//
// Package: @thru/wallet@0.5.6 (npm maintainer thru-core, repo
// github.com/Unto-Labs/thru) — same version as the thru CLI used to deploy
// this program. Loaded from esm.sh with ?bundle: the plain esm.sh build
// fans out into ~100 separate module requests (@thru/sdk, @thru/programs,
// protobuf, noble, node shims…) which took 20s+ before the wallet iframe
// even appeared, so tapping Connect looked like nothing happened. The
// bundled build is one file. It is preloaded when the page opens (not on
// tap) and the button shows its loading state, so Connect opens the
// wallet sheet immediately.
//
// Modal mode only (the SDK's designed flow): initialize() injects the
// hidden full-screen wallet iframe on <body>; connect() and
// signTransaction() show the wallet's own sheet overlay. Do NOT
// mountInline() into a popup we hide/show: signTransaction always calls
// showModal(), moving the iframe out of the inline container (a DOM move
// reloads the iframe), then ui_show moves it back — the sign request is
// lost to the reloading frame and approval renders blank forever
// (bug hit live 2026-12-29). The wallet runs in Thru's hosted iframe
// (https://app.tid.sh/embedded, per thru.org docs); this page never sees
// keys or passkeys.

const WALLET_SDK_URL = "https://esm.sh/@thru/wallet@0.5.6?bundle";
const IFRAME_URL = "https://app.tid.sh/embedded";
const RPC_URL = "https://rpc.betanet.thru.org";

let wallet = null;
let walletReady = null; // Promise<wallet> for import + initialize
let connectedAddress = null;

export function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function getConnectedAddress() {
  return connectedAddress;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s — check your connection and tap retry`)), ms)),
  ]);
}

/**
 * Import the SDK and initialize the (hidden) wallet iframe ahead of time.
 * Safe to call repeatedly; a failed attempt resets so retry really retries.
 */
export function preloadWallet() {
  if (!walletReady) {
    walletReady = (async () => {
      const { BrowserSDK } = await withTimeout(import(WALLET_SDK_URL), 45000, "Wallet download");
      wallet = new BrowserSDK({ iframeUrl: IFRAME_URL, rpcUrl: RPC_URL });
      wallet.on("disconnect", () => { connectedAddress = null; });
      wallet.on("accountChanged", ({ accounts }) => {
        connectedAddress = accounts?.[0]?.address ?? connectedAddress;
      });
      // Start initialize() now (injects hidden wallet iframe + ready
      // handshake) but don't block the button on it: connect()
      // awaits initialize internally if it is still in flight.
      wallet.initialize().catch((err) => console.warn("wallet initialize", err));
      return wallet;
    })().catch((err) => {
      wallet = null;
      walletReady = null;
      throw err;
    });
  }
  return walletReady;
}

/** Open the wallet sheet (SDK overlay) and run the connect flow. */
export async function connectWallet() {
  const w = await preloadWallet();
  const result = await w.connect({
    metadata: {
      appId: window.location.origin,
      appName: "Husky Swap",
      appUrl: window.location.origin,
    },
  });
  connectedAddress = result.accounts[0].address;
  return connectedAddress;
}

export async function disconnectWallet() {
  if (wallet) await wallet.disconnect();
  connectedAddress = null;
}

// ---- Wallet account context (mirrors @thru/sdk buildWalletAccountContext) ----
// The hosted wallet builds the final transaction as:
//   [managed fee payer, program, ...readWrite sorted, ...readOnly sorted]
// and it INSERTS the connected wallet account into the read-write list.
// Instruction account indices fixed at 2 (the CLI layout, where the user
// is fee payer at 0) therefore point at the wrong account whenever the
// wallet pubkey sorts before the target account — the tx reverts and the
// counter never moves (bug hit live 2026-12-30: 2 approvals, no GM).
// So: build the same sorted context here, pass the wallet-inclusive lists
// to the wallet, and let callers build instruction bytes with
// getAccountIndex(address) for every embedded index.
function compareAddresses(a, b) {
  const x = addressToPubkey(a), y = addressToPubkey(b);
  for (let i = 0; i < 32; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
export function buildWalletContext({ programAddress, readWriteAddresses = [], readOnlyAddresses = [] }) {
  const rw = [...new Set([connectedAddress, ...readWriteAddresses])]
    .filter((a) => a && a !== programAddress).sort(compareAddresses);
  const ro = [...new Set(readOnlyAddresses)]
    .filter((a) => a && a !== programAddress && !rw.includes(a)).sort(compareAddresses);
  const getAccountIndex = (address) => {
    if (address === programAddress) return 1;
    const i = rw.indexOf(address);
    if (i >= 0) return i + 2;
    const j = ro.indexOf(address);
    if (j >= 0) return j + 2 + rw.length;
    throw new Error(`account not in transaction: ${address}`);
  };
  return { readWriteAddresses: rw, readOnlyAddresses: ro, getAccountIndex };
}

export function txExplorerUrl(signature) {
  return `https://scan.thru.org/tx/${signature}?network=betanet`;
}

let signInFlight = null;

/**
 * Ask the wallet to sign one instruction, then submit and confirm it.
 * Exactly one signTransaction approval per call; concurrent calls share
 * the in-flight request instead of stacking a second approval.
 * buildInstruction(getAccountIndex) must return the instruction bytes
 * with indices from the wallet account context above.
 * Resolves with the tx signature only after the execution result is
 * checked: a revert throws with the error code + signature instead of
 * a fake "submitted" success.
 */
export function signAndSubmit(args) {
  if (signInFlight) return signInFlight;
  signInFlight = (async () => {
    if (!wallet || !connectedAddress) throw new Error("wallet not connected");
    const readWriteAddresses = args.readWriteAddresses
      ?? (args.boardAddress ? [args.boardAddress] : args.indexAddress ? [args.indexAddress] : []);
    const ctx = buildWalletContext({
      programAddress: args.programAddress,
      readWriteAddresses,
      readOnlyAddresses: args.readOnlyAddresses ?? [],
    });
    const instructionBytes = args.buildInstruction
      ? args.buildInstruction(ctx.getAccountIndex)
      : args.instructionBytes;
    // SDK 0.5.6: signTransaction lives on wallet.thru (IThruChain), NOT on
    // BrowserSDK itself — wallet.signTransaction is undefined (bug hit live
    // 2026-12-29). Intent shape per @thru/sdk ThruTransactionIntent.
    const signedBase64 = await withTimeout(wallet.thru.signTransaction({
      walletAddress: connectedAddress,
      programAddress: args.programAddress,
      instructionData: bytesToBase64(instructionBytes),
      readWriteAddresses: ctx.readWriteAddresses,
      readOnlyAddresses: ctx.readOnlyAddresses,
      review: {
        appName: "Husky Swap",
        programAddress: args.programAddress,
        instruction: "Swap HUSKY / WTHRU",
      },
    }), 240000, "Wallet approval");
    const thru = wallet.getThru();
    const sent = await thru.transactions.send(base64ToBytes(signedBase64));
    const signature = typeof sent === "string" ? sent : String(sent?.signature ?? sent);
    // Confirm execution: send() only proves submission, a reverted tx
    // still returns a signature. Poll status and surface reverts.
    for (let i = 0; i < 15; i++) {
      try {
        const st = await thru.transactions.getStatus(signature);
        const r = st?.executionResult;
        if (r) {
          const vm = Number(r.vmError ?? 0);
          const user = BigInt(r.userErrorCode ?? 0n);
          if (vm !== 0 || user !== 0n) {
            const err = new Error(
              `transaction reverted on-chain (vmError ${vm}, userErrorCode ${user}) — tx ${signature}`);
            err.signature = signature;
            throw err;
          }
          return signature;
        }
      } catch (err) {
        if (err.signature) throw err;
        // status not visible yet — keep polling briefly
      }
      await new Promise((res) => setTimeout(res, 2000));
    }
    return signature; // submitted; page refresh shows the result
  })().finally(() => { signInFlight = null; });
  return signInFlight;
}
