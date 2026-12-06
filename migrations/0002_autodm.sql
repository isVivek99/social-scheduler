-- Comment-to-DM: one rule per post, one job per commenter comment.
CREATE TABLE autodm (
  post_id TEXT PRIMARY KEY REFERENCES posts(id),
  keyword TEXT NOT NULL,
  replies TEXT NOT NULL,
  message TEXT NOT NULL,
  link TEXT NOT NULL,
  gate INTEGER NOT NULL DEFAULT 0
);
-- stage: queued, sending, gated, sent, attention. comment_id is the idempotency key for webhook retries.
CREATE TABLE dm_jobs (
  comment_id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'queued',
  next_run INTEGER NOT NULL,
  error TEXT
);
CREATE INDEX dm_due ON dm_jobs(next_run) WHERE stage IN ('queued','sending');
