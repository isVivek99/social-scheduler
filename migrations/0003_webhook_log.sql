-- Every webhook request and why it was queued or skipped, for debugging. Pruned after 7 days.
CREATE TABLE webhook_log (ts INTEGER NOT NULL, note TEXT NOT NULL);
