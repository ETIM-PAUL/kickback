//// Stream rules against hand-built transactions. Each negative test changes one
//// thing in a transaction that otherwise passes.

use aiken/collection/list
use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use kickback/schedule
use kickback/stream
use kickback/types.{Advance, StreamDatum}

const day = 86_400_000

const employer = #"11111111111111111111111111111111111111111111111111111111"

const worker = #"22222222222222222222222222222222222222222222222222222222"

const script = #"33333333333333333333333333333333333333333333333333333333"

const pool = #"44444444444444444444444444444444444444444444444444444444"

const pay = #"55555555555555555555555555555555555555555555555555555555"

const salary = 3_100_000_000

const deposit = 2_000_000

fn month() -> StreamDatum {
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
    interval_days: 1,
    claimed: 0,
    advance: None,
    yield_opt_in: False,
    yield_principal: 0,
    pool,
    vault: #"",
  }
}

fn seed() -> OutputReference {
  OutputReference { transaction_id: #"aa", output_index: 0 }
}

fn own_ref() -> OutputReference {
  OutputReference { transaction_id: #"bb", output_index: 0 }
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

/// A stream UTxO holding `amount` of the pay token and its stream token.
fn stream_output(datum: StreamDatum, amount: Int, token: ByteArray) -> Output {
  let value = assets.from_lovelace(deposit)
    |> assets.merge(tokens(amount))
    |> assets.add(script, token, 1)
  Output { ..at(Script(script), value), datum: InlineDatum(datum) }
}

// --- schedule ----------------------------------------------------------------

test daily_unlocks_a_hundred_a_day() {
  schedule.unlocked(month(), 3 * day) == 300_000_000
}

test nothing_unlocks_before_the_first_step() {
  schedule.unlocked(month(), day - 1) == 0
}

test three_day_steps_hold_between_boundaries() {
  let datum = StreamDatum { ..month(), interval_days: 3 }
  and {
    schedule.unlocked(datum, 3 * day) == 300_000_000,
    schedule.unlocked(datum, 6 * day - 1) == 300_000_000,
    schedule.unlocked(datum, 6 * day) == 600_000_000,
  }
}

test fourteen_day_steps_leave_the_remainder_to_the_end() {
  let datum = StreamDatum { ..month(), interval_days: 14 }
  and {
    schedule.unlocked(datum, 14 * day) == 1_400_000_000,
    schedule.unlocked(datum, 30 * day) == 2_800_000_000,
    schedule.unlocked(datum, 31 * day) == salary,
  }
}

test top_up_raises_what_unlocks() {
  let datum = StreamDatum { ..month(), top_up: salary }
  schedule.unlocked(datum, 3 * day) == 600_000_000
}

// --- open --------------------------------------------------------------------

fn open_tx(datum: StreamDatum) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: seed(),
        output: at(VerificationKey(employer), assets.zero),
      },
    ],
    outputs: [stream_output(datum, datum.salary, name())],
    mint: assets.from_asset(script, name(), 1),
    extra_signatories: [employer],
  }
}

fn opens(tx: Transaction) -> Bool {
  stream.validate_open(seed(), script, tx)
}

test open_funded_stream() {
  opens(open_tx(month()))
}

test open_batch_of_two() {
  let second = stream.token_name(seed(), 1)
  let tx = open_tx(month())
  opens(
    Transaction {
      ..tx,
      outputs: list.concat(tx.outputs, [stream_output(month(), salary, second)]),
      mint: assets.add(tx.mint, script, second, 1),
    },
  )
}

test open_rejects_underfunding() {
  let tx = open_tx(month())
  !opens(
    Transaction { ..tx, outputs: [stream_output(month(), salary - 1, name())] },
  )
}

test open_rejects_a_missing_employer_signature() {
  !opens(Transaction { ..open_tx(month()), extra_signatories: [worker] })
}

test open_rejects_pay_already_claimed() {
  !opens(open_tx(StreamDatum { ..month(), claimed: -1 }))
}

test open_rejects_a_forged_advance() {
  let advance = Some(Advance { amount: 1, fee: 1, due_time: 0 })
  !opens(open_tx(StreamDatum { ..month(), advance }))
}

