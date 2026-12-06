-- 추리에서 맞힌 핵심 키워드 이름(추리할 때의 이름, 시나리오 순서).
-- 번호가 아니라 이름을 남겨, 나중에 시나리오의 키워드 순서가 바뀌어도 맞히지 않은 이름이 보이지 않게 한다.
-- 이 칸이 생기기 전의 추리는 null이다.
alter table game_entries add column matched text[];
-- 추리할 때의 핵심 키워드 개수. 화면의 분모(핵심 n / m)로 쓴다. 이 칸이 생기기 전의 추리는 null이다.
alter table game_entries add column keyword_total int;
