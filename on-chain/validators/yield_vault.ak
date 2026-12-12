//// Mock of a yield vault with a cooldown, for preprod only. Rules are in
//// `kickback/vault`.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use kickback/types.{
  Enter, Exit, Release, RequestUnstake, VaultDatum, VaultMint, VaultRedeemer,
}
use kickback/vault as rules

validator yield_vault(stream_hash: ScriptHash, fee_key: VerificationKeyHash) {
  mint(redeemer: VaultMint, policy: PolicyId, self: Transaction) {
    when redeemer is {
      Enter -> rules.validate_enter(stream_hash, policy, self)
      Exit -> rules.validate_exit(policy, self)
    }
  }

  spend(
    datum: Option<VaultDatum>,
    redeemer: VaultRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(datum) = datum
    when redeemer is {
      RequestUnstake -> rules.validate_request_unstake(datum, own_ref, self)
      Release ->
        rules.validate_release(stream_hash, fee_key, datum, own_ref, self)
    }
  }

  else(_) {
    fail
  }
}
