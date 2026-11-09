// Payment webhook — public endpoint (no caller JWT). Trust is established by
// verifying the gateway's HMAC signature BEFORE doing anything else, then
// re-confirming via the gateway's verify API as a secondary check.
//
// Configure the gateway webhook URL in each provider's dashboard as:
//   https://<project>.functions.supabase.co/payment-webhook?gateway=paystack
//   https://<project>.functions.supabase.co/payment-webhook?gateway=flutterwave
//
// Secrets: PAYSTACK_SECRET_KEY, FLW_SECRET_KEY

import { serviceClient } from "../_shared/supabase.ts";

// ── HMAC helpers ─────────────────────────────────────────────
async function hmacSha512(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-512" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, "0")).join("");
}

// Timing-safe string comparison to prevent timing attacks.
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ── Paystack HMAC-SHA512 signature verification ───────────────
// Paystack sends X-Paystack-Signature: HMAC-SHA512(raw_body, secret_key)
async function verifyPaystackSignature(rawBody: string, sigHeader: string | null): Promise<boolean> {
  const secret = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!secret || !sigHeader) return false;
  const expected = await hmacSha512(secret, rawBody);
  return safeEqual(sigHeader, expected);
}

// ── Flutterwave HMAC-SHA256 signature verification ────────────
// Flutterwave sends verif-hash header equal to HMAC-SHA256(raw_body, secret_key)
// (older integrations use a plain secret hash — both supported here)
async function verifyFlutterwaveSignature(rawBody: string, hashHeader: string | null): Promise<boolean> {
  const secret = Deno.env.get("FLW_SECRET_HASH") || Deno.env.get("FLW_SECRET_KEY");
  if (!secret || !hashHeader) return false;
  // Try HMAC-SHA256 first, fall back to plain comparison for legacy setups
  const expected = await hmacSha256(secret, rawBody);
  return safeEqual(hashHeader, expected) || safeEqual(hashHeader, secret);
}

// ── Secondary verify via gateway API ─────────────────────────
async function verifyPaystackTx(reference: string): Promise<boolean> {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
    headers: { Authorization: `Bearer ${Deno.env.get("PAYSTACK_SECRET_KEY")}` }
  });
  const j = await res.json();
  return res.ok && j.data && j.data.status === "success";
}

async function verifyFlutterwaveTx(id: string | number): Promise<boolean> {
  const res = await fetch(`https://api.flutterwave.com/v3/transactions/${id}/verify`, {
    headers: { Authorization: `Bearer ${Deno.env.get("FLW_SECRET_KEY")}`, "Content-Type": "application/json" }
  });
  const j = await res.json();
  return res.ok && j.data && (j.data.status === "successful" || j.data.status === "completed");
}

// ── Main handler ──────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  try {
    const gateway = new URL(req.url).searchParams.get("gateway") || "";

    // Read raw body once — needed for HMAC verification AND JSON parsing.
    const rawBody = await req.text();
    let body: Record<string, any> = {};
    try { body = JSON.parse(rawBody); } catch { /* non-JSON body is fine for signature checks */ }

    const sb = serviceClient();
    let reference: string | null = null;
    let verified = false;

    if (gateway === "paystack") {
      // Step 1: verify Paystack's HMAC-SHA512 signature (primary trust gate).
      const sig = req.headers.get("x-paystack-signature");
      if (!await verifyPaystackSignature(rawBody, sig)) {
        return new Response(JSON.stringify({ error: "Invalid signature." }),
          { status: 401, headers: { "Content-Type": "application/json" } });
      }
      // Step 2: confirm the transaction actually succeeded via Paystack API.
      reference = body?.data?.reference || null;
      if (reference) verified = await verifyPaystackTx(reference);

    } else if (gateway === "flutterwave") {
      // Step 1: verify Flutterwave's hash header (primary trust gate).
      const hash = req.headers.get("verif-hash");
      if (!await verifyFlutterwaveSignature(rawBody, hash)) {
        return new Response(JSON.stringify({ error: "Invalid signature." }),
          { status: 401, headers: { "Content-Type": "application/json" } });
      }
      // Step 2: confirm via Flutterwave API.
      reference = body?.data?.tx_ref || null;
      const txId = body?.data?.id || null;
      if (reference && txId) verified = await verifyFlutterwaveTx(txId);

    } else {
      return new Response(JSON.stringify({ error: "Unknown gateway." }),
        { status: 400, headers: { "Content-Type": "application/json" } });
    }

    if (!verified || !reference) {
      // Signature passed but not a successful payment event — acknowledge so
      // the gateway stops retrying.
      return new Response(JSON.stringify({ ok: true, verified: false }),
        { headers: { "Content-Type": "application/json" } });
    }

    const { error } = await sb.rpc("confirm_payment", { p_reference: reference });
    if (error) return new Response(JSON.stringify({ error: error.message }),
      { status: 500, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ ok: true, verified: true, reference }),
      { headers: { "Content-Type": "application/json" } });

  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message || "Webhook failed." }),
      { status: 500, headers: { "Content-Type": "application/json" } });
  }
});
