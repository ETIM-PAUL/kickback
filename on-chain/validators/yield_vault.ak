//// Mock of a yield vault with a cooldown, for preprod only. Not implemented:
//// every action is rejected.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/transaction.{OutputReference, Transaction}
use kickback/types.{VaultDatum, VaultRedeemer}

validator yield_vault(_stream_hash: ScriptHash, _fee_key: VerificationKeyHash) {
  spend(
    _datum: Option<VaultDatum>,
    _redeemer: VaultRedeemer,
    _own_ref: OutputReference,
    _self: Transaction,
  ) {
    False
  }

  else(_) {
    fail
  }
}
