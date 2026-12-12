//// Pool rules against hand-built transactions.

use aiken/collection/list
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Transaction,
  placeholder,
}
use kickback/pool
use kickback/types.{Advance, StreamDatum}

const stream_hash = #"33333333333333333333333333333333333333333333333333333333"

const pool_hash = #"44444444444444444444444444444444444444444444444444444444"

const pay = #"55555555555555555555555555555555555555555555555555555555"

const operator = #"66666666666666666666666666666666666666666666666666666666"

const funds = 1_000_000_000

fn datum() -> StreamDatum {
  StreamDatum {
    employer: VerificationKey(operator),
    worker: operator,
    pay_policy: pay,
    pay_name: "USDCx",
    salary: 3_100_000_000,
    top_up: 0,
    start_time: 0,
    end_time: 1,
    day_length: 1,
    interval_days: 1,
    claimed: 0,
    advance: None,
    yield_opt_in: False,
    yield_principal: 0,
    pool: pool_hash,
    vault: #"",
  }
}

fn borrowed() -> StreamDatum {
  let advance = Some(Advance { amount: 100, fee: 2, due_time: 1 })
  StreamDatum { ..datum(), advance }
}

fn own_ref() -> OutputReference {
  OutputReference { transaction_id: #"cc", output_index: 0 }
}

fn at(credential: Credential, value: Assets) -> Output {
  Output {
    address: Address { payment_credential: credential, stake_credential: None },
    value,
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

fn pool_holding(amount: Int) -> Output {
  at(
    Script(pool_hash),
    assets.from_lovelace(2_000_000) |> assets.add(pay, "USDCx", amount),
  )
}

fn stream_holding(datum: StreamDatum) -> Output {
  let value = assets.from_asset(stream_hash, "token", 1)
  Output { ..at(Script(stream_hash), value), datum: InlineDatum(datum) }
}

fn lend_tx(
  before: StreamDatum,
  after: StreamDatum,
  returned: Output,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: own_ref(), output: pool_holding(funds) },
      Input {
        output_reference: OutputReference {
          transaction_id: #"bb",
          output_index: 0,
        },
        output: stream_holding(before),
      },
    ],
    outputs: [stream_holding(after), returned],
  }
}

fn lends(tx: Transaction) -> Bool {
  pool.validate_lend(stream_hash, pay, "USDCx", own_ref(), tx)
}

fn honest() -> Transaction {
  lend_tx(datum(), borrowed(), pool_holding(funds - 100))
}

test lend_the_recorded_advance() {
  lends(honest())
}

test lend_rejects_taking_more_than_recorded() {
  !lends(lend_tx(datum(), borrowed(), pool_holding(funds - 101)))
}

test lend_rejects_taking_the_ada() {
  let returned = pool_holding(funds - 100)
  let less = Output {
    ..returned,
    value: assets.add(returned.value, "", "", -1),
  }
  !lends(lend_tx(datum(), borrowed(), less))
}

test lend_rejects_a_moved_pool() {
  let returned = Output {
    ..pool_holding(funds - 100),
    address: Address {
      payment_credential: Script(pool_hash),
      stake_credential: Some(address.Inline(VerificationKey(operator))),
    },
  }
  !lends(lend_tx(datum(), borrowed(), returned))
}

test lend_rejects_a_locked_remainder() {
  let returned = Output { ..pool_holding(funds - 100), datum: DatumHash(#"dd") }
  !lends(lend_tx(datum(), borrowed(), returned))
}

test lend_rejects_a_stream_without_a_token() fail {
  let tx = honest()
  expect [from_pool, stream] = tx.inputs
  let bare = Input {
    ..stream,
    output: Output { ..stream.output, value: assets.zero },
  }
  lends(Transaction { ..tx, inputs: [from_pool, bare] })
}

test lend_rejects_another_pools_stream() {
  let before = StreamDatum { ..datum(), pool: pay }
  let after = StreamDatum { ..borrowed(), pool: pay }
  !lends(lend_tx(before, after, pool_holding(funds - 100)))
}

test lend_rejects_another_pay_token() {
  let before = StreamDatum { ..datum(), pay_name: "other" }
  let after = StreamDatum { ..borrowed(), pay_name: "other" }
  !lends(lend_tx(before, after, pool_holding(funds - 100)))
}

// Claim and TopUp keep or clear an advance; only TakeAdvance creates one.
test lend_rejects_an_old_advance() {
  !lends(lend_tx(borrowed(), borrowed(), pool_holding(funds - 100)))
}

test lend_rejects_a_stream_without_an_advance() fail {
  lends(lend_tx(datum(), datum(), pool_holding(funds)))
}

test lend_rejects_a_second_pool_input() fail {
  let tx = honest()
  let other = Input {
    output_reference: OutputReference { transaction_id: #"ee", output_index: 0 },
    output: pool_holding(funds),
  }
  lends(Transaction { ..tx, inputs: list.concat(tx.inputs, [other]) })
}

test operator_withdraws() {
  let tx = Transaction { ..placeholder, extra_signatories: [operator] }
  pool.validate_withdraw(stream_hash, operator, tx)
}

test withdraw_rejects_another_signer() {
  let tx = Transaction { ..placeholder, extra_signatories: [pay] }
  !pool.validate_withdraw(stream_hash, operator, tx)
}

test withdraw_rejects_a_stream_input() {
  let tx = Transaction { ..honest(), extra_signatories: [operator] }
  !pool.validate_withdraw(stream_hash, operator, tx)
}

test lend_rejects_a_stream_paid_in_another_token() {
  let other = StreamDatum { ..datum(), pay_policy: operator }
  let borrowed_other = StreamDatum { ..borrowed(), pay_policy: operator }
  !lends(lend_tx(other, borrowed_other, pool_holding(funds - 100)))
}

test lend_rejects_a_returned_output_with_a_reference_script() {
  let returned = Output {
    ..pool_holding(funds - 100),
    reference_script: Some(#"aa"),
  }
  !lends(lend_tx(datum(), borrowed(), returned))
}
