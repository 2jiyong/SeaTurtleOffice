import { useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { answerText, ApiError, askedCount, propositionLine, type Closeness, type GameView, type GuessRecord, type QuestionRecord } from './api.ts'
import Risk from './Risk.tsx'
import Transmission from './Transmission.tsx'
import WatcherEye from './WatcherEye.tsx'

/** 게임 화면과 결과 화면이 함께 쓰는 사건 기록 화면과 수신 기록 화면. */

type Entry = { kind: 'question'; item: QuestionRecord } | { kind: 'guess'; item: GuessRecord }
export type Pending = { mode: 'question' | 'guess'; text: string } | null

/** 추리에 대한 응시자의 한마디. 빠진 핵심 개수(0, 1, 2, 3 이상)로 고르고, 맞힌 키워드는 그 아래 GuessKeywords가 따로 보여 준다. */
const CLOSENESS_LINES: Record<Closeness, string> = {
  CORRECT: '모두 맞혔구나.',
  // 두 문장은 두 줄로 보여 준다(수신 기록의 답 칸이 너무 길어지지 않게).
  ONE_SHORT: '거의 다 왔구나.',
  TWO_SHORT: '아직 부족하구나.',
  FAR: '아직 멀었단다.',
}

/** 사건 파일 카드. footer는 문제 본문과 떨어진 카드 맨 아래 칸(게임 화면의 포기 버튼 자리)에 놓인다. */
export function CaseScreen({ game, label, footer }: { game: GameView; label: string; footer?: ReactNode }) {
  // 기본 사건 표지 파일이 없으면 표지 자리를 숨긴다.
  const [coverFailed, setCoverFailed] = useState(false)
  const cover = game.scenario.cover ?? (coverFailed ? null : '/covers/default.webp')
  return (
    <aside className="case-file">
      <div className="case-file-frame">
        {cover ? (
          <img
            className="case-file-cover"
            src={cover}
            alt="사건 표지"
            onError={() => (game.scenario.cover ? undefined : setCoverFailed(true))}
          />
        ) : (
          <span className="case-file-cover case-file-cover-empty" aria-hidden />
        )}
        <div className="case-file-title">
          <span className="case-file-label">{label}</span>
          <h1>{game.scenario.title}</h1>
          <Risk difficulty={game.scenario.difficulty} />
        </div>
      </div>
      <div className="case-file-body">
        <span className="case-field">문제</span>
        <p className="problem">{game.scenario.problem}</p>
        {/* 정답 조건: 핵심을 몇 개 밝혀야 하는지만 알린다 */}
        <div className="case-counts">
          <span className="case-count">
            <b>핵심 {game.scenario.keywordCount}개</b>
            <small>모두 밝히면 해결</small>
          </span>
        </div>
      </div>
      {footer && <div className="case-file-foot">{footer}</div>}
    </aside>
  )
}

/**
 * 수신 기록 무전기(머리, 사용 막대, 기록 목록). children은 수신 기록 아래(게임 화면의 송신 단말 자리)에 놓인다.
 * onRequestHint가 없으면 다음 계시 요청 눈금도 잠긴 모양으로 그린다(읽기 전용).
 * viewAllHints면 열지 않은 계시 눈금도 눌러서 볼 수 있다(결과 페이지).
 * showReasons면 질문과 추리마다 판정 근거를 보여 준다(결과 페이지. 근거는 끝난 판에만 온다).
 * onTogglePin이 있으면 질문마다 표시(★) 버튼을 두고, 없으면(결과 페이지) 표시한 질문에 ★만 보인다.
 * onReport가 있으면(결과 페이지) 질문마다 신고 버튼을 두고, 누르면 그 질문 아래에 메모 칸을 연다(한 번에 하나).
 * "★ 표시만" 보기는 표시한 질문만 남기고 추리를 숨긴다. 판정 중인 줄은 그대로 둔다(보낸 것이 사라져 보이지 않게).
 */
export function ReceiveLog({
  game,
  busy,
  freshSeqs,
  pending,
  logRef,
  onOpenHint,
  onRequestHint,
  viewAllHints = false,
  showReasons = false,
  onTogglePin,
  pinning,
  onReport,
  reportSending,
  children,
}: {
  game: GameView
  busy: boolean
  freshSeqs: Set<number>
  pending: Pending
  logRef?: RefObject<HTMLOListElement | null>
  onOpenHint: (index: number, el: HTMLElement) => void
  onRequestHint?: () => void
  viewAllHints?: boolean
  showReasons?: boolean
  onTogglePin?: (seq: number, pinned: boolean) => void
  /** 표시 요청이 진행 중인 질문의 seq(그 ★만 잠시 막는다) */
  pinning?: Set<number>
  /** 질문의 답 신고(결과 페이지). 실패하면 거절되는 Promise */
  onReport?: (seq: number, memo: string) => Promise<void>
  /** 신고를 보내는 중인 질문(seq). 응답 전까지 그 질문은 다시 열 수 없다 */
  reportSending?: ReadonlySet<number>
  children?: ReactNode
}) {
  // 보기 전환(전체 / ★ 표시만). 저장하지 않는다.
  const [onlyPinned, setOnlyPinned] = useState(false)
  // 신고 메모 칸이 열린 질문의 seq(한 번에 하나)
  const [reporting, setReporting] = useState<number | null>(null)
  const questions = onlyPinned ? game.questions.filter((q) => q.pinned) : game.questions
  const entries: Entry[] = [
    ...questions.map((item) => ({ kind: 'question' as const, item })),
    ...(onlyPinned ? [] : game.guesses.map((item) => ({ kind: 'guess' as const, item }))),
  ].sort((a, b) => a.item.seq - b.item.seq)
  return (
    <div className="radio-unit">
      <div className="transcript radio">
        <div className="radio-roll" aria-hidden />
        <div className="transcript-head">
          <WatcherEye />
          <h2>수신 기록</h2>
          {game.status === 'PLAYING' ? (
            <span className="signal">
              <i aria-hidden />
              응시자와 연결됨
            </span>
          ) : (
            <span className="signal off">
              <i aria-hidden />
              교신 종료
            </span>
          )}
          <UsageBar game={game} busy={busy} onOpen={onOpenHint} onRequest={onRequestHint} viewAll={viewAllHints} />
          <div className="log-filter" role="group" aria-label="수신 기록 보기">
            <button type="button" aria-pressed={!onlyPinned} onClick={() => setOnlyPinned(false)}>
              전체
            </button>
            <button type="button" aria-pressed={onlyPinned} onClick={() => setOnlyPinned(true)}>
              ★ 표시만
            </button>
          </div>
        </div>
        <ol ref={logRef} className="log" aria-live="polite" tabIndex={0} aria-label="수신 기록 목록">
          {onlyPinned && entries.length === 0 && (
            <li className="empty">
              {onTogglePin ? '표시한 질문이 없습니다. 질문 옆 ☆를 눌러 표시하세요.' : '표시한 질문이 없습니다.'}
            </li>
          )}
          {!onlyPinned && entries.length === 0 && !pending && (
            <li className="empty">
              <span className="example">{'//'} 수신 기록 없음</span>
              <br />
              응시자는 아직 아무 말도 하지 않았다.
              <br />
              예, 아니오로 답할 수 있는 것만 물어라.
            </li>
          )}
          {entries.map((e) => {
            const isNew = freshSeqs.has(e.item.seq)
            if (e.kind === 'question') {
              const a = answerText(e.item)
              const rejected = e.item.no === null
              const line = propositionLine(e.item)
              const reason = showReasons ? e.item.reason : null
              return (
                <li key={`q${e.item.seq}`} className={`entry ${rejected ? 'entry-rejected' : ''} ${isNew ? 'fresh' : ''}`}>
                  <span className="entry-no">{rejected ? '반려' : `Q${e.item.no}`}</span>
                  <PinMark question={e.item} onToggle={onTogglePin} busy={pinning?.has(e.item.seq) ?? false} />
                  <p className="entry-text">{e.item.text}</p>
                  <Transmission text={a.say} animate={isNew} className={`ans s-${a.tone}`} />
                  <span className="stamp-note">
                    {line && <span className="proposition">{line}</span>}
                    {a.note}
                  </span>
                  {reason && (
                    <p className="entry-reason">
                      <span className="entry-reason-label">판정 근거</span>
                      {reason}
                    </p>
                  )}
                  {onReport && (
                    <div className="entry-report">
                      {e.item.reported ? (
                        <span className="report-done">신고됨</span>
                      ) : reporting === e.item.seq ? (
                        <ReportForm
                          onSubmit={async (memo) => {
                            const seq = e.item.seq
                            await onReport(seq, memo)
                            // 기다리는 사이 다른 질문의 칸을 열었으면 그 칸은 그대로 둔다.
                            setReporting((open) => (open === seq ? null : open))
                          }}
                          onCancel={() => setReporting(null)}
                        />
                      ) : reportSending?.has(e.item.seq) ? (
                        <button type="button" className="report-open" disabled>
                          보내는 중
                        </button>
                      ) : (
                        <button type="button" className="report-open" onClick={() => setReporting(e.item.seq)}>
                          신고
                        </button>
                      )}
                    </div>
                  )}
                </li>
              )
            }
            return (
              <li key={`g${e.item.seq}`} className={`entry entry-guess ${isNew ? 'fresh' : ''}`}>
                <span className="entry-no">추리</span>
                <p className="entry-text">{e.item.text}</p>
                <Transmission
                  text={CLOSENESS_LINES[e.item.closeness]}
                  animate={isNew}
                  className={`ans ${e.item.correct ? 's-yes' : 's-guess'}`}
                />
                {!e.item.correct && e.item.matched && (
                  <GuessKeywords matched={e.item.matched} total={e.item.total ?? game.scenario.keywordCount} />
                )}
                {showReasons && e.item.reason && (
                  <p className="entry-reason">
                    <span className="entry-reason-label">판정 근거</span>
                    {e.item.reason}
                  </p>
                )}
              </li>
            )
          })}
          {pending && (
            <li className={`entry ${pending.mode === 'guess' ? 'entry-guess' : ''}`}>
              <span className="entry-no">{pending.mode === 'question' ? `Q${askedCount(game.questions) + 1}` : '추리'}</span>
              <p className="entry-text">{pending.text}</p>
              <span className="ans receiving">▓▒░ 수신 중</span>
            </li>
          )}
        </ol>
      </div>
      {children}
    </div>
  )
}

/** 신고 메모 칸. 보내는 중에는 다시 보낼 수 없고, 실패하면 메모를 두고 오류를 보인다. */
function ReportForm({ onSubmit, onCancel }: { onSubmit: (memo: string) => Promise<void>; onCancel: () => void }) {
  const [memo, setMemo] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (sending) return
    setSending(true)
    setError(null)
    try {
      await onSubmit(memo.trim())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '신고를 보내지 못했습니다. 다시 시도해 주세요.')
      setSending(false)
    }
  }
  return (
    <form className="report-form" onSubmit={submit}>
      <textarea
        value={memo}
        maxLength={200}
        rows={2}
        aria-label="신고 메모"
        placeholder="무엇이 이상한가요? (선택)"
        readOnly={sending}
        autoFocus
        onChange={(e) => setMemo(e.target.value)}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="report-actions">
        <button type="button" disabled={sending} onClick={onCancel}>
          취소
        </button>
        <button className="report-send" disabled={sending}>
          {sending ? '보내는 중' : '신고 보내기'}
        </button>
      </div>
    </form>
  )
}

