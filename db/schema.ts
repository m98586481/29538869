import {
  bigint, boolean, doublePrecision, index, integer, jsonb, pgTable, serial, text, timestamp,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });
const rial = (name: string) => bigint(name, { mode: "number" });

export const users = pgTable("users", {
  id: serial().primaryKey(),
  name: text().notNull(),
  phone: text().notNull().unique(),
  // Null means the account cannot log in until a PIN is set for it.
  pinHash: text("pin_hash"),
  role: text({ enum: ["admin", "manager", "user"] }).notNull(),
  nationalId: text("national_id").notNull().default(""),
  idImg: text("id_img"),
  dist: text().notNull().default(""),
  village: text().notNull().default(""),
  guarantor: text().notNull().default(""),
  guarantorImg: text("guarantor_img"),
  archived: boolean().notNull().default(false),
  createdBy: text("created_by").notNull().default(""),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: at("expires_at").notNull(),
});

export const loginAttempts = pgTable("login_attempts", {
  key: text().primaryKey(),
  count: integer().notNull(),
  resetAt: at("reset_at").notNull(),
});

export type OrderItem = { fish: string; qty: number; price: number };

// Orders and payments keep the name and district they were made under, so the
// books stay readable after an account is renamed or deleted.
export const orders = pgTable("orders", {
  id: text().primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  name: text().notNull(),
  dist: text().notNull(),
  items: jsonb().$type<OrderItem[]>().notNull(),
  kg: doublePrecision().notNull(),
  goods: rial("goods").notNull(),
  trans: rial("trans").notNull(),
  store: rial("store").notNull(),
  total: rial("total").notNull(),
  date: text().notNull(),
  archived: boolean().notNull().default(false),
  editedBy: text("edited_by"),
  editedAt: at("edited_at"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("orders_user_idx").on(t.userId), index("orders_dist_idx").on(t.dist)]);

export const payments = pgTable("payments", {
  id: text().primaryKey(),
  receiptNo: integer("receipt_no"),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  name: text().notNull(),
  dist: text().notNull(),
  amount: rial("amount").notNull(),
  method: text({ enum: ["transfer", "bank", "wallet", "cash"] }).notNull(),
  dest: text().notNull().default(""),
  receiver: text().notNull().default(""),
  date: text().notNull(),
  img: text(),
  // pending: waiting for the region manager. pending_admin: waiting for the admin.
  status: text({ enum: ["pending", "pending_admin", "approved", "rejected"] }).notNull(),
  issuedBy: text("issued_by").notNull(),
  regionBy: text("region_by"),
  regionAt: at("region_at"),
  decidedBy: text("decided_by"),
  decidedAt: at("decided_at"),
  rejectReason: text("reject_reason"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("payments_user_idx").on(t.userId), index("payments_dist_idx").on(t.dist)]);

export const prices = pgTable("prices", {
  fish: text().primaryKey(),
  price: integer().notNull(),
});

export const fees = pgTable("fees", {
  dist: text().primaryKey(),
  trans: integer().notNull(),
  store: integer().notNull(),
});

export const settings = pgTable("settings", {
  id: integer().primaryKey(),
  receiptNo: integer("receipt_no").notNull().default(1000),
  fundAmount: integer("fund_amount").notNull().default(0),
  fundCycle: integer("fund_cycle").notNull().default(1),
});

export const fundMembers = pgTable("fund_members", {
  id: serial().primaryKey(),
  userId: integer("user_id").unique().references(() => users.id, { onDelete: "set null" }),
  name: text().notNull(),
  dist: text().notNull(),
  turn: integer().notNull(),
  paid: integer().array().notNull().default([]),
  receivedAt: at("received_at"),
});

export const ads = pgTable("ads", {
  id: serial().primaryKey(),
  text: text().notNull(),
  img: text(),
  createdAt: at("created_at").notNull().defaultNow(),
});

export const audit = pgTable("audit", {
  id: serial().primaryKey(),
  who: text().notNull(),
  what: text().notNull(),
  at: at("at").notNull().defaultNow(),
});
