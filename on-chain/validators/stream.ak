//// Salary stream. Open, Claim and Cancel are implemented; every other action
//// is rejected. Rules are in `kickback/stream`.

use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use kickback/stream as rules
use kickback/types.{
  Cancel, Claim, Close, Open, StreamDatum, StreamMint, StreamRedeemer,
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
      Claim { amount } -> rules.validate_claim(datum, amount, own_ref, self)
      Cancel -> rules.validate_cancel(datum, own_ref, self)
      _ -> False
    }
  }

  else(_) {
    fail
  }
}
