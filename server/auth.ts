import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { Context } from "@netlify/functions";
import { db } from "../db/index.js";
import { loginAttempts, sessions, users } from "../db/schema.js";
import { type Body, Refused, checkPin, hashPin, newToken, phoneOf, pinOf, sameSecret, sha256 } from "./util.js";

export type User = typeof users.$inferSelect;

const COOKIE = "tehama_session";
const DAYS = 30;

/** Counts the attempt before the PIN is checked, so parallel guesses can't slip past the limit. */
export async function countAttempt(key: string, limit: number) {
  const now = new Date();
  const resetAt = new Date(now.getTime() + 60 * 60 * 1000);
  const [row] = await db.insert(loginAttempts).values({ key, count: 1, resetAt }).onConflictDoUpdate({
    target: loginAttempts.key,
    set: {
      count: sql`case when ${loginAttempts.resetAt} < now() then 1 else ${loginAttempts.count} + 1 end`,
      resetAt: sql`case when ${loginAttempts.resetAt} < now() then excluded.reset_at else ${loginAttempts.resetAt} end`,
    },
  }).returning();
  if (row.count > limit) throw new Refused("محاولات كثيرة، انتظر ساعة ثم حاول مرة أخرى", 429);
}

export const clearAttempts = (key: string) => db.delete(loginAttempts).where(eq(loginAttempts.key, key));

/** Creates the admin account from the project's settings the first time those details are used. */
async function firstAdmin(phone: string, pin: string): Promise<User | undefined> {
  const adminPhone = phoneOf(Netlify.env.get("ADMIN_PHONE"));
  const adminPin = pinOf(Netlify.env.get("ADMIN_PIN"));
  if (!adminPhone || adminPin.length < 6 || phone !== adminPhone || !sameSecret(pin, adminPin)) return;
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).limit(1);
  if (existing) return;
  const [created] = await db.insert(users)
    .values({ name: "المدير", phone, pinHash: await hashPin(pin), role: "admin" })
    .onConflictDoNothing().returning();
  return created;
}

export async function login(body: Body, context: Context): Promise<User> {
  const phone = phoneOf(body.phone);
  const pin = pinOf(body.pin);
  if (!phone || !pin) throw new Refused("ادخل رقم الجوال والرمز");
  await countAttempt(`ip:${context.ip}`, 100);
  await countAttempt(`phone:${phone}`, 10);

  let [user]: (User | undefined)[] = await db.select().from(users)
    .where(and(eq(users.phone, phone), eq(users.archived, false)));
  if (!(await checkPin(pin, user?.pinHash))) user = await firstAdmin(phone, pin);
  if (!user) throw new Refused("غلط الرقم أو الرمز", 401);

  await clearAttempts(`phone:${phone}`);
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await startSession(user.id, context);
  return user;
}

export async function startSession(userId: number, context: Context) {
  const token = newToken();
  const expires = new Date(Date.now() + DAYS * 86_400_000);
  await db.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt: expires });
  context.cookies.set({ name: COOKIE, value: token, path: "/", httpOnly: true, secure: true, sameSite: "Lax", expires });
}

export async function currentUser(context: Context): Promise<User | undefined> {
  const token = context.cookies.get(COOKIE);
  if (!token) return;
  const [row] = await db.select({ user: users }).from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), eq(users.archived, false)));
  return row?.user;
}

export async function logout(context: Context) {
  const token = context.cookies.get(COOKIE);
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  context.cookies.delete({ name: COOKIE, path: "/" });
}

export const endSessions = (userId: number) => db.delete(sessions).where(eq(sessions.userId, userId));

/** Confirms the signed-in person's own PIN, under the same limit as logging in. */
export async function checkPinLimited(me: User, pin: unknown) {
  const key = `own:${me.id}`;
  await countAttempt(key, 10);
  if (!(await checkPin(pinOf(pin), me.pinHash))) throw new Refused("الرمز الحالي غلط", 403);
  await clearAttempts(key);
}
