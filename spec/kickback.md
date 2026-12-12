# Kickback protocol

Salary streams on Cardano. An employer locks a month of pay, it unlocks in steps
the worker chooses, and the worker withdraws what has unlocked.

Types: [`on-chain/lib/kickback/types.ak`](../on-chain/lib/kickback/types.ak).
Everything except the yield actions and the vault is implemented. The rest is
rejected until it is built.

## Actors

| Actor | Role |
| --- | --- |
| Employer | Opens, tops up and cancels streams. A key, or an m-of-n native script. |
| Worker | Picks the interval, claims, takes advances, opts in to yield. A key. |
| Pool operator | Funds the advance pool and withdraws from it. |

A script employer is authorized by a zero-ada withdrawal from that script, which
makes the ledger check its signatures. For a native m-of-n script that is the
threshold. Its reward account is registered once before first use.

The validator checks that the employer approved, not where the employer's money
goes, except for the deposit on a final claim. On `Cancel` the members review the
whole transaction they sign; the off-chain builder returns the remainder to the
treasury address.

A Plutus script as employer must check the transaction it approves. One that
accepts any withdrawal lets anyone cancel its streams.

## Assets

- **Pay token**: any native token except ada (test USDCx on preprod).
- **Stream token**: one per stream, minted by the `stream` script when the stream
  opens and burned when it closes. Its name comes from a UTxO spent by the opening
  transaction, so it is unique. Only a UTxO holding it is a stream.
- **Deposit**: the ada the ledger requires on the stream UTxO. It returns to the
  employer. The stream address carries the employer's stake credential.

## Scripts

| Script | Parameters | Holds |
| --- | --- | --- |
| `stream` (mint and spend) | none | one UTxO per worker per period |
| `advance_pool` (spend) | stream hash, operator key, pay token | lendable pay token |
| `yield_vault` (spend, mock) | stream hash, fee key | funds earning yield |

The stream datum names its pool and vault by script hash. The pool and vault
only act on a stream that names them, so `stream` needs no parameters.

## Amounts and time

`total = salary + top_up`. Times are POSIX milliseconds. A "day" is
`day_length`: 86,400,000 on real streams, 60,000 on demo streams.

```text
accrued(t)  = vested_quantity(total, start_time, end_time, t)
step        = interval_days * day_length
boundary(t) = start_time + ((t - start_time) / step) * step
unlocked(t) = total                  if t >= end_time
              0                      if t <  start_time + step
              accrued(boundary(t))   otherwise
```

`vested_quantity` is from contracts-library linear vesting: linear, rounded down.

A validator only knows the transaction's validity range, and whoever builds the
transaction chooses it. Each rule reads the bound that the signer cannot move in
their own favour:

| Rule | Bound | Reason |
| --- | --- | --- |
| Claim, TakeAdvance, Repay | lower | An early bound only shows less pay. |
| Cancel | upper | The employer signs. A lower bound in the past would erase accrued pay. |
| SetInterval | upper | Proves the window is still open. |
| TopUp | upper | Proves the stream has not ended. |
| OptInYield | upper | A late bound keeps more money in the stream. |
| RequestUnstake (vault) | upper, within an hour of the lower | The cooldown counts from it; the window stops it being pushed far out. |

The bound a rule reads must be finite.

## Opening a stream

Mint redeemer `Open { seed }`. One transaction may open many streams (batch
payroll). For each stream token minted:

- `seed` is spent, and the token name is derived from it.
- The token goes to its own output at the `stream` script with an inline datum.
  Its name is `blake2b_256(cbor(seed) ++ output index as 2 bytes)`.
- Every output at the `stream` script is a new stream, and no stream is spent in
  the same transaction.
- The employer in that datum authorizes the transaction.
- `salary > 0`, `start_time < end_time`, `day_length > 0`.
- `interval_days = 1`, `claimed = 0`, `top_up = 0`, no advance, not opted in,
  `yield_principal = 0`.
