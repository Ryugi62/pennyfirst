import { addressKind, withMemoId } from "./address.ts";
import { toUnits } from "./amount.ts";

export interface Line {
  name: string;
  to: string;
  confirmer: string;
  amount: bigint;
}

export interface ParsedList {
  lines: Line[];
  errors: { row: number; message: string }[];
}

export const LIST_FORMAT = "name, address, amount, memo id (optional), confirming wallet (optional)";

/**
 * Reads an organizer's list. The memo id and the confirming wallet are for
 * payees who are paid at an exchange: the exchange cannot sign for them.
 */
export function parseList(text: string): ParsedList {
  const lines: Line[] = [];
  const errors: ParsedList["errors"] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim() || raw.trim().startsWith("#")) return;
    const cells = raw.split(",").map((cell) => cell.trim());
    if (i === 0 && cells[1]?.toLowerCase() === "address") return;
    try {
      lines.push(parseLine(cells));
    } catch (error) {
      errors.push({ row: i + 1, message: (error as Error).message });
    }
  });
  return { lines, errors };
}

function parseLine([name, address, amount, memoId, wallet]: string[]): Line {
  if (!name || !address || !amount) throw new Error(`Expected: ${LIST_FORMAT}`);
  const kind = addressKind(address);
  if (!kind) {
    throw new Error(
      address.startsWith("S")
        ? "That is a secret key. Never share it; use the address that starts with G."
        : `${name}'s address is not valid. A character is probably missing or mistyped.`,
    );
  }
  if (memoId && kind !== "account") throw new Error("A memo id goes with an address that starts with G.");
  if (memoId && !/^\d{1,20}$/.test(memoId)) {
    throw new Error("Only numeric memo ids can travel with a contract payment.");
  }
  const to = memoId ? withMemoId(address, memoId) : address;
  if (addressKind(to) === "muxed" && !wallet) {
    throw new Error(`${name} is paid at a shared address, so add a wallet ${name} can sign with.`);
  }
  const confirmer = wallet || address;
  const confirmerKind = addressKind(confirmer);
  if (confirmerKind !== "account" && confirmerKind !== "contract") {
    throw new Error(`${name}'s confirming wallet is not a valid address.`);
  }
  return { name, to, confirmer, amount: toUnits(amount) };
}
