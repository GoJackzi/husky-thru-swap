# husky-swap 🐺

A HUSKY / WTHRU constant-product liquidity pool on **Thru Betanet**, created
with Thru's built-in AMM program, plus a static web app with a Uniswap-style swap card (You pay / You
receive panels, flip button, token pills, live reserves and quotes) in
Husky Swap's own branding. Seeded and first-swapped by the `husky` wallet on 2026-12-20.

**Live app:** https://gojackzi.github.io/husky-thru-swap/

> Betanet test tokens only. HUSKY and test THRU have no real-world value.
> This is an experiment, not financial advice. Pool liquidity is tiny, so
> price impact is large — check the quote before swapping.

## Why WTHRU, not THRU?

Thru's AMM pools pair two token mints; native THRU is not a token mint, so it
must be wrapped first. WTHRU wraps native THRU 1:1 in base units
(`thru wthru deposit <your-wthru-token-account> <amount>`, verified on-chain:
100 native THRU → 100 WTHRU raw; the WTHRU mint has 9 decimals, HUSKY has 6).

## On-chain addresses (Betanet)

| What | Address |
| --- | --- |
| AMM program | `taAMMx8gG44RcOyRqNYZ55pDaAJoGS0R8kPYxBN96sO8kD` |
| Pool (30 bps fee) | `taMeJhNhLUujy7FGvCX4IsGc7uNpsJacWwrverrfJGAxtv` |
| Mint one: WTHRU | `tafHKrDiuT82jF-aWYs5t1HLIoLiNeduKAfUEm2cNORmd2` |
| Mint two: HUSKY | `taosHbUx-c5ejv91a3vxly7aIGJ7S3rlNBE4HmTxDxUBLr` |
| Vault one (WTHRU) | `taSHLYPFesgwQyhKgHLBwToMPn61BHRKOtY5IHPAonwaVH` |
| Vault two (HUSKY) | `taz0LL4mCCv1cEx2g7UDvbZ_J4CkXVz7oBsM1ffX8LzRvU` |
| LP mint | `tac7VNvA_-ELclDGcwY9SylRK5NvgCbbA7xXqHnWM5n_Iu` |
| Token program | `taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1` |

Pool derivation follows `@thru/programs/amm` (`deriveAmmPoolAddresses`,
mints sorted by pubkey bytes, fee in the seed). Vault and LP-mint addresses
are token-program derivations with the **AMM program as owner/authority**
(vault seeds are single bytes `0x01`/`0x02`; LP mint seed is
`deriveAddress(pool || "lp_mint")`) — verified against existing Betanet pools
before creating this one.

Seed liquidity: 90 WTHRU base units + 90 HUSKY, LP tokens to husky
(89,000 LP; 1,000 LP locked in the pool). First swap proof: 3 WTHRU →
2.903225 HUSKY, signature
`tsXLMJjgXZO0OtAGb1fzamf8QXvKicmdm9psBWatx4k4LlZn2KzKcLbRoAgUfP8rJGAx86rZ8PWkZY0FoUbbCHAh3o`.

## How to swap

**Via the web app:** open the live app and tap Connect wallet — a popup
opens right there with the Thru browser wallet inside it
(passkey/Face ID in Thru's hosted wallet iframe; that creates its own passkey
account, separate from any CLI wallet), enter an amount (tap the ↓ button to flip direction), fill in your two
token account addresses under "Token accounts & CLI", then Swap. The page never sees keys or passkeys.
Browser-wallet swapping is wired up but not yet tested end-to-end with a real
wallet — the CLI path below is the proven one.

You need a token account for each mint under your wallet
(`thru token initialize-account <mint> <wallet> <32-byte-seed-hex>`) and
WTHRU from `thru wthru deposit` if swapping WTHRU in.

**Via CLI:** the web page generates the exact command for your amount and
accounts. Shape:

```bash
thru txn execute --fee 0 --compute-units 1000000 --state-units 1000 --memory-units 1000 \
  --fee-payer <your-key> \
  --readwrite-accounts <pool, your token accounts, vaults, lp mint, both mints — sorted ascending> \
  --readonly-accounts taTOKEN7TE2HRGzqz7EjLibc6ieCwuXys5Bhb2-Sq8ZZ_1 \
  taAMMx8gG44RcOyRqNYZ55pDaAJoGS0R8kPYxBN96sO8kD <swap-instruction-hex>
```

Note: `txn execute` needs explicit resource units — the 0 defaults fail in
the VM. Account indexes in the instruction follow
[fee payer, program, read-write sorted, read-only sorted].

**Add liquidity:** use `createAddLiquidityInstruction` from
`@thru/programs/amm` with the addresses above (max amounts for mint one =
WTHRU raw, mint two = HUSKY raw; you need an LP token account first).

## Web app

`web/` is a static site — no build step, no dependencies. Serve it anywhere:

```bash
cd web && python3 -m http.server 8000   # then open http://localhost:8000
```

It reads Betanet directly from the browser over gRPC-web
(`QueryService/GetHeight` and `GetAccount`); `web/thru.js` hand-encodes those
calls and decodes the pool (204 bytes) and token accounts (74 bytes), and
implements the same constant-product quote as `@thru/programs/amm`.
Thru addresses are `ta` + base64url(pubkey ‖ checksum), checksum = sum of
pubkey bytes mod 256.

Verify the live reads headlessly (same code path as the page):

```bash
node tools/verify-live.mjs
```

This checks the pool metadata, live reserves, quote math against the first
real swap, and that the page's swap instruction bytes match that on-chain
transaction exactly.

## Layout

```
web/     index.html, styles.css, thru.js (reads + quote + instruction), wallet.js
tools/   verify-live.mjs
```

## License

MIT — see `LICENSE`.