test open_rejects_a_longer_starting_interval() {
  !opens(open_tx(StreamDatum { ..month(), interval_days: 14 }))
}

test open_rejects_an_extra_token() {
  let tx = open_tx(month())
  !opens(Transaction { ..tx, mint: assets.add(tx.mint, script, "extra", 1) })
}

test open_rejects_an_unspent_seed() {
  !opens(Transaction { ..open_tx(month()), inputs: [] })
}

// --- set interval ------------------------------------------------------------

fn interval_tx(
  datum: StreamDatum,
  next: StreamDatum,
  latest: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [stream_input(datum)],
    outputs: [
      stream_output(next, schedule.total(datum) - datum.claimed, name()),
    ],
    validity_range: interval.before(latest),
    extra_signatories: [worker],
  }
}

fn picks(datum: StreamDatum, days: Int, latest: Int) -> Bool {
  let next = StreamDatum { ..datum, interval_days: days }
  stream.validate_set_interval(
    datum,
    days,
    own_ref(),
    interval_tx(datum, next, latest),
  )
}

test interval_can_be_each_allowed_choice() {
  and {
    picks(month(), 1, day),
    picks(month(), 3, day),
    picks(month(), 7, day),
    picks(month(), 14, day),
  }
}

test interval_rejects_other_choices() {
  and {
    !picks(month(), 0, day),
    !picks(month(), 2, day),
    !picks(month(), 30, day),
  }
}

test interval_window_is_the_first_three_days() {
  and {
    picks(month(), 7, 3 * day - 1),
    !picks(month(), 7, 3 * day),
    !picks(month(), 7, 20 * day),
  }
}

test interval_window_follows_a_demo_day() {
  let datum = StreamDatum { ..month(), day_length: 60_000, end_time: 1_860_000 }
  and {
    picks(datum, 7, 179_999),
    !picks(datum, 7, 180_000),
  }
}

test interval_rejects_a_range_without_an_end() fail {
  let next = StreamDatum { ..month(), interval_days: 7 }
  let tx = interval_tx(month(), next, day)
  stream.validate_set_interval(
    month(),
    7,
    own_ref(),
    Transaction { ..tx, validity_range: interval.after(0) },
  )
}

test interval_rejects_another_signer() {
  let next = StreamDatum { ..month(), interval_days: 7 }
  let tx = interval_tx(month(), next, day)
  !stream.validate_set_interval(
    month(),
    7,
    own_ref(),
    Transaction { ..tx, extra_signatories: [employer] },
  )
}

test interval_rejects_other_datum_changes() {
  let next = StreamDatum { ..month(), interval_days: 7, salary: 1 }
  !stream.validate_set_interval(
    month(),
    7,
    own_ref(),
    interval_tx(month(), next, day),
  )
}

test interval_rejects_taking_pay() {
  let next = StreamDatum { ..month(), interval_days: 7 }
  let tx = interval_tx(month(), next, day)
  !stream.validate_set_interval(
    month(),
    7,
    own_ref(),
    Transaction { ..tx, outputs: [stream_output(next, salary - 1, name())] },
  )
}

test interval_rejects_an_open_advance() {
  !picks(with_advance(), 7, day)
}

test interval_under_seven_days_clears_the_yield_choice() {
  let datum = StreamDatum { ..month(), interval_days: 7, yield_opt_in: True }
  let next = StreamDatum { ..datum, interval_days: 3, yield_opt_in: False }
  let tx = interval_tx(datum, next, day)
  and {
    stream.validate_set_interval(datum, 3, own_ref(), tx),
    // Keeping the choice is not allowed.
    !picks(datum, 3, day),
    picks(datum, 14, day),
  }
}

test interval_stays_long_while_funds_earn_yield() {
  let datum = StreamDatum {
    ..month(),
    interval_days: 7,
    yield_opt_in: True,
    yield_principal: 1,
  }
  and {
    picks(datum, 14, day),
    !picks(datum, 1, day),
  }
}

