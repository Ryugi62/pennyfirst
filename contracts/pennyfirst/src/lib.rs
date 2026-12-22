//! Pennyfirst: the test payment, as a contract.
//!
//! An organizer locks a batch of payouts. The contract sends each payee a small
//! test payment and holds the rest. The rest moves only when the payee signs
//! that the test arrived. Test payments that bounce are recorded with the
//! token's own error code, and never block the other payees. Whatever nobody
//! confirmed goes back to the organizer after the deadline.
#![no_std]

mod error;
mod events;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, token::TokenClient, xdr::ScErrorType, Address, BytesN, Env, IntoVal,
    MuxedAddress, Val, Vec,
};

pub use error::Error;
pub use types::{Batch, DataKey, NewPayout, Payout, State};

/// Payees per batch. Every payee adds a transfer event and a ledger entry to
/// the opening transaction, and both have network limits.
pub const MAX_PAYEES: u32 = 20;
/// Longest time an organizer's money can stay locked: 90 days.
pub const MAX_WINDOW_SECS: u64 = 90 * 24 * 60 * 60;
/// Bounce reason used when the destination account was never created. The other
/// reasons are the error codes of the token contract.
pub const REASON_NO_ACCOUNT: u32 = 100;

/// Batches stay readable this long after their deadline. Later they are archived,
/// not lost: the next transaction that needs one restores it.
const KEEP_AFTER_DEADLINE_SECS: u64 = 14 * 24 * 60 * 60;
/// Ledgers close every 5 seconds today. Counting on 4 leaves room for faster ones.
const MIN_LEDGER_SECS: u64 = 4;

#[contract]
pub struct Pennyfirst;

#[contractimpl]
impl Pennyfirst {
    /// Locks the whole batch and sends every payee a test payment.
    /// Returns the batch id.
    pub fn open(
        env: Env,
        organizer: Address,
        token: Address,
        test_amount: i128,
        deadline: u64,
        payouts: Vec<NewPayout>,
    ) -> Result<u64, Error> {
        organizer.require_auth();
        let now = env.ledger().timestamp();
        if deadline <= now || deadline - now > MAX_WINDOW_SECS {
            return Err(Error::BadDeadline);
        }
        if payouts.is_empty() || payouts.len() > MAX_PAYEES {
            return Err(Error::BadPayeeCount);
        }
        if test_amount <= 0 {
            return Err(Error::BadAmount);
        }
        let mut total: i128 = 0;
        for p in payouts.iter() {
            // Something must be left to release after the test.
            if p.amount <= test_amount {
                return Err(Error::BadAmount);
            }
            total = total.checked_add(p.amount).ok_or(Error::BadAmount)?;
        }

        let here = env.current_contract_address();
        let client = TokenClient::new(&env, &token);
        let before = client.balance(&here);
        client.transfer(&organizer, &here, &total);
        // A token that takes a fee on transfer would leave other batches short.
        if client.balance(&here) - before != total {
            return Err(Error::TokenTookFee);
        }

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        let ttl = ttl_ledgers(&env, deadline);
        // Only the instance: extending the code as well would charge one organizer
        // several XLM of rent for everybody else's use. See scripts/deploy.sh.
        env.deployer()
            .extend_ttl_for_contract_instance(here.clone(), ttl, ttl);

        let batch = Batch {
            organizer: organizer.clone(),
            token: token.clone(),
            test_amount,
            deadline,
            count: payouts.len(),
        };
        save(&env, &DataKey::Batch(id), &batch, deadline);
        events::Opened {
            batch: id,
            organizer,
            token,
            total,
            deadline,
        }
        .publish(&env);

        for (index, new) in (0u32..).zip(payouts.iter()) {
            let mut payout = Payout {
                to: new.to.to_strkey(),
                confirmer: new.confirmer,
                code_hash: new.code_hash,
                amount: new.amount,
                sent: 0,
                state: State::Bounced,
                reason: 0,
            };
            send_test(&env, id, index, &batch, &mut payout)?;
        }
        Ok(id)
    }

    /// The payee says the test arrived at `to`. Sends the rest there.
    ///
    /// Needs the confirmer's signature and the secret code from the payee's
    /// link, so a stranger whose address was typed by mistake cannot confirm.
    /// `to` must match the stored destination: a payee signs for an address,
    /// not for whatever is stored when the transaction lands.
    pub fn confirm(
        env: Env,
        batch: u64,
        index: u32,
        to: MuxedAddress,
        code: BytesN<32>,
    ) -> Result<i128, Error> {
        let b = load_batch(&env, batch)?;
        let mut p = load_payout(&env, batch, index)?;
        p.confirmer.require_auth();
        check_code(&env, &p, &code)?;
        if p.state != State::Testing {
            return Err(Error::WrongState);
        }
        if p.to != to.to_strkey() {
            return Err(Error::WrongDestination);
        }
        let rest = p.amount - p.sent;
        p.sent = p.amount;
        p.state = State::Paid;
        save(&env, &DataKey::Payout(batch, index), &p, b.deadline);
        TokenClient::new(&env, &b.token).transfer(&env.current_contract_address(), &to, &rest);
        events::Paid {
            batch,
            index,
            to: p.to,
            amount: rest,
        }
        .publish(&env);
        Ok(rest)
    }

    /// The payee picks another destination before confirming, for example when
    /// the test never showed up at an exchange. Sends a new test there, paid
    /// from the payee's own amount.
    pub fn repoint(
        env: Env,
        batch: u64,
        index: u32,
        to: MuxedAddress,
        code: BytesN<32>,
    ) -> Result<State, Error> {
        let b = load_batch(&env, batch)?;
        let mut p = load_payout(&env, batch, index)?;
        p.confirmer.require_auth();
        check_code(&env, &p, &code)?;
        require_unsettled(&p)?;
        p.to = to.to_strkey();
        send_test(&env, batch, index, &b, &mut p)?;
        Ok(p.state)
    }

