# Pennyfirst

**Send one dollar first. The rest follows when it lands.**

Pennyfirst pays a list of people on Stellar. A Soroban contract locks the whole batch, sends every payee a small test payment, and holds the rest until that payee signs that the test arrived. If an address is wrong, you lose the test at most, not the prize.

- **Try it:** https://ryugi62.github.io/pennyfirst/ (no wallet needed, about 30 seconds)
- **Contract on testnet:** [`CCQHTB5EDME4LAPKKQNCN77CX23ZV6YOEAG3UZFEPU2N5N4BNJB4O7EZ`](https://stellar.expert/explorer/testnet/contract/CCQHTB5EDME4LAPKKQNCN77CX23ZV6YOEAG3UZFEPU2N5N4BNJB4O7EZ)

![A payout list with one person paid, one waiting to confirm and two bounced tests](docs/batch.png)

## Who it is for

People who pay prizes, grants and contributors from a spreadsheet of addresses they did not type themselves. Payments on Stellar cannot be undone, so careful organizers already send a small amount first, wait for a reply in chat, then send the rest by hand. The rules of the hackathon this was built for describe exactly that:

> The Organizer may send a small test payment first and ask you to confirm it. A prize sent to the address and memo you provided will not be sent again if it is lost.

Done by hand for twenty people, that is forty payments and twenty conversations. With Pennyfirst it is one transaction for the organizer and one click for each payee.

## How to run

You need Node 22.12 or later. There are no keys or environment variables to set, and Rust is not required.

```sh
git clone https://github.com/Ryugi62/pennyfirst
cd pennyfirst
npm install
npm run demo
```

`npm run demo` takes about a minute. It creates throwaway testnet accounts and runs the whole flow with real transactions, printing a link for each one.

| Command | What it does |
| --- | --- |
| `npm run web` | The web app at http://localhost:5173 |
| `npm test` | Tests for list parsing, address checks and a busy network |
| `cargo test` | Contract tests. Needs Rust 1.91 or later |
| `npm run cli` | The command line tool, for paying from your own list |

## What the demo shows

Four people are owed money, and three of the four addresses need something other than a plain transfer.

| Payee | Problem | What happens |
| --- | --- | --- |
| Ana | None | Gets 1, confirms, gets 299 |
| Ben | His account never added the token | The test bounces, he adds the token, the test is sent again |
| Chloe | She is paid at an exchange with a memo id | The memo id travels with the payment, and she confirms from her own wallet |
| Dan | The account does not exist | Nothing is sent. The organizer takes the 75 back after the deadline |

One recorded run on the contract above:
[open](https://stellar.expert/explorer/testnet/tx/c67627aac0b979918acac8ae16906c144820a8a99dfadee1815fe7d0c16d3321),
[Ben's retry](https://stellar.expert/explorer/testnet/tx/59475dddcf9f9586f8c775568dc385ae17e5696169e0b1dafd125cf31ac495c5),
[Ana confirms](https://stellar.expert/explorer/testnet/tx/3711add706fc7f475b639f3dc703019b04f2d6e07b56b103ea675884201dc928),
[Ben confirms](https://stellar.expert/explorer/testnet/tx/c2aa91ed67d2179ccbd71c1a15be321805f842fe7f7cad1d9298055a0ecd985b),
[Chloe confirms](https://stellar.expert/explorer/testnet/tx/fac5eaf852436c61e2c333c500f39d89ae41f0959682a89dbc511913207f7900),
[reclaim](https://stellar.expert/explorer/testnet/tx/ab1bd86bcf5f8de25dd8db9da1aaf518c34e6d78bd272b84f4e5abc9aa4211ee).

## How it works

```
open ──► test arrives ──► payee confirms ──► rest is paid
   │          │
   │          └─► payee picks another address ──► new test
   └──► test bounces ──► retry or correct ──► new test

after the deadline: whatever is unconfirmed can go back to the organizer
```

- **One bad address does not block the batch.** Each test uses `try_transfer`. A bounce is stored with the token's own error code, so the app can say "has not added this token yet" instead of "failed".
- **A stranger cannot claim a mistyped payment.** If the wrong address belongs to someone, that person can sign for it. So confirming also needs a secret code from the payee's private link. The contract stores only its SHA-256 hash.
- **A typo does not create an account.** Since Protocol 26, sending 1 XLM or more to a missing account creates it. Pennyfirst checks `exists()` first and refuses.
- **Memo ids survive.** A contract call cannot carry a memo. The id travels inside an `M...` address instead (CAP-67). Some exchanges may not read it, and the test payment is how the payee finds out while the rest is still safe.
- **Payees sign for a destination.** `confirm` names the address, and the call fails if the stored one differs.
- **Organizers cannot pull back early.** Reclaiming works only after the deadline. Before it, they can correct an address only if its test bounced.

### Contract

| Function | Who signs | Effect |
| --- | --- | --- |
| `open` | Organizer | Locks the total and sends the tests |
| `confirm` | Payee, with code | Sends the rest |
| `repoint` | Payee, with code | Changes the destination and sends a new test from the payee's amount |
| `retry` | Anyone | Sends a bounced test again to the same address |
| `amend` | Organizer | Corrects a payee whose test bounced |
| `reclaim` | Organizer | After the deadline, returns what nobody confirmed |
| `batch`, `payouts` | Nobody | Read the state |

A batch holds up to 20 payees and stays open for up to 90 days. A [full batch of 20](https://stellar.expert/explorer/testnet/tx/85ebdce1021862c7baa6e55c1b7c76623c40d465df97911466d87bb34e91fa8f) with a one-day deadline cost 1.19 XLM in fees on testnet, nearly all of it storage rent. Longer deadlines cost more.

### Where things are

```
contracts/pennyfirst/   The contract and its tests
src/                    Shared by the web app and the command line
cli/                    Command line tool and demo
web/                    Web app, no framework
wasm/                   The deployed build
scripts/deploy.sh       Build, deploy, record the contract id
```

## Pay from your own list

`payouts.csv` has one payee per line: name, address, amount, then an optional memo id and the wallet that confirms.

```
Ana, GABC..., 300
Chloe, GEXCHANGE..., 125, 4815162342, GWALLET...
```

```sh
npm run cli -- check payouts.csv --token USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
STELLAR_SECRET=S... npm run cli -- open payouts.csv --token XLM --days 7
```

`check` moves no money. It reports missing accounts, missing or unauthorized trustlines, limits that are too low, exchange addresses without a memo id, payments to the token's issuer (which destroy the money), and tokens the issuer can claw back.

## What is not done

- It is not audited and runs on testnet only.
- The web app does not connect to a wallet. It uses throwaway keys kept in the browser. The command line signs with a testnet key you supply.
- For exchange deposits, confirmation is the payee's word. The chain shows the money reached the exchange, not that the exchange credited it.
- Names and private links live in the organizer's browser or in the file the command line writes. If they are lost, the money returns to the organizer after the deadline.
- An organizer cannot fix a wrong address whose test was delivered. They wait for the deadline and take the rest back.
- An issuer that enabled clawback can still claw tokens back from the contract. `check` warns about this for the payee's account.

## License

MIT
