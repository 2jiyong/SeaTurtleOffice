-- 플레이어가 질문에 단 표시(★). 질문 줄에만 쓰고, 판정·점수와는 상관없다.
alter table game_entries add column pinned boolean not null default false;
