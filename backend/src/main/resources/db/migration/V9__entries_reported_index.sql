-- 신고 보기 도구가 신고된 질문만 최신순으로 읽도록, 신고된 줄만 담는 인덱스.
create index game_entries_reported_idx on game_entries (reported_at desc, id desc) where reported_at is not null;
