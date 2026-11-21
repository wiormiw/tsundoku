-- As force_rls: the owner would bypass these policies without FORCE.
ALTER TABLE "goal" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "area" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "plan" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "device" FORCE ROW LEVEL SECURITY;
