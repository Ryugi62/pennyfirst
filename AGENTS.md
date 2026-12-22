# Working on Pennyfirst

## Run

- `npm install`, then `npm run demo`: the full flow on testnet in about a minute. No keys or environment variables.
- `npm run web`: the web app at http://localhost:5173.

## Check a change

- `npm test` and `npm run build` for TypeScript.
- `cargo test`, `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check` for the contract.
- After changing the contract, run `scripts/deploy.sh <stellar-cli identity>`. It needs Stellar CLI 30 and updates `wasm/` and `deployments/testnet.json`. The apps read the contract id from there.

## Rules the contract must keep

- The contract's token balance equals the sum of `amount - sent` over payouts that are bounced or testing. Tests check this with `assert_solvent`.
- A payee who cannot receive must never make `open` fail.
- No path moves an unconfirmed remainder to anyone but the organizer, and only after the deadline.
- Error comments in `error.rs` are shown to people. Write them as sentences.
