use soroban_sdk::{contractevent, Address, String};

#[contractevent]
pub struct Opened {
    #[topic]
    pub batch: u64,
    #[topic]
    pub organizer: Address,
    pub token: Address,
    pub total: i128,
    pub deadline: u64,
}

#[contractevent]
pub struct TestSent {
    #[topic]
    pub batch: u64,
    #[topic]
    pub index: u32,
    pub to: String,
    pub amount: i128,
}

#[contractevent]
pub struct TestBounced {
    #[topic]
    pub batch: u64,
    #[topic]
    pub index: u32,
    pub to: String,
    pub reason: u32,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub batch: u64,
    #[topic]
    pub index: u32,
    pub to: String,
    pub amount: i128,
}

#[contractevent]
pub struct Reclaimed {
    #[topic]
    pub batch: u64,
    pub amount: i128,
}
