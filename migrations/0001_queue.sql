CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  caption TEXT NOT NULL,
  description TEXT NOT NULL,
  tags TEXT NOT NULL,
  video TEXT NOT NULL UNIQUE,
  cover TEXT UNIQUE,
  scheduled TEXT NOT NULL,
  cleaned INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE deliveries (
  post_id TEXT NOT NULL REFERENCES posts(id),
  platform TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'queued',
  state TEXT NOT NULL DEFAULT '{}',
  next_run INTEGER NOT NULL,
  lease TEXT,
  lease_until INTEGER,
  error TEXT,
  PRIMARY KEY (post_id, platform)
);
CREATE INDEX due ON deliveries(next_run) WHERE stage NOT IN ('published','attention');
