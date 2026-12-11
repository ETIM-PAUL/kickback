//// How pay builds up over a period. Times are POSIX milliseconds.

use contracts_library/vesting/linear
use kickback/types.{StreamDatum}

pub fn total(datum: StreamDatum) -> Int {
  datum.salary + datum.top_up
}

/// Pay earned by `now`, linear over the period.
pub fn accrued(datum: StreamDatum, now: Int) -> Int {
  linear.vested_quantity(total(datum), datum.start_time, datum.end_time, now)
}

/// Pay the worker may claim by `now`: what had accrued at the last interval
/// boundary, and everything once the period ends.
pub fn unlocked(datum: StreamDatum, now: Int) -> Int {
  let step = datum.interval_days * datum.day_length
  if now >= datum.end_time {
    total(datum)
  } else if now < datum.start_time + step {
    0
  } else {
    accrued(datum, datum.start_time + ( now - datum.start_time ) / step * step)
  }
}

/// The first interval boundary after `now`, or the end of the period if sooner.
pub fn next_unlock(datum: StreamDatum, now: Int) -> Int {
  let step = datum.interval_days * datum.day_length
  let next = datum.start_time + ( ( now - datum.start_time ) / step + 1 ) * step
  if next < datum.end_time {
    next
  } else {
    datum.end_time
  }
}
