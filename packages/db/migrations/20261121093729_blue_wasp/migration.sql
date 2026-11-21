ALTER TABLE "area" DROP CONSTRAINT "area_goal_id_goal_id_fkey";--> statement-breakpoint
ALTER TABLE "plan" DROP CONSTRAINT "plan_goal_id_goal_id_fkey";--> statement-breakpoint
ALTER TABLE "goal" ADD CONSTRAINT "goal_id_user_id_unique" UNIQUE("id","user_id");--> statement-breakpoint
ALTER TABLE "area" ADD CONSTRAINT "area_goal_user_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "goal"("id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "plan" ADD CONSTRAINT "plan_goal_user_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "goal"("id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "device" ADD CONSTRAINT "device_platform_check" CHECK (platform in ('desktop', 'android', 'other'));--> statement-breakpoint
ALTER TABLE "goal" ADD CONSTRAINT "goal_status_check" CHECK (status in ('drafting', 'running', 'retrospective', 'ended'));