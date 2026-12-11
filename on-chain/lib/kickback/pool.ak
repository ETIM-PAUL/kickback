//// Advance pool rules. See `spec/kickback.md`.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use kickback/types.{Advance, StreamDatum}

/// `Lend`: pay leaves the pool only as the advance a real stream records in this
/// transaction. Who receives it is up to the worker, who signs the stream spend.
pub fn validate_lend(
  stream_hash: ScriptHash,
  pay_policy: PolicyId,
  pay_name: AssetName,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(input) = transaction.find_input(tx.inputs, own_ref)
  let own = input.output
  expect Script(pool) = own.address.payment_credential
  // One input each, so one loan cannot be counted twice.
  expect [_] = inputs_at(tx.inputs, pool)
  expect [stream] = inputs_at(tx.inputs, stream_hash)
  expect [continued] = outputs_at(tx.outputs, stream_hash)
  expect [returned] = outputs_at(tx.outputs, pool)
  // Only a UTxO holding a stream token was ever opened.
  expect [Pair(_, 1)] = dict.to_pairs(
    assets.tokens(stream.output.value, stream_hash),
  )
  let before = stream_datum(stream.output)
  let after = stream_datum(continued)
  expect Some(Advance { amount, .. }) = after.advance
  let kept = assets.add(own.value, pay_policy, pay_name, -amount)

  and {
    (before.advance == None)?,
    (before.pool == pool)?,
    (before.pay_policy == pay_policy)?,
    (before.pay_name == pay_name)?,
    (returned.address == own.address)?,
    (returned.datum == NoDatum)?,
    (returned.reference_script == None)?,
    (assets.lovelace_of(returned.value) >= assets.lovelace_of(own.value))?,
    (assets.without_lovelace(returned.value) == assets.without_lovelace(kept))?,
  }
}

/// `Withdraw`: the operator takes funds out, never alongside a stream, so a
/// withdrawal cannot be mixed up with a loan or a repayment.
pub fn validate_withdraw(
  stream_hash: ScriptHash,
  operator: VerificationKeyHash,
  tx: Transaction,
) -> Bool {
  and {
    list.has(tx.extra_signatories, operator)?,
    (inputs_at(tx.inputs, stream_hash) == [])?,
  }
}

fn inputs_at(inputs: List<Input>, script: ScriptHash) -> List<Input> {
  list.filter(
    inputs,
    fn(input) { input.output.address.payment_credential == Script(script) },
  )
}

fn outputs_at(outputs: List<Output>, script: ScriptHash) -> List<Output> {
  list.filter(
    outputs,
    fn(output) { output.address.payment_credential == Script(script) },
  )
}

fn stream_datum(output: Output) -> StreamDatum {
  expect InlineDatum(data) = output.datum
  expect datum: StreamDatum = data
  datum
}
