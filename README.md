# Solana Pool Radar

**An analysis and decision platform for liquidity providers on Solana.**
Not a yield ranking: a tool that answers *"should I put my money in this pool, how much would I
actually make, and what would it cost me?"*

**Live:** https://solana-pool-radar.vercel.app
**Demo (2:56):** https://youtu.be/SbNVarmeqZM
**Track:** Analytics, Data & Media · Long Tail (Coingecko API × Superteam)

---

## Run it

**Nothing to install.** Open https://solana-pool-radar.vercel.app — it is live, with the key held
server-side. Give it ~30 s the first time: it pulls 500 pools over 25 pages and then reads every
pool's fee from the Solana chain.

**To run it yourself**, you need Python 3 and a Coingecko API key on the **Analyst plan or above**
— `/onchain/pools/megafilter`, which builds the 500-pool universe, is
[not available on the Demo plan](https://docs.coingecko.com/reference/pools-megafilter). The proxy
targets `pro-api.coingecko.com` and sends `x-cg-pro-api-key`:

```bash
git clone https://github.com/angelhernandez5770-sys/solana-pool-radar.git
cd solana-pool-radar
cp .env.example .env     # then paste your key into CG_PRO_KEY=
python serve.py          # → http://localhost:8750
```

That is the whole setup. `serve.py` uses the Python standard library only — no `pip install`,
no Node, no build step. The server reads `CG_PRO_KEY` from `.env`, proxies `/cg/...` to Coingecko
with the header attached, and refuses to serve dotfiles, so the key never reaches the browser.

To check it is up before opening the page:

```bash
curl http://localhost:8750/cg/ping      # {"gecko_says":"(V3) To the Moon!"}
curl -I http://localhost:8750/.env      # 404 — dotfiles are blocked
```

*Verified from a clean `git clone` of this repository on 9 December 2026: page served, proxy
authenticated against Coingecko, `.env` refused, and page 1 of the megafilter returning 20 pools.*

**If you do not have an Analyst key, use the live site** — it is the same build, deployed from this
repository, and needs nothing from you.

**Scope:** the radar covers the 500 highest-volume Solana pools — where the money is.
One click away (and one click back) sits the multi-chain analyzer this project grew from:
~15,000 pools across 14 networks, same ranges, same impermanent-loss maths, same capital
simulator. That is where pairs below the radar's cut live — tokenized gold on Solana, for
instance, trades under $600K a day and never reaches the top 500.

---

## What it looks like

![The radar: 500 Solana pools with fee, APR, liquidity and a verdict each](docs/1-radar.png)
*The universe. 500 pools sorted by 24h volume, each with the fee read from its on-chain account,
the share the protocol keeps, and a risk verdict. The top row by volume is the fake USDT.*

![Verdict 8/100 Avoid: impersonates USDT, top 10 hold 99%, six days old](docs/2-verdict.png)
*The verdict, with every reason visible and traced to an API field. The `ՍЅᎠТ` pool passes
Coingecko's own gt_score and has revoked authorities — and still scores 8/100.*

![Three suggested ranges with $10,000 of capital: typical and bad case in dollars](docs/3-ranges.png)
*Three ranges backtested over every historical window. Enter your capital and the result is in
dollars against simply holding: fees earned, impermanent loss, gas, and the net.*

![Daily APR as a line over daily TVL as bars, 30 days](docs/4-apr-tvl.png)
*Today's APR is one day. This is the same pool day by day: whether the yield holds or was a spike,
and what the liquidity did underneath it. A pool paying 300% on the day its TVL collapsed is not
paying 300%.*

![Full-range view for a constant-product AMM, with Uniswap v2 impermanent loss](docs/5-full-range.png)
*And when choosing a range is not possible — 309 of the 500 pools run on constant-product AMMs —
it says so and switches to full-range maths instead of offering a decision that does not exist.
Here that honesty costs the pool its pitch: 11.7% APR does not cover the impermanent loss, so the
answer on $10K is **−$56 at 25 days**, not a yield.*

---

## The finding it is built on

Of the **500 highest-volume Solana pools**, **~70% show at least one red flag**: volume
disproportionate to their liquidity, born days ago, or liquidity too thin to exit.
*(346 of 500 — 69% — on 6 December 2026. The figures move daily; the tool recomputes them live.)*

One example sits in the top 10 by volume: a pool reporting **$502M of liquidity, $1.59B of
24h volume and an $82B FDV**, with **revoked authorities and a passing gt_score from Coingecko
itself** — so it clears every automated check. Its symbol is `ՍЅᎠТ`. That is not USDT: it is
Armenian `Ս`, Cyrillic `Ѕ`, Cherokee `Ꭰ` and Cyrillic `Т`. A handful of holders own almost all of
it, and the trades come from a handful of wallets. **Our verdict: 8/100, Avoid** — six days old.
*(The score is recomputed live from the API every time the page loads, so it moves with the data —
[see it now](https://solana-pool-radar.vercel.app/?pool=EDJdCNijPJwEL28mHWQteNDoRC1RfZG1iqB5XezW9bp7).)*

---

## What it does that the reference builds do not

The Builder Kit recipes score **tokens to buy**. This scores **pools to provide liquidity in**,
which is a different question with different maths.

1. **Real APR, computed from the chain.** Coingecko does not publish `pool_fee_percentage` for
   Solana pools (verified: 0 of 20, neither in the pool name nor in its detail), so no one can
   compute APR from the API alone. We read each pool's fee **directly from its on-chain account**
   and, critically, the share of fees the protocol keeps and the LP never sees.

   | DEX | Where the fee lives | Example |
   |---|---|---|
   | Orca | pool account, `feeRate` u16 @45 | 0.04%, protocol keeps 13% |
   | Raydium CLMM | separate `ammConfig` account | 0.04%, protocol keeps 12% |
   | PumpSwap | one global config for every pool | 0.30% total, **LP gets 0.20%** |
   | Meteora DLMM | `binStep × baseFactor / 1e6` | 0.03%, protocol keeps 10% |

   Cross-checked on Orca SOL/USDC: **182.34% gross** computed here vs **180.69%** reported by
   DefiLlama — under 1% apart. Ours then nets out the protocol's cut: **158.8%, what the LP
   actually earns.** Coverage: 460 of 500 pools on 6 December 2026.

2. **Impermanent loss with exact concentrated-liquidity maths**, backtested over every historical
   window, not a rule of thumb. Validated against the classic Uniswap v2 formula: −2.02% theoretical
   vs −2.04% computed for a near-full range at +50%.

   And it knows when that maths does **not** apply. 309 of the 500 pools run on constant-product
   AMMs where you cannot pick a range at all — verified from the chain, not from the DEX name:
   a PumpSwap pool account is 301 bytes with no `sqrtPrice` and no `tickSpacing`, against 653 for
   an Orca Whirlpool and 1544 for a Raydium CLMM. For those, suggesting three ranges would be
   offering a decision that does not exist, so they get a single full-range view, the Uniswap v2
   IL formula, and no yield haircut for time out of range — because there is no out of range.
   On PUMP/USDC, with the pool's APR as it stood on 6 December, that was the difference between
   showing −$406 and showing +$8 on $10K over 25 days. Both numbers move with the pool's APR —
   the screenshot above is a later reading of the same pool — but the maths behind them does not.

3. **Capital allocation.** Enter what you would invest and get the result **in dollars against
   simply holding the two tokens**: fees earned, IL paid, gas, and the net. Plus a custom-range
   simulator to see the trade-off between concentrating (more fees per dollar) and falling out of
   range (no fees at all).

4. **Break-even APR when no APR exists.** For pools where the fee cannot be read, instead of an
   empty box it computes **what the pool would have to yield to beat holding**, from the IL of that
   range. A limitation turned into the number that decides.

5. **A risk verdict aimed at an LP**, with every reason visible and each point traced to an API
   field — never an opinion. It detects homoglyph impersonation and mixed alphabets, mint/freeze
   authority, honeypot flags, developer holdings and holder concentration.
   It also knows when **not** to fire: a regulated issuer (tokenized stock, stablecoin) keeps mint
   and freeze authority by design, so NVDAx scores 100/100 with an explanation, while a memecoin in
   the identical state scores 45/100.

6. **Every analysis is linkable.** `?pool=<address>` opens a pool's full analysis directly — so a
   finding can be shown rather than described. The `ՍЅᎠТ` pool above:
   [open it](https://solana-pool-radar.vercel.app/?pool=EDJdCNijPJwEL28mHWQteNDoRC1RfZG1iqB5XezW9bp7).
   Links keep working when a pool drops out of the top 500: it is then fetched on its own and its
   fee read from the chain. The multi-chain analyzer takes the same parameter.

---

## What is new in this project

Per the rules: this **extends an existing personal project**, a multi-chain LP analyzer. Everything
below was built **from 1 December 2026 onwards**, in this folder, for this hackathon.

**New, written for Long Tail:**
- `js/cg.js` — Coingecko as the pool universe (`/onchain/pools/megafilter`), token info and top holders.
- `js/risk.js` — the whole risk verdict: homoglyph/mixed-alphabet detection, authorities, honeypot,
  developer holdings, holder concentration, wash-trading signals, regulated-issuer exemption.
- `js/solfee.js` — **on-chain fee reading** for Orca, Raydium CLMM and PumpSwap, and the APR from it.
- `js/solana.js`, `index.html`, `radar.css` — the Solana product: sortable table, category filters,
  headline statistics.
- `serve.py` (rewritten) and `api/cg.js` — a server-side proxy so the API key never reaches the
  browser, plus blocking of dotfiles so `.env` can never be served.
- Break-even APR, and the fix that makes range bands visible on both sides of the price.

**Reused from the earlier project** (pre-existing, not written for this hackathon):
- `js/ranges.js` — suggested ranges and impermanent-loss maths.
- `js/detail.js` — the pool detail view (adapted here to Coingecko-sourced pools and the risk box).
- `js/metrics.js`, `js/format.js`, `js/config.js`, `js/positions.js`, `js/compare.js`, `styles.css`.
- `classic.html` — the original multi-chain analyzer, kept reachable for context.

---

## Coingecko API endpoints used

| Endpoint | Used for |
|---|---|
| `/onchain/pools/megafilter` | the pool universe (500 pools, 25 pages) |
| `/onchain/networks/solana/pools/{addr}/ohlcv/day` | price history → ranges, IL, volume |
| `/onchain/networks/solana/tokens/{addr}/info` | authorities, honeypot, developer %, gt_score, categories |
| `/onchain/networks/solana/tokens/{addr}/top_holders` | holder concentration |
| `/coins/markets?category=…` | tokenized-stock and memecoin filters |
| `/ping` | proxy health check |

DefiLlama is used for one thing only: the 30-day average APY and the daily APR/TVL chart of pools it
indexes. It contributes **no pools** to the universe.

**Attribution:** Powered by [Coingecko API](https://www.coingecko.com/en/api) · on-chain data provided
by [GeckoTerminal](https://www.geckoterminal.com). The attribution is shown in the footer of both pages,
below the data it describes.

---

## How Solana is used

Solana is not a label here: every number in the table is either Solana on-chain data or computed from it.

1. **The universe is Solana and nothing else.** `/onchain/pools/megafilter?networks=solana`, 25 pages,
   the 500 highest-volume pools on the network.

2. **Pool fees are read from the chain, not from an API.** The browser calls Solana's public JSON-RPC
   (`getMultipleAccounts`, base64) and parses each pool's account layout:

   | Program | Address | What we read |
   |---|---|---|
   | Orca Whirlpool | `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` | `feeRate` u16 @45, `protocolFeeRate` @47 |
   | Raydium CLMM | `CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK` | the pool's `ammConfig` account |
   | PumpSwap | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` | one global config PDA for every pool |
   | Meteora DLMM | `LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo` | `binStep × baseFactor / 1e6` |

   Accounts are requested in batches of 10 and the **owner program is verified** before parsing, so a
   renamed DEX cannot make us read the wrong layout.

3. **The AMM type is decided by the account, not by the DEX's name.** 309 of the 500 pools are
   constant-product (301-byte PumpSwap, 752-byte Raydium v4 accounts, no `sqrtPrice`, no `tickSpacing`)
   and get full-range maths; the concentrated ones (Orca 653 B, Raydium CLMM 1544 B, Meteora DLMM 904 B)
   get ranges. Suggesting a range where the protocol has none would be a made-up decision.

4. **Solana token security**: mint and freeze authority, honeypot flag, developer holdings and the top
   holders of each SPL mint, which is what the risk verdict is built on.

5. **One click to the Solana DEX**: every pool links straight into Orca, Raydium, Meteora or PumpSwap,
   on that pool's own deposit screen — 466 of the 500. The wallet is connected there, never here: this
   app is read-only and never asks for a signature.

---

## Security

The API key lives only in the server environment (`CG_PRO_KEY`). The browser calls `/cg/...` and the
server forwards to `pro-api.coingecko.com` with the header. The key is in no file the site serves,
`.env` is blocked and gitignored, the proxy forwards **GET only** and only an allowlist of paths.
In production it is stored as a Vercel **Secret**.

## Honest limitations

- Around 40 of the 500 pools run on DEXes whose account layout we do not parse (Meteora DAMM v2,
  PancakeSwap-Solana and others): they show **—**, not a guess.
- Meteora DLMM charges a volatility-based variable fee on top of the base fee, which a snapshot of
  the account cannot reveal: its APR is therefore **understated**, never inflated.
- No historical TVL exists publicly, so reconstructed APR divides by today's TVL.
- Backtest windows overlap, so they are indicative, not independent samples.
- The concentration multiplier needs an EVM-style RPC and does not work on Solana.
- The verdict is for **discarding**, not deciding. No red flags does not make a pool a good
  investment, and false positives are possible. **Not financial advice.**

## Running it locally

See [Run it](#run-it) at the top: `cp .env.example .env`, paste your key, `python serve.py`.