// Claimed daily on day 2, then moved to 14-day unlocks: nothing more is due
// until the unlocked amount passes what was already claimed.
test claim_waits_after_a_longer_interval() {
  let datum = StreamDatum { ..month(), interval_days: 14, claimed: 200_000_000 }
  and {
    !claims(datum, 1, claim_tx(datum, 1, 3 * day)),
    claims(datum, 1_200_000_000, claim_tx(datum, 1_200_000_000, 14 * day)),
  }
}

// --- claim -------------------------------------------------------------------

fn stream_input(datum: StreamDatum) -> Input {
  Input {
    output_reference: own_ref(),
    output: stream_output(datum, schedule.total(datum) - datum.claimed, name()),
  }
}

fn claim_tx(datum: StreamDatum, amount: Int, now: Int) -> Transaction {
  let held = schedule.total(datum) - datum.claimed
  let next = StreamDatum {
    ..datum,
    claimed: datum.claimed + amount,
    advance: None,
  }
  Transaction {
    ..placeholder,
    inputs: [stream_input(datum)],
    outputs: [stream_output(next, held - amount, name())],
    validity_range: interval.after(now),
    extra_signatories: [worker],
  }
}

fn claims(datum: StreamDatum, amount: Int, tx: Transaction) -> Bool {
  stream.validate_claim(datum, amount, own_ref(), tx)
}

test claim_unlocked_pay() {
  claims(month(), 300_000_000, claim_tx(month(), 300_000_000, 3 * day))
}

test claim_part_of_unlocked_pay() {
  claims(month(), 1, claim_tx(month(), 1, 3 * day))
}

test claim_rejects_more_than_unlocked() {
  !claims(month(), 300_000_001, claim_tx(month(), 300_000_001, 3 * day))
}

test claim_rejects_pay_already_claimed() {
  let datum = StreamDatum { ..month(), claimed: 300_000_000 }
  !claims(datum, 1, claim_tx(datum, 1, 3 * day))
}

test claim_rejects_another_signer() {
  let tx = claim_tx(month(), 100, 3 * day)
  !claims(month(), 100, Transaction { ..tx, extra_signatories: [employer] })
}

test claim_rejects_a_short_remainder() {
  let tx = claim_tx(month(), 100, 3 * day)
  let next = StreamDatum { ..month(), claimed: 100 }
  let short = stream_output(next, salary - 101, name())
  !claims(month(), 100, Transaction { ..tx, outputs: [short] })
}

test claim_rejects_a_rewritten_datum() {
  let tx = claim_tx(month(), 100, 3 * day)
  let next = StreamDatum { ..month(), claimed: 100, worker: employer }
  let forged = stream_output(next, salary - 100, name())
  !claims(month(), 100, Transaction { ..tx, outputs: [forged] })
}

test claim_rejects_a_changed_stake_credential() {
  let tx = claim_tx(month(), 100, 3 * day)
  expect [output] = tx.outputs
  let moved = Output {
    ..output,
    address: Address {
      ..output.address,
      stake_credential: Some(address.Inline(VerificationKey(worker))),
    },
  }
  !claims(month(), 100, Transaction { ..tx, outputs: [moved] })
}

test claim_rejects_an_added_token() {
  let tx = claim_tx(month(), 100, 3 * day)
  expect [output] = tx.outputs
  let dusted = Output {
    ..output,
    value: assets.add(output.value, pool, "dust", 1),
  }
  !claims(month(), 100, Transaction { ..tx, outputs: [dusted] })
}

test claim_rejects_taking_the_deposit() {
  let tx = claim_tx(month(), 100, 3 * day)
  expect [output] = tx.outputs
  let less = Output { ..output, value: assets.add(output.value, "", "", -1) }
  !claims(month(), 100, Transaction { ..tx, outputs: [less] })
}

test claim_rejects_a_second_stream_input() fail {
  let tx = claim_tx(month(), 100, 3 * day)
  let other = Input { ..stream_input(month()), output_reference: seed() }
  claims(
    month(),
    100,
    Transaction { ..tx, inputs: [stream_input(month()), other] },
  )
}

fn final_claim_tx(returned: Int) -> Transaction {
  Transaction {
    ..claim_tx(month(), salary, 31 * day),
    outputs: [at(VerificationKey(employer), assets.from_lovelace(returned))],
    mint: assets.from_asset(script, name(), -1),
  }
}

