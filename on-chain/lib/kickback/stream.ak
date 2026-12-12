//// Stream rules. See `spec/kickback.md`.

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash, blake2b_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Spend, Transaction,
}
use contracts_library/authorization
use kickback/schedule
use kickback/types.{Advance, Release, StreamDatum, VaultDatum, VaultRedeemer}

/// Name of the stream token for the output at `index` of the opening
/// transaction. Unique because `seed` can only be spent once.
pub fn token_name(seed: OutputReference, index: Int) -> AssetName {
  blake2b_256(
    bytearray.concat(
      cbor.serialise(seed),
      bytearray.from_int_big_endian(index, 2),
    ),
  )
}

/// `Open`: every output at the stream script is a new, funded stream holding its
/// own token, and no other token of this policy is minted.
pub fn validate_open(
  seed: OutputReference,
  policy: PolicyId,
  tx: Transaction,
) -> Bool {
  let streams = new_streams(tx.outputs, 0, policy)
  let minted = assets.tokens(tx.mint, policy)

  and {
    list.any(tx.inputs, fn(input) { input.output_reference == seed })?,
    // Opening cannot be combined with spending an existing stream.
    (count_inputs(tx.inputs, policy) == 0)?,
    (streams != [])?,
    (dict.size(minted) == list.length(streams))?,
    list.all(
      streams,
      fn(stream) {
        let (index, output) = stream
        valid_new_stream(output, token_name(seed, index), policy, minted, tx)
      },
    )?,
  }
}

/// `Close`: only burns. The burn itself is authorized by the stream's spend
/// rules, because stream tokens never leave the script.
pub fn validate_close(policy: PolicyId, tx: Transaction) -> Bool {
  list.all(
    dict.to_pairs(assets.tokens(tx.mint, policy)),
    fn(entry) { entry.2nd < 0 },
  )
}

/// `SetInterval`: the worker picks how often pay unlocks, during the first three
/// days of the period.
pub fn validate_set_interval(
  datum: StreamDatum,
  interval_days: Int,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  // The window must still be open at the latest time the transaction allows.
  expect Finite(latest) = tx.validity_range.upper_bound.bound_type
  // Yield needs an interval of at least 7 days.
  let short = interval_days < 7
  let next = StreamDatum {
    ..datum,
    interval_days,
    yield_opt_in: datum.yield_opt_in && !short,
  }

  and {
    list.has(tx.extra_signatories, datum.worker)?,
    (latest < datum.start_time + 3 * datum.day_length)?,
    list.has([1, 3, 7, 14], interval_days)?,
    (datum.advance == None)?,
    (!short || datum.yield_principal == 0)?,
    continues(
      own,
      script,
      name,
      datum,
      next,
      assets.quantity_of(own.value, datum.pay_policy, datum.pay_name),
      tx,
    )?,
  }
}

/// `Claim`: the worker withdraws `amount` of unlocked pay. Any open advance is
/// repaid out of it.
pub fn validate_claim(
  datum: StreamDatum,
  amount: Int,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  expect Finite(now) = tx.validity_range.lower_bound.bound_type
  let owed = owed(datum)
  let claimed = datum.claimed + amount

  and {
    list.has(tx.extra_signatories, datum.worker)?,
    (amount > 0)?,
    (amount >= owed)?,
    (claimed <= schedule.unlocked(datum, now))?,
    repays_pool(datum, tx.outputs)?,
    if claimed == schedule.total(datum) {
      and {
        closes(name, script, tx)?,
        // Funds in the vault would be orphaned.
        (datum.yield_principal == 0)?,
        // The deposit returns to the employer.
        (lovelace_paid(tx.outputs, datum.employer) >= assets.lovelace_of(
          own.value,
        ))?,
      }
    } else {
      continues(
        own,
        script,
        name,
        datum,
        StreamDatum { ..datum, claimed, advance: None },
        assets.quantity_of(own.value, datum.pay_policy, datum.pay_name) - amount,
        tx,
      )?
    },
  }
}

/// `TopUp`: the employer adds `amount` to a running stream. The period stays the
/// same, so each unlock from here on is larger.
pub fn validate_top_up(
  datum: StreamDatum,
  amount: Int,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  // The period must still be running at the latest time the transaction allows.
  expect Finite(latest) = tx.validity_range.upper_bound.bound_type

  and {
    authorization.is_authorized(
      datum.employer,
      tx.extra_signatories,
      tx.withdrawals,
    )?,
    (amount > 0)?,
    (latest < datum.end_time)?,
    continues(
      own,
      script,
      name,
      datum,
      StreamDatum { ..datum, top_up: datum.top_up + amount },
      assets.quantity_of(own.value, datum.pay_policy, datum.pay_name) + amount,
      tx,
    )?,
  }
}

