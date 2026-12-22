use soroban_sdk::{contracttype, Address, BytesN, MuxedAddress, String};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    NextId,
    Batch(u64),
    Payout(u64, u32),
}

/// One line of an organizer's list.
#[contracttype]
#[derive(Clone)]
pub struct NewPayout {
    /// Where the money goes. An `M...` address carries an exchange's memo id.
    pub to: MuxedAddress,
    /// Who signs that the test arrived. Usually the same account as `to`; a
    /// payee who is paid at an exchange signs with a wallet they control.
    pub confirmer: Address,
    /// Full amount in the token's smallest unit, test payment included.
    pub amount: i128,
    /// SHA-256 of the secret code in the payee's link.
    pub code_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Batch {
    pub organizer: Address,
    pub token: Address,
    pub test_amount: i128,
    pub deadline: u64,
    pub count: u32,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum State {
    /// The test bounced; `reason` says why. Nothing is at the destination.
    Bounced = 0,
    /// The test was delivered. Waiting for the payee to confirm.
    Testing = 1,
    /// The payee confirmed and received the rest.
    Paid = 2,
    /// Nobody confirmed in time; the rest went back to the organizer.
    Reclaimed = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payout {
    /// Destination as a strkey (`G`, `M`, `C` or `W`). The host does not allow
    /// muxed addresses in storage keys, and the text form keeps the memo id.
    pub to: String,
    pub confirmer: Address,
    pub code_hash: BytesN<32>,
    pub amount: i128,
    /// How much of `amount` has left the contract towards this payee.
    pub sent: i128,
    pub state: State,
    /// Token error code of the last bounce, or 100 when the account is missing.
    pub reason: u32,
}