/** 질문의 표시(★). onToggle이 있으면 누를 수 있는 버튼, 없으면 표시한 질문에만 ★ 글자. */
function PinMark({
  question,
  onToggle,
  busy,
}: {
  question: QuestionRecord
  onToggle?: (seq: number, pinned: boolean) => void
  busy: boolean
}) {
  const pinned = question.pinned ?? false
  if (!onToggle) {
    return pinned ? (
      <span className="pin on" role="img" aria-label="표시한 질문">
        ★
      </span>
    ) : null
  }
  return (
    <button
      type="button"
      className={`pin ${pinned ? 'on' : ''}`}
      aria-pressed={pinned}
      disabled={busy}
      aria-label={question.no === null ? '반려 질문 표시' : `Q${question.no} 표시`}
      onClick={() => onToggle(question.seq, !pinned)}
    >
      {pinned ? '★' : '☆'}
    </button>
  )
}

/**
 * 틀린 추리 하나에서 맞힌 핵심: 개수, 맞힌 이름, 못 맞힌 칸(???).
 * 맞힌 이름을 먼저 두어 시나리오에서 몇 번째 키워드가 빠졌는지 드러내지 않는다.
 * 다 맞혔는데 틀렸으면 이야기가 진상과 어긋난 것이라 안내 문장을 붙인다.
 */
