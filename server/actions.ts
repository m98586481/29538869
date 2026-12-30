import { randomUUID } from "node:crypto";
import { and, count, eq, sql } from "drizzle-orm";
import type { Context } from "@netlify/functions";
import { db } from "../db/index.js";
import {
  ads, audit, fees, fundMembers, type OrderItem, orders, payments, prices, settings, users,
} from "../db/schema.js";
import { type User, checkPinLimited, endSessions, startSession } from "./auth.js";
import { deleteImage, saveImage } from "./images.js";
import { activeManagers } from "./state.js";
import { type Body, Refused, dateOf, hashPin, list, requirePhone, requirePin, text, today, whole } from "./util.js";

type Action = (me: User, body: Body, context: Context) => Promise<Record<string, unknown> | void>;

const log = (me: User, what: string) => db.insert(audit).values({ who: me.name, what });

function only(me: User, ...roles: User["role"][]) {
  if (!roles.includes(me.role)) throw new Refused("ما عندك صلاحية لهذا الإجراء", 403);
}

const inScope = (me: User, dist: string) => me.role === "admin" || (me.role === "manager" && dist === me.dist);

/** An account this person may manage: anyone but the admin for the admin, own subscribers for a manager. */
async function target(me: User, id: unknown) {
  only(me, "admin", "manager");
  const [u] = await db.select().from(users).where(eq(users.id, whole(id, "الحساب")));
  if (!u || u.role === "admin" || !inScope(me, u.dist) || (me.role === "manager" && u.role !== "user")) {
    throw new Refused("الحساب غير موجود أو خارج منطقتك", 404);
  }
  return u;
}

async function orderInScope(me: User, id: unknown) {
  only(me, "admin", "manager");
  const [o] = await db.select().from(orders).where(eq(orders.id, text(id, 64)));
  if (!o || !inScope(me, o.dist)) throw new Refused("الطلب غير موجود أو خارج منطقتك", 404);
  return o;
}

function totals(items: OrderItem[], trans: number, store: number) {
  const kg = Math.round(items.reduce((s, i) => s + i.qty, 0) * 1000) / 1000;
  const goods = Math.round(items.reduce((s, i) => s + i.qty * i.price, 0));
  return { items, kg, goods, trans, store, total: goods + trans + store };
}

function quantity(v: unknown) {
  const q = Number(v || 0);
  if (!Number.isFinite(q) || q < 0 || q > 100_000) throw new Refused("الكمية غير صحيحة");
  return q;
}

const phoneTaken = async (phone: string) =>
  (await db.select({ id: users.id }).from(users).where(eq(users.phone, phone))).length > 0;

const ensureSettings = () => db.insert(settings).values({ id: 1 }).onConflictDoNothing();

