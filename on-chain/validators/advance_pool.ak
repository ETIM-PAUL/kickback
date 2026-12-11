//// Pool that funds earned-wage advances. Not implemented: every action is
//// rejected.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use kickback/types.{PoolRedeemer}

validator advance_pool(
  _stream_hash: ScriptHash,
  _operator: VerificationKeyHash,
  _pay_policy: PolicyId,
  _pay_name: AssetName,
) {
  spend(
    _datum: Option<Data>,
    _redeemer: PoolRedeemer,
    _own_ref: OutputReference,
    _self: Transaction,
  ) {
    False
  }

  else(_) {
    fail
  }
}
