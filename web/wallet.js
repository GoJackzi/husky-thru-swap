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
// wallet window immediately. The wallet runs in Thru's hosted iframe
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
      // Deliberately do NOT await initialize() here: it waits for the
      // iframe "ready" postMessage, and if that stalls the Connect tap
      // looks dead. connectWallet mounts the wallet inline (visible)
      // first, so the user always sees the wallet window loading.
      return wallet;
    })().catch((err) => {
      wallet = null;
      walletReady = null;
      throw err;
    });
  }
  return walletReady;
}

/** Open the wallet window and run the connect flow. */
export async function connectWallet(container) {
  const w = await preloadWallet();
  if (container && typeof w.mountInline === "function") {
    container.hidden = false;
    // Fire and forget: mountInline resolves after iframe ready, but the
    // iframe element is appended (visible) right away.
    w.mountInline(container).catch((err) => console.warn("wallet mountInline", err));
  }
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

/**
 * Ask the wallet to sign an AMM swap instruction, then submit the signed
 * transaction. Returns the transaction signature string. Account indexes in
 * the instruction assume ordering [fee payer, program, read-write sorted,
 * read-only sorted], matching the CLI flow verified on Betanet.
 * NOTE: not yet tested end-to-end with a real browser wallet.
 */
export async function signAndSubmit({ programAddress, instructionBytes, readWriteAddresses, readOnlyAddresses }) {
  if (!wallet || !connectedAddress) throw new Error("wallet not connected");
  // SDK 0.5.6: signTransaction lives on wallet.thru (IThruChain), NOT on
  // BrowserSDK itself — wallet.signTransaction is undefined (bug hit live
  // 2026-12-29). Intent shape per @thru/sdk ThruTransactionIntent.
  const signedBase64 = await wallet.thru.signTransaction({
    walletAddress: connectedAddress,
    programAddress,
    instructionData: bytesToBase64(instructionBytes),
    readWriteAddresses,
    readOnlyAddresses,
    review: {
      appName: "Husky Swap",
      programAddress,
      instruction: "Swap HUSKY / WTHRU",
    },
  });
  const thru = wallet.getThru();
  const signature = await thru.transactions.send(base64ToBytes(signedBase64));
  return typeof signature === "string" ? signature : String(signature?.signature ?? signature);
}