export const actions: Record<string, Action> = {
  async createAccount(me, b) {
    only(me, "admin", "manager");
    const role = me.role === "admin" && b.role === "manager" ? "manager" : "user";
    const dist = me.role === "manager" ? me.dist : text(b.dist);
    const name = text(b.name);
    if (!name || !dist) throw new Refused("أكمل الاسم والمديرية");
    if (role === "user" && !text(b.guarantor)) throw new Refused("المشترك يحتاج كفيل");
    const phone = requirePhone(b.phone);
    const pin = requirePin(b.pin, role);
    if (await phoneTaken(phone)) throw new Refused("الرقم مسجل");
    await db.insert(users).values({
      name, phone, role, dist, pinHash: await hashPin(pin), nationalId: text(b.nationalId), village: text(b.village),
      idImg: await saveImage(b.idImg),
      guarantor: role === "user" ? text(b.guarantor) : "",
      guarantorImg: role === "user" ? await saveImage(b.guarantorImg) : null,
      createdBy: me.name,
    });
    await log(me, `أنشأ حساب ${name}`);
  },

  async changeAccount(me, b, context) {
    await checkPinLimited(me, b.oldPin);
    const name = text(b.name) || me.name;
    const phone = text(b.phone) ? requirePhone(b.phone) : me.phone;
    if (phone !== me.phone && (await phoneTaken(phone))) throw new Refused("الرقم مستخدم");
    const newPin = b.pin ? requirePin(b.pin, me.role) : "";
    await db.update(users).set({ name, phone, ...(newPin && { pinHash: await hashPin(newPin) }) }).where(eq(users.id, me.id));
    if (newPin) {
      // Sign out every other device that knew the old PIN.
      await endSessions(me.id);
      await startSession(me.id, context);
    }
    await log({ ...me, name }, "غيّر حسابه");
  },

  async resetPin(me, b) {
    const u = await target(me, b.id);
    await db.update(users).set({ pinHash: await hashPin(requirePin(b.pin, u.role)) }).where(eq(users.id, u.id));
    await endSessions(u.id);
    await log(me, `غيّر رمز ${u.name}`);
  },

  async archiveUser(me, b) {
    const u = await target(me, b.id);
    await db.update(users).set({ archived: !!b.archived }).where(eq(users.id, u.id));
    if (b.archived) await endSessions(u.id);
    await log(me, `${b.archived ? "أرشف" : "استرجع"} حساب ${u.name}`);
  },

  async deleteUser(me, b) {
    only(me, "admin");
    const u = await target(me, b.id);
    await db.delete(users).where(eq(users.id, u.id));
    await Promise.all([deleteImage(u.idImg), deleteImage(u.guarantorImg)]);
    await log(me, `حذف حساب ${u.name}`);
  },

  async sendOrder(me, b) {
    only(me, "user");
    const [priceRows, [fee]] = await Promise.all([
      db.select().from(prices),
      db.select().from(fees).where(eq(fees.dist, me.dist)),
    ]);
    const priceOf = new Map(priceRows.map((p) => [p.fish, p.price]));
    const items = list(b.items).slice(0, 50)
      .map((i) => ({ fish: text(i.fish), qty: quantity(i.qty), price: priceOf.get(text(i.fish)) ?? 0 }))
      .filter((i) => i.fish && i.qty > 0);
    if (!items.length) throw new Refused("ادخل كمية");
    const kg = items.reduce((s, i) => s + i.qty, 0);
    const sum = totals(items, Math.round(kg * (fee?.trans ?? 0)), Math.round(kg * (fee?.store ?? 0)));
    await db.insert(orders).values({ id: randomUUID(), userId: me.id, name: me.name, dist: me.dist, date: today(), ...sum });
    await log(me, `طلب بمبلغ ${sum.total}`);
  },

  async editOrder(me, b) {
    const o = await orderInScope(me, b.id);
    const sent = list(b.items);
    const items = o.items.map((i, n) => sent[n]
      ? { fish: i.fish, qty: quantity(sent[n].qty), price: whole(sent[n].price, "السعر", 1_000_000) }
      : i);
    await db.update(orders)
      .set({ ...totals(items, whole(b.trans, "النقل"), whole(b.store, "التخزين")), editedBy: me.name, editedAt: new Date() })
      .where(eq(orders.id, o.id));
    await log(me, `عدّل طلب ${o.name}`);
  },

  async archiveOrder(me, b) {
    const o = await orderInScope(me, b.id);
    await db.update(orders).set({ archived: !!b.archived }).where(eq(orders.id, o.id));
    await log(me, `${b.archived ? "أرشف" : "استرجع"} طلب ${o.name}`);
  },

  async deleteOrder(me, b) {
    only(me, "admin");
    const o = await orderInScope(me, b.id);
    await db.delete(orders).where(eq(orders.id, o.id));
    await log(me, `حذف طلب ${o.name}`);
  },

  // Subscriber: transfer, bank or wallet, always with a photo of the receipt.
  async sendPayment(me, b) {
    only(me, "user");
    const method = b.method;
    if (method === "cash") throw new Refused("السند النقدي يحرره مسؤول المنطقة فقط", 403);
    if (method !== "transfer" && method !== "bank" && method !== "wallet") throw new Refused("اختر طريقة السداد");
    const amount = whole(b.amount, "المبلغ");
    if (!amount) throw new Refused("ادخل المبلغ");
    const img = await saveImage(b.img);
    if (!img) throw new Refused("ارفق صورة السند");
    await db.insert(payments).values({
      id: randomUUID(), userId: me.id, name: me.name, dist: me.dist, amount, method, img,
      dest: text(b.dest), receiver: text(b.receiver), date: dateOf(b.date), status: "pending", issuedBy: me.name,
    });
    await log(me, `أرسل سند سداد ${amount}`);
  },

  // Region manager: a cash receipt counts as the region's approval and waits for the admin.
  async issueCash(me, b) {
    if (me.role !== "manager") throw new Refused("السند النقدي يحرره مسؤول المنطقة فقط", 403);
    const u = await target(me, b.id);
    if (u.archived) throw new Refused("الحساب مؤرشف");
    const amount = whole(b.amount, "المبلغ");
    if (!amount) throw new Refused("ادخل المبلغ");
    await ensureSettings();
    const [{ no }] = await db.update(settings).set({ receiptNo: sql`${settings.receiptNo} + 1` })
      .where(eq(settings.id, 1)).returning({ no: settings.receiptNo });
    const [p] = await db.insert(payments).values({
      id: randomUUID(), receiptNo: no, userId: u.id, name: u.name, dist: u.dist, amount, method: "cash",
      dest: text(b.dest) || u.dist, receiver: me.name, date: today(), status: "pending_admin",
      issuedBy: me.name, regionBy: me.name, regionAt: new Date(),
    }).returning();
    await log(me, `حرر سند قبض ${no} لـ ${u.name} بمبلغ ${amount}`);
    return { receipt: { no, name: u.name, phone: u.phone, amount, receiver: me.name, at: p.createdAt } };
  },

  async decidePayment(me, b) {
    only(me, "admin", "manager");
    const [p] = await db.select().from(payments).where(eq(payments.id, text(b.id, 64)));
    if (!p || !inScope(me, p.dist)) throw new Refused("السند غير موجود أو خارج منطقتك", 404);
    if (p.status !== "pending" && p.status !== "pending_admin") throw new Refused("تم البت في هذا السند من قبل", 409);
    if (me.role === "manager" && p.status !== "pending") throw new Refused("السند الآن بانتظار اعتماد المدير", 403);

    const now = new Date();
    let change: Partial<typeof payments.$inferInsert>;
    if (b.approve !== true) {
      const reason = text(b.reason, 500);
      if (!reason) throw new Refused("اكتب سبب الرفض");
      change = { status: "rejected", rejectReason: reason, decidedBy: me.name, decidedAt: now };
    } else if (me.role === "manager") {
      change = { status: "pending_admin", regionBy: me.name, regionAt: now };
    } else {
      if (p.status === "pending" && (await activeManagers()).some((m) => m.dist === p.dist)) {
        throw new Refused("ينتظر اعتماد مسؤول المنطقة أولاً", 403);
      }
      change = { status: "approved", decidedBy: me.name, decidedAt: now };
    }
    // Matching on the status read above keeps two people from deciding the same step.
    const done = await db.update(payments).set(change)
      .where(and(eq(payments.id, p.id), eq(payments.status, p.status))).returning({ id: payments.id });
    if (!done.length) throw new Refused("تغيرت حالة السند، راجعه من جديد", 409);
    await log(me, `${b.approve === true ? "اعتمد" : "رفض"} سند ${p.name} بمبلغ ${p.amount}`);
  },

  async savePrices(me, b) {
    only(me, "admin");
    const rows = Object.entries((b.prices ?? {}) as Body).slice(0, 100)
      .map(([fish, price]) => ({ fish: text(fish), price: whole(price, "السعر", 1_000_000) })).filter((r) => r.fish);
    if (rows.length) {
      await db.insert(prices).values(rows)
        .onConflictDoUpdate({ target: prices.fish, set: { price: sql`excluded.price` } });
    }
    await log(me, "حدّث أسعار المزاد");
  },

  async saveFee(me, b) {
    only(me, "admin");
    const dist = text(b.dist);
    if (!dist) throw new Refused("اكتب المديرية");
    const fee = { trans: whole(b.trans, "النقل", 1_000_000), store: whole(b.store, "التخزين", 1_000_000) };
    await db.insert(fees).values({ dist, ...fee }).onConflictDoUpdate({ target: fees.dist, set: fee });
    await log(me, `رسوم نقل وتخزين ${dist}`);
  },

  async saveFund(me, b) {
    only(me, "admin");
    const set = { fundAmount: whole(b.amount, "الاشتراك"), fundCycle: whole(b.cycle, "الدورة", 100_000) || 1 };
    await db.insert(settings).values({ id: 1, ...set }).onConflictDoUpdate({ target: settings.id, set });
    await log(me, "إعداد الصندوق");
  },

  async addFundMember(me, b) {
    only(me, "admin");
    const u = await target(me, b.id);
    const [{ n }] = await db.select({ n: count() }).from(fundMembers);
    const added = await db.insert(fundMembers)
      .values({ userId: u.id, name: u.name, dist: u.dist, turn: whole(b.turn, "الدور", 100_000) || n + 1 })
      .onConflictDoNothing().returning({ id: fundMembers.id });
    if (!added.length) throw new Refused("موجود في الصندوق");
    await log(me, `أضاف ${u.name} للصندوق`);
  },

  async fundPaid(me, b) {
    only(me, "admin");
    const cycle = whole(b.cycle, "الدورة", 100_000);
    const without = sql`array_remove(${fundMembers.paid}, ${cycle}::int)`;
    const [m] = await db.update(fundMembers)
      .set({ paid: b.paid ? sql`array_append(${without}, ${cycle}::int)` : without })
      .where(eq(fundMembers.id, whole(b.id, "العضو"))).returning();
    if (m) await log(me, `${b.paid ? "سجل" : "ألغى"} اشتراك صندوق ${m.name} دورة ${cycle}`);
  },

  async fundReceived(me, b) {
    only(me, "admin");
    const [m] = await db.update(fundMembers).set({ receivedAt: b.received ? new Date() : null })
      .where(eq(fundMembers.id, whole(b.id, "العضو"))).returning();
    if (m) await log(me, `${b.received ? "سجل" : "ألغى"} استلام صندوق ${m.name}`);
  },

  async addAd(me, b) {
    only(me, "admin");
    const body = text(b.text, 2000);
    const img = await saveImage(b.img);
    if (!body && !img) throw new Refused("اكتب نص الإعلان أو أضف صورة");
    await db.insert(ads).values({ text: body, img });
    await log(me, "نشر إعلان");
  },

  async importData(me, b) {
    only(me, "admin");
    const { importBatch } = await import("./import.js");
    return { imported: await importBatch(b) };
  },

  async importDone(me) {
    only(me, "admin");
    await log(me, "استرجع بيانات من ملف أو جهاز");
  },
};
