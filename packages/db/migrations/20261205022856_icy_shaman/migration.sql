-- As force_rls: the owner would bypass this policy without FORCE.
ALTER TABLE "plan_draft" FORCE ROW LEVEL SECURITY;
