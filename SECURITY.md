# Security

Kickback streams salaries on Cardano: an employer locks a month of pay in a
stream, and the worker claims it as it unlocks. Optionally the worker borrows
against pay that has accrued but not unlocked (an advance, from a pool), or
parks pay they will not need for a week in a yield vault.

**Status: hackathon code, not audited.** It has been reviewed by its authors
(this document), tested heavily (below), and deployed only to preprod with a
mock token. Do not put real funds in it.

To report a problem, open a private security advisory on the GitHub repository,
or an issue if it is not sensitive.

## Scope

| In scope | Where |
| --- | --- |
| `stream` (mint + spend), `advance_pool`, `yield_vault` | `on-chain/validators/`, rules in `on-chain/lib/kickback/` |
| Transaction builders | `off-chain/src/stream.ts`, `treasury.ts` |
| Deployment tooling | `off-chain/src/deploy.ts`, `preprod.ts` |

Out of scope: the scaffold's gift-card validators (`giftcard`, `settings`) in the
blueprint. They are unused by Kickback and exist only because the project was
generated with them. The yield vault is a **mock** with no real yield source and
the pay token on preprod is a **mock** ("mUSDCx", minted by the deployer's key).

The rules themselves are written down in [spec/kickback.md](spec/kickback.md);
this document is about how they can be broken.

## Assets and actors

- **Pay token** held by streams (the worker's earned and future pay), pools
  (lenders' capital) and vault positions (parked pay).
- **Ada deposit** locked with each stream, returned to the employer.
- **Employer**: funds and may cancel or top up. A key, or an m-of-n native
  script (treasury).
- **Worker**: a key. Picks the interval, claims, borrows, parks pay.
- **Pool operator**: funds a pool and may withdraw. Lenders are the operator.
- **Anyone**: may repay an overdue advance, and may send funds to any address.
- **Chain**: the ledger enforces value conservation, validity ranges and
  signatures. The validators rely on that and nothing else about the tx builder.

An attacker is assumed to build arbitrary transactions, to be an employer, a
worker, an operator, or all of them, and to create any UTxO at any script
address with any datum.

## What protects what

| Invariant | Enforced by |
| --- | --- |
| A stream UTxO is real only if it holds its stream token, minted once with a valid datum | `Open` mint rule; every spend requires the token (`stream_name`) |
| One token per stream, names unique | name derived from the spent seed UTxO and output index; seeds can be spent once |
| Exactly one stream input and one stream output per spend (no double satisfaction) | `own_stream`, `continues` |
| Only the fields a redeemer may change do change | `continues` compares the whole next datum |
| Only the pay token and the stream token move through a stream | `holds_only` |
| Pay leaves a stream only as an authorized claim, cancel, repay or vault deposit | per-redeemer rules |
| Claims never exceed what has unlocked, read from a bound the signer cannot move in their favour | lower bound for claim/advance/repay, upper bound for cancel/top-up/set-interval |
| An advance is repaid by every path that moves the stream's pay out | claim, cancel and repay each require the pool to receive it; opt-in is refused while one is open |
| A debt is never recorded without a loan, nor a loan without a debt | `TakeAdvance` requires a pool input; `Lend` requires the stream to go from no advance to an advance |
| A pool UTxO only loses what a real stream records | pool `Lend` exact-remainder rule |
| A vault position is real only if it holds its position token; only a stream opting in can mint one | vault `Enter` mint rule |
| Parked pay can always come home | `ReturnYield` plus `Release` bind to each other; the stream keeps a week of accrual while parked |
| Cancelling or closing never orphans parked pay | both refused while `yield_principal > 0` |

## Findings

Found by the authors during review and testing, all fixed. They are listed
because the reasoning shows what the tests now guard.

| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| 1 | High | **Vault cooldown could be pushed decades away.** `RequestUnstake` set `ready_at = upper bound + cooldown`, and the signer (worker or employer) picks the upper bound. An employer could request unstaking with an upper bound years out and lock the worker's parked pay for that long. | The request's bounds may be at most one hour apart (`max_request_window`); a lower bound cannot lie in the future, so the upper bound is within an hour of the real time. Test: `unstake_rejects_a_request_pushed_far_into_the_future`. |
| 2 | Medium | **A pool would lend against a stream paid in another token.** The pool compared the pay token's name but not its policy, so a stream paid in a different token with the same name could draw the pool's token. | `before.pay_policy == pay_policy`. Test: `lend_rejects_a_stream_paid_in_another_token`. |
| 3 | Low | **`ReturnYield` did not require the position to be spent by `Release`.** Spending it by another redeemer would have recorded the principal as returned while the position stayed behind (stranded, at the cost of whoever paid the principal in). | `ReturnYield` requires the vault input's redeemer to be `Release`. Test: `return_rejects_a_position_not_spent_by_release`. |
| 4 | Low | **Batches above about 28 streams exceed the memory budget.** The minting rule's cost grows with the square of the batch. | `MAX_BATCH = 20` in the builder; measured costs in `stream.ts`. A larger batch simply fails to build. |
| 5 | Info | Several rules were not exercised by any test (found by mutation testing, below), and some tests passed for the wrong reason (for example, a "daily interval" case that also failed on a datum mismatch). | Tests added and corrected until every rule is caught. |

## How it was tested

- **194+ Aiken checks.** Every redeemer has positive and negative tests. Each
  negative test changes one thing in a transaction that otherwise passes.
- **Mutation testing.** Each validation rule is removed in turn from a copy of
  the contracts and the suite run. A rule that no test catches is a gap. After
  fixing, 78 of 81 rules are caught; two of the rest are redundant by
  construction (commented in `stream.ak`) and one is covered by a test added
  afterwards.
- **Properties** over a grid of salaries, top-ups, intervals, lengths and
  times around the boundaries: unlocked never exceeds accrued or total, neither
  falls, everything unlocks at the end, and an advance can always be repaid when
  due.
- **Devnet integration tests** on Yaci DevKit: batch open, set interval, claim,
  top up, advance, repay, cancel, pool withdraw, a 2-of-3 treasury, the vault
  cycle (opt in, early release refused, cooldown, release with the yield
  split), and a deployment with a locked reference-script address.

Not done: formal verification, fuzzing against a real node, and an external
audit.

## Known limits and residual risks

- **The employer picks the pool and the vault** in the stream's datum when
  opening it. A worker or lender who borrows from or parks pay in a script the
  employer named is trusting that script. The app must show the hashes and flag
  any that are not the published Kickback ones. (A circular dependency between
  the stream and vault hashes prevents fixing them in the stream script.)
- **Fake streams.** Anyone may open a stream that names a worker, with a
  look-alike pay token. An app must show the pay token's policy ID, not only its
  name, and should list only the streams it can verify.
- **Cancel waits for a parked position.** An employer cannot cancel while pay is
  in the vault, until the cooldown (7 days) has run. Accrued pay stays safe: the
  stream keeps a week of it.
- **Time precision.** The vault's cooldown is counted from the transaction's
  upper bound and may run up to an hour longer than seven days. Other rules read
  the lower or upper bound that the signer cannot usefully move, so slot-sized
  rounding at most shifts a figure by a second.
- **Employer scripts.** Treasury employers are native m-of-n scripts using a
  zero withdrawal. A Plutus-script employer would have to be a valid stake
  validator that checks the whole transaction; a careless one lets anyone
  authorize.
- **Mock token and vault.** On preprod the pay token's supply is controlled by
  the deployer's key, and the vault pays no yield by itself (someone adds funds
  when unstaking). A real vault would also need a rule for returning less than
  principal.
- **`fee_key` equal to the worker** would be counted once for each payment in a
  release. The vault is parameterized by the deployer, so this needs a
  deliberately misconfigured vault.
- **Front-running** can only change who builds a repay (anyone may, and
  couriering the repayment gains them nothing) and the order of competing
  claims; each claim is capped by the stream's own state.
- **Dependencies.** `contracts-library` v0.2.0 is pre-release and unaudited;
  Kickback uses its linear vesting and authorization modules (the scaffold
  also uses its Settings). Aiken stdlib v4.0.0, MeshJS 2.0.1. Versions are
  pinned.
- **Secrets.** Preprod wallet seed phrases live in the git-ignored
  `off-chain/.env.local` and are never printed. Committed files name public data
  only (`off-chain/deployments/`).
