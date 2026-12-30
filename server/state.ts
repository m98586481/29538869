import { and, asc, desc, eq, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { ads, audit, fees, fundMembers, orders, payments, prices, settings, users } from "../db/schema.js";
import type { User } from "./auth.js";

export const publicAds = () => db.select({ id: ads.id, text: ads.text, img: ads.img }).from(ads).orderBy(desc(ads.id));

export async function activeManagers() {
  return db.select({ name: users.name, dist: users.dist }).from(users)
    .where(and(eq(users.role, "manager"), eq(users.archived, false)));
}

/** Everything this person is allowed to see, and nothing else. */
export async function stateFor(me: User) {
  const admin = me.role === "admin";
  const own = me.role === "user";
  const [people, orderRows, payRows, priceRows, feeRows, [set], members, adRows, auditRows, managers] = await Promise.all([
    own ? [] : db.select({
      id: users.id, name: users.name, phone: users.phone, role: users.role, nationalId: users.nationalId,
      idImg: users.idImg, dist: users.dist, village: users.village, guarantor: users.guarantor,
      guarantorImg: users.guarantorImg, archived: users.archived, createdBy: users.createdBy, createdAt: users.createdAt,
    }).from(users).where(admin
      ? or(eq(users.role, "user"), eq(users.role, "manager"))
      : and(eq(users.role, "user"), eq(users.dist, me.dist))).orderBy(asc(users.id)),
    db.select().from(orders)
      .where(admin ? undefined : own ? eq(orders.userId, me.id) : eq(orders.dist, me.dist)).orderBy(asc(orders.createdAt)),
    db.select().from(payments)
      .where(admin ? undefined : own ? eq(payments.userId, me.id) : eq(payments.dist, me.dist)).orderBy(asc(payments.createdAt)),
    db.select().from(prices),
    db.select().from(fees).where(admin ? undefined : eq(fees.dist, me.dist)),
    db.select().from(settings),
    db.select().from(fundMembers).orderBy(asc(fundMembers.turn), asc(fundMembers.id)),
    publicAds(),
    admin ? db.select().from(audit).orderBy(desc(audit.id)).limit(50) : [],
    activeManagers(),
  ]);

  const managed = new Set(managers.map((m) => m.dist));
  const mine = members.find((m) => m.userId === me.id);
  return {
    me: { id: me.id, name: me.name, phone: me.phone, role: me.role, dist: me.dist },
    users: people,
    orders: orderRows,
    payments: payRows.map((p) => {
      // A region with no manager has nobody for the first step, so it goes to the admin.
      const stage = p.status === "pending" && !managed.has(p.dist) ? "pending_admin" : p.status;
      return {
        ...p,
        stage,
        canApprove: admin ? stage === "pending_admin" : !own && stage === "pending",
        canReject: admin ? stage === "pending" || stage === "pending_admin" : !own && stage === "pending",
      };
    }),
    prices: Object.fromEntries(priceRows.map((p) => [p.fish, p.price])),
    fees: Object.fromEntries(feeRows.map((f) => [f.dist, { trans: f.trans, store: f.store }])),
    fund: {
      amount: set?.fundAmount ?? 0,
      cycle: set?.fundCycle ?? 1,
      count: members.length,
      next: members.find((m) => !m.receivedAt)?.name ?? "",
      mine: mine ?? null,
      members: admin ? members : [],
    },
    receiptNo: admin ? (set?.receiptNo ?? 1000) : undefined,
    ads: adRows,
    audit: auditRows,
    managers: admin ? managers : managers.filter((m) => m.dist === me.dist),
  };
}
