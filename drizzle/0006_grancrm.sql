CREATE TABLE "crm_produtos" (
	"codigo" text PRIMARY KEY NOT NULL,
	"produto_id" text,
	"hash" text,
	"sincronizado_em" timestamp with time zone,
	"tentativas" integer DEFAULT 0 NOT NULL,
	"tentar_em" timestamp with time zone,
	"erro" text
);
--> statement-breakpoint
ALTER TABLE "interesses" ADD COLUMN "crm_situacao" text DEFAULT 'pendente' NOT NULL;--> statement-breakpoint
ALTER TABLE "interesses" ADD COLUMN "crm_lead_id" text;--> statement-breakpoint
ALTER TABLE "interesses" ADD COLUMN "crm_lead_numero" integer;--> statement-breakpoint
ALTER TABLE "interesses" ADD COLUMN "crm_tentativas" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "interesses" ADD COLUMN "crm_tentar_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "interesses" ADD COLUMN "crm_erro" text;--> statement-breakpoint
CREATE INDEX "interesses_crm_pendentes" ON "interesses" USING btree ("crm_situacao","crm_tentar_em");--> statement-breakpoint
-- Leads de antes da integração não vão sozinhos para o GranCRM.
UPDATE "interesses" SET "crm_situacao" = 'anterior';
