//// Salary stream. Rules are in `kickback/stream`.

use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use kickback/stream as rules
use kickback/types.{
  Cancel, Claim, Close, Open, OptInYield, Repay, ReturnYield, SetInterval,
  StreamDatum, StreamMint, StreamRedeemer, TakeAdvance, TopUp,
}

validator stream {
  mint(redeemer: StreamMint, policy: PolicyId, self: Transaction) {
    when redeemer is {
      Open { seed } -> rules.validate_open(seed, policy, self)
      Close -> rules.validate_close(policy, self)
    }
  }

  spend(
    datum: Option<StreamDatum>,
    redeemer: StreamRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(datum) = datum
    when redeemer is {
      SetInterval { interval_days } ->
        rules.validate_set_interval(datum, interval_days, own_ref, self)
      Claim { amount } -> rules.validate_claim(datum, amount, own_ref, self)
      TopUp { amount } -> rules.validate_top_up(datum, amount, own_ref, self)
      Cancel -> rules.validate_cancel(datum, own_ref, self)
      TakeAdvance { amount, fee } ->
        rules.validate_take_advance(datum, amount, fee, own_ref, self)
      Repay -> rules.validate_repay(datum, own_ref, self)
      OptInYield { amount } ->
        rules.validate_opt_in_yield(datum, amount, own_ref, self)
      ReturnYield -> rules.validate_return_yield(datum, own_ref, self)
    }
  }

  else(_) {
    fail
  }
}
