-- ローカル開発用の世帯とメンバー。.dev.vars の DEV_AUTH_EMAIL と同じアドレスを入れる
INSERT OR IGNORE INTO households (id, name) VALUES (1, 'わが家');
INSERT OR IGNORE INTO members (email, household_id, display_name) VALUES ('dev@example.com', 1, '開発者');
