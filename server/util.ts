import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;

/** An error whose message is safe to show to the person using the site. */
export class Refused extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type Body = Record<string, unknown>;

const latinDigits = (s: string) =>
  s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

export const text = (v: unknown, max = 200) =>
  (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/\s+/g, " ").trim().slice(0, max);

export const phoneOf = (v: unknown) => latinDigits(text(v, 40)).replace(/[\s-]/g, "");
export const pinOf = (v: unknown) => latinDigits(typeof v === "string" ? v : "").slice(0, 100);

export function requirePhone(v: unknown) {
  const p = phoneOf(v);
  if (!/^\+?\d{6,15}$/.test(p)) throw new Refused("رقم الجوال غير صحيح");
  return p;
}

export function requirePin(v: unknown, role: string) {
  const p = pinOf(v);
  const min = role === "user" ? 4 : 6;
  if (p.length < min) throw new Refused(`الرمز السري يجب أن لا يقل عن ${min} خانات`);
  return p;
}

/** Whole, non-negative number up to `max`; anything else is refused. */
export function whole(v: unknown, label: string, max = 1_000_000_000) {
  const n = Math.round(Number(v || 0));
  if (!Number.isFinite(n) || n < 0 || n > max) throw new Refused(`${label}: رقم غير صحيح`);
  return n;
}

export function dateOf(v: unknown) {
  const d = text(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today();
}

export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Aden" }).format(new Date());

export const list = (v: unknown): Body[] =>
  Array.isArray(v) ? v.filter((x): x is Body => !!x && typeof x === "object") : [];

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(32).toString("hex");

export async function hashPin(pin: string) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scryptAsync(pin, salt, 32)).toString("hex")}`;
}

export async function checkPin(pin: string, stored: string | null | undefined) {
  // Spend the same time when there is no such account, so phones can't be probed.
  const [salt, hash] = (stored ?? `${"0".repeat(32)}:${"0".repeat(64)}`).split(":");
  const got = await scryptAsync(pin, Buffer.from(salt, "hex"), 32);
  return timingSafeEqual(got, Buffer.from(hash, "hex")) && !!stored;
}

export function sameSecret(a: string, b: string) {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}
