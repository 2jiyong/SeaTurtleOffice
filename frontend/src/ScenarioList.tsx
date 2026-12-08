import { trackEvent } from './analytics.ts'
import { useEffect, useRef, useState } from 'react'
import { api, progressLabel, type GameView, type MyGame, type ScenarioSummary } from './api.ts'
import Risk from './Risk.tsx'
import { playOpen } from './sound.ts'
import WatcherEye from './WatcherEye.tsx'

/** 진행 상태 표시의 색 갈래 */
const PROGRESS_KIND: Record<MyGame['status'], string> = {
  PLAYING: 'playing',
  SOLVED: 'solved',
  FAILED: 'unsolved',
  GAVE_UP: 'unsolved',
}

/**
 * 사건 목록. 이 기기에서 열어 본 사건에는 진행 상태를 붙인다.
 * 사건을 누르면 그 사건의 판(있으면 이어서, 없으면 새로)을 onOpen으로 넘긴다.
 */
export default function ScenarioList({ onOpen }: { onOpen: (game: GameView) => void }) {
  const [scenarios, setScenarios] = useState<ScenarioSummary[] | null>(null)
  // 이 기기의 판. 불러오지 못하면 상태 표시 없이 목록만 보인다.
  const [mine, setMine] = useState<Map<string, MyGame>>(() => new Map())
  // 진행 상태 요청이 끝났다는 약속. 첫 방문에는 이 응답이 기기 쿠키를 심으므로, 시작은 이것을 기다린다.
  // 먼저 시작하면 두 요청이 서로 다른 기기 ID를 받아, 늦게 온 쪽이 방금 만든 판의 주인을 덮어쓴다.
  const mineLoaded = useRef<Promise<unknown>>(Promise.resolve())
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState<string | null>(null)

  useEffect(() => {
    api.scenarios().then(setScenarios, (e: Error) => setError(e.message))
    mineLoaded.current = api.myGames().then(
      (games) => setMine(new Map(games.map((g) => [g.scenario, g]))),
      () => {},
    )
  }, [])

  const start = async (slug: string) => {
    // 누른 순간에 소리를 낸다(사파리는 클릭 안에서 오디오를 깨워야 소리가 난다).
    // playOpen이 음소거가 아닐 때만 오디오를 깨우므로, 소리를 끈 사용자에게는 오디오를 만들지 않는다.
    playOpen()
    setStarting(slug)
    setError(null)
    try {
      await mineLoaded.current
      const game = await api.start(slug)
      trackEvent('case_open', slug)
      onOpen(game)
    } catch (e) {
      setError((e as Error).message)
      setStarting(null)
    }
  }

  return (
    <section className="list">
      {/* 사무소 공지 */}
      <div className="office-notice">
        <span className="office-notice-head">바다거북 사무소 {'//'} 안내</span>
        <p>
          바다거북 사무소는 도시에 남은 미해결 사건을 조사합니다.
          <br />
          사무소는 모종의 방법으로 <b>응시자</b>와 교신할 수 있습니다. 응시자는 묻는 말에만 짧게 답합니다.
          <br />
          사건을 열람하고, 질문을 송신해 그 전말을 밝혀내십시오.
        </p>
      </div>
      {/* 응시자의 한마디 */}
      <p className="watcher-line">
        <WatcherEye size={30} />
        <span>응시자는 모든 것을 알고 있다.</span>
      </p>
      {error && <p className="error">{error}</p>}
      {!scenarios && !error && <p className="muted">기록을 불러오는 중…</p>}
      {scenarios && (
        <div className="archive">
          <div className="archive-head">
            <h2 className="archive-title">사건 기록 보관소</h2>
            <span className="archive-count">미해결 {scenarios.filter((s) => mine.get(s.slug)?.status !== 'SOLVED').length}건</span>
          </div>
          <ol className="archive-list">
            {scenarios.map((s, i) => (
              <li key={s.slug}>
                <button className="case-card" onClick={() => start(s.slug)} disabled={starting !== null}>
                  <span className="case-card-frame">
                    {s.cover ? (
                      <img className="case-card-cover" src={s.cover} alt="" />
                    ) : (
                      <span className="case-card-cover case-card-cover-empty" aria-hidden />
                    )}
                    <span className="case-card-title">
                      <span className="case-card-no">사건 {String(i + 1).padStart(3, '0')}</span>
                      <span className="case-card-name">{s.title}</span>
                      <span className="case-card-meta">
                        <Risk difficulty={s.difficulty} />
                        {mine.has(s.slug) && (
                          <span className={`archive-progress ${PROGRESS_KIND[mine.get(s.slug)!.status]}`}>
                            {progressLabel(mine.get(s.slug)!)}
                          </span>
                        )}
                      </span>
                    </span>
                  </span>
                  <span className="case-card-problem">{s.problem}</span>
                  <span className="case-card-cta">{starting === s.slug ? '여는 중…' : '열람'}</span>
                </button>
              </li>
            ))}
            {/* 사건은 계속 들어온다: 다음 기록이 놓일 자리 */}
            <li className="case-card-waiting">
              <WatcherEye size={22} />
              <span>다음 기록 수신 대기 중</span>
            </li>
          </ol>
        </div>
      )}
    </section>
  )
}