- The pay token is not ada. The output holds exactly `salary` of it, the stream
  token and ada, with no reference script.

Mint redeemer `Close` only burns, and requires a stream input being spent.

One `Open` transaction holds at most about 28 streams before it exceeds the
memory budget (cost grows with the square of the batch); the builder stops at 20.

## Spending a stream

Every redeemer requires:

- Exactly one input at the `stream` script in the transaction, so one output
  cannot satisfy two streams.
- Unless the stream closes: exactly one output back to the same full address,
  with an inline datum, the stream token, no other tokens besides the pay token,
  no reference script and no less ada.
- Only the datum fields listed for the redeemer change.

`held` is the pay token in the stream input. `owed` is `amount + fee` of the open
advance, or 0.

| Redeemer | Authorized by | Rules | Datum changes |
| --- | --- | --- | --- |
| `SetInterval` | worker | upper < `start_time` + 3 days. Interval is 1, 3, 7 or 14. No open advance. Under 7 requires `yield_principal = 0`. Value unchanged. | `interval_days`; `yield_opt_in` false if under 7 |
| `Claim { amount }` | worker | `owed <= amount <= unlocked(lower) - claimed`. Pay token falls by `amount`. The pool receives `owed`. | `claimed += amount`, advance cleared |
| `TopUp { amount }` | employer | `amount > 0`, upper < `end_time`. Pay token grows by exactly `amount`. | `top_up += amount` |
| `Cancel` | employer | See below. Closes the stream. | none |
| `TakeAdvance { amount, fee }` | worker | See below. Value unchanged. | `advance` set |
| `Repay` | anyone | lower >= `advance.due_time`, `owed <= unlocked(lower) - claimed`. The pool receives `owed`. | `claimed += owed`, advance cleared |
| `OptInYield { amount }` | worker | See below. | `yield_opt_in`, `yield_principal` |
| `ReturnYield` | worker or employer | Exactly one vault input, holding this stream's position token, with principal = `yield_principal`, spent by `Release`. Pay token grows by exactly that principal. | `yield_principal = 0` |

**Final claim.** If `claimed + amount = total`, the stream token is burned, there
is no continuing output, and the employer receives at least the input's ada.

**TopUp.** The bonus counts as if it had been there from the start, so a bonus
of 310 added on day 10 of 31 raises accrued pay by 100 at once. A worker can
claim that share if a boundary has passed.

**Cancel.** With `due = accrued(upper) - claimed`: the worker receives at least
`due - owed`, the pool at least `owed`, and the stream token is burned. The
employer takes the rest.

**TakeAdvance.** No open advance, lower < `end_time`, `amount > 0`,
`fee * 50 >= amount` (2% or more), and

```text
amount + fee <= accrued(lower) - max(unlocked(lower), claimed)
```

`due_time` is the next boundary after lower, or `end_time` if sooner. The stream
must hold at least `unlocked(due_time) - claimed`, so repayment is funded.

The transaction must spend a UTxO of the stream's pool. Without this a worker
could record a debt with no loan, and on a stream whose pool cannot be paid that
debt would block `Cancel`.

A repayment counts only if the pool can spend it: no datum hash and no reference
script.

**OptInYield.** Interval is 7 or 14, no position open, no open advance,
`amount > 0`, and what stays covers everything accruing in the next 7 days:

```text
held - amount >= accrued(upper + 7 days) - claimed
```

