-- 플레이어가 질문의 답을 신고한 시각과 메모(선택). 질문 줄에만 쓰고, 판정·점수와는 상관없다.
alter table game_entries add column reported_at timestamptz, add column report_memo text;
