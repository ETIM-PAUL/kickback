//// Yield rules against hand-built transactions: the stream opting in and
//// returning, and the mock vault's cooldown and release. Each negative test
//// changes one thing in a transaction that otherwise passes.

use aiken/cbor
use aiken/collection/list
use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction, placeholder,
}
use kickback/schedule
use kickback/stream
use kickback/types.{
  Advance, Claim, OptInYield, Release, RequestUnstake, ReturnYield, StreamDatum,
  StreamRedeemer, VaultDatum, VaultRedeemer,
}
use kickback/vault

const day = 86_400_000

const employer = #"11111111111111111111111111111111111111111111111111111111"

const worker = #"22222222222222222222222222222222222222222222222222222222"

const script = #"33333333333333333333333333333333333333333333333333333333"

const pool = #"44444444444444444444444444444444444444444444444444444444"

const pay = #"55555555555555555555555555555555555555555555555555555555"

const vault_hash = #"66666666666666666666666666666666666666666666666666666666"

const fee_key = #"77777777777777777777777777777777777777777777777777777777"

const stranger = #"88888888888888888888888888888888888888888888888888888888"

const salary = 3_100_000_000

const deposit = 2_000_000

/// A week-long interval, so yield is allowed.
fn weekly() -> StreamDatum {
  StreamDatum {
    employer: VerificationKey(employer),
    worker,
    pay_policy: pay,
    pay_name: "USDCx",
    salary,
    top_up: 0,
    start_time: 0,
    end_time: 31 * day,
    day_length: day,
    interval_days: 7,
    claimed: 0,
    advance: None,
    yield_opt_in: False,
    yield_principal: 0,
    pool,
    vault: vault_hash,
  }
}

