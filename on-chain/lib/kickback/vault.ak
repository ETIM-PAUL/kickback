//// Mock yield vault. See `spec/kickback.md`.
////
//// A position is one UTxO at this script holding the pay token the stream
//// moved in, plus a position token named after the stream token. Only the
//// stream's OptInYield can mint that token, so a position that does not hold it
//// is not real, and the stream will not accept it back.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction,
}
use contracts_library/authorization
use kickback/types.{
  OptInYield, ReturnYield, StreamDatum, StreamRedeemer, VaultDatum,
}

/// `Enter`: one position token, named after the stream being spent, and only by
/// a stream opting in. The stream's own rules check the position itself.
pub fn validate_enter(
  stream_hash: ScriptHash,
  policy: PolicyId,
  tx: Transaction,
) -> Bool {
  expect Some(stream) = the_stream(stream_hash, tx.inputs)
  expect Some(name) = token_name(stream.output, stream_hash)
  when redeemer_of(stream, tx) is {
    Some(OptInYield { .. }) ->
      dict.to_pairs(assets.tokens(tx.mint, policy)) == [Pair(name, 1)]
    _ -> False
  }
}

/// `Exit`: burning only. The token is held by the position, which can only be
/// spent by `Release`.
pub fn validate_exit(policy: PolicyId, tx: Transaction) -> Bool {
  list.all(
    dict.to_pairs(assets.tokens(tx.mint, policy)),
    fn(entry) { entry.2nd < 0 },
  )
}

/// How far apart the bounds of a request may be. The cooldown counts from the
/// upper bound, which the signer picks, so without a limit either side could
/// request with an upper bound decades away and lock the position that long.
/// A lower bound cannot lie in the future, so the upper bound is at most this
/// far past the real time.
pub const max_request_window = 3_600_000

/// `RequestUnstake`: the worker or the employer starts the cooldown. Anyone may
/// add funds to the position here, which is how the mock pays yield.
pub fn validate_request_unstake(
  datum: VaultDatum,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(input) = transaction.find_input(tx.inputs, own_ref)
  expect Script(script) = input.output.address.payment_credential
  expect Finite(latest) = tx.validity_range.upper_bound.bound_type
  expect Finite(earliest) = tx.validity_range.lower_bound.bound_type
  expect [output] = list.filter(
    tx.outputs,
    fn(output) { output.address.payment_credential == Script(script) },
  )
  expect InlineDatum(data) = output.datum
  expect found: VaultDatum = data

  and {
    (datum.ready_at == None)?,
    (latest - earliest <= max_request_window)?,
    or {
      list.has(tx.extra_signatories, datum.worker),
      authorization.is_authorized(
        datum.employer,
        tx.extra_signatories,
        tx.withdrawals,
      ),
    }?,
    (count_inputs(tx.inputs, script) == 1)?,
    (found == VaultDatum { ..datum, ready_at: Some(latest + datum.cooldown) })?,
    (output.address == input.output.address)?,
    (output.reference_script == None)?,
    holds_at_least(input.output, output)?,
  }
}

/// `Release`: after the cooldown the funds go back to the stream, which must be
/// spent with `ReturnYield` in the same transaction. Whatever the position
/// earned above the principal is split: a tenth to the fee key, the rest to the
/// worker. The ada the worker put in returns to the worker.
pub fn validate_release(
  stream_hash: ScriptHash,
  fee_key: VerificationKeyHash,
  datum: VaultDatum,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(input) = transaction.find_input(tx.inputs, own_ref)
  expect Script(script) = input.output.address.payment_credential
  expect Some(ready_at) = datum.ready_at
  expect Finite(now) = tx.validity_range.lower_bound.bound_type
  expect Some(stream) = the_stream(stream_hash, tx.inputs)
  expect InlineDatum(data) = stream.output.datum
  expect stream_datum: StreamDatum = data

  let held = assets.quantity_of(
    input.output.value,
    stream_datum.pay_policy,
    stream_datum.pay_name,
  )
  let earned = held - datum.principal
  let fee = earned / 10
  let to_worker = VerificationKey(datum.worker)

  and {
    (now >= ready_at)?,
    (count_inputs(tx.inputs, script) == 1)?,
    (token_name(stream.output, stream_hash) == Some(datum.stream_name))?,
    (redeemer_of(stream, tx) == Some(ReturnYield))?,
    (earned >= 0)?,
    (dict.to_pairs(assets.tokens(tx.mint, script)) == [
      Pair(datum.stream_name, -1),
    ])?,
    (paid(tx.outputs, to_worker, stream_datum) >= earned - fee)?,
    (paid(tx.outputs, VerificationKey(fee_key), stream_datum) >= fee)?,
    (lovelace(tx.outputs, to_worker) >= assets.lovelace_of(input.output.value))?,
  }
}

/// The only stream input, so one position cannot be released against two.
fn the_stream(stream_hash: ScriptHash, inputs: List<Input>) -> Option<Input> {
  when
    list.filter(
      inputs,
      fn(input) {
        input.output.address.payment_credential == Script(stream_hash)
      },
    )
  is {
    [input] -> Some(input)
    _ -> None
  }
}

fn token_name(output: Output, script: ScriptHash) -> Option<AssetName> {
  when dict.to_pairs(assets.tokens(output.value, script)) is {
    [Pair(name, 1)] -> Some(name)
    _ -> None
  }
}

fn redeemer_of(input: Input, tx: Transaction) -> Option<StreamRedeemer> {
  when pairs.get_first(tx.redeemers, Spend(input.output_reference)) is {
    Some(data) -> {
      expect redeemer: StreamRedeemer = data
      Some(redeemer)
    }
    None -> None
  }
}

fn count_inputs(inputs: List<Input>, script: ScriptHash) -> Int {
  list.count(
    inputs,
    fn(input) { input.output.address.payment_credential == Script(script) },
  )
}

fn paid(
  outputs: List<Output>,
  to: address.Credential,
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

fn lovelace(outputs: List<Output>, to: address.Credential) -> Int {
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

/// The output keeps everything the input held and adds only to it.
fn holds_at_least(input: Output, output: Output) -> Bool {
  and {
    list.all(
      assets.flatten(input.value),
      fn(entry) {
        let (policy, name, quantity) = entry
        assets.quantity_of(output.value, policy, name) >= quantity
      },
    ),
    list.all(
      assets.flatten(output.value),
      fn(entry) {
        let (policy, name, _) = entry
        assets.quantity_of(input.value, policy, name) > 0
      },
    ),
  }
}
