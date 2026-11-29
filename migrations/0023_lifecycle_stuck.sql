-- "What stopped you?" email: sent once to people who connected an account but have not posted
-- 4 or more days after signing up (within 21 days). stuck_sent_at records when.
ALTER TABLE lifecycle_emails ADD COLUMN stuck_sent_at INTEGER;
