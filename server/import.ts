import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { ads, fees, fundMembers, orders, payments, prices, settings, users } from "../db/schema.js";
import { saveImage } from "./images.js";
import { type Body, dateOf, hashPin, list, phoneOf, pinOf, text, whole } from "./util.js";

// Reads the site's backup files: both the ones it makes now and the ones it made when
// everything lived in the browser. Only missing records are added; nothing is overwritten,
// so the same file can safely be sent twice.

const METHODS: Record<string, "transfer" | "bank" | "wallet" | "cash"> = {
  transfer: "transfer", bank: "bank", wallet: "wallet", cash: "cash",
  "حوالة": "transfer", "إيداع بنكي": "bank", "نقداً": "cash",
};
const STATUSES = ["pending", "pending_admin", "approved", "rejected"] as const;

const time = (v: unknown) => {
  const d = typeof v === "string" || typeof v === "number" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const recordId = (v: unknown) => {
  const id = text(v, 64);
  return /^[\w-]+$/.test(id) ? id : null;
};
/** Old records used the moment they were made as their id. */
const madeAt = (r: Body) => time(r.createdAt) ?? (/^\d{13}$/.test(String(r.id)) ? time(Number(r.id)) : null) ?? new Date();

async function idsByPhone(rows: Body[]) {
  const phones = [...new Set(rows.map((r) => phoneOf(r.phone)).filter(Boolean))];
  if (!phones.length) return new Map<string, number>();
  const found = await db.select({ id: users.id, phone: users.phone }).from(users).where(inArray(users.phone, phones));
  return new Map(found.map((u) => [u.phone, u.id]));
}

export async function importBatch(b: Body) {
  let added = 0;

  const people = list(b.users);
  const known = await idsByPhone(people);
  for (const u of people) {
    const phone = phoneOf(u.phone);
    const dist = text(u.dist);
    if (!/^\+?\d{6,15}$/.test(phone) || !text(u.name) || known.has(phone)) continue;
    const pin = pinOf(u.pin);
    const rows = await db.insert(users).values({
      name: text(u.name), phone, dist, role: u.role === "manager" ? "manager" : "user",
      pinHash: pin.length >= 4 ? await hashPin(pin) : null,
      nationalId: text(u.nationalId ?? u.id), village: text(u.village ?? u.vil), guarantor: text(u.guarantor ?? u.kaf),
      idImg: await saveImage(u.idImg), guarantorImg: await saveImage(u.guarantorImg ?? u.kafImg),
      archived: !!(u.archived ?? u.arch), createdBy: text(u.createdBy), createdAt: time(u.createdAt) ?? new Date(),
    }).onConflictDoNothing().returning({ id: users.id });
    added += rows.length;
  }

  const orderRows = list(b.orders);
  const orderOwners = await idsByPhone(orderRows);
  for (const o of orderRows) {
    const id = recordId(o.id);
    if (!id) continue;
    const items = list(o.items).map((i) => ({ fish: text(i.fish), qty: Number(i.qty) || 0, price: Number(i.price) || 0 }));
    const rows = await db.insert(orders).values({
      id, userId: orderOwners.get(phoneOf(o.phone)) ?? null, name: text(o.name), dist: text(o.dist), items,
      kg: Number(o.kg) || items.reduce((s, i) => s + i.qty, 0),
      goods: whole(o.goods, "الطلب", 1e12), trans: whole(o.trans, "النقل", 1e12), store: whole(o.store, "التخزين", 1e12),
      total: whole(o.total, "المجموع", 1e12), date: dateOf(o.date), archived: !!(o.archived ?? o.arch),
      editedBy: text(o.editedBy) || null, editedAt: time(o.editedAt), createdAt: madeAt(o),
    }).onConflictDoNothing().returning({ id: orders.id });
    added += rows.length;
  }

  const payRows = list(b.payments);
  const payOwners = await idsByPhone(payRows);
  const payIds = payRows.map((p) => recordId(p.id)).filter((x): x is string => !!x);
  const have = new Set(payIds.length
    ? (await db.select({ id: payments.id }).from(payments).where(inArray(payments.id, payIds))).map((p) => p.id) : []);
  for (const p of payRows) {
    const id = recordId(p.id);
    if (!id || have.has(id)) continue;
    const status = STATUSES.find((s) => s === p.status) ?? "pending";
    const createdAt = madeAt(p);
    const decided = status === "approved" || status === "rejected";
    const rows = await db.insert(payments).values({
      id, receiptNo: whole(p.receiptNo ?? p.no, "رقم السند") || null, userId: payOwners.get(phoneOf(p.phone)) ?? null,
      name: text(p.name), dist: text(p.dist), amount: whole(p.amount, "المبلغ", 1e12),
      method: METHODS[text(p.method)] ?? "transfer", dest: text(p.dest ?? p.place), receiver: text(p.receiver),
      date: dateOf(p.date), img: await saveImage(p.img), status, issuedBy: text(p.issuedBy) || text(p.receiver) || text(p.name),
      regionBy: text(p.regionBy) || null, regionAt: time(p.regionAt),
      decidedBy: text(p.decidedBy ?? p.approvedBy) || null,
      decidedAt: time(p.decidedAt) ?? (decided ? createdAt : null),
      rejectReason: text(p.rejectReason, 500) || null, createdAt,
    }).onConflictDoNothing().returning({ id: payments.id });
    added += rows.length;
  }

  for (const a of list(b.ads)) {
    const body = text(a.text, 2000);
    const same = await db.select({ id: ads.id }).from(ads).where(eq(ads.text, body)).limit(1);
    if (same.length || (!body && !a.img)) continue;
    await db.insert(ads).values({ text: body, img: await saveImage(a.img) });
    added++;
  }

  if (b.prices && typeof b.prices === "object") {
    for (const [fish, price] of Object.entries(b.prices)) {
      if (text(fish)) await db.insert(prices).values({ fish: text(fish), price: whole(price, "السعر", 1_000_000) }).onConflictDoNothing();
    }
  }
  if (b.fees && typeof b.fees === "object") {
    for (const [dist, f] of Object.entries(b.fees as Record<string, Body>)) {
      if (!text(dist)) continue;
      await db.insert(fees).values({
        dist: text(dist), trans: whole(f?.trans, "النقل", 1_000_000), store: whole(f?.store, "التخزين", 1_000_000),
      }).onConflictDoNothing();
    }
  }

  const receiptNo = whole(b.receiptNo, "رقم السند");
  const fund = b.fund && typeof b.fund === "object" ? (b.fund as Body) : null;
  if (receiptNo || fund) {
    await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
    // New receipts must continue after the highest number already used.
    await db.update(settings).set({ receiptNo: sql`greatest(${settings.receiptNo}, ${receiptNo})` }).where(eq(settings.id, 1));
  }
  if (fund) {
    const amount = whole(fund.amount, "الاشتراك");
    if (amount) {
      await db.update(settings).set({ fundAmount: amount, fundCycle: whole(fund.cycle, "الدورة", 100_000) || 1 })
        .where(sql`${settings.id} = 1 and ${settings.fundAmount} = 0`);
    }
    const members = list(fund.members);
    const owners = await idsByPhone(members);
    for (const m of members) {
      const userId = owners.get(phoneOf(m.phone));
      if (!userId) continue;
      const rows = await db.insert(fundMembers).values({
        userId, name: text(m.name), dist: text(m.dist), turn: whole(m.turn, "الدور", 100_000) || 1,
        paid: (Array.isArray(m.paid) ? m.paid : []).map(Number).filter(Number.isInteger),
        receivedAt: time(m.receivedAt) ?? (m.received ? new Date() : null),
      }).onConflictDoNothing().returning({ id: fundMembers.id });
      added += rows.length;
    }
  }
  return added;
}