test final_claim_closes_the_stream() {
  claims(month(), salary, final_claim_tx(deposit))
}

test final_claim_rejects_keeping_the_deposit() {
  !claims(month(), salary, final_claim_tx(deposit - 1))
}

test final_claim_rejects_keeping_the_token() {
  let tx = Transaction { ..final_claim_tx(deposit), mint: assets.zero }
  !claims(month(), salary, tx)
}

fn with_advance() -> StreamDatum {
  let advance = Advance { amount: 100, fee: 2, due_time: day }
  StreamDatum { ..month(), advance: Some(advance) }
}

fn repaying_tx(repaid: Int) -> Transaction {
  let tx = claim_tx(with_advance(), 1_000, 3 * day)
  Transaction {
    ..tx,
    outputs: list.concat(tx.outputs, [at(Script(pool), tokens(repaid))]),
  }
}

test claim_repays_the_advance() {
  claims(with_advance(), 1_000, repaying_tx(102))
}

test claim_rejects_a_short_repayment() {
  !claims(with_advance(), 1_000, repaying_tx(101))
}

test claim_rejects_less_than_the_debt() {
  let tx = claim_tx(with_advance(), 101, 3 * day)
  let repaid = at(Script(pool), tokens(102))
  !claims(
    with_advance(),
    101,
    Transaction { ..tx, outputs: list.concat(tx.outputs, [repaid]) },
  )
}

// --- cancel ------------------------------------------------------------------

fn cancel_tx(datum: StreamDatum, to_worker: Int, now: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [stream_input(datum)],
    outputs: [at(VerificationKey(worker), tokens(to_worker))],
    mint: assets.from_asset(script, name(), -1),
    validity_range: interval.before(now),
    extra_signatories: [employer],
  }
}

fn cancels(datum: StreamDatum, tx: Transaction) -> Bool {
  stream.validate_cancel(datum, own_ref(), tx)
}

test cancel_pays_accrued_pay_by_the_second() {
  // Half a day into day 11, whatever the interval.
  let datum = StreamDatum { ..month(), interval_days: 14 }
  cancels(datum, cancel_tx(datum, 1_050_000_000, 10 * day + day / 2))
}

test cancel_rejects_underpaying_the_worker() {
  !cancels(month(), cancel_tx(month(), 999_999_999, 10 * day))
}

test cancel_counts_what_was_claimed() {
  let datum = StreamDatum { ..month(), claimed: 300_000_000 }
  cancels(datum, cancel_tx(datum, 700_000_000, 10 * day))
}

test cancel_before_the_start_pays_nothing() {
  cancels(month(), cancel_tx(month(), 0, -1))
}

test cancel_rejects_another_signer() {
  let tx = cancel_tx(month(), salary, 10 * day)
  !cancels(month(), Transaction { ..tx, extra_signatories: [worker] })
}

// A lower bound alone would let the employer pick a time in the past.
test cancel_rejects_a_range_without_an_end() fail {
  let tx = cancel_tx(month(), 0, 0)
  cancels(month(), Transaction { ..tx, validity_range: interval.after(0) })
}

test cancel_rejects_keeping_the_token() {
  let tx = cancel_tx(month(), salary, 10 * day)
  !cancels(month(), Transaction { ..tx, mint: assets.zero })
}

fn cancel_with_advance(to_worker: Int, to_pool: Int) -> Transaction {
  let tx = cancel_tx(with_advance(), to_worker, 10 * day)
  Transaction {
    ..tx,
    outputs: list.concat(tx.outputs, [at(Script(pool), tokens(to_pool))]),
  }
}

test cancel_repays_the_pool_from_accrued_pay() {
  cancels(with_advance(), cancel_with_advance(1_000_000_000 - 102, 102))
}

test cancel_rejects_skipping_the_pool() {
  !cancels(with_advance(), cancel_with_advance(1_000_000_000, 0))
}

// --- top up ------------------------------------------------------------------

const bonus = 310_000_000

