#![no_std]
//! BountyEscrow Agent — Soroban escrow for AI-agent bounties.
//!
//! Flow:
//! 1. Poster calls `create_bounty`, locking `amount` of `token`
//!    (native XLM via its Stellar Asset Contract in the demo) in this
//!    contract for a named `agent`, with a `deadline` (unix seconds).
//! 2. Agent calls `submit` with the SHA-256 of the deliverable
//!    (`BytesN<32>`), anchoring proof of delivery on-chain.
//! 3. Poster calls `approve` -> funds release to the agent.
//!    Poster calls `reject` -> funds refund to the poster.
//!    Deadline passes with no approval -> anyone may call
//!    `refund_expired` -> funds refund to the poster.
//!
//! Every state-changing entry point that moves money on someone's
//! behalf requires that party's auth (`require_auth`) and checks the
//! caller matches the bounty's poster/agent. `refund_expired` is
//! permissionless because funds can only ever go back to the poster.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[contracttype]
pub enum Status {
    Open = 0,
    Submitted = 1,
    Released = 2,
    Refunded = 3,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct Bounty {
    pub poster: Address,
    pub agent: Address,
    pub token: Address,
    pub amount: i128,
    pub deadline: u64,
    pub status: Status,
    pub deliverable_hash: Option<BytesN<32>>,
}

#[contracttype]
enum DataKey {
    NextId,
    Bounty(u64),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    InvalidAmount = 2,
    DeadlineInPast = 3,
    DeadlinePassed = 4,
    DeadlineNotReached = 5,
    WrongStatus = 6,
    NotPoster = 7,
    NotAgent = 8,
    SameParty = 9,
}

#[contractevent]
pub struct BountyCreated {
    #[topic]
    pub id: u64,
    #[topic]
    pub poster: Address,
    #[topic]
    pub agent: Address,
    pub amount: i128,
    pub deadline: u64,
}

#[contractevent]
pub struct DeliverableSubmitted {
    #[topic]
    pub id: u64,
    #[topic]
    pub agent: Address,
    pub deliverable_hash: BytesN<32>,
}

#[contractevent]
pub struct BountyReleased {
    #[topic]
    pub id: u64,
    #[topic]
    pub agent: Address,
    pub amount: i128,
}

#[contractevent]
pub struct BountyRefunded {
    #[topic]
    pub id: u64,
    #[topic]
    pub poster: Address,
    pub amount: i128,
}

#[contract]
pub struct BountyEscrow;

#[contractimpl]
impl BountyEscrow {
    /// Lock `amount` of `token` from `poster` for `agent` until
    /// `deadline` (unix seconds). Returns the new bounty id.
    pub fn create_bounty(
        env: Env,
        poster: Address,
        agent: Address,
        token: Address,
        amount: i128,
        deadline: u64,
    ) -> Result<u64, Error> {
        poster.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if poster == agent {
            return Err(Error::SameParty);
        }
        if deadline <= env.ledger().timestamp() {
            return Err(Error::DeadlineInPast);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(0);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));

        // Pull the funds into escrow first; if the transfer fails the
        // whole invocation reverts and no bounty is recorded.
        token::Client::new(&env, &token).transfer(
            &poster,
            &env.current_contract_address(),
            &amount,
        );

        let bounty = Bounty {
            poster: poster.clone(),
            agent: agent.clone(),
            token,
            amount,
            deadline,
            status: Status::Open,
            deliverable_hash: None,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Bounty(id), &bounty);

        BountyCreated {
            id,
            poster,
            agent,
            amount,
            deadline,
        }
        .publish(&env);
        Ok(id)
    }