/// `TakeAdvance`: the worker borrows `amount` from the stream's pool against pay
/// that has accrued but not unlocked. The stream only records the debt; the pool
/// checks that it lends no more than this.
pub fn validate_take_advance(
  datum: StreamDatum,
  amount: Int,
  fee: Int,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  expect Finite(now) = tx.validity_range.lower_bound.bound_type
  let held = assets.quantity_of(own.value, datum.pay_policy, datum.pay_name)
  let unlocked = schedule.unlocked(datum, now)
  // Already paid out: claimed can be ahead of unlocked.
  let paid = if datum.claimed > unlocked {
    datum.claimed
  } else {
    unlocked
  }
  let due_time = schedule.next_unlock(datum, now)
  let advance = Some(Advance { amount, fee, due_time })

  and {
    list.has(tx.extra_signatories, datum.worker)?,
    (datum.advance == None)?,
    // Implied by the cap below (nothing is left to borrow once the period has
    // ended), kept so the rule reads on its own.
    (now < datum.end_time)?,
    (amount > 0)?,
    // At least 2%.
    (fee * 50 >= amount)?,
    (amount + fee <= schedule.accrued(datum, now) - paid)?,
    // The stream holds enough to repay at the due time.
    (held >= schedule.unlocked(datum, due_time) - datum.claimed)?,
    // The pool is spent here, so a debt is never recorded without a loan.
    (datum.pool != script)?,
    (count_inputs(tx.inputs, datum.pool) > 0)?,
    continues(
      own,
      script,
      name,
      datum,
      StreamDatum { ..datum, advance },
      held,
      tx,
    )?,
  }
}

/// `Repay`: once the advance is due, anyone may settle it from unlocked pay, so a
/// worker who stops claiming cannot tie up the pool.
pub fn validate_repay(
  datum: StreamDatum,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  expect Finite(now) = tx.validity_range.lower_bound.bound_type
  expect Some(Advance { due_time, .. }) = datum.advance
  let owed = owed(datum)
  let claimed = datum.claimed + owed

  and {
    (now >= due_time)?,
    (claimed <= schedule.unlocked(datum, now))?,
    repays_pool(datum, tx.outputs)?,
    continues(
      own,
      script,
      name,
      datum,
      StreamDatum { ..datum, claimed, advance: None },
      assets.quantity_of(own.value, datum.pay_policy, datum.pay_name) - owed,
      tx,
    )?,
  }
}

/// `Cancel`: the employer closes the stream. The worker receives everything
/// accrued, less any open advance, which goes to the pool.
pub fn validate_cancel(
  datum: StreamDatum,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  // The employer signs, so read the bound they cannot usefully move back.
  expect Finite(now) = tx.validity_range.upper_bound.bound_type
  let due = schedule.accrued(datum, now) - datum.claimed

  and {
    authorization.is_authorized(
      datum.employer,
      tx.extra_signatories,
      tx.withdrawals,
    )?,
    (pay_received(tx.outputs, VerificationKey(datum.worker), datum) >= due - owed(
      datum,
    ))?,
    repays_pool(datum, tx.outputs)?,
    // Pay in the vault must come back first: the employer or the worker asks to
    // unstake, and `ReturnYield` brings it home after the cooldown.
    (datum.yield_principal == 0)?,
    closes(name, script, tx)?,
  }
}

/// `OptInYield`: the worker moves `amount` of pay that is not needed soon into
/// the yield vault. What stays must cover everything that can accrue in the next
/// seven days, so the worker can always claim while the cooldown runs.
pub fn validate_opt_in_yield(
  datum: StreamDatum,
  amount: Int,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  // A late bound keeps more money in the stream.
  expect Finite(latest) = tx.validity_range.upper_bound.bound_type
  let held = assets.quantity_of(own.value, datum.pay_policy, datum.pay_name)
  let cooldown = 7 * datum.day_length
  let position = VaultDatum {
    stream_name: name,
    worker: datum.worker,
    employer: datum.employer,
    principal: amount,
    cooldown,
    ready_at: None,
  }

  and {
    list.has(tx.extra_signatories, datum.worker)?,
    list.has([7, 14], datum.interval_days)?,
    (datum.yield_principal == 0)?,
    (datum.advance == None)?,
    (amount > 0)?,
    (held - amount >= schedule.accrued(datum, latest + cooldown) - datum.claimed)?,
    // Also implied: a vault at the stream's own script would make the one output
    // here both a stream and a position, which cannot decode as both.
    (datum.vault != script)?,
    (dict.to_pairs(assets.tokens(tx.mint, datum.vault)) == [Pair(name, 1)])?,
    one_position(datum, name, position, amount, tx.outputs)?,
    continues(
      own,
      script,
      name,
      datum,
      StreamDatum { ..datum, yield_opt_in: True, yield_principal: amount },
      held - amount,
      tx,
    )?,
  }
}