fn top_up_tx(
  datum: StreamDatum,
  next: StreamDatum,
  added: Int,
  latest: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [stream_input(datum)],
    outputs: [
      stream_output(next, schedule.total(datum) - datum.claimed + added, name()),
    ],
    validity_range: interval.before(latest),
    extra_signatories: [employer],
  }
}

/// The honest top-up of `amount`, made at `latest`.
fn tops_up(datum: StreamDatum, amount: Int, latest: Int) -> Bool {
  let next = StreamDatum { ..datum, top_up: datum.top_up + amount }
  stream.validate_top_up(
    datum,
    amount,
    own_ref(),
    top_up_tx(datum, next, amount, latest),
  )
}

/// A top-up of `bonus` where the transaction is `tx` instead.
fn rejects_top_up(tx: Transaction) -> Bool {
  !stream.validate_top_up(month(), bonus, own_ref(), tx)
}

fn bonus_tx() -> Transaction {
  top_up_tx(month(), StreamDatum { ..month(), top_up: bonus }, bonus, day)
}

test top_up_adds_pay() {
  tops_up(month(), bonus, 10 * day)
}

test top_up_adds_to_an_earlier_one() {
  tops_up(
    StreamDatum { ..month(), top_up: bonus, claimed: 100 },
    bonus,
    10 * day,
  )
}

test top_up_rejects_nothing_added() {
  and {
    !tops_up(month(), 0, day),
    !tops_up(month(), -1, day),
  }
}

test top_up_stops_when_the_period_ends() {
  and {
    tops_up(month(), bonus, 31 * day - 1),
    !tops_up(month(), bonus, 31 * day),
  }
}

test top_up_rejects_a_range_without_an_end() fail {
  let tx = bonus_tx()
  !rejects_top_up(Transaction { ..tx, validity_range: interval.after(0) })
}

test top_up_rejects_another_signer() {
  rejects_top_up(Transaction { ..bonus_tx(), extra_signatories: [worker] })
}

test top_up_rejects_short_funding() {
  let next = StreamDatum { ..month(), top_up: bonus }
  rejects_top_up(top_up_tx(month(), next, bonus - 1, day))
}

test top_up_rejects_a_moved_end_date() {
  let next = StreamDatum { ..month(), top_up: bonus, end_time: 62 * day }
  rejects_top_up(top_up_tx(month(), next, bonus, day))
}

test top_up_rejects_a_changed_claim_count() {
  let next = StreamDatum { ..month(), top_up: bonus, claimed: bonus }
  rejects_top_up(top_up_tx(month(), next, bonus, day))
}

test top_up_rejects_an_unrecorded_amount() {
  rejects_top_up(top_up_tx(month(), month(), bonus, day))
}

test cancel_includes_the_top_up() {
  // Ten days of 31 into a 3,410 USDCx total.
  let datum = StreamDatum { ..month(), top_up: bonus }
  and {
    cancels(datum, cancel_tx(datum, 1_100_000_000, 10 * day)),
    !cancels(datum, cancel_tx(datum, 1_099_999_999, 10 * day)),
  }
}

test final_claim_includes_the_top_up() {
  let datum = StreamDatum { ..month(), top_up: bonus }
  let tx = Transaction {
    ..claim_tx(datum, salary + bonus, 31 * day),
    outputs: [at(VerificationKey(employer), assets.from_lovelace(deposit))],
    mint: assets.from_asset(script, name(), -1),
  }
  claims(datum, salary + bonus, tx)
}

// --- take advance ------------------------------------------------------------

// Half way through day 4, 3-day unlocks: 450 accrued, 300 unlocked.
fn borrower() -> StreamDatum {
  StreamDatum { ..month(), interval_days: 3 }
}

const noon = 388_800_000

fn pool_input(credential: Credential) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"cc", output_index: 0 },
    output: at(credential, tokens(1_000_000_000)),
  }
}

fn advance_tx(
  datum: StreamDatum,
  amount: Int,
  fee: Int,
  now: Int,
  due_time: Int,
) -> Transaction {
  let advance = Some(Advance { amount, fee, due_time })
  Transaction {
    ..placeholder,
    inputs: [stream_input(datum), pool_input(Script(pool))],
    outputs: [
      stream_output(
        StreamDatum { ..datum, advance },
        schedule.total(datum) - datum.claimed,
        name(),
      ),
    ],
    validity_range: interval.after(now),
    extra_signatories: [worker],
  }
}

