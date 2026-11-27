// Mulmul Attendance: HR / admins add a store staff member by email. The person gets an invite email, sets a password
// and can use Attendance only. Their Mulmul Threads profile stays inactive, so Threads shows them nothing.
// Checks the caller's sign-in itself (so verify_jwt is off).
import { createClient } from "jsr:@supabase/supabase-js@2";

const SITE = "https://attendance.mulmul.co/";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const cors = {
  "Access-Control-Allow-Origin": "https://attendance.mulmul.co",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const uuid = (v: unknown) => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u?.user) return j({ error: "Please sign in again" }, 401);
    // Ask the database, as the caller, whether they are HR or an admin.
    const asCaller = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: me } = await asCaller.rpc("att_me");
    if (!me?.is_admin) return j({ error: "Only HR or an admin can add people" }, 403);

    const b = await req.json();
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return j({ error: "Enter a valid email address" }, 400);
    const full_name = String(b.full_name ?? "").trim().slice(0, 120);
    if (!full_name) return j({ error: "Enter the person's name" }, 400);
    const role = ["staff", "manager", "hr"].includes(b.role) ? b.role : "staff";
    const wo = Number.isInteger(b.weekly_off) && b.weekly_off >= 0 && b.weekly_off <= 6 ? b.weekly_off : null;
    const emp = {
      emp_code: String(b.emp_code ?? "").trim().slice(0, 40) || null, store_id: uuid(b.store_id), shift_id: uuid(b.shift_id),
      role, weekly_off: wo, joined_on: /^\d{4}-\d{2}-\d{2}$/.test(b.joined_on ?? "") ? b.joined_on : null, active: true,
    };

    const { data: existing } = await admin.from("profiles").select("id, active, joined_at").eq("email", email).maybeSingle();
    const { data: onRoster } = existing ? await admin.from("att_employees").select("user_id, att_only").eq("user_id", existing.id).maybeSingle() : { data: null };

    // Someone who already uses Threads: just put them on the roster. Nothing about their Threads access changes.
    if (existing && existing.active) {
      const up = await admin.from("att_employees").upsert({ user_id: existing.id, ...emp }, { onConflict: "user_id" });
      if (up.error) return j({ error: up.error.message }, 500);
      return j({ existing: true, emailed: false, link: null });
    }
    if (existing && existing.joined_at && onRoster) return j({ error: "This person is already on the roster. Edit them in the list instead." }, 409);

    const meta = { data: { full_name, att_only: true }, redirectTo: SITE };
    let uid: string | null = existing?.id ?? null;
    let emailed = false; let link: string | null = null; let mailError: string | null = null;
    if (!uid) {
      const r = await admin.auth.admin.inviteUserByEmail(email, meta);
      if (!r.error && r.data?.user) { uid = r.data.user.id; emailed = true; } else mailError = r.error?.message ?? "Email could not be sent";
    } else {
      const r = await admin.auth.resetPasswordForEmail(email, { redirectTo: SITE });
      if (!r.error) emailed = true; else mailError = r.error.message;
    }
    if (!emailed) {
      // Email service unavailable: make a one-time link HR can send themselves.
      let g = await admin.auth.admin.generateLink({ type: "invite", email, options: meta });
      if (g.error) g = await admin.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo: SITE } });
      if (g.error || !g.data?.properties?.action_link) return j({ error: "Could not create the invite: " + (g.error?.message ?? mailError ?? "unknown error") }, 500);
      link = g.data.properties.action_link; uid = g.data.user?.id ?? uid;
    }
    if (!uid) {
      const { data: p } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();
      uid = p?.id ?? null;
    }
    if (!uid) return j({ error: "Invite created but the profile was not found" }, 500);

    // Attendance only: no Threads access, and no "new sign-up needs approval" alert for the Threads admins.
    const pr = await admin.from("profiles").update({ active: false, full_name, invited_at: new Date().toISOString(), joined_at: null }).eq("id", uid);
    if (pr.error) return j({ error: pr.error.message }, 500);
    await admin.from("notifications").delete().eq("kind", "approval").eq("body", email);
    const up = await admin.from("att_employees").upsert({ user_id: uid, ...emp, att_only: true }, { onConflict: "user_id" });
    if (up.error) return j({ error: up.error.message }, 500);
    await admin.from("audit_log").insert({ actor_id: u.user.id, action: "ATT_INVITE", entity: "att_employees", entity_id: uid, detail: { email, role, full_name, emailed } });
    return j({ existing: false, emailed, link, mail_error: emailed ? null : mailError });
  } catch (e) {
    console.error(e);
    return j({ error: String(e).slice(0, 300) }, 500);
  }
});
