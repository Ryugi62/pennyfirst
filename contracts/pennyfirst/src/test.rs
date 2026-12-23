extern crate std;

use std::{rc::Rc, vec::Vec as StdVec};

use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, IssuerFlags, Ledger as _, MuxedAddress as _,
        StellarAssetContract,
    },
    token::{StellarAssetClient, TokenClient},
    xdr, Address, BytesN, Env, MuxedAddress, TryFromVal, Vec,
};

use crate::{DataKey, Error, NewPayout, Pennyfirst, PennyfirstClient, State, REASON_NO_ACCOUNT};

const ONE: i128 = 10_000_000;
const NOW: u64 = 1_800_000_000;
const WEEK: u64 = 7 * 24 * 60 * 60;
const NO_TRUSTLINE: u32 = 13;
const DEAUTHORIZED: u32 = 11;

struct World {
    env: Env,
    app: PennyfirstClient<'static>,
    sac: StellarAssetContract,
    organizer: Address,
}

impl World {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(NOW);
        env.ledger().set_base_reserve(5_000_000);
        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let organizer = Address::generate(&env);
        StellarAssetClient::new(&env, &sac.address()).mint(&organizer, &(10_000 * ONE));
        let app = PennyfirstClient::new(&env, &env.register(Pennyfirst, ()));
        World {
            env,
            app,
            sac,
            organizer,
        }
    }

    fn token(&self) -> TokenClient<'static> {
        TokenClient::new(&self.env, &self.sac.address())
    }

    fn admin(&self) -> StellarAssetClient<'static> {
        StellarAssetClient::new(&self.env, &self.sac.address())
    }

    /// A classic account that exists and holds XLM, with no trustline.
    fn account(&self, seed: u8) -> Address {
        let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
            [seed; 32],
        )));
        let key = Rc::new(xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
            account_id: id.clone(),
        }));
        let entry = Rc::new(xdr::LedgerEntry {
            data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
                account_id: id.clone(),
                balance: 100_000_000,
                flags: 0,
                home_domain: Default::default(),
                inflation_dest: None,
                num_sub_entries: 0,
                seq_num: xdr::SequenceNumber(0),
                thresholds: xdr::Thresholds([1; 4]),
                signers: xdr::VecM::default(),
                ext: xdr::AccountEntryExt::V0,
            }),
            last_modified_ledger_seq: 0,
            ext: xdr::LedgerEntryExt::V0,
        });
        self.env
            .host()
            .add_ledger_entry(&key, &entry, None)
            .unwrap();
        self.missing_account(seed)
    }

    /// A valid address whose account was never created.
    fn missing_account(&self, seed: u8) -> Address {
        let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
            [seed; 32],
        )));
        Address::try_from_val(&self.env, &xdr::ScAddress::Account(id)).unwrap()
    }

    fn payee(&self, seed: u8) -> Address {
        let a = self.account(seed);
        self.admin().trust(&a);
        a
    }

    fn code(&self, seed: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[seed; 32])
    }

    fn line(&self, to: impl Into<MuxedAddress>, seed: u8, amount: i128) -> NewPayout {
        let to = to.into();
        NewPayout {
            confirmer: to.address(),
            to,
            amount,
            code_hash: self
                .env
                .crypto()
                .sha256(self.code(seed).as_ref())
                .to_bytes(),
        }
    }

    fn open(&self, lines: StdVec<NewPayout>) -> u64 {
        self.app.open(
            &self.organizer,
            &self.sac.address(),
            &ONE,
            &(NOW + WEEK),
            &Vec::from_iter(&self.env, lines),
        )
    }

    fn state(&self, batch: u64, index: u32) -> (State, u32) {
        let p = self.app.payouts(&batch).get_unchecked(index);
        (p.state, p.reason)
    }

    /// What the contract still owes must equal what it holds.
    fn assert_solvent(&self, batches: &[u64]) {
        let owed: i128 = batches
            .iter()
            .flat_map(|b| self.app.payouts(b).iter().collect::<StdVec<_>>())
            .filter(|p| matches!(p.state, State::Bounced | State::Testing))
            .map(|p| p.amount - p.sent)
            .sum();
        assert_eq!(self.token().balance(&self.app.address), owed);
    }
}

#[test]
fn test_first_then_the_rest() {
    let w = World::new();
    let ana = w.payee(1);
    let id = w.open(std::vec![w.line(&ana, 1, 300 * ONE)]);
    assert_eq!(w.token().balance(&ana), ONE);
    assert_eq!(w.state(id, 0), (State::Testing, 0));
    w.assert_solvent(&[id]);

    assert_eq!(w.app.confirm(&id, &0, &ana, &w.code(1)), 299 * ONE);
    assert_eq!(w.token().balance(&ana), 300 * ONE);
    assert_eq!(w.state(id, 0), (State::Paid, 0));
    w.assert_solvent(&[id]);
}

