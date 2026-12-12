//// Properties of the pay schedule, checked over a grid of salaries, top-ups,
//// intervals, period lengths and times chosen around the boundaries where
//// rounding and steps change. (stdlib v4 has no fuzzer, so the grid is explicit.)
//// The validators lean on these: they are why the rules can be so short.

use aiken/collection/list
use cardano/address.{VerificationKey}
use cardano/transaction.{OutputReference}
use kickback/schedule
use kickback/stream
use kickback/types.{StreamDatum}

const day = 86_400_000

fn stream_of(salary: Int, top_up: Int, interval: Int, days: Int) -> StreamDatum {
  StreamDatum {
    employer: VerificationKey(#"11"),
    worker: #"22",
    pay_policy: #"55",
    pay_name: "USDCx",
    salary,
    top_up,
    start_time: 0,
    end_time: days * day,
    day_length: day,
    interval_days: interval,
    claimed: 0,
    advance: None,
    yield_opt_in: False,
    yield_principal: 0,
    pool: #"44",
    vault: #"66",
  }
}

const salaries = [1, 7, 99, 1_000_003, 3_100_000_000, 1_000_000_000_000]

const top_ups = [0, 1, 310_000_000, 999_999_999_999]

const intervals = [1, 3, 7, 14]

const lengths = [1, 3, 14, 31, 60]

/// Around the start, the first steps, boundaries and the end.
const times =
  [
    0,
    1,
    day - 1,
    day,
    3 * day - 1,
    3 * day,
    7 * day,
    7 * day + 1,
    13 * day + 500,
    14 * day,
    20 * day,
    30 * day,
    31 * day - 1,
    31 * day,
    45 * day,
    60 * day,
    61 * day,
    90 * day,
  ]

/// `check` holds for every stream in the grid at every time.
fn everywhere(check: fn(StreamDatum, Int) -> Bool) -> Bool {
  list.all(
    salaries,
    fn(salary) {
      list.all(
        top_ups,
        fn(top_up) {
          list.all(
            intervals,
            fn(interval) {
              list.all(
                lengths,
                fn(days) {
                  let datum = stream_of(salary, top_up, interval, days)
                  list.all(times, fn(now) { check(datum, now) })
                },
              )
            },
          )
        },
      )
    },
  )
}

test unlocked_never_exceeds_accrued_or_total() {
  everywhere(
    fn(datum, now) {
      and {
        schedule.unlocked(datum, now) >= 0,
        schedule.unlocked(datum, now) <= schedule.accrued(datum, now),
        schedule.accrued(datum, now) <= schedule.total(datum),
      }
    },
  )
}

test unlocked_and_accrued_never_fall() {
  everywhere(
    fn(datum, now) {
      list.all(
        times,
        fn(later) {
          if later >= now {
            and {
              schedule.unlocked(datum, now) <= schedule.unlocked(datum, later),
              schedule.accrued(datum, now) <= schedule.accrued(datum, later),
            }
          } else {
            True
          }
        },
      )
    },
  )
}

test everything_unlocks_at_the_end() {
  everywhere(
    fn(datum, _now) {
      schedule.unlocked(datum, datum.end_time) == schedule.total(datum)
    },
  )
}

test nothing_unlocks_before_the_first_step() {
  everywhere(
    fn(datum, now) {
      let step = datum.interval_days * day
      // Only while the period is longer than the first step.
      if datum.end_time > step && now < step {
        schedule.unlocked(datum, now) == 0
      } else {
        True
      }
    },
  )
}

/// The next unlock is in the future, within the period, and by then at least
/// everything accrued now has unlocked: an advance up to the gap between accrued
/// and unlocked can always be repaid at its due time.
test an_advance_can_be_repaid_when_due() {
  everywhere(
    fn(datum, now) {
      if now < datum.end_time {
        let due = schedule.next_unlock(datum, now)
        and {
          due > now,
          due <= datum.end_time,
          schedule.unlocked(datum, due) >= schedule.accrued(datum, now),
        }
      } else {
        True
      }
    },
  )
}

test stream_tokens_differ_by_index() {
  let seed = OutputReference { transaction_id: #"aa", output_index: 0 }
  let indexes = [0, 1, 2, 255, 256, 1000, 65_535]
  list.all(
    indexes,
    fn(a) {
      list.all(
        indexes,
        fn(b) {
          if a == b {
            stream.token_name(seed, a) == stream.token_name(seed, b)
          } else {
            stream.token_name(seed, a) != stream.token_name(seed, b)
          }
        },
      )
    },
  )
}

test stream_tokens_differ_by_seed() {
  let one = OutputReference { transaction_id: #"aa", output_index: 0 }
  let other = OutputReference { transaction_id: #"aa", output_index: 1 }
  let third = OutputReference { transaction_id: #"ab", output_index: 0 }
  and {
    stream.token_name(one, 0) != stream.token_name(other, 0),
    stream.token_name(one, 0) != stream.token_name(third, 0),
  }
}
