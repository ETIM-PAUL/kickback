//// Pool that funds earned-wage advances. Rules are in `kickback/pool`.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use kickback/pool
use kickback/types.{Lend, PoolRedeemer, Withdraw}

validator advance_pool(
  stream_hash: ScriptHash,
  operator: VerificationKeyHash,
  pay_policy: PolicyId,
  pay_name: AssetName,
) {
  spend(
    _datum: Option<Data>,
    redeemer: PoolRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    when redeemer is {
      Lend ->
        pool.validate_lend(stream_hash, pay_policy, pay_name, own_ref, self)
      Withdraw -> pool.validate_withdraw(stream_hash, operator, self)
    }
  }

  else(_) {
    fail
  }
}