fn seed() -> OutputReference {
  OutputReference { transaction_id: #"aa", output_index: 0 }
}

fn own_ref() -> OutputReference {
  OutputReference { transaction_id: #"bb", output_index: 0 }
}

fn position_ref() -> OutputReference {
  OutputReference { transaction_id: #"cc", output_index: 0 }
}

fn name() -> ByteArray {
  stream.token_name(seed(), 0)
}

fn at(credential: Credential, value: Assets) -> Output {
  Output {
    address: Address { payment_credential: credential, stake_credential: None },
    value,
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

fn tokens(amount: Int) -> Assets {
  assets.from_asset(pay, "USDCx", amount)
}

fn stream_output(datum: StreamDatum, held: Int) -> Output {
  let value = assets.from_lovelace(deposit)
    |> assets.merge(tokens(held))
    |> assets.add(script, name(), 1)
  Output { ..at(Script(script), value), datum: InlineDatum(datum) }
}

fn stream_input(datum: StreamDatum, held: Int) -> Input {
  Input { output_reference: own_ref(), output: stream_output(datum, held) }
}

fn position(principal: Int, ready_at: Option<Int>) -> VaultDatum {
  VaultDatum {
    stream_name: name(),
    worker,
    employer: VerificationKey(employer),
    principal,
    cooldown: 7 * day,
    ready_at,
  }
}

/// A position holding `held` of the pay token, with the ada the worker put in.
fn position_output(datum: VaultDatum, held: Int) -> Output {
  let value = assets.from_lovelace(deposit)
    |> assets.merge(tokens(held))
    |> assets.add(vault_hash, name(), 1)
  Output { ..at(Script(vault_hash), value), datum: InlineDatum(datum) }
}

fn data(redeemer: StreamRedeemer) -> Data {
  expect Some(as_data) = cbor.deserialise(cbor.serialise(redeemer))
  as_data
}

fn vault_data(redeemer: VaultRedeemer) -> Data {
  expect Some(as_data) = cbor.deserialise(cbor.serialise(redeemer))
  as_data
}

// --- opt in ------------------------------------------------------------------

/// Day 5, so the cooldown runs to day 12, where 1.2bn has accrued: 1.9bn of the
/// 3.1bn held is not needed.
const free = 1_900_000_000

fn opt_in_tx(amount: Int, vault_pay: Int) -> Transaction {
  opt_in_tx_for(weekly(), amount, vault_pay)
}

fn opt_in_tx_for(datum: StreamDatum, amount: Int, vault_pay: Int) -> Transaction {
  let next = StreamDatum {
    ..datum,
    yield_opt_in: True,
    yield_principal: amount,
  }
  Transaction {
    ..placeholder,
    inputs: [stream_input(datum, salary)],
    outputs: [
      stream_output(next, salary - amount),
      position_output(position(amount, None), vault_pay),
    ],
    mint: assets.from_asset(vault_hash, name(), 1),
    redeemers: [Pair(Spend(own_ref()), data(OptInYield { amount }))],
    validity_range: interval.before(5 * day),
    extra_signatories: [worker],
  }
}

fn opts_in(datum: StreamDatum, amount: Int, tx: Transaction) -> Bool {
  stream.validate_opt_in_yield(datum, amount, own_ref(), tx)
}

test opt_in_moves_unneeded_pay_into_the_vault() {
  opts_in(weekly(), free, opt_in_tx(free, free))
}

test opt_in_works_on_a_fourteen_day_interval() {
  let datum = StreamDatum { ..weekly(), interval_days: 14 }
  let tx = opt_in_tx(free, free)
  let next = StreamDatum { ..datum, yield_opt_in: True, yield_principal: free }
  opts_in(
    datum,
    free,
    Transaction {
      ..tx,
      inputs: [stream_input(datum, salary)],
      outputs: [
        stream_output(next, salary - free),
        position_output(position(free, None), free),
      ],
    },
  )
}

test opt_in_rejects_pay_needed_for_the_next_week() {
  !opts_in(weekly(), free + 1, opt_in_tx(free + 1, free + 1))
}

test opt_in_rejects_a_daily_interval() {
  let datum = StreamDatum { ..weekly(), interval_days: 1 }
  !opts_in(datum, free, opt_in_tx_for(datum, free, free))
}

test opt_in_rejects_a_three_day_interval() {
  let datum = StreamDatum { ..weekly(), interval_days: 3 }
  !opts_in(datum, free, opt_in_tx_for(datum, free, free))
}

test opt_in_rejects_a_second_position() {
  let datum = StreamDatum { ..weekly(), yield_principal: 1 }
  !opts_in(datum, free, opt_in_tx_for(datum, free, free))
}

test opt_in_rejects_an_open_advance() {
  let advance = Some(Advance { amount: 1, fee: 1, due_time: 7 * day })
  let datum = StreamDatum { ..weekly(), advance }
  !opts_in(datum, free, opt_in_tx_for(datum, free, free))
}

test opt_in_rejects_zero() {
  !opts_in(weekly(), 0, opt_in_tx(0, 0))
}

test opt_in_rejects_a_vault_short_of_pay() {
  !opts_in(weekly(), free, opt_in_tx(free, free - 1))
}

test opt_in_rejects_a_vault_with_a_forged_principal() {
  let tx = opt_in_tx(free, free)
  !opts_in(
    weekly(),
    free,
    Transaction {
      ..tx,
      outputs: [
        stream_output(
          StreamDatum { ..weekly(), yield_opt_in: True, yield_principal: free },
          salary - free,
        ),
        position_output(position(free + 1, None), free),
      ],
    },
  )
}

test opt_in_rejects_a_position_without_its_token() {
  let tx = opt_in_tx(free, free)
  let bare = Output {
    ..position_output(position(free, None), free),
    value: assets.from_lovelace(deposit) |> assets.merge(tokens(free)),
  }
  !opts_in(
    weekly(),
    free,
    Transaction {
      ..tx,
      outputs: [
        stream_output(
          StreamDatum { ..weekly(), yield_opt_in: True, yield_principal: free },
          salary - free,
        ),
        bare,
      ],
    },
  )
}

test opt_in_rejects_a_missing_position_token_mint() {
  !opts_in(
    weekly(),
    free,
    Transaction { ..opt_in_tx(free, free), mint: assets.zero },
  )
}

test opt_in_rejects_another_signer() {
  !opts_in(
    weekly(),
    free,
    Transaction { ..opt_in_tx(free, free), extra_signatories: [employer] },
  )
}

test opt_in_rejects_a_stream_that_keeps_the_pay() {
  let tx = opt_in_tx(free, free)
  !opts_in(
    weekly(),
    free,
    Transaction {
      ..tx,
      outputs: [
        stream_output(
          StreamDatum { ..weekly(), yield_opt_in: True, yield_principal: free },
          salary,
        ),
        position_output(position(free, None), free),
      ],
    },
  )
}

// --- the position token ------------------------------------------------------

fn enters(tx: Transaction) -> Bool {
  vault.validate_enter(script, vault_hash, tx)
}

test enter_mints_one_token_for_an_opting_in_stream() {
  enters(opt_in_tx(free, free))
}

test enter_rejects_a_stream_claiming() {
  let tx = opt_in_tx(free, free)
  !enters(
    Transaction {
      ..tx,
      redeemers: [Pair(Spend(own_ref()), data(Claim { amount: 1 }))],
    },
  )
}

test enter_rejects_a_token_for_another_stream() {
  let tx = opt_in_tx(free, free)
  !enters(Transaction { ..tx, mint: assets.from_asset(vault_hash, "other", 1) })
}

test enter_rejects_two_tokens() {
  let tx = opt_in_tx(free, free)
  !enters(Transaction { ..tx, mint: assets.from_asset(vault_hash, name(), 2) })
}

test enter_rejects_minting_without_a_stream() fail {
  enters(Transaction { ..opt_in_tx(free, free), inputs: [] })
}

test exit_only_burns() {
  and {
    vault.validate_exit(
      vault_hash,
      Transaction {
        ..placeholder,
        mint: assets.from_asset(vault_hash, name(), -1),
      },
    ),
    !vault.validate_exit(vault_hash, opt_in_tx(free, free)),
  }
}

// --- request unstake ---------------------------------------------------------

fn unstake_tx(
  datum: VaultDatum,
  output: Output,
  signer: ByteArray,
  latest: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: position_ref(),
        output: position_output(datum, free),
      },
    ],
    outputs: [output],
    validity_range: interval.between(latest - 60_000, latest),
    extra_signatories: [signer],
  }
}

fn requested(held: Int) -> Output {
  position_output(position(free, Some(10 * day + 7 * day)), held)
}

fn unstakes(tx: Transaction) -> Bool {
  vault.validate_request_unstake(position(free, None), position_ref(), tx)
}

test unstake_starts_the_cooldown_for_the_worker() {
  unstakes(unstake_tx(position(free, None), requested(free), worker, 10 * day))
}

test unstake_starts_the_cooldown_for_the_employer() {
  unstakes(
    unstake_tx(position(free, None), requested(free), employer, 10 * day),
  )
}

test unstake_accepts_added_funds_from_a_party() {
  unstakes(
    unstake_tx(position(free, None), requested(free + 5), worker, 10 * day),
  )
}

test unstake_rejects_a_stranger() {
  !unstakes(
    unstake_tx(position(free, None), requested(free), stranger, 10 * day),
  )
}

test unstake_rejects_a_short_cooldown() {
  !unstakes(
    unstake_tx(
      position(free, None),
      position_output(position(free, Some(10 * day + 6 * day)), free),
      worker,
      10 * day,
    ),
  )
}

test unstake_rejects_taking_funds_out() {
  !unstakes(
    unstake_tx(position(free, None), requested(free - 1), worker, 10 * day),
  )
}

test unstake_rejects_a_second_request() {
  !vault.validate_request_unstake(
    position(free, Some(day)),
    position_ref(),
    unstake_tx(position(free, Some(day)), requested(free), worker, 10 * day),
  )
}

test unstake_rejects_a_changed_principal() {
  !unstakes(
    unstake_tx(
      position(free, None),
      position_output(
        VaultDatum { ..position(free, Some(17 * day)), principal: free - 1 },
        free,
      ),
      worker,
      10 * day,
    ),
  )
}

test unstake_rejects_an_unrelated_token() {
  let output = requested(free)
  !unstakes(
    unstake_tx(
      position(free, None),
      Output { ..output, value: assets.add(output.value, #"99", "junk", 1) },
      worker,
      10 * day,
    ),
  )
}

// --- release and return ------------------------------------------------------

/// A stream with `free` in the vault and what remains held, 1.2bn.
fn parked() -> StreamDatum {
  StreamDatum { ..weekly(), yield_opt_in: True, yield_principal: free }
}

const kept = 1_200_000_000

/// The vault holds `free + earned`. The stream gets `free` back, the worker the
/// earned share and the fee key a tenth.
fn release_tx(earned: Int, to_worker: Int, to_fee: Int, now: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      stream_input(parked(), kept),
      Input {
        output_reference: position_ref(),
        output: position_output(position(free, Some(17 * day)), free + earned),
      },
    ],
    outputs: [
      stream_output(StreamDatum { ..parked(), yield_principal: 0 }, kept + free),
      at(
        VerificationKey(worker),
        assets.from_lovelace(deposit) |> assets.merge(tokens(to_worker)),
      ),
      at(VerificationKey(fee_key), tokens(to_fee)),
    ],
    mint: assets.from_asset(vault_hash, name(), -1),
    redeemers: [
      Pair(Spend(own_ref()), data(ReturnYield)),
      Pair(Spend(position_ref()), vault_data(Release)),
    ],
    validity_range: interval.after(now),
    extra_signatories: [worker],
  }
}

fn returns(tx: Transaction) -> Bool {
  stream.validate_return_yield(parked(), own_ref(), tx)
}

fn releases(tx: Transaction) -> Bool {
  vault.validate_release(
    script,
    fee_key,
    position(free, Some(17 * day)),
    position_ref(),
    tx,
  )
}

test release_returns_principal_and_splits_yield() {
  let tx = release_tx(1000, 900, 100, 17 * day)
  and {
    releases(tx),
    returns(tx),
  }
}

test release_with_no_yield_pays_nobody_extra() {
  let tx = release_tx(0, 0, 0, 17 * day)
  and {
    releases(tx),
    returns(tx),
  }
}

test release_rounds_the_fee_down() {
  // Earned 19: the fee is 1, the worker gets 18.
  let tx = release_tx(19, 18, 1, 17 * day)
  and {
    releases(tx),
    returns(tx),
  }
}

test release_may_be_started_by_the_employer() {
  let tx = release_tx(0, 0, 0, 17 * day)
  stream.validate_return_yield(
    parked(),
    own_ref(),
    Transaction { ..tx, extra_signatories: [employer] },
  )
}

test release_waits_for_the_cooldown() {
  !releases(release_tx(1000, 900, 100, 17 * day - 1))
}

test release_rejects_underpaying_the_worker() {
  !releases(release_tx(1000, 899, 101, 17 * day))
}

test release_rejects_cheating_the_fee_key() {
  !releases(release_tx(1000, 901, 99, 17 * day))
}

test release_rejects_without_a_request() fail {
  let tx = release_tx(0, 0, 0, 17 * day)
  vault.validate_release(
    script,
    fee_key,
    position(free, None),
    position_ref(),
    tx,
  )
}

test release_rejects_keeping_the_position_token() {
  !releases(Transaction { ..release_tx(0, 0, 0, 17 * day), mint: assets.zero })
}

test release_rejects_the_stream_doing_something_else() {
  let tx = release_tx(0, 0, 0, 17 * day)
  !releases(
    Transaction {
      ..tx,
      redeemers: [Pair(Spend(own_ref()), data(Claim { amount: 1 }))],
    },
  )
}

test release_rejects_keeping_the_workers_ada() {
  let tx = release_tx(0, 0, 0, 17 * day)
  !releases(
    Transaction {
      ..tx,
      outputs: [
        stream_output(
          StreamDatum { ..parked(), yield_principal: 0 },
          kept + free,
        ),
        at(VerificationKey(worker), tokens(0)),
        at(VerificationKey(fee_key), tokens(0)),
      ],
    },
  )
}

test return_rejects_the_stream_keeping_less() {
  let tx = release_tx(0, 0, 0, 17 * day)
  !returns(
    Transaction {
      ..tx,
      outputs: [
        stream_output(
          StreamDatum { ..parked(), yield_principal: 0 },
          kept + free - 1,
        ),
        ..list.drop(tx.outputs, 1)
      ],
    },
  )
}

test return_rejects_taking_more_than_the_principal() {
  let tx = release_tx(1000, 900, 100, 17 * day)
  !returns(
    Transaction {
      ..tx,
      outputs: [
        stream_output(
          StreamDatum { ..parked(), yield_principal: 0 },
          kept + free + 1,
        ),
        ..list.drop(tx.outputs, 1)
      ],
    },
  )
}

test return_rejects_a_stranger() {
  !returns(
    Transaction {
      ..release_tx(0, 0, 0, 17 * day),
      extra_signatories: [stranger],
    },
  )
}

test return_rejects_a_stream_with_nothing_parked() {
  !stream.validate_return_yield(
    StreamDatum { ..parked(), yield_principal: 0 },
    own_ref(),
    release_tx(0, 0, 0, 17 * day),
  )
}

test return_rejects_a_position_without_the_token() {
  let tx = release_tx(0, 0, 0, 17 * day)
  let bare = Input {
    output_reference: position_ref(),
    output: Output {
      ..position_output(position(free, Some(17 * day)), free),
      value: assets.from_lovelace(deposit) |> assets.merge(tokens(free)),
    },
  }
  !returns(Transaction { ..tx, inputs: [stream_input(parked(), kept), bare] })
}

test return_rejects_a_position_with_another_principal() {
  let tx = release_tx(0, 0, 0, 17 * day)
  let other = Input {
    output_reference: position_ref(),
    output: position_output(position(free - 1, Some(17 * day)), free),
  }
  !returns(Transaction { ..tx, inputs: [stream_input(parked(), kept), other] })
}

test return_rejects_two_positions() fail {
  let tx = release_tx(0, 0, 0, 17 * day)
  let again = Input {
    output_reference: OutputReference { transaction_id: #"dd", output_index: 0 },
    output: position_output(position(free, Some(17 * day)), free),
  }
  returns(Transaction { ..tx, inputs: list.concat(tx.inputs, [again]) })
}

// --- the stream with a position open -----------------------------------------

test cancel_waits_for_the_position() {
  let datum = parked()
  let tx = Transaction {
    ..placeholder,
    inputs: [stream_input(datum, kept)],
    outputs: [at(VerificationKey(worker), tokens(kept))],
    mint: assets.from_asset(script, name(), -1),
    validity_range: interval.before(10 * day),
    extra_signatories: [employer],
  }
  and {
    !stream.validate_cancel(datum, own_ref(), tx),
    stream.validate_cancel(
      StreamDatum { ..datum, yield_principal: 0 },
      own_ref(),
      tx,
    ),
  }
}

test final_claim_waits_for_the_position() {
  let datum = StreamDatum { ..parked(), claimed: schedule.total(parked()) - 1 }
  let tx = Transaction {
    ..placeholder,
    inputs: [stream_input(datum, 1)],
    outputs: [
      at(VerificationKey(worker), tokens(1)),
      at(VerificationKey(employer), assets.from_lovelace(deposit)),
    ],
    mint: assets.from_asset(script, name(), -1),
    validity_range: interval.after(31 * day),
    extra_signatories: [worker],
  }
  and {
    !stream.validate_claim(datum, 1, own_ref(), tx),
    stream.validate_claim(
      StreamDatum { ..datum, yield_principal: 0 },
      1,
      own_ref(),
      tx,
    ),
  }
}

// --- each rule on its own ----------------------------------------------------

fn second_position() -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"dd", output_index: 0 },
    output: position_output(position(free, None), free),
  }
}

