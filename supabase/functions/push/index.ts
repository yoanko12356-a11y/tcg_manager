// Supabase Edge Function "push": sends the phone / PC notifications queued by supabase/007_push.sql.
// Deploy it under the name "push" with "Verify JWT" turned OFF (the database wakes it without a
// login). It needs no settings: SUPABASE_URL and the service role key are provided by Supabase.
//   POST {"type":"key"} → {"publicKey": "..."}   the public signing key browsers subscribe with
//   POST {"type":"run"} → sends what is waiting   (called by the database; harmless to call again)
// The signing keys (VAPID) are made on first use and kept in public.push_config, which only this
// function can read.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

// Shown to push services as the sender's contact; the site itself, not anyone's address.
const SUBJECT = "https://yoanko12356-a11y.github.io/tcg_manager/";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

type Keys = { public_key: string; private_key: string };
let cached: Keys | null = null;
async function vapidKeys(): Promise<Keys> {
  if (cached) return cached;
  const read = () => db.from("push_config").select("public_key, private_key").eq("id", 1).maybeSingle();
  let { data, error } = await read();
  if (error) throw error;
  if (!data) {
    const k = webpush.generateVAPIDKeys();
    // If two runs start at once, the first insert wins and both read the same keys back.
    const ins = await db.from("push_config").upsert({ id: 1, public_key: k.publicKey, private_key: k.privateKey },
      { onConflict: "id", ignoreDuplicates: true });
    if (ins.error) throw ins.error;
    ({ data, error } = await read());
    if (error || !data) throw error ?? new Error("push_config is empty");
  }
  cached = data as Keys;
  return cached;
}

type Job = { id: number; user_id: string; payload: Record<string, unknown> };
type Sub = { endpoint: string; user_id: string; p256dh: string; auth: string };

async function run() {
  const keys = await vapidKeys();
  webpush.setVapidDetails(SUBJECT, keys.public_key, keys.private_key);
  let sent = 0, failed = 0, removed = 0;
  for (let round = 0; round < 10; round++) {
    const { data: jobs, error } = await db.rpc("tcg_push_claim", { max_jobs: 100 });
    if (error) throw error;
    if (!jobs || !jobs.length) break;
    const users = [...new Set((jobs as Job[]).map((j) => j.user_id))];
    const { data: subs, error: subError } = await db.from("push_subscriptions")
      .select("endpoint, user_id, p256dh, auth").in("user_id", users);
    if (subError) throw subError;
    const gone = new Set<string>();
    await Promise.all((jobs as Job[]).flatMap((job) =>
      ((subs ?? []) as Sub[]).filter((s) => s.user_id === job.user_id).map(async (s) => {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            JSON.stringify(job.payload),
            { TTL: 60 * 60 * 24, urgency: "high" },
          );
          sent++;
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          // 404 / 410: the browser dropped this address (notifications turned off, app removed).
          if (status === 404 || status === 410) gone.add(s.endpoint); else failed++;
        }
      })
    ));
    if (gone.size) {
      const del = await db.from("push_subscriptions").delete().in("endpoint", [...gone]);
      if (!del.error) removed += gone.size;
    }
  }
  return { sent, failed, removed };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    if (body && body.type === "key") return json({ publicKey: (await vapidKeys()).public_key });
    return json(await run());
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