    /// Sends a bounced test again to the same destination, for example after
    /// the payee added a trustline. Anyone may call it: it can only move the
    /// test amount to the address already on record.
    pub fn retry(env: Env, batch: u64, index: u32) -> Result<State, Error> {
        let b = load_batch(&env, batch)?;
        let mut p = load_payout(&env, batch, index)?;
        if p.state != State::Bounced {
            return Err(Error::WrongState);
        }
        send_test(&env, batch, index, &b, &mut p)?;
        Ok(p.state)
    }

    /// The organizer corrects a payee whose test bounced. Not possible once a
    /// test has arrived, so an organizer cannot redirect money a payee can see.
    pub fn amend(env: Env, batch: u64, index: u32, payee: NewPayout) -> Result<State, Error> {
        let b = load_batch(&env, batch)?;
        b.organizer.require_auth();
        let mut p = load_payout(&env, batch, index)?;
        if p.state != State::Bounced {
            return Err(Error::WrongState);
        }
        if payee.amount != p.amount {
            return Err(Error::BadAmount);
        }
        p.to = payee.to.to_strkey();
        p.confirmer = payee.confirmer;
        p.code_hash = payee.code_hash;
        send_test(&env, batch, index, &b, &mut p)?;
        Ok(p.state)
    }

    /// After the deadline, returns everything nobody confirmed to the
    /// organizer. Until this is called, payees can still confirm.
    pub fn reclaim(env: Env, batch: u64) -> Result<i128, Error> {
        let b = load_batch(&env, batch)?;
        b.organizer.require_auth();
        if env.ledger().timestamp() <= b.deadline {
            return Err(Error::TooEarly);
        }
        let mut back: i128 = 0;
        for index in 0..b.count {
            let mut p = load_payout(&env, batch, index)?;
            if require_unsettled(&p).is_ok() {
                back += p.amount - p.sent;
                p.state = State::Reclaimed;
                save(&env, &DataKey::Payout(batch, index), &p, b.deadline);
            }
        }
        if back == 0 {
            return Err(Error::NothingToReclaim);
        }
        TokenClient::new(&env, &b.token).transfer(
            &env.current_contract_address(),
            &b.organizer,
            &back,
        );
        events::Reclaimed {
            batch,
            amount: back,
        }
        .publish(&env);
        Ok(back)
    }

    pub fn batch(env: Env, batch: u64) -> Result<Batch, Error> {
        load_batch(&env, batch)
    }

    pub fn payouts(env: Env, batch: u64) -> Result<Vec<Payout>, Error> {
        let b = load_batch(&env, batch)?;
        let mut all = Vec::new(&env);
        for index in 0..b.count {
            all.push_back(load_payout(&env, batch, index)?);
        }
        Ok(all)
    }
}

/// Tries one test payment and records the outcome. A recipient who cannot
/// receive ends up `Bounced`; any other failure stops the whole call.
fn send_test(env: &Env, batch: u64, index: u32, b: &Batch, p: &mut Payout) -> Result<(), Error> {
    let to = MuxedAddress::from_string(&p.to);
    if p.amount - p.sent <= b.test_amount {
        return Err(Error::NothingLeftToTest);
    }
    // XLM sent to a missing account would create it, which turns a mistyped
    // address into a real one. Nobody can confirm from there, so do not send.
    let outcome = if !to.address().exists() {
        Err(REASON_NO_ACCOUNT)
    } else {
        let here = env.current_contract_address();
        match TokenClient::new(env, &b.token).try_transfer(&here, &to, &b.test_amount) {
            Ok(Ok(())) => Ok(()),
            Err(Ok(e)) if e.is_type(ScErrorType::Contract) => Err(e.get_code()),
            _ => return Err(Error::TokenFailed),
        }
    };
    match outcome {
        Ok(()) => {
            p.sent += b.test_amount;
            p.state = State::Testing;
            p.reason = 0;
            events::TestSent {
                batch,
                index,
                to: p.to.clone(),
                amount: b.test_amount,
            }
            .publish(env);
        }
        Err(reason) => {
            p.state = State::Bounced;
            p.reason = reason;
            events::TestBounced {
                batch,
                index,
                to: p.to.clone(),
                reason,
            }
            .publish(env);
        }
    }
    save(env, &DataKey::Payout(batch, index), p, b.deadline);
    Ok(())
}

fn require_unsettled(p: &Payout) -> Result<(), Error> {
    match p.state {
        State::Testing | State::Bounced => Ok(()),
        State::Paid | State::Reclaimed => Err(Error::WrongState),
    }
}

fn check_code(env: &Env, p: &Payout, code: &BytesN<32>) -> Result<(), Error> {
    if env.crypto().sha256(code.as_ref()).to_bytes() == p.code_hash {
        Ok(())
    } else {
        Err(Error::WrongCode)
    }
}

fn save<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, value: &V, deadline: u64) {
    let ttl = ttl_ledgers(env, deadline);
    env.storage().persistent().set(key, value);
    env.storage().persistent().extend_ttl(key, ttl, ttl);
}

fn ttl_ledgers(env: &Env, deadline: u64) -> u32 {
    let open_for = deadline.saturating_sub(env.ledger().timestamp());
    ((open_for + KEEP_AFTER_DEADLINE_SECS) / MIN_LEDGER_SECS) as u32
}

fn load_batch(env: &Env, batch: u64) -> Result<Batch, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Batch(batch))
        .ok_or(Error::NotFound)
}

fn load_payout(env: &Env, batch: u64, index: u32) -> Result<Payout, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Payout(batch, index))
        .ok_or(Error::NotFound)
}
