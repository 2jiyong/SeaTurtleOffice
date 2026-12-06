-- 추리에서 맞힌 핵심 키워드 번호(1부터, 오름차순). 화면에는 번호 대신 키워드 이름으로 보낸다.
-- 이 칸이 생기기 전의 추리는 null이다.
alter table game_entries add column matched int[];
