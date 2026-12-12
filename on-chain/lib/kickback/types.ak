//// Datums and redeemers. Rules are in `spec/kickback.md`.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

pub type Advance {
  amount: Int,
  fee: Int,
  due_time: Int,
}

pub type StreamDatum {
  employer: Credential,
  worker: VerificationKeyHash,
  pay_policy: PolicyId,
  pay_name: AssetName,
  salary: Int,
  top_up: Int,
  start_time: Int,
  end_time: Int,
  day_length: Int,
  interval_days: Int,
  claimed: Int,
  advance: Option<Advance>,
  yield_opt_in: Bool,
  yield_principal: Int,
  pool: ScriptHash,
  vault: ScriptHash,
}

pub type StreamMint {
  Open { seed: OutputReference }
  Close
}

pub type StreamRedeemer {
  SetInterval { interval_days: Int }
  Claim { amount: Int }
  TopUp { amount: Int }
  Cancel
  TakeAdvance { amount: Int, fee: Int }
  Repay
  OptInYield { amount: Int }
  ReturnYield
}

pub type PoolRedeemer {
  Lend
  Withdraw
}

pub type VaultDatum {
  stream_name: AssetName,
  worker: VerificationKeyHash,
  employer: Credential,
  principal: Int,
  cooldown: Int,
  ready_at: Option<Int>,
}

pub type VaultRedeemer {
  RequestUnstake
  Release
}

/// A position token is minted when a stream opts in and burned on release.
pub type VaultMint {
  Enter
  Exit
}
