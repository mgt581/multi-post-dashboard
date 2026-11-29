-- Anonymous daily counts of how far people get towards their first post (funnel.js -> POST /api/step).
CREATE TABLE IF NOT EXISTS funnel_steps (
  step TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (step, day)
);
