use soroban_sdk::contracterror;

/// Codes start at 201 so they never collide with the token contract's own codes
/// (2 to 15), which can surface through the same call. The comments are part of
/// the contract's interface: clients show them to people as error messages.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// There is no such batch or payout.
    NotFound = 201,
    /// The deadline must be in the future and within 90 days.
    BadDeadline = 202,
    /// A batch holds 1 to 20 payees.
    BadPayeeCount = 203,
    /// Every amount must be larger than the test payment, and stays the same when a payee is corrected.
    BadAmount = 204,
    /// This token takes a fee on transfer, so it cannot be used.
    TokenTookFee = 205,
    /// The token contract failed. Nothing was sent.
    TokenFailed = 206,
    /// This payout has already moved on. Reload to see where it is.
    WrongState = 207,
    /// The destination changed since this page loaded. Reload and check it.
    WrongDestination = 208,
    /// This code does not match the payout. Ask the sender for the current link.
    WrongCode = 209,
    /// Another test payment would use up the whole amount.
    NothingLeftToTest = 210,
    /// Money can be taken back only after the deadline.
    TooEarly = 211,
    /// Every payout in this batch is already settled.
    NothingToReclaim = 212,
}
