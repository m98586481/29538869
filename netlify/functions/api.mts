import type { Config, Context } from "@netlify/functions";
import { eq, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import { ads, payments, users } from "../../db/schema.js";
import { actions } from "../../server/actions.js";
import { type User, currentUser, login, logout } from "../../server/auth.js";
import { readImage } from "../../server/images.js";
import { publicAds, stateFor } from "../../server/state.js";
import { type Body, Refused } from "../../server/util.js";

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** Ads are public. Receipts and ID photos are only for their owner, the region's manager and the admin. */
async function mayView(me: User | undefined, key: string) {
  if ((await db.select({ id: ads.id }).from(ads).where(eq(ads.img, key)).limit(1)).length) return true;
  if (!me) return false;
  const [pay] = await db.select({ userId: payments.userId, dist: payments.dist }).from(payments).where(eq(payments.img, key));
  if (pay) return me.role === "admin" || pay.userId === me.id || (me.role === "manager" && pay.dist === me.dist);
  const [owner] = await db.select({ role: users.role, dist: users.dist }).from(users)
    .where(or(eq(users.idImg, key), eq(users.guarantorImg, key)));
  return !!owner && (me.role === "admin" || (me.role === "manager" && owner.role === "user" && owner.dist === me.dist));
}

async function handle(req: Request, context: Context): Promise<Response> {
  const { action, key } = context.params;

  if (req.method === "GET") {
    if (key) {
      const image = (await mayView(await currentUser(context), key)) ? await readImage(key) : null;
      if (!image) return new Response("Not found", { status: 404 });
      return new Response(image, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" } });
    }
    if (action === "ads") return json({ ads: await publicAds() });
    if (action === "state") {
      const me = await currentUser(context);
      return me ? json(await stateFor(me)) : json({ error: "سجل الدخول أولاً" }, 401);
    }
    return json({ error: "غير موجود" }, 404);
  }

  if (req.method !== "POST" || key) return json({ error: "غير مسموح" }, 405);
  // Other sites can't send this content type without permission, which blocks forged requests.
  if (!req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "طلب غير صالح" }, 415);
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body || typeof body !== "object") return json({ error: "طلب غير صالح" }, 400);

  if (action === "login") return json(await stateFor(await login(body, context)));
  if (action === "logout") {
    await logout(context);
    return json({ ok: true });
  }
  const me = await currentUser(context);
  if (!me) return json({ error: "انتهت الجلسة، سجل الدخول من جديد" }, 401);
  if (!Object.hasOwn(actions, action)) return json({ error: "غير موجود" }, 404);
  const result = await actions[action](me, body, context);
  return json({ ok: true, ...result });
}

export default async (req: Request, context: Context) => {
  try {
    return await handle(req, context);
  } catch (e) {
    if (e instanceof Refused) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "حدث خطأ في الخادم، حاول مرة أخرى" }, 500);
  }
};

export const config: Config = { path: ["/api/:action", "/api/image/:key"] };