/// `ReturnYield`: the position is released and its principal comes back. Either
/// side may bring it home; it can only go to the stream.
pub fn validate_return_yield(
  datum: StreamDatum,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let (own, script) = own_stream(own_ref, tx)
  let name = stream_name(own, script)
  let held = assets.quantity_of(own.value, datum.pay_policy, datum.pay_name)

  and {
    or {
      list.has(tx.extra_signatories, datum.worker),
      authorization.is_authorized(
        datum.employer,
        tx.extra_signatories,
        tx.withdrawals,
      ),
    }?,
    (datum.yield_principal > 0)?,
    // The real position, the one holding this stream's position token.
    spends_position(datum, name, tx)?,
    continues(
      own,
      script,
      name,
      datum,
      StreamDatum { ..datum, yield_principal: 0 },
      held + datum.yield_principal,
      tx,
    )?,
  }
}

fn released(input: Input, tx: Transaction) -> Bool {
  when pairs.get_first(tx.redeemers, Spend(input.output_reference)) is {
    Some(data) -> {
      expect redeemer: VaultRedeemer = data
      redeemer == Release
    }
    None -> False
  }
}

/// Exactly one output at the vault: the position the stream records.
fn one_position(
  datum: StreamDatum,
  name: AssetName,
  position: VaultDatum,
  amount: Int,
  outputs: List<Output>,
) -> Bool {
  expect [output] = list.filter(
    outputs,
    fn(output) { output.address.payment_credential == Script(datum.vault) },
  )
  expect InlineDatum(data) = output.datum
  expect found: VaultDatum = data

  and {
    (found == position)?,
    (assets.quantity_of(output.value, datum.pay_policy, datum.pay_name) == amount)?,
    (assets.quantity_of(output.value, datum.vault, name) == 1)?,
    (output.reference_script == None)?,
    list.all(
      assets.flatten(output.value),
      fn(entry) {
        let (policy, asset, _) = entry
        or {
          policy == assets.ada_policy_id,
          policy == datum.pay_policy && asset == datum.pay_name,
          policy == datum.vault && asset == name,
        }
      },
    )?,
  }
}

/// The only vault input, holding this stream's position token, with the
/// principal the stream recorded, spent by `Release`. Any other redeemer would
/// take the principal from the stream's books and leave the position behind.
fn spends_position(datum: StreamDatum, name: AssetName, tx: Transaction) -> Bool {
  expect [input] = list.filter(
    tx.inputs,
    fn(input) { input.output.address.payment_credential == Script(datum.vault) },
  )
  expect InlineDatum(data) = input.output.datum
  expect found: VaultDatum = data

  and {
    released(input, tx)?,
    (assets.quantity_of(input.output.value, datum.vault, name) == 1)?,
    (found.stream_name == name)?,
    (found.principal == datum.yield_principal)?,
  }
}

/// The input being spent and this script's hash. Only one stream may be spent
/// per transaction, so one output can never satisfy two streams.
fn own_stream(own_ref: OutputReference, tx: Transaction) -> (Output, ScriptHash) {
  expect Some(input) = transaction.find_input(tx.inputs, own_ref)
  expect Script(script) = input.output.address.payment_credential
  expect count_inputs(tx.inputs, script) == 1
  (input.output, script)
}

fn count_inputs(inputs: List<Input>, script: ScriptHash) -> Int {
  list.count(
    inputs,
    fn(input) { input.output.address.payment_credential == Script(script) },
  )
}

/// A UTxO without a stream token was never opened and cannot be spent.
fn stream_name(own: Output, script: ScriptHash) -> AssetName {
  expect [Pair(name, 1)] = dict.to_pairs(assets.tokens(own.value, script))
  name
}

fn owed(datum: StreamDatum) -> Int {
  when datum.advance is {
    Some(Advance { amount, fee, .. }) -> amount + fee
    None -> 0
  }
}

