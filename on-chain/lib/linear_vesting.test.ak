//// Behaviour of the contracts-library linear vesting predicates that Kickback
//// builds on.

use aiken/interval
use cardano/address.{VerificationKey}
use cardano/assets
use cardano/transaction.{Transaction, placeholder}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum}

const day = 86_400_000

const employer = #"11111111111111111111111111111111111111111111111111111111"

const worker = #"22222222222222222222222222222222222222222222222222222222"

// 3,100 tokens with 6 decimals over a 31-day month
const salary = 3_100_000_000

test vests_one_hundred_a_day() {
  linear.vested_quantity(salary, 0, 31 * day, 3 * day) == 300_000_000
}

test vests_nothing_before_the_start() {
  linear.vested_quantity(salary, day, 31 * day, 0) == 0
}

test vests_everything_after_the_end() {
  linear.vested_quantity(salary, 0, 31 * day, 40 * day) == salary
}

test rejects_a_duplicated_asset() {
  let asset = VestedAsset { policy: assets.ada_policy_id, name: "", total: 1 }
  !linear.bundle_well_formed([asset, asset])
}

fn month() -> VestingDatum {
  VestingDatum {
    beneficiary: VerificationKey(worker),
    locker: VerificationKey(employer),
    vesting: [],
    start_time: 0,
    end_time: 31 * day,
    recovery_time: 38 * day,
  }
}

fn cancel_at(now: Int) -> Transaction {
  Transaction {
    ..placeholder,
    validity_range: interval.after(now),
    extra_signatories: [employer],
  }
}

// The library lets the locker cancel only after the recovery time, so
// cancelling a running stream needs Kickback's own check.
test library_cancel_rejects_a_running_stream() {
  !linear.validate_cancel(month(), cancel_at(10 * day))
}

test library_cancel_allows_recovery() {
  linear.validate_cancel(month(), cancel_at(39 * day))
}
