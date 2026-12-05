CREATE TABLE "plan_draft" (
	"goal_id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"state" text NOT NULL,
	"instructions" text,
	"video_url" text,
	"extra_active_days" integer,
	"proposal" jsonb,
	"error" text,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_draft" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "plan_draft" ADD CONSTRAINT "plan_draft_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plan_draft" ADD CONSTRAINT "plan_draft_goal_user_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "goal"("id","user_id") ON DELETE CASCADE;--> statement-breakpoint
CREATE POLICY "plan_draft_owner" ON "plan_draft" AS PERMISSIVE FOR ALL TO "tsundoku_app" USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);