function GuessKeywords({ matched, total }: { matched: string[]; total: number }) {
  const missing = Math.max(0, total - matched.length)
  return (
    <span className="stamp-note guess-keywords">
      <span className="guess-count">{`핵심 ${matched.length} / ${total}`}</span>
      {matched.map((name, i) => (
        <span key={i} className="guess-hit">
          ✓ {name}
        </span>
      ))}
      {Array.from({ length: missing }, (_, i) => (
        <span key={`m${i}`} className="guess-miss" role="img" aria-label="못 맞힌 핵심">
          ???
        </span>
      ))}
      {missing === 0 && <span className="guess-story">핵심 키워드는 모두 담겼지만, 이야기가 진상과 맞지 않습니다.</span>}
    </span>
  )
}

/** 사용 횟수 막대. 질문할 때마다 차오르고, 힌트가 열리는 자리에 눈금을 둔다. */
function UsageBar({
  game,
  busy,
  onOpen,
  onRequest,
  viewAll,
}: {
  game: GameView
  busy: boolean
  onOpen: (index: number, el: HTMLElement) => void
  onRequest?: () => void
  viewAll: boolean
}) {
  const pct = (n: number) => `${(Math.min(n, game.limit) / game.limit) * 100}%`
  const canRequest = game.status === 'PLAYING' && onRequest !== undefined
  return (
    <div className="usage">
      <div className="usage-top">
        <span className="usage-label">
          사용 {game.used} / {game.limit}
        </span>
        {/* 막대 오른쪽 끝(40) 위: 사용을 다 쓰면 최종 추리 한 번 */}
        <span className={`usage-final ${game.finalChance ? 'on' : ''}`}>최종 추리</span>
      </div>
      <div
        className="usage-bar"
        role="progressbar"
        aria-label="사용 횟수"
        aria-valuemin={0}
        aria-valuemax={game.limit}
        aria-valuenow={game.used}
      >
        <div className="usage-fill" style={{ width: pct(game.used) }} />
        {/* 막대 위의 자리 선: 계시(10·20·30)와 최종 추리(40) */}
        {game.hintSteps.map((step) => (
          <span key={step} className={`usage-mark ${game.used >= step ? 'open' : ''}`} style={{ left: pct(step) }} aria-hidden />
        ))}
        <span className={`usage-mark final ${game.finalChance ? 'open' : ''}`} style={{ left: pct(game.limit) }} aria-hidden />
      </div>
      {/* 힌트 눈금: 열린 계시는 계시창, 다음 계시는 요청, 그 뒤는 잠김 */}
      <div className="usage-steps">
        {game.hintSteps.map((step, i) => {
          const no = i + 1
          const open = i < game.hints.length
          const next = !open && canRequest && game.nextHintAt === step
          // 결과 페이지: 열지 않은 계시도 눌러 볼 수 있다(모양은 잠긴 채로 두어 열지 않았음을 남긴다).
          const peek = !open && viewAll
          const label = open ? `계시 ${no}` : next ? `계시 ${no} 요청 (사용 ${step}으로)` : peek ? `계시 ${no} (열지 않음)` : `계시 ${no}`
          return (
            <button
              key={step}
              type="button"
              className={`usage-step ${open ? 'open' : next ? 'next' : peek ? 'locked peek' : 'locked'}`}
              style={{ left: pct(step) }}
              disabled={(!open && !next && !peek) || (next && busy)}
              onClick={(e) => (open || peek ? onOpen(i, e.currentTarget) : onRequest?.())}
            >
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