test unstake_rejects_two_positions_in_one_transaction() {
  let tx = unstake_tx(position(free, None), requested(free), worker, 10 * day)
  !unstakes(
    Transaction { ..tx, inputs: list.concat(tx.inputs, [second_position()]) },
  )
}

test unstake_rejects_moving_the_position() {
  let moved = Output {
    ..requested(free),
    address: Address {
      payment_credential: Script(vault_hash),
      stake_credential: Some(address.Inline(VerificationKey(worker))),
    },
  }
  !unstakes(unstake_tx(position(free, None), moved, worker, 10 * day))
}

test unstake_rejects_a_reference_script() {
  let output = requested(free)
  let scripted = Output { ..output, reference_script: Some(#"aa") }
  !unstakes(unstake_tx(position(free, None), scripted, worker, 10 * day))
}

test release_rejects_two_positions() {
  let tx = release_tx(0, 0, 0, 17 * day)
  !releases(
    Transaction { ..tx, inputs: list.concat(tx.inputs, [second_position()]) },
  )
}

test release_rejects_a_position_for_another_stream() {
  // The position and the burn both name "other", the stream holds `name()`.
  let other = VaultDatum {
    ..position(free, Some(17 * day)),
    stream_name: "other",
  }
  let tx = release_tx(0, 0, 0, 17 * day)
  !vault.validate_release(
    script,
    fee_key,
    other,
    position_ref(),
    Transaction { ..tx, mint: assets.from_asset(vault_hash, "other", -1) },
  )
}

test release_rejects_a_position_short_of_its_principal() {
  let short = release_tx(0, 0, 0, 17 * day)
  let input = Input {
    output_reference: position_ref(),
    output: position_output(position(free, Some(17 * day)), free - 1),
  }
  !releases(
    Transaction { ..short, inputs: [stream_input(parked(), kept), input] },
  )
}

test return_rejects_nothing_parked_even_with_a_matching_position() {
  // A zero position and a stream that records zero: everything agrees, so only
  // the rule that something must be parked says no.
  let datum = StreamDatum { ..parked(), yield_principal: 0 }
  let empty = Input {
    output_reference: position_ref(),
    output: position_output(position(0, Some(17 * day)), 0),
  }
  !stream.validate_return_yield(
    datum,
    own_ref(),
    Transaction {
      ..release_tx(0, 0, 0, 17 * day),
      inputs: [stream_input(datum, kept), empty],
      outputs: [stream_output(datum, kept)],
    },
  )
}

// --- found in review ---------------------------------------------------------

test unstake_rejects_a_request_pushed_far_into_the_future() {
  // An upper bound a day away would lock the position for a day more.
  let tx = unstake_tx(position(free, None), requested(free), worker, 10 * day)
  and {
    unstakes(tx),
    !unstakes(
      Transaction {
        ..tx,
        validity_range: interval.between(10 * day - 60_000, 11 * day),
      },
    ),
    unstakes(
      Transaction {
        ..tx,
        validity_range: interval.between(
          10 * day - vault.max_request_window,
          10 * day,
        ),
      },
    ),
    !unstakes(
      Transaction {
        ..tx,
        validity_range: interval.between(
          10 * day - vault.max_request_window - 1,
          10 * day,
        ),
      },
    ),
  }
}

test unstake_rejects_a_range_without_a_start() fail {
  let tx = unstake_tx(position(free, None), requested(free), worker, 10 * day)
  unstakes(Transaction { ..tx, validity_range: interval.before(10 * day) })
}

test return_rejects_a_position_not_spent_by_release() {
  let tx = release_tx(0, 0, 0, 17 * day)
  and {
    returns(tx),
    !returns(
      Transaction {
        ..tx,
        redeemers: [
          Pair(Spend(own_ref()), data(ReturnYield)),
          Pair(Spend(position_ref()), vault_data(RequestUnstake)),
        ],
      },
    ),
    !returns(
      Transaction {
        ..tx,
        redeemers: [Pair(Spend(own_ref()), data(ReturnYield))],
      },
    ),
  }
}