fn borrows(datum: StreamDatum, amount: Int, fee: Int, tx: Transaction) -> Bool {
  stream.validate_take_advance(datum, amount, fee, own_ref(), tx)
}

fn borrows_at_noon(amount: Int, fee: Int) -> Bool {
  borrows(
    borrower(),
    amount,
    fee,
    advance_tx(borrower(), amount, fee, noon, 6 * day),
  )
}

test advance_up_to_accrued_pay_not_yet_unlocked() {
  // 150 accrued past the last unlock: loan plus fee fits exactly. The second
  // case is the largest loan at 2%, which the off-chain quote must match.
  and {
    borrows_at_noon(147_000_000, 3_000_000),
    borrows_at_noon(147_058_823, 2_941_177),
    !borrows_at_noon(147_058_824, 2_941_177),
  }
}

test advance_rejects_more_than_the_cap() {
  !borrows_at_noon(147_000_001, 3_000_000)
}

test advance_rejects_a_low_fee() {
  !borrows_at_noon(100_000_000, 1_999_999)
}

test advance_rejects_nothing_borrowed() {
  and {
    !borrows_at_noon(0, 0),
    !borrows_at_noon(-1, 0),
  }
}

test advance_cap_counts_pay_already_claimed() {
  // Claimed 400 on daily unlocks, then moved to 3-day steps.
  let datum = StreamDatum { ..borrower(), claimed: 400_000_000 }
  and {
    borrows(
      datum,
      49_000_000,
      1_000_000,
      advance_tx(datum, 49_000_000, 1_000_000, noon, 6 * day),
    ),
    !borrows(
      datum,
      50_000_000,
      1_000_000,
      advance_tx(datum, 50_000_000, 1_000_000, noon, 6 * day),
    ),
  }
}

test advance_is_due_at_the_period_end_if_sooner() {
  let datum = StreamDatum { ..month(), interval_days: 14 }
  borrows(datum, 100, 2, advance_tx(datum, 100, 2, 29 * day, 31 * day))
}

test advance_rejects_a_late_due_time() {
  !borrows(borrower(), 100, 2, advance_tx(borrower(), 100, 2, noon, 9 * day))
}

test advance_rejects_a_second_one() {
  // Due at day 5, where interval 1 puts the next unlock: only the open advance
  // is wrong.
  !borrows(
    with_advance(),
    100,
    2,
    advance_tx(with_advance(), 100, 2, noon, 5 * day),
  )
}

test advance_rejects_another_signer() {
  let tx = advance_tx(borrower(), 100, 2, noon, 6 * day)
  !borrows(
    borrower(),
    100,
    2,
    Transaction { ..tx, extra_signatories: [employer] },
  )
}

// Recording a debt without a loan would otherwise block Cancel for a stream
// whose pool cannot be paid.
test advance_rejects_no_pool_input() {
  let tx = advance_tx(borrower(), 100, 2, noon, 6 * day)
  !borrows(
    borrower(),
    100,
    2,
    Transaction { ..tx, inputs: [stream_input(borrower())] },
  )
}

test advance_rejects_taking_pay_from_the_stream() {
  let tx = advance_tx(borrower(), 100, 2, noon, 6 * day)
  expect [output] = tx.outputs
  let less = Output {
    ..output,
    value: assets.add(output.value, pay, "USDCx", -1),
  }
  !borrows(borrower(), 100, 2, Transaction { ..tx, outputs: [less] })
}

test advance_rejects_a_range_without_a_start() fail {
  let tx = advance_tx(borrower(), 100, 2, noon, 6 * day)
  borrows(
    borrower(),
    100,
    2,
    Transaction { ..tx, validity_range: interval.before(noon) },
  )
}

// --- repay -------------------------------------------------------------------

