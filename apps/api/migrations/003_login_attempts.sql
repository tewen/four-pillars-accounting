-- Failed sign-in counts, shared by every API instance. key is a hash of email and IP.
CREATE TABLE login_attempts (
  key   text PRIMARY KEY,
  n     int NOT NULL,
  until timestamptz NOT NULL
);
CREATE INDEX login_attempts_until ON login_attempts (until);
GRANT SELECT, INSERT, UPDATE, DELETE ON login_attempts TO fourpillars_app;
