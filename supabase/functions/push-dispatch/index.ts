// Drains pending browser push notifications from push_outbox. This endpoint is
// called by pg_cron with a shared secret, so Supabase JWT verification is off
// for this function and the handler validates the cron secret itself.

import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.46.2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const serviceClient = () => createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const json = (body: unknown, status = 200) => Response.json(body, { status });

Deno.serve(async (req: Request) => {
  const secret = Deno.env.get("PUSH_DISPATCH_SECRET") || "";
  const supplied = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!secret || supplied !== secret) return json({ error: "Unauthorized." }, 401);

  const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY") || "";
  const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY") || "";
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "";
  if (!vapidPublic || !vapidPrivate || !vapidSubject) {
    return json({ error: "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT must be configured." }, 500);
  }

  try {
    webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  } catch (error) {
    console.error("[push-dispatch] Invalid VAPID configuration:", error?.message || error);
    return json({ error: "VAPID configuration is invalid." }, 500);
  }

  try {
    const sb = serviceClient();
    const { data: rows, error } = await sb
      .from("push_outbox")
      .select("id,subscription_id,subscription,payload")
      .eq("status", "pending")
      .order("created_at")
      .limit(50);
    if (error) return json({ error: error.message }, 500);
    if (!rows?.length) return json({ processed: 0, sent: 0, failed: 0, retried: 0 });

    let sent = 0;
    let failed = 0;
    let retried = 0;
    for (const row of rows) {
      let subscription;
      try {
        subscription = typeof row.subscription === "string"
          ? JSON.parse(row.subscription)
          : row.subscription;
        if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
          throw new Error("Invalid Web Push subscription.");
        }
      } catch {
        await sb.from("push_outbox").update({ status: "failed" }).eq("id", row.id);
        failed++;
        continue;
      }

      try {
        await webpush.sendNotification(subscription, JSON.stringify(row.payload || {}), { TTL: 300 });
        const { error: updateError } = await sb.from("push_outbox")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", row.id);
        if (updateError) throw updateError;
        sent++;
      } catch (error) {
        const statusCode = Number(error?.statusCode || 0);
        const expired = statusCode === 404 || statusCode === 410;
        const permanent = expired || (statusCode >= 400 && statusCode < 500 && statusCode !== 429);
        if (permanent) {
          await sb.from("push_outbox").update({ status: "failed" }).eq("id", row.id);
          if (expired && row.subscription_id) {
            await sb.from("push_subscriptions").delete().eq("id", row.subscription_id);
          }
          failed++;
        } else {
          // Leave transient provider failures pending so the next cron tick retries.
          console.error("[push-dispatch] Temporary delivery failure:", statusCode || error?.message || error);
          retried++;
        }
      }
    }

    return json({ processed: rows.length, sent, failed, retried });
  } catch (error) {
    console.error("[push-dispatch] Dispatch failed:", error?.message || error);
    return json({ error: "Push dispatch failed." }, 500);
  }
});
