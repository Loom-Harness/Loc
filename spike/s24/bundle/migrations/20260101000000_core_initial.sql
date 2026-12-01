CREATE SCHEMA IF NOT EXISTS "billing";
CREATE TABLE "billing"."invoices" (
  "id" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "amount_due" INTEGER NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "row_version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id")
);
CREATE INDEX "invoices_tenant_id_id_idx" ON "billing"."invoices" ("tenant_id", "id");
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "accounts";
CREATE TABLE "accounts"."organizations" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "row_version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "billing";
CREATE TABLE "billing"."plans" (
  "id" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "monthly_price" INTEGER NOT NULL,
  "row_version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "billing";
CREATE TABLE "billing"."payments" (
  "id" UUID NOT NULL,
  "invoice" UUID NOT NULL,
  "plan" UUID NULL,
  "amount" INTEGER NOT NULL,
  "tenant_id" TEXT NOT NULL,
  "row_version" INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY ("id"),
  FOREIGN KEY ("invoice") REFERENCES "billing"."invoices" ON DELETE RESTRICT,
  FOREIGN KEY ("plan") REFERENCES "billing"."plans" ON DELETE RESTRICT
);
CREATE INDEX "payments_invoice_idx" ON "billing"."payments" ("invoice");
CREATE INDEX "payments_plan_idx" ON "billing"."payments" ("plan");
CREATE INDEX "payments_tenant_id_id_idx" ON "billing"."payments" ("tenant_id", "id");
