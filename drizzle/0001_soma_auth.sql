CREATE TABLE soma_user_profiles (
  owner_id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  avatar TEXT NOT NULL,
  updated INTEGER NOT NULL
);

CREATE TABLE soma_auth_transactions (
  state TEXT PRIMARY KEY NOT NULL,
  verifier TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE INDEX soma_auth_transactions_expires ON soma_auth_transactions(expires);
