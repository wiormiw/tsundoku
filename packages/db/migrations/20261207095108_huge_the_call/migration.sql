CREATE TABLE "milestone_help" (
	"goal_id" uuid,
	"milestone_id" uuid,
	"user_id" uuid NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "milestone_help_pkey" PRIMARY KEY("goal_id","milestone_id")
);
--> statement-breakpoint
ALTER TABLE "milestone_help" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "trial_attempt" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"goal_id" uuid NOT NULL,
	"milestone_id" uuid NOT NULL,
	"state" text NOT NULL,
	"rubric" jsonb NOT NULL,
	"explanation" text DEFAULT '' NOT NULL,
	"evidence" jsonb,
	"followups" jsonb,
	"result" jsonb,
	"self_scored" boolean DEFAULT false NOT NULL,
	"provider" text,
	"started_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone,
	"time_taken_s" integer,
	CONSTRAINT "trial_attempt_state_check" CHECK (state in ('drafting', 'asking', 'answering', 'grading', 'passed', 'not_yet', 'grading_failed'))
);
--> statement-breakpoint
ALTER TABLE "trial_attempt" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "trial_attempt_open_uq" ON "trial_attempt" ("goal_id","milestone_id") WHERE state in ('drafting', 'asking', 'answering', 'grading', 'grading_failed');--> statement-breakpoint
CREATE INDEX "trial_attempt_user_started_idx" ON "trial_attempt" ("user_id","started_at");--> statement-breakpoint
ALTER TABLE "milestone_help" ADD CONSTRAINT "milestone_help_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "milestone_help" ADD CONSTRAINT "milestone_help_goal_user_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "goal"("id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "trial_attempt" ADD CONSTRAINT "trial_attempt_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "trial_attempt" ADD CONSTRAINT "trial_attempt_goal_user_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "goal"("id","user_id") ON DELETE CASCADE;--> statement-breakpoint
CREATE POLICY "milestone_help_owner" ON "milestone_help" AS PERMISSIVE FOR ALL TO "tsundoku_app" USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "trial_attempt_owner" ON "trial_attempt" AS PERMISSIVE FOR ALL TO "tsundoku_app" USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);