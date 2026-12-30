CREATE TABLE "ads" (
	"id" serial PRIMARY KEY,
	"text" text NOT NULL,
	"img" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit" (
	"id" serial PRIMARY KEY,
	"who" text NOT NULL,
	"what" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fees" (
	"dist" text PRIMARY KEY,
	"trans" integer NOT NULL,
	"store" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fund_members" (
	"id" serial PRIMARY KEY,
	"user_id" integer UNIQUE,
	"name" text NOT NULL,
	"dist" text NOT NULL,
	"turn" integer NOT NULL,
	"paid" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"received_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"key" text PRIMARY KEY,
	"count" integer NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" text PRIMARY KEY,
	"user_id" integer,
	"name" text NOT NULL,
	"dist" text NOT NULL,
	"items" jsonb NOT NULL,
	"kg" double precision NOT NULL,
	"goods" bigint NOT NULL,
	"trans" bigint NOT NULL,
	"store" bigint NOT NULL,
	"total" bigint NOT NULL,
	"date" text NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"edited_by" text,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" text PRIMARY KEY,
	"receipt_no" integer,
	"user_id" integer,
	"name" text NOT NULL,
	"dist" text NOT NULL,
	"amount" bigint NOT NULL,
	"method" text NOT NULL,
	"dest" text DEFAULT '' NOT NULL,
	"receiver" text DEFAULT '' NOT NULL,
	"date" text NOT NULL,
	"img" text,
	"status" text NOT NULL,
	"issued_by" text NOT NULL,
	"region_by" text,
	"region_at" timestamp with time zone,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prices" (
	"fish" text PRIMARY KEY,
	"price" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY,
	"user_id" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY,
	"receipt_no" integer DEFAULT 1000 NOT NULL,
	"fund_amount" integer DEFAULT 0 NOT NULL,
	"fund_cycle" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY,
	"name" text NOT NULL,
	"phone" text NOT NULL UNIQUE,
	"pin_hash" text,
	"role" text NOT NULL,
	"national_id" text DEFAULT '' NOT NULL,
	"id_img" text,
	"dist" text DEFAULT '' NOT NULL,
	"village" text DEFAULT '' NOT NULL,
	"guarantor" text DEFAULT '' NOT NULL,
	"guarantor_img" text,
	"archived" boolean DEFAULT false NOT NULL,
	"created_by" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "orders_user_idx" ON "orders" ("user_id");--> statement-breakpoint
CREATE INDEX "orders_dist_idx" ON "orders" ("dist");--> statement-breakpoint
CREATE INDEX "payments_user_idx" ON "payments" ("user_id");--> statement-breakpoint
CREATE INDEX "payments_dist_idx" ON "payments" ("dist");--> statement-breakpoint
ALTER TABLE "fund_members" ADD CONSTRAINT "fund_members_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;