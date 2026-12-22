#!/usr/bin/env bash
# Builds the contract, deploys it to testnet and records it in deployments/testnet.json.
# Usage: scripts/deploy.sh <stellar-cli identity>
set -euo pipefail
cd "$(dirname "$0")/.."

stellar contract build --out-dir wasm
log=$(mktemp)
id=$(stellar contract deploy --wasm wasm/pennyfirst.wasm --source "$1" --network testnet 2> >(tee "$log" >&2))
# Organizers pay rent for their own batches. The deployer pays it for the code: 90 days.
stellar contract extend --wasm wasm/pennyfirst.wasm --ledgers-to-extend 1555200 --source "$1" --network testnet
hash=$(shasum -a 256 wasm/pennyfirst.wasm | cut -d' ' -f1)
tx=$(grep -oE 'tx/[0-9a-f]{64}' "$log" | tail -1 | cut -d/ -f2)
printf '{\n  "contractId": "%s",\n  "wasmHash": "%s",\n  "deployTx": "%s"\n}\n' \
  "$id" "$hash" "$tx" > deployments/testnet.json
