-- =============================================================================
-- NADIMu 2026 — Migration 5: covering indexes for foreign keys flagged by the
-- Supabase performance advisor (lint 0001_unindexed_foreign_keys).
-- responses.operation_id is on the hot path: app.calc_kpi() filters on it every
-- time any device refreshes the dashboard. The other four keep foreign-key
-- checks cheap when a referenced row is deleted or its key changes.
-- =============================================================================
create index if not exists responses_op_idx on app.responses (operation_id);
create index if not exists alerts_premise_idx on app.alerts (premise_id);
create index if not exists operation_staff_user_idx on app.operation_staff (user_id);
create index if not exists tasks_notice_idx on app.tasks (notice_id);
create index if not exists visits_notice_idx on app.visits (notice_id);
