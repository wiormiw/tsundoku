CREATE TABLE "fact" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"goal_id" uuid,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"v" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "fact_user_id_seq_unique" UNIQUE("user_id","seq")
);
--> statement-breakpoint
ALTER TABLE "fact" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "goal_snapshot" (
	"goal_id" uuid,
	"date" date,
	"user_id" uuid NOT NULL,
	"last_seq" bigint NOT NULL,
	"state" jsonb NOT NULL,
	CONSTRAINT "goal_snapshot_pkey" PRIMARY KEY("goal_id","date")
);
--> statement-breakpoint
ALTER TABLE "goal_snapshot" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "user_seq" (
	"user_id" uuid PRIMARY KEY,
	"last_seq" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_seq" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "fact_user_goal_occurred_idx" ON "fact" ("user_id","goal_id","occurred_at","seq");--> statement-breakpoint
ALTER TABLE "fact" ADD CONSTRAINT "fact_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "goal_snapshot" ADD CONSTRAINT "goal_snapshot_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_seq" ADD CONSTRAINT "user_seq_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE POLICY "fact_owner" ON "fact" AS PERMISSIVE FOR ALL TO "tsundoku_app" USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "goal_snapshot_owner" ON "goal_snapshot" AS PERMISSIVE FOR ALL TO "tsundoku_app" USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_seq_owner" ON "user_seq" AS PERMISSIVE FOR ALL TO "tsundoku_app" USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);