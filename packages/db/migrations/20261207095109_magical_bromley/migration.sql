-- As force_rls: the owner would bypass these policies without FORCE.
ALTER TABLE "trial_attempt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "milestone_help" FORCE ROW LEVEL SECURITY;
