// Mulmul Attendance: deletes punch photos 90 days after the punch. The punch record stays; only the photo goes.
// Called nightly by the database (private.att_run_cleanup). It checks a shared token itself, so JWT checking is off.
import { createClient } from "jsr:@supabase/supabase-js@2";

const KEEP_DAYS = 90;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: ok } = await sb.rpc("att_cleanup_ok", { p: req.headers.get("x-att-token") ?? "" });
  if (ok !== true) return json({ error: "forbidden" }, 403);

  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
  let removed = 0;
  for (let i = 0; i < 20; i++) {
    const { data, error } = await sb.from("att_punches").select("id,selfie_path")
      .not("selfie_path", "is", null).lt("at", cutoff).limit(100);
    if (error) return json({ error: error.message, removed }, 500);
    if (!data || data.length === 0) break;
    const del = await sb.storage.from("attendance").remove(data.map((r) => r.selfie_path as string));
    if (del.error) return json({ error: del.error.message, removed }, 500);
    const upd = await sb.from("att_punches").update({ selfie_path: null }).in("id", data.map((r) => r.id));
    if (upd.error) return json({ error: upd.error.message, removed }, 500);
    removed += data.length;
  }
  return json({ removed, cutoff });
});