    /// Agent anchors the deliverable hash. Only the named agent, only
    /// while Open and before the deadline.
    pub fn submit(
        env: Env,
        id: u64,
        agent: Address,
        deliverable_hash: BytesN<32>,
    ) -> Result<(), Error> {
        agent.require_auth();
        let mut bounty = Self::load(&env, id)?;
        if bounty.agent != agent {
            return Err(Error::NotAgent);
        }
        if bounty.status != Status::Open {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() > bounty.deadline {
            return Err(Error::DeadlinePassed);
        }
        bounty.status = Status::Submitted;
        bounty.deliverable_hash = Some(deliverable_hash.clone());
        Self::save(&env, id, &bounty);
        DeliverableSubmitted {
            id,
            agent,
            deliverable_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Poster approves a submitted deliverable -> pay the agent.
    pub fn approve(env: Env, id: u64, poster: Address) -> Result<(), Error> {
        poster.require_auth();
        let mut bounty = Self::load(&env, id)?;
        if bounty.poster != poster {
            return Err(Error::NotPoster);
        }
        if bounty.status != Status::Submitted {
            return Err(Error::WrongStatus);
        }
        bounty.status = Status::Released;
        Self::save(&env, id, &bounty);
        token::Client::new(&env, &bounty.token).transfer(
            &env.current_contract_address(),
            &bounty.agent,
            &bounty.amount,
        );
        BountyReleased {
            id,
            agent: bounty.agent.clone(),
            amount: bounty.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Poster rejects (before or after submission) -> refund poster.
    pub fn reject(env: Env, id: u64, poster: Address) -> Result<(), Error> {
        poster.require_auth();
        let mut bounty = Self::load(&env, id)?;
        if bounty.poster != poster {
            return Err(Error::NotPoster);
        }
        if bounty.status != Status::Open && bounty.status != Status::Submitted {
            return Err(Error::WrongStatus);
        }
        Self::refund(&env, id, &mut bounty)
    }

    /// Deadline passed without approval -> refund poster. Callable by
    /// anyone; funds can only go to the poster.
    pub fn refund_expired(env: Env, id: u64) -> Result<(), Error> {
        let mut bounty = Self::load(&env, id)?;
        if bounty.status != Status::Open && bounty.status != Status::Submitted {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() <= bounty.deadline {
            return Err(Error::DeadlineNotReached);
        }
        Self::refund(&env, id, &mut bounty)
    }

    pub fn get_bounty(env: Env, id: u64) -> Result<Bounty, Error> {
        Self::load(&env, id)
    }

    pub fn bounty_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(0)
    }
}

impl BountyEscrow {
    fn load(env: &Env, id: u64) -> Result<Bounty, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Bounty(id))
            .ok_or(Error::NotFound)
    }

    fn save(env: &Env, id: u64, bounty: &Bounty) {
        env.storage()
            .persistent()
            .set(&DataKey::Bounty(id), bounty);
    }

    fn refund(env: &Env, id: u64, bounty: &mut Bounty) -> Result<(), Error> {
        bounty.status = Status::Refunded;
        Self::save(env, id, bounty);
        token::Client::new(env, &bounty.token).transfer(
            &env.current_contract_address(),
            &bounty.poster,
            &bounty.amount,
        );
        BountyRefunded {
            id,
            poster: bounty.poster.clone(),
            amount: bounty.amount,
        }
        .publish(env);
        Ok(())
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger as _};
    use soroban_sdk::token::{Client as TokenClient, StellarAssetClient};

    const AMOUNT: i128 = 25_0000000; // 25 XLM in stroops

    struct Fixture {
        env: Env,
        client: BountyEscrowClient<'static>,
        token: Address,
        poster: Address,
        agent: Address,
        deadline: u64,
    }

    fn setup() -> Fixture {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_700_000_000);
        let contract_id = env.register(BountyEscrow, ());
        let client = BountyEscrowClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(admin);
        let token = sac.address();
        let poster = Address::generate(&env);
        let agent = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&poster, &(100_0000000));

        Fixture {
            env,
            client,
            token,
            poster,
            agent,
            deadline: 1_700_000_000 + 3600,
        }
    }

    fn balance(f: &Fixture, who: &Address) -> i128 {
        TokenClient::new(&f.env, &f.token).balance(who)
    }

    #[test]
    fn release_path_pays_agent_on_approval() {
        let f = setup();
        let id = f.client.create_bounty(
            &f.poster,
            &f.agent,
            &f.token,
            &AMOUNT,
            &f.deadline,
        );
        assert_eq!(id, 0);
        assert_eq!(balance(&f, &f.poster), 100_0000000 - AMOUNT);
        assert_eq!(f.client.get_bounty(&id).status, Status::Open);

        let hash = BytesN::from_array(&f.env, &[7u8; 32]);
        f.client.submit(&id, &f.agent, &hash);
        let b = f.client.get_bounty(&id);
        assert_eq!(b.status, Status::Submitted);
        assert_eq!(b.deliverable_hash, Some(hash));

        f.client.approve(&id, &f.poster);
        assert_eq!(f.client.get_bounty(&id).status, Status::Released);
        assert_eq!(balance(&f, &f.agent), AMOUNT);
        assert_eq!(balance(&f, &f.poster), 100_0000000 - AMOUNT);
    }

    #[test]
    fn refund_path_on_reject() {
        let f = setup();
        let id = f.client.create_bounty(
            &f.poster,
            &f.agent,
            &f.token,
            &AMOUNT,
            &f.deadline,
        );
        let hash = BytesN::from_array(&f.env, &[9u8; 32]);
        f.client.submit(&id, &f.agent, &hash);
        f.client.reject(&id, &f.poster);
        assert_eq!(f.client.get_bounty(&id).status, Status::Refunded);
        assert_eq!(balance(&f, &f.poster), 100_0000000);
        assert_eq!(balance(&f, &f.agent), 0);
    }

    #[test]
    fn refund_path_after_deadline() {
        let f = setup();
        let id = f.client.create_bounty(
            &f.poster,
            &f.agent,
            &f.token,
            &AMOUNT,
            &f.deadline,
        );
        // Too early: must fail.
        assert_eq!(
            f.client.try_refund_expired(&id),
            Err(Ok(Error::DeadlineNotReached))
        );
        f.env.ledger().set_timestamp(f.deadline + 1);
        f.client.refund_expired(&id);
        assert_eq!(f.client.get_bounty(&id).status, Status::Refunded);
        assert_eq!(balance(&f, &f.poster), 100_0000000);
    }

    #[test]
    fn unauthorized_callers_are_rejected() {
        let f = setup();
        let stranger = Address::generate(&f.env);
        let id = f.client.create_bounty(
            &f.poster,
            &f.agent,
            &f.token,
            &AMOUNT,
            &f.deadline,
        );
        let hash = BytesN::from_array(&f.env, &[3u8; 32]);
        // Stranger cannot submit as the agent.
        assert_eq!(
            f.client.try_submit(&id, &stranger, &hash),
            Err(Ok(Error::NotAgent))
        );
        f.client.submit(&id, &f.agent, &hash);
        // Agent/stranger cannot approve or reject as the poster.
        assert_eq!(
            f.client.try_approve(&id, &f.agent),
            Err(Ok(Error::NotPoster))
        );
        assert_eq!(
            f.client.try_approve(&id, &stranger),
            Err(Ok(Error::NotPoster))
        );
        assert_eq!(
            f.client.try_reject(&id, &stranger),
            Err(Ok(Error::NotPoster))
        );
        // Funds untouched.
        assert_eq!(balance(&f, &f.agent), 0);
        assert_eq!(f.client.get_bounty(&id).status, Status::Submitted);
    }

    #[test]
    fn double_spend_and_bad_inputs_are_rejected() {
        let f = setup();
        // Zero amount / past deadline.
        assert_eq!(
            f.client
                .try_create_bounty(&f.poster, &f.agent, &f.token, &0, &f.deadline),
            Err(Ok(Error::InvalidAmount))
        );
        assert_eq!(
            f.client.try_create_bounty(
                &f.poster,
                &f.agent,
                &f.token,
                &AMOUNT,
                &(f.deadline - 7200)
            ),
            Err(Ok(Error::DeadlineInPast))
        );
        let id = f.client.create_bounty(
            &f.poster,
            &f.agent,
            &f.token,
            &AMOUNT,
            &f.deadline,
        );
        // Approve before submission fails.
        assert_eq!(
            f.client.try_approve(&id, &f.poster),
            Err(Ok(Error::WrongStatus))
        );
        let hash = BytesN::from_array(&f.env, &[5u8; 32]);
        f.client.submit(&id, &f.agent, &hash);
        f.client.approve(&id, &f.poster);
        // Second approve / late reject / late refund all fail.
        assert_eq!(
            f.client.try_approve(&id, &f.poster),
            Err(Ok(Error::WrongStatus))
        );
        assert_eq!(
            f.client.try_reject(&id, &f.poster),
            Err(Ok(Error::WrongStatus))
        );
        f.env.ledger().set_timestamp(f.deadline + 1);
        assert_eq!(
            f.client.try_refund_expired(&id),
            Err(Ok(Error::WrongStatus))
        );
        assert_eq!(balance(&f, &f.agent), AMOUNT);
    }
}