fn pay_received(
  outputs: List<Output>,
  to: Credential,
  datum: StreamDatum,
) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, sum) {
      if output.address.payment_credential == to {
        sum + assets.quantity_of(output.value, datum.pay_policy, datum.pay_name)
      } else {
        sum
      }
    },
  )
}

fn lovelace_paid(outputs: List<Output>, to: Credential) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, sum) {
      if output.address.payment_credential == to {
        sum + assets.lovelace_of(output.value)
      } else {
        sum
      }
    },
  )
}

/// A repayment only counts if the pool can spend it again. A datum hash nobody
/// knows would lock it for good.
fn repays_pool(datum: StreamDatum, outputs: List<Output>) -> Bool {
  let spendable = list.filter(
    outputs,
    fn(output) {
      output.reference_script == None && when output.datum is {
        DatumHash(_) -> False
        _ -> True
      }
    },
  )

  pay_received(spendable, Script(datum.pool), datum) >= owed(datum)
}

/// The stream token is burned and nothing returns to the script.
fn closes(name: AssetName, script: ScriptHash, tx: Transaction) -> Bool {
  and {
    (dict.to_pairs(assets.tokens(tx.mint, script)) == [Pair(name, -1)])?,
    list.all(
      tx.outputs,
      fn(output) { output.address.payment_credential != Script(script) },
    )?,
  }
}

/// Exactly one output returns to the same full address with `next` as its
/// datum, `pay` of the pay token, the stream token and no less ada.
fn continues(
  own: Output,
  script: ScriptHash,
  name: AssetName,
  datum: StreamDatum,
  next: StreamDatum,
  pay: Int,
  tx: Transaction,
) -> Bool {
  expect [output] = list.filter(
    tx.outputs,
    fn(output) { output.address.payment_credential == Script(script) },
  )
  expect InlineDatum(data) = output.datum
  expect found: StreamDatum = data

  and {
    (dict.to_pairs(assets.tokens(tx.mint, script)) == [])?,
    (output.address == own.address)?,
    (found == next)?,
    (output.reference_script == None)?,
    (assets.lovelace_of(output.value) >= assets.lovelace_of(own.value))?,
    (assets.quantity_of(output.value, datum.pay_policy, datum.pay_name) == pay)?,
    (assets.quantity_of(output.value, script, name) == 1)?,
    holds_only(output.value, datum, script, name)?,
  }
}

/// Ada, the pay token and this stream's token, and nothing else.
fn holds_only(
  value: Assets,
  datum: StreamDatum,
  script: ScriptHash,
  name: AssetName,
) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (policy, asset, _) = entry
      or {
        policy == assets.ada_policy_id,
        policy == datum.pay_policy && asset == datum.pay_name,
        policy == script && asset == name,
      }
    },
  )
}

/// Outputs at the stream script, with their index in the transaction.
fn new_streams(
  outputs: List<Output>,
  index: Int,
  script: ScriptHash,
) -> List<(Int, Output)> {
  when outputs is {
    [] -> []
    [output, ..rest] ->
      if output.address.payment_credential == Script(script) {
        [(index, output), ..new_streams(rest, index + 1, script)]
      } else {
        new_streams(rest, index + 1, script)
      }
  }
}

fn valid_new_stream(
  output: Output,
  name: AssetName,
  script: ScriptHash,
  minted: dict.Dict<AssetName, Int>,
  tx: Transaction,
) -> Bool {
  expect InlineDatum(data) = output.datum
  expect datum: StreamDatum = data

  and {
    (dict.get(minted, name) == Some(1))?,
    (assets.quantity_of(output.value, script, name) == 1)?,
    authorization.is_authorized(
      datum.employer,
      tx.extra_signatories,
      tx.withdrawals,
    )?,
    (datum.pay_policy != assets.ada_policy_id)?,
    (datum.pay_policy != script)?,
    (datum.salary > 0)?,
    (datum.start_time < datum.end_time)?,
    (datum.day_length > 0)?,
    (datum.interval_days == 1)?,
    (datum.claimed == 0)?,
    (datum.top_up == 0)?,
    (datum.advance == None)?,
    (datum.yield_opt_in == False)?,
    (datum.yield_principal == 0)?,
    (assets.quantity_of(output.value, datum.pay_policy, datum.pay_name) == datum.salary)?,
    holds_only(output.value, datum, script, name)?,
    (output.reference_script == None)?,
  }
}
