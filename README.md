# Kickback

**Streaming salaries on Cardano. You earn every day, so why get paid once a month?**

Kickback is a web app for paying salaries as they are earned. An employer locks a month of pay up front, it unlocks in steps the worker chooses, and the worker withdraws what has unlocked, with no payday to wait for. Every rule is enforced by Aiken validators, transactions are built in the browser, and the wallet signs them.

`Cardano preprod` · `Aiken` · `MeshJS` · `Vite + React` · `cardano-init` · `contracts-library`

Built for the [Cardano DevX Hackathon](https://alwaystrue.io/hackathon) with [cardano-init](https://github.com/input-output-hk/cardano-init) (Aiken, MeshJS, Yaci DevKit) and IOG's [contracts-library](https://github.com/input-output-hk/contracts-library). It runs on **preprod** with a mock USDCx, and the contracts have not had an external audit (see [SECURITY.md](SECURITY.md)).

**Live app:** [kickback.lysthq.com](https://kickback.lysthq.com) (set your wallet to preprod)

**Pitch deck:** [kickback-pitch.pdf](pitch/kickback-pitch.pdf)

**Demo video:** [watch the walkthrough](https://drive.google.com/file/d/1vbe7_dYT13kBa5_WO8WvXJynBv9H1R9m/view?usp=sharing)

**Team:** [ETIM-PAUL](https://github.com/ETIM-PAUL)

---

## The problem

Workers carry the risk of the pay cycle: they work a month on trust, then wait, chase or borrow. With Kickback the money is locked before the work starts, the worker can see it, and earned pay is available through the month.

## What Kickback does

- **Lock pay up front** — an employer funds a period's pay for one worker, or up to 20 in one transaction.
- **Unlock in steps** — the worker chooses daily, 3, 7 or 14-day unlocks in the first 3 days of the period.
- **Claim any time** — live earnings, a countdown to the next unlock, and history.
- **Advance on earned pay** — borrow against pay earned toward the next unlock for a 2% fee, repaid from the next claim.
- **Manage payroll** — a dashboard, top-ups that don't move the end date, and cancellation where the worker keeps what they earned.
- **Payroll by text** — a sentence becomes a draft batch, which the employer checks and signs (needs an OpenAI API key).
- **DAO and grant treasuries** — an m-of-n multisig is the employer: members review and co-sign each grant, top-up and stop.
- **Yield opt-in** — park pay on 7 or 14-day unlocks behind a risk screen, with a 7-day cooldown and a 90/10 split. The vault is a **mock**.
- **Test money** — on preprod, **Payroll** has a button that gives the wallet 1,000 mock USDCx from a faucet.
- **Records** — a monthly CSV ledger and PDF payslips with transaction hashes, closed streams included.
- **Deposit stays staked** — each stream's refundable ada sits at an address carrying the employer's staking key.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="screenshots/landing-1440.png" width="260" alt="Landing page" /><br /><sub><b>Home</b> — how a pay stream works</sub></td>
    <td align="center"><img src="screenshots/worker-1440.png" width="260" alt="My pay: live earnings and claim button" /><br /><sub><b>My pay</b> — earnings, unlocks and claims</sub></td>
    <td align="center"><img src="screenshots/dao-1440.png" width="260" alt="DAO and grants: multisig treasury" /><br /><sub><b>DAO / grants</b> — a shared treasury</sub></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  subgraph Browser
    App["Kickback app<br/>(Vite + React)"]
    Lib["kickback-off-chain<br/>(MeshJS builders, indexer)"]
    Wallet["CIP-30 wallet<br/>(Lace, Eternl)"]
    App --> Lib
    App <--> Wallet
  end
  Server["Local server or Vercel<br/>chain proxy, payroll drafts"]
  Chain["Koios or Blockfrost"]
  AI["OpenAI"]
  subgraph Cardano["Cardano (preprod)"]
    Stream["stream<br/>validator + token policy"]
    Pool["advance_pool"]
    Vault["yield_vault (mock)"]
  end
  Lib --> Server
  App --> Server
  Server --> Chain
  Server --> AI
  Chain --> Cardano
```

1. **One stream per worker per period.** Opening a stream mints a unique token and locks the salary with it. Only a UTxO holding that token is a stream.
2. **Pay accrues linearly, unlocks in steps.** Accrual uses contracts-library's linear vesting. What can be claimed moves forward at each boundary of the worker's chosen interval, and everything unlocks at the end.
3. **The worker claims.** The validator reads the transaction's time bound that the signer cannot move in their own favour, so a claim can't be taken early.
4. **Advances are tied to the stream.** The pool lends only into a matching stream, which must record the debt in the same transaction. Every path that moves the stream's pay out repays it first.
5. **The wallet signs, the validators decide.** The server holds no wallet key. For payroll by text it sends the request and the team's names and roles (no addresses) to OpenAI.

Datums, redeemers and invariants are in [spec/kickback.md](spec/kickback.md).

## Trust, honestly

| Who | Can | Cannot |
| --- | --- | --- |
| Worker | Claim what has unlocked, choose the interval, take an advance, opt in to yield | Claim more than has unlocked |
| Employer | Open, top up and cancel streams | Take back pay that has accrued to the worker |
| Anyone | Repay an overdue advance | Claim or cancel someone's stream |
| Pool operator | Fund and withdraw the advance pool | Spend from a stream |
| The server | Relay chain requests, draft a payroll | Sign anything |
| Anyone watching the chain | See addresses and amounts | — |

Kickback is **not private**: salaries are visible on chain. The employer picks the pool and vault a stream uses, so check they are the published ones. Cancel is refused while pay is parked in the vault, until the 7-day cooldown has run.

## Deployed on preprod

| Item | Script hash or policy ID | Address |
| --- | --- | --- |
| Stream validator (also the stream token policy) | `477e521e0af5042e62fd9e1f3c41935e976e62af74b00850150956c6` | `addr_test1wprhu5s7pt6sgtnzlk0p70zpjd0fwmnz4a6tqzzsz5y4d3shfrtj3` |
| Advance pool | `2489c24110dfb902b2e33905789d8c1b64b6a4561669b0e37d5d852a` | `addr_test1wqjgnsjpzr0mjq4juvus27ya3sdkfd4y2ctxnv8r04wc22smzpydl` |
| Yield vault (mock) | `8d6e6e54252a8094f8ca15e7347f705bc94a6c8231bcd828b734ecf3` | `addr_test1wzxkumj5y54gp98ceg27wdrlwpdujjnvsgcmekpgku6weucptnr5g` |
| Mock USDCx | `15134a16ed6138242ab53b81a0567730f62dbd5e2f87a1c6542defc6` | asset name `mUSDCx`, 6 decimals |

Reference scripts are outputs 0, 1 and 2 of
[`0f5842e6…`](https://preprod.cardanoscan.io/transaction/0f5842e6dcae079d6d2332ed4515cf65c43189bcb58e13fdb738de2e4fd16871).
The full record is
[off-chain/deployments/preprod.json](off-chain/deployments/preprod.json).

**Transactions sent from the app**

| Action | Transaction |
| --- | --- |
| Open a stream | [`5b6bc1da…`](https://preprod.cardanoscan.io/transaction/5b6bc1da7db69d5732d124996a7540f73311311f1e2df47edeebf4030de2d98d) |
| Top up | [`2d96edd3…`](https://preprod.cardanoscan.io/transaction/2d96edd3404ad106e85fc16488746b6644cf7edd86a60a189d2904bc9c6820a3) |
| Choose the unlock interval | [`59b2983c…`](https://preprod.cardanoscan.io/transaction/59b2983cac54e03919a55ee8bac28113e053e74b05010d53307342ba6c4397d6) |
| Claim | [`306f90ce…`](https://preprod.cardanoscan.io/transaction/306f90cef49c50ccd08049ac7aa7f2144c846b88e48a79f5befb0fc28eb34015) |
| Cancel | [`705435fe…`](https://preprod.cardanoscan.io/transaction/705435fef52f26d1dd102b762866d90bc75dd1cc0df1c3de61fbfcb8b63da85b) |
| Take an advance | [`1fc53007…`](https://preprod.cardanoscan.io/transaction/1fc5300794af7215d7cc22c205334e63886a8989f24f7b864aa8a5a39dafe532) |
| Claim that repays the advance | [`d1830a6b…`](https://preprod.cardanoscan.io/transaction/d1830a6b4c66e3fc2b7bec6e7167ada829db10ca570ebed3a84fb9f31ec3dfa4) |
| Put pay in the yield vault (mock) | [`aef444bf…`](https://preprod.cardanoscan.io/transaction/aef444bf86b3fabf37118d4ee97d38ff17160e5dcffd18ae89e3865589e73ba3) |
| Ask the vault to unstake | [`b45c7a9e…`](https://preprod.cardanoscan.io/transaction/b45c7a9e7c3fedd189fc1580962ed2d3a9e3efccdaab54e4e19ac282c392b507) |
| Bring parked pay back | [`1a09cc96…`](https://preprod.cardanoscan.io/transaction/1a09cc9654496af708f276af730e31395315862fd524ef2f6988f018bfb0d45f) |
| Pay two workers in one transaction | [`c3cde818…`](https://preprod.cardanoscan.io/transaction/c3cde8181446d33403c1fe2c1c732b7dd07253bcef57a98d2bbec6f136eabb67) |
| DAO: register a 2-of-3 treasury | [`5179a9b3…`](https://preprod.cardanoscan.io/transaction/5179a9b3e8091d730e1209799fc2b22c672ef9085bec3e84610cc9b53a55a275) |
| DAO: start a grant (two signatures) | [`eecf1b91…`](https://preprod.cardanoscan.io/transaction/eecf1b913073c87525dfda6df392219e60aea221bb4c995a2395a9796d39f8b5) |
| DAO: top up the grant | [`6235cac2…`](https://preprod.cardanoscan.io/transaction/6235cac2266db95e4853981e291b745d6ca7f8c54c18e026df942f2d835b65a8) |
| DAO: stop the grant | [`356ce61a…`](https://preprod.cardanoscan.io/transaction/356ce61a57336f3b6c403c052da218d79e102c0749e3d8bdd27f91023667fcd1) |

## Getting started

### Prerequisites

- [just](https://just.systems)
- [Node.js](https://nodejs.org) 22.12 or later
- [Aiken](https://aiken-lang.org) v1.1.24
- A CIP-30 browser wallet (Lace, Eternl, ...) set to **preprod**
- For the devnet tests: [Yaci DevKit](https://devkit.yaci.xyz) (`npm install -g @bloxbean/yaci-devkit`)

### Run it

```bash
just frontend      # builds what it needs, then serves http://localhost:5173
```

No key is needed: the app reads the chain through public Koios. To use Blockfrost, copy `frontend/.env.example` to `frontend/.env.local` and set `BLOCKFROST_API_KEY`. The key stays in the local server and is never sent to the browser.

Payroll by text (on the **Payroll** tab) calls OpenAI. Set `OPENAI_API_KEY` in `frontend/.env.local` and restart. Everything else works without it.

### Try it

1. Get test ada from the [Cardano faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
2. Under **My pay**, a worker sees streams paying their wallet. Claiming needs a little test ada for the fee.
3. Under **Payroll**, an employer pays a worker's address. Tick **Demo speed** to make each day last one minute.

### Get mock USDCx

Under **Payroll**, **Get 1,000 mUSDCx** takes mock tokens from the preprod faucet. You need a little test ada for the fee.

To run your own deployment, with your own mock token (about 150 test ada):

```bash
just build-on-chain build-off-chain
rm off-chain/deployments/preprod.json
just -f off-chain/Justfile preprod-wallets    # throwaway wallets, saved to off-chain/.env.local
# fund the printed deployer address from the faucet, then:
just -f off-chain/Justfile preprod-deploy
just frontend
```

Restore the deployer wallet from the phrase in `off-chain/.env.local` in your browser wallet. It holds the new mock USDCx.

### Host it

The build is a static site. `frontend/public/vercel.json` sends chain requests to public preprod Koios, so reading the chain needs no server or key. Payroll by text is one Vercel function, built into `dist/api`; set `OPENAI_API_KEY` in the Vercel project to switch it on. Anyone who can open the site can then spend that key, so set a spending limit on it.

```bash
just frontend                      # once, to build what the app needs; stop it with Ctrl+C
cd frontend && npm run build
vercel deploy dist --prod          # after `vercel login`
```

<details>
<summary><strong>Troubleshooting</strong></summary>

- **`aiken: command not found`** — add Aiken to your PATH: `export PATH="$HOME/.aiken/bin:$PATH"`.
- **"No Cardano wallet found"** — install Lace or Eternl, set it to preprod, then reload.
- **A claim shows less than the live figure** — a claim counts unlocks as of 90 seconds ago, because the chain's clock can trail yours.
- **Slow or failing chain reads** — public Koios limits how often it can be asked; set a Blockfrost key.

</details>

## Project structure

```
on-chain/    Aiken validators and tests
off-chain/   MeshJS transaction builders, indexer, devnet tests, preprod deploy
frontend/    Vite + React app; server/ drafts payroll with OpenAI
devnet/      Yaci DevKit
spec/        Protocol specification
blueprint/   CIP-57 blueprint, written by the on-chain build
```

The repository also keeps cardano-init's gift-card example, gated by contracts-library's Settings protocol (`just -f off-chain/Justfile --list`).

## Useful commands

| Command | What it does |
| --- | --- |
| `just frontend` | Build what the app needs and serve it |
| `just build` | Build the contracts, off-chain library and app |
| `just test` | Aiken tests, TypeScript tests and devnet end-to-end tests (skipped without Yaci DevKit) |
| `just clean` | Remove build artifacts |
| `just -f off-chain/Justfile preprod-wallets` | Create throwaway preprod wallets |
| `just -f off-chain/Justfile preprod-deploy` | Deploy to preprod |

## Design decisions

- **A token makes a stream.** Anyone can send a UTxO with any datum to a script address, so only one holding its minted stream token counts.
- **One stream input per spend.** One output can never satisfy two streams.
- **Time bounds chosen against the signer.** Claims, advances and repayments read the lower bound; cancel and top-up read the upper.
- **The pool and vault are named in the datum.** The stream script needs no parameters, at the cost of trusting the employer's choice.
- **Batches stop at 20.** Above about 28 streams an opening transaction exceeds the memory budget.
- **Treasuries are native scripts.** A zero-ada withdrawal makes the ledger check the m-of-n signatures.

## Security

**Status:** preprod only, hackathon code, not externally audited. [SECURITY.md](SECURITY.md) has the threat model, the findings fixed during review, and the known limits.

- Every redeemer has positive and negative Aiken tests.
- Mutation testing removes each validation rule in turn and checks a test catches it.
- Property tests cover salaries, top-ups, intervals and times around the boundaries.
- Devnet end-to-end tests cover streams, advances, the treasury and the vault cycle.

## Third-party code

[NOTICE](NOTICE) lists every library used and what comes from it. In short: cardano-init generated the first commit; contracts-library supplies linear vesting, authorization and Settings, unmodified; MeshJS, the Aiken standard library, React and Vite are dependencies. The Kickback validators, transaction builders, indexer, app and their tests are this project's own work.

## Future work

**Limits today**

- USDCx is a mock, and so is the yield source: there is no real yield.
- A stream stores the worker's key hash, not their address. The app remembers addresses in the employer's browser; on another device, paste it again to cancel.
- A treasury's unused funds stay in it: the app has no withdrawal screen yet.

**Next**

- Real USDCx.
- An external audit before mainnet.
- Cancel that splits a parked vault position, instead of waiting for it.

The planned revenue is a per-stream fee to employers, the 2% advance fee and a share of yield.
