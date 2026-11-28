CREATE TABLE households (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE members (
  email         TEXT PRIMARY KEY CHECK (email = lower(email)),
  household_id  INTEGER NOT NULL REFERENCES households(id),
  display_name  TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- AUTOINCREMENT: 削除済みの id を再利用させない。古い画面から届いた id が、後から追加された別の品物に当たるのを防ぐ
CREATE TABLE items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  INTEGER NOT NULL REFERENCES households(id),
  name          TEXT NOT NULL,
  name_key      TEXT NOT NULL,
  store         TEXT,
  status        TEXT NOT NULL CHECK (status IN ('stock', 'buy')),
  seq           INTEGER NOT NULL,             -- 世帯内で操作のたびに増える番号。並び順に使う
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL,
  UNIQUE (household_id, name_key)
);

CREATE INDEX idx_items_household_seq ON items(household_id, seq);