#[test]
fn confirming_again_pays_nothing_more() {
    let w = World::new();
    let ana = w.payee(1);
    // A second payee keeps money in the contract that a double payment could take.
    let ben = w.payee(2);
    let id = w.open(std::vec![
        w.line(&ana, 1, 300 * ONE),
        w.line(&ben, 2, 500 * ONE),
    ]);
    w.app.confirm(&id, &0, &ana, &w.code(1));

    let again = w.app.try_confirm(&id, &0, &ana, &w.code(1));
    assert_eq!(again, Err(Ok(Error::WrongState)));
    assert_eq!(w.token().balance(&ana), 300 * ONE);
    assert_eq!(w.token().balance(&ben), ONE);
    w.assert_solvent(&[id]);
}

#[test]
fn one_bad_address_does_not_block_the_others() {
    let w = World::new();
    let (ana, ben, dan) = (w.payee(1), w.account(2), w.missing_account(3));
    let eve = w.payee(4);
    w.sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    w.admin().set_authorized(&eve, &false);

    let id = w.open(std::vec![
        w.line(&ben, 2, 50 * ONE),
        w.line(&dan, 3, 50 * ONE),
        w.line(&eve, 4, 50 * ONE),
        w.line(&ana, 1, 50 * ONE),
    ]);
    assert_eq!(w.state(id, 0), (State::Bounced, NO_TRUSTLINE));
    assert_eq!(w.state(id, 1), (State::Bounced, REASON_NO_ACCOUNT));
    assert_eq!(w.state(id, 2), (State::Bounced, DEAUTHORIZED));
    assert_eq!(w.state(id, 3), (State::Testing, 0));
    w.assert_solvent(&[id]);
}

#[test]
fn retry_works_once_the_trustline_exists() {
    let w = World::new();
    let ben = w.account(2);
    let id = w.open(std::vec![w.line(&ben, 2, 50 * ONE)]);
    assert_eq!(w.app.retry(&id, &0), State::Bounced);
    w.admin().trust(&ben);
    assert_eq!(w.app.retry(&id, &0), State::Testing);
    // A delivered test cannot be drained by asking again.
    assert_eq!(w.app.try_retry(&id, &0), Err(Ok(Error::WrongState)));
    w.app.confirm(&id, &0, &ben, &w.code(2));
    assert_eq!(w.token().balance(&ben), 50 * ONE);
}

#[test]
fn a_stranger_at_a_mistyped_address_cannot_take_the_rest() {
    let w = World::new();
    let stranger = w.payee(9);
    let id = w.open(std::vec![w.line(&stranger, 1, 300 * ONE)]);
    // The stranger can sign for the address, but never received the link.
    let guess = w.app.try_confirm(&id, &0, &stranger, &w.code(9));
    assert_eq!(guess, Err(Ok(Error::WrongCode)));

    w.env.ledger().set_timestamp(NOW + WEEK + 1);
    assert_eq!(w.app.reclaim(&id), 299 * ONE);
    assert_eq!(w.token().balance(&stranger), ONE);
}

#[test]
fn confirm_needs_the_confirmers_signature() {
    let w = World::new();
    let ana = w.payee(1);
    let id = w.open(std::vec![w.line(&ana, 1, 300 * ONE)]);
    w.env.set_auths(&[]);
    assert!(w.app.try_confirm(&id, &0, &ana, &w.code(1)).is_err());
    assert_eq!(w.token().balance(&ana), ONE);
}

#[test]
fn exchange_deposits_keep_their_memo_id_and_are_confirmed_from_a_wallet() {
    let w = World::new();
    let (exchange, wallet) = (w.payee(5), w.account(6));
    let deposit = MuxedAddress::new(exchange.clone(), 778_899);
    let mut line = w.line(deposit.clone(), 6, 80 * ONE);
    line.confirmer = wallet;
    let id = w.open(std::vec![line]);

    let stored = w.app.payouts(&id).get_unchecked(0).to;
    assert_eq!(MuxedAddress::from_string(&stored).id(), Some(778_899));
    // Signing for the bare exchange account would lose the memo id.
    let bare = w.app.try_confirm(&id, &0, &exchange, &w.code(6));
    assert_eq!(bare, Err(Ok(Error::WrongDestination)));
    w.app.confirm(&id, &0, &deposit, &w.code(6));
    assert_eq!(w.token().balance(&exchange), 80 * ONE);
}

#[test]
fn payee_can_repoint_until_paid_and_pays_for_the_extra_test() {
    let w = World::new();
    let (old, new) = (w.payee(1), w.payee(2));
    let id = w.open(std::vec![w.line(&old, 1, 3 * ONE)]);
    assert_eq!(w.app.repoint(&id, &0, &new, &w.code(1)), State::Testing);
    w.assert_solvent(&[id]);
    // 1 of 3 is left, and a third test would use it up.
    let again = w.app.try_repoint(&id, &0, &old, &w.code(1));
    assert_eq!(again, Err(Ok(Error::NothingLeftToTest)));
    w.app.confirm(&id, &0, &new, &w.code(1));
    assert_eq!(
        (w.token().balance(&old), w.token().balance(&new)),
        (ONE, 2 * ONE)
    );
    let late = w.app.try_repoint(&id, &0, &old, &w.code(1));
    assert_eq!(late, Err(Ok(Error::WrongState)));
}

