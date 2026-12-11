//// Salary stream. Not implemented: every action is rejected.

use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use kickback/types.{StreamDatum, StreamMint, StreamRedeemer}

validator stream {
  mint(_redeemer: StreamMint, _policy: PolicyId, _self: Transaction) {
    False
  }

  spend(
    _datum: Option<StreamDatum>,
    _redeemer: StreamRedeemer,
    _own_ref: OutputReference,
    _self: Transaction,
  ) {
    False
  }

  else(_) {
    fail
  }
}
