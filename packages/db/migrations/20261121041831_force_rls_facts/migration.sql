-- As force_rls: the owner would bypass these policies without FORCE.
ALTER TABLE "fact" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "user_seq" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "goal_snapshot" FORCE ROW LEVEL SECURITY;
