// How deliveries are signed. "stripe" follows Stripe's documented scheme: the header
// Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<payload>" with the secret>.
// Any other provider: pass your own function that returns the signing headers.
import { createHmac } from "node:crypto";
import type { Signer, WebhookConfig } from "../core/types.js";

export const stripeSigner: Signer = ({ payload, secret, timestamp }) => ({
  "Stripe-Signature": `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`,
});

export function signerFor(wh: WebhookConfig): Signer {
  return typeof wh.signer === "function" ? wh.signer : stripeSigner;
}

/** Seconds a signature stays valid: the configured value, 300 for Stripe, none for custom signers. */
export function toleranceFor(wh: WebhookConfig): number | undefined {
  if (wh.toleranceSec !== undefined) return wh.toleranceSec;
  return typeof wh.signer === "function" ? undefined : 300;
}