The same transaction mints one position token (policy = the vault, name = the
stream token's name) and creates one output at the vault holding `amount` of the
pay token and that token, with an inline `VaultDatum` for this stream and
`principal = amount`, `cooldown = 7 * day_length`, `ready_at = None`. The ada for
that output comes from the worker, not the stream. The stream's own ada and
datum otherwise stay as they were; `yield_opt_in` becomes `True` (the risk screen
is accepted when the worker signs).

**While a position is open** (`yield_principal > 0`), `Cancel` and the final
`Claim` are refused: pay in the vault would be orphaned. The employer or the
worker asks the vault to unstake, waits out the cooldown, and `ReturnYield`
brings the pay home. Other redeemers keep working on what the stream still
holds.

## Advance pool

| Redeemer | Rules |
| --- | --- |
| `Lend` | One pool input. A stream input holding a stream token, naming this pool and this pay token, goes from no advance to an advance. One output returns to the same pool address with no datum or reference script, holding the input less exactly `advance.amount`, with no less ada. |
| `Withdraw` | Signed by the operator. No stream input in the transaction. |

Deposits and repayments are plain outputs to the pool address. Each is its own
UTxO, and one advance draws on one UTxO, so the largest advance is the largest
UTxO. The operator merges small ones by withdrawing and depositing again.

## Yield vault (mock, preprod only)

Parameters: the stream script hash and the fee key. The vault script is also the
policy of the position tokens.

A position is one UTxO holding the pay token, a position token and the worker's
ada, with a datum recording the stream token name, worker, employer, principal,
cooldown and the time unstaking completes (`ready_at`). Anyone can send funds to
the vault address, but only a position holding its token is real, and only the
stream's `OptInYield` can mint that token (the vault's `Enter` mint rule requires
a stream input spent with `OptInYield`, naming that stream's token).

| Rule | Conditions |
| --- | --- |
| `Enter` (mint) | One position token named after the stream token, and a stream input spent with `OptInYield`. |
| `Exit` (mint) | Burns only. |
| `RequestUnstake` | Worker, or employer (key or script). `ready_at` unset. Both bounds finite and at most one hour apart (the signer picks the upper bound, so without this either side could push the release decades away). Sets `ready_at = upper + cooldown`. One output back at the same address, same datum otherwise, holding at least everything the input held and nothing new except more of what it held. Extra pay added here is the mock's yield. |
| `Release` | Lower bound >= `ready_at`. Exactly one stream input, with that stream's token and spent with `ReturnYield`. The position token is burned. With `earned` = pay held - principal and `fee = earned / 10` (rounded down): the worker receives at least `earned - fee` of the pay token and at least the position's ada, and the fee key receives at least `fee`. The principal goes to the stream, which its own `ReturnYield` rule enforces. |

Yield is split 90% worker, 10% Kickback. The mock vault pays no losses; a real
vault needs a rule for returning less than principal. In the mock, someone adds
funds to the position when asking to unstake; nothing is earned on its own.

## Invariants

1. `claimed + owed <= accrued(now)`. `claimed` may exceed `unlocked` after a
   worker lengthens the interval in days 1-3.
2. The pay token leaving a stream never exceeds what entered it.
3. Claims never exceed `unlocked`; a cancelled worker receives all accrued pay.
4. An open advance is repaid by every path that moves the stream's pay out.
5. Every stream has exactly one stream token, and every UTxO holding one started
   from a valid datum.
6. The period is fixed: no redeemer changes `start_time`, `end_time` or `day_length`.
7. Only the listed datum fields change.
8. Only the pay token and the stream's own token move through a stream.
9. The deposit returns to the employer when a stream closes.

## Open decisions

- **Cancel waits for a position.** Cancelling a stream with pay in the vault is
  refused until it is returned (at least the 7-day cooldown, which either party
  can start). The original plan had `Cancel` spend the position too; that needs
  the vault to split a position between worker and employer, which the mock does
  not do. Accrued pay stays safe: the stream keeps a week of it at all times.
- **The worker's yield share is paid out, not credited to the stream.**

- **Top-ups apply to the whole period**, so the elapsed share of a bonus unlocks
  at the next boundary. The alternative, spreading it only over the remaining
  time, needs extra datum fields.
- **`Repay`** lets anyone settle an overdue advance, so a worker who stops
  claiming cannot tie up pool funds. The original plan did not have it.
- **Collecting signatures:** members sign the same built transaction, which stays
  valid only until the stream it spends changes. The DAO screen has to handle a
  rebuild.