#[test]
fn organizer_can_amend_a_bounce_but_not_a_delivered_test() {
    let w = World::new();
    let (ana, dan, fix) = (w.payee(1), w.missing_account(3), w.payee(4));
    let id = w.open(std::vec![
        w.line(&ana, 1, 50 * ONE),
        w.line(&dan, 3, 50 * ONE)
    ]);
    let steal = w.app.try_amend(&id, &0, &w.line(&fix, 4, 50 * ONE));
    assert_eq!(steal, Err(Ok(Error::WrongState)));
    let shrink = w.app.try_amend(&id, &1, &w.line(&fix, 4, 40 * ONE));
    assert_eq!(shrink, Err(Ok(Error::BadAmount)));
    assert_eq!(
        w.app.amend(&id, &1, &w.line(&fix, 4, 50 * ONE)),
        State::Testing
    );
    // The new payee has a new code; the old link is dead.
    let old_link = w.app.try_confirm(&id, &1, &fix, &w.code(3));
    assert_eq!(old_link, Err(Ok(Error::WrongCode)));
    w.app.confirm(&id, &1, &fix, &w.code(4));
}

#[test]
fn reclaim_waits_for_the_deadline_and_leaves_paid_payees_alone() {
    let w = World::new();
    let (ana, ben) = (w.payee(1), w.account(2));
    let start = w.token().balance(&w.organizer);
    let id = w.open(std::vec![
        w.line(&ana, 1, 50 * ONE),
        w.line(&ben, 2, 70 * ONE)
    ]);
    let other = w.open(std::vec![w.line(&ana, 1, 20 * ONE)]);
    w.app.confirm(&id, &0, &ana, &w.code(1));

    w.env.ledger().set_timestamp(NOW + WEEK);
    assert_eq!(w.app.try_reclaim(&id), Err(Ok(Error::TooEarly)));
    w.env.ledger().set_timestamp(NOW + WEEK + 1);
    assert_eq!(w.app.reclaim(&id), 70 * ONE);
    assert_eq!(w.app.try_reclaim(&id), Err(Ok(Error::NothingToReclaim)));
    assert_eq!(w.token().balance(&w.organizer), start - 50 * ONE - 20 * ONE);
    w.assert_solvent(&[id, other]);
    // Late, but the organizer has not taken it back yet: still payable.
    w.app.confirm(&other, &0, &ana, &w.code(1));
    w.assert_solvent(&[id, other]);
}

#[test]
fn rejects_bad_batches() {
    let w = World::new();
    let ana = w.payee(1);
    let token = w.sac.address();
    let open = |test: i128, deadline: u64, lines: StdVec<NewPayout>| {
        let lines = Vec::from_iter(&w.env, lines);
        w.app
            .try_open(&w.organizer, &token, &test, &deadline, &lines)
            .unwrap_err()
            .unwrap()
    };
    let line = || w.line(&ana, 1, 5 * ONE);
    assert_eq!(open(ONE, NOW, std::vec![line()]), Error::BadDeadline);
    assert_eq!(
        open(ONE, NOW + 91 * 86_400, std::vec![line()]),
        Error::BadDeadline
    );
    assert_eq!(open(ONE, NOW + WEEK, std::vec![]), Error::BadPayeeCount);
    assert_eq!(
        open(ONE, NOW + WEEK, std::vec![line(); 21]),
        Error::BadPayeeCount
    );
    assert_eq!(open(0, NOW + WEEK, std::vec![line()]), Error::BadAmount);
    assert_eq!(
        open(5 * ONE, NOW + WEEK, std::vec![line()]),
        Error::BadAmount
    );
    assert_eq!(w.token().balance(&w.app.address), 0);
}

#[test]
fn a_full_batch_opens() {
    let w = World::new();
    let lines = (1..=20).map(|i| w.line(w.payee(i), i, 5 * ONE)).collect();
    let id = w.open(lines);
    assert_eq!(w.app.payouts(&id).len(), 20);
    w.assert_solvent(&[id]);
}

#[test]
fn entries_outlive_the_deadline() {
    let w = World::new();
    let ana = w.payee(1);
    let id = w.open(std::vec![w.line(&ana, 1, 5 * ONE)]);
    let window_ledgers = (WEEK / 5) as u32;
    w.env.as_contract(&w.app.address, || {
        let storage = w.env.storage().persistent();
        assert!(storage.get_ttl(&DataKey::Batch(id)) > window_ledgers);
        assert!(storage.get_ttl(&DataKey::Payout(id, 0)) > window_ledgers);
    });
}
