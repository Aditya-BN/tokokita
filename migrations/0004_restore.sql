-- A backup being uploaded waits here, many rows to one entry, until a single transaction puts it all in place.
CREATE TABLE restore_chunks (
  job TEXT NOT NULL, n INTEGER NOT NULL, tbl TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (job, n)
);
