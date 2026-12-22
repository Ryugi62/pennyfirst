/** Stellar assets have seven decimals. All amounts inside the app are bigints. */
const DECIMALS = 7;
const UNIT = 10n ** BigInt(DECIMALS);

export function toUnits(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) throw new Error(`"${text}" is not an amount with up to 7 decimals`);
  return BigInt(match[1]!) * UNIT + BigInt((match[2] ?? "").padEnd(DECIMALS, "0"));
}

export function fromUnits(units: bigint): string {
  const fraction = (units % UNIT).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${units / UNIT}${fraction ? `.${fraction}` : ""}`;
}
