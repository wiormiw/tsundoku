CREATE TABLE "outbox" (
	"key" text PRIMARY KEY,
	"job_id" uuid NOT NULL UNIQUE,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"traceparent" text,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatches" integer DEFAULT 0 NOT NULL,
	"dead_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "outbox_available_at_idx" ON "outbox" ("available_at") WHERE dead_at is null;