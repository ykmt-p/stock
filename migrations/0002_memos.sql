-- スクショメモ。画像そのものは R2 に置き、ここには情報と R2 の中の名前だけを入れる
-- state: uploading（画像を置いている途中）→ ready（見られる）→ deleting（削除の途中）。一覧に出すのは ready だけ
-- lease_token / lease_until: 同じメモを同時に2つの処理（再送・削除・後始末）で触らないための処理の権利
CREATE TABLE memos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id  INTEGER NOT NULL REFERENCES households(id),
  cid           TEXT NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  r2_key        TEXT NOT NULL,
  width         INTEGER NOT NULL,
  height        INTEGER NOT NULL,
  bytes         INTEGER NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('uploading', 'ready', 'deleting')),
  lease_token   TEXT,
  lease_until   INTEGER,
  created_by    TEXT NOT NULL,
  created_ms    INTEGER NOT NULL,
  -- 同じ保存の操作の再送で、メモが2つできないようにする
  UNIQUE (household_id, cid)
);
CREATE INDEX idx_memos_household_state ON memos (household_id, state, id);

-- 行の無い画像の片付けを、世帯ごとに1日1回までにするための記録
CREATE TABLE memo_sweeps (
  household_id  INTEGER PRIMARY KEY REFERENCES households(id),
  swept_ms      INTEGER NOT NULL
);