// `with_advance` owes 102, due at day 1.
fn repay_tx(now: Int, to_pool: Output) -> Transaction {
  let next = StreamDatum { ..with_advance(), claimed: 102, advance: None }
  Transaction {
    ..placeholder,
    inputs: [stream_input(with_advance())],
    outputs: [stream_output(next, salary - 102, name()), to_pool],
    validity_range: interval.after(now),
  }
}

fn repays(tx: Transaction) -> Bool {
  stream.validate_repay(with_advance(), own_ref(), tx)
}

fn to_pool(amount: Int) -> Output {
  at(Script(pool), tokens(amount))
}

test repay_when_due_without_a_signature() {
  repays(repay_tx(day, to_pool(102)))
}

test repay_rejects_before_the_due_time() {
  !repays(repay_tx(day - 1, to_pool(102)))
}

test repay_rejects_a_short_repayment() {
  !repays(repay_tx(day, to_pool(101)))
}

test repay_rejects_a_repayment_the_pool_cannot_spend() {
  let locked = Output { ..to_pool(102), datum: transaction.DatumHash(#"dd") }
  !repays(repay_tx(day, locked))
}

test claim_rejects_a_repayment_the_pool_cannot_spend() {
  let tx = claim_tx(with_advance(), 1_000, 3 * day)
  let locked = Output { ..to_pool(102), datum: transaction.DatumHash(#"dd") }
  !claims(
    with_advance(),
    1_000,
    Transaction { ..tx, outputs: list.concat(tx.outputs, [locked]) },
  )
}

test repay_rejects_without_an_advance() fail {
  stream.validate_repay(month(), own_ref(), claim_tx(month(), 0, day))
}

// --- treasury employer -------------------------------------------------------

const treasury = #"77777777777777777777777777777777777777777777777777777777"

fn shared() -> StreamDatum {
  StreamDatum { ..month(), employer: Script(treasury) }
}

/// `tx` approved by the treasury script, signed by two of its members.
fn approved(tx: Transaction) -> Transaction {
  Transaction {
    ..tx,
    extra_signatories: [employer, worker],
    withdrawals: [Pair(Script(treasury), 0)],
  }
}

/// `tx` signed by members, without running the treasury script.
fn unapproved(tx: Transaction) -> Transaction {
  Transaction { ..tx, extra_signatories: [employer, worker], withdrawals: [] }
}

test treasury_opens_a_stream() {
  opens(approved(open_tx(shared())))
}

test treasury_open_rejects_members_without_the_script() {
  !opens(unapproved(open_tx(shared())))
}

test treasury_open_rejects_another_scripts_approval() {
  let tx = open_tx(shared())
  !opens(Transaction { ..tx, withdrawals: [Pair(Script(pool), 0)] })
}

fn treasury_top_up() -> Transaction {
  top_up_tx(
    shared(),
    StreamDatum { ..shared(), top_up: bonus },
    bonus,
    10 * day,
  )
}

test treasury_tops_up() {
  stream.validate_top_up(
    shared(),
    bonus,
    own_ref(),
    approved(treasury_top_up()),
  )
}

test treasury_top_up_rejects_members_without_the_script() {
  !stream.validate_top_up(
    shared(),
    bonus,
    own_ref(),
    unapproved(treasury_top_up()),
  )
}

test treasury_cancels() {
  cancels(shared(), approved(cancel_tx(shared(), 1_000_000_000, 10 * day)))
}

test treasury_cancel_rejects_members_without_the_script() {
  !cancels(shared(), unapproved(cancel_tx(shared(), 1_000_000_000, 10 * day)))
}

test treasury_cancel_still_pays_the_worker() {
  !cancels(shared(), approved(cancel_tx(shared(), 999_999_999, 10 * day)))
}

fn shared_final_claim(returned_to: Credential) -> Transaction {
  Transaction {
    ..claim_tx(shared(), salary, 31 * day),
    outputs: [at(returned_to, assets.from_lovelace(deposit))],
    mint: assets.from_asset(script, name(), -1),
  }
}

test treasury_gets_the_deposit_back() {
  claims(shared(), salary, shared_final_claim(Script(treasury)))
}

test treasury_deposit_cannot_go_to_a_member() {
  !claims(shared(), salary, shared_final_claim(VerificationKey(employer)))
}

// The off-chain builders must derive the same name: see stream.test.ts.
test token_name_matches_off_chain() {
  let seed = OutputReference {
    transaction_id: #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    output_index: 3,
  }
  stream.token_name(seed, 1) == #"cb80bb04b23073d3b41c63714f07bbdb9dfb34e752f56015875a8493ec12ccd0"
}

// --- each rule on its own ------------------------------------------------------

test open_rejects_spending_an_existing_stream() {
  let tx = open_tx(month())
  let existing = Input {
    output_reference: own_ref(),
    output: stream_output(month(), salary, "existing"),
  }
  !opens(Transaction { ..tx, inputs: list.concat(tx.inputs, [existing]) })
}

test open_rejects_opening_nothing() {
  !opens(Transaction { ..open_tx(month()), outputs: [], mint: assets.zero })
}

test claim_rejects_claiming_nothing() {
  !claims(month(), 0, claim_tx(month(), 0, 3 * day))
}

test interval_rejects_shortening_with_pay_in_the_vault() {
  let parked = StreamDatum { ..month(), interval_days: 7, yield_principal: 1 }
  and {
    !picks(parked, 3, day),
    picks(parked, 14, day),
  }
}

/// A stream whose stored pay is `held`, borrowing against it.
fn advance_holding(datum: StreamDatum, held: Int) -> Transaction {
  let tx = advance_tx(datum, 100, 2, noon, 6 * day)
  Transaction {
    ..tx,
    inputs: [
      Input {
        output_reference: own_ref(),
        output: stream_output(datum, held, name()),
      },
      pool_input(Script(pool)),
    ],
    outputs: [
      stream_output(
        StreamDatum {
          ..datum,
          advance: Some(Advance { amount: 100, fee: 2, due_time: 6 * day }),
        },
        held,
        name(),
      ),
    ],
  }
}

test advance_needs_the_stream_to_hold_what_falls_due() {
  // Interval 3 puts the next unlock at day 6, where 600m has unlocked.
  and {
    borrows(borrower(), 100, 2, advance_holding(borrower(), 600_000_000)),
    !borrows(borrower(), 100, 2, advance_holding(borrower(), 599_999_999)),
  }
}

test advance_rejects_a_pool_that_is_the_stream_itself() {
  let datum = StreamDatum { ..borrower(), pool: script }
  !borrows(datum, 100, 2, advance_tx(datum, 100, 2, noon, 6 * day))
}

/// Repaying `with_advance` after `claimed` has already been paid out.
fn repay_after(claimed: Int, now: Int, next_claimed: Int) -> Bool {
  let datum = StreamDatum { ..with_advance(), claimed }
  let next = StreamDatum { ..datum, claimed: next_claimed, advance: None }
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: own_ref(),
        output: stream_output(datum, salary - claimed, name()),
      },
    ],
    outputs: [stream_output(next, salary - claimed - 102, name()), to_pool(102)],
    validity_range: interval.after(now),
  }
  stream.validate_repay(datum, own_ref(), tx)
}

test repay_only_from_unlocked_pay() {
  and {
    repay_after(100_000_000, 2 * day, 100_000_102),
    !repay_after(100_000_000, day, 100_000_102),
  }
}

test repay_rejects_a_datum_that_forgets_the_debt() {
  and {
    repay_after(0, day, 102),
    !repay_after(0, day, 101),
  }
}

test repay_waits_for_the_due_time_even_when_pay_has_unlocked() {
  // Due at day 5; at day 2, 200m has unlocked, so only the due time says no.
  let late = Advance { amount: 100, fee: 2, due_time: 5 * day }
  let datum = StreamDatum { ..month(), advance: Some(late) }
  let next = StreamDatum { ..datum, claimed: 102, advance: None }
  let tx = fn(now: Int) -> Transaction {
    Transaction {
      ..placeholder,
      inputs: [stream_input(datum)],
      outputs: [stream_output(next, salary - 102, name()), to_pool(102)],
      validity_range: interval.after(now),
    }
  }
  and {
    stream.validate_repay(datum, own_ref(), tx(5 * day)),
    !stream.validate_repay(datum, own_ref(), tx(2 * day)),
  }
}
