import { useEffect, useRef, type FormEvent } from 'react'

/** 추리 한 번의 최대 글자 수(백엔드 GuessRequest와 같다). */
export const GUESS_LIMIT = 1000

/** 추리 안내문. 응시자의 대사가 아니라 안내 말투로 둔다. */
export const GUESS_NOTICE =
  '문제 속 이상한 점마다 그 이유를 모두 작성해야 합니다. 알고 있어도 쓰지 않은 내용은 밝히지 않은 것으로 봅니다.'

/**
 * 추리 작성 모드. 송신 단말(질문 입력) 자리에 들어가, 위의 수신 기록을 보며 추리를 쓴다.
 * 질문 입력과는 머리·테두리·버튼을 다르게 해 헷갈려 보내지 않게 한다. Enter는 줄바꿈이고, 송신 버튼으로만 보낸다.
 * 쓰던 글은 부모(GamePage)가 들고 있어서 돌아갔다 다시 열어도 남는다. 보내고 나서야 비운다.
 * 송신이 끝나면 부모가 작성 모드를 닫는다. 실패하면 쓴 글을 그대로 두고 오류를 알린다.
 * 송신 중에는 돌아가거나 다시 보낼 수 없다. 다른 요청(계시 요청 등)이 진행 중이면(busy) 쓰기는 되지만 보낼 수 없다.
 * Esc로 돌아간다(한글 조합 중 제외). 계시창·확인창이 떠 있으면(modalOpen) Esc는 그 창만 닫는다.
 */
export default function GuessComposer({
  text,
  onText,
  costNote,
  finalChance,
  pending,
  busy,
  modalOpen,
  error,
  onSubmit,
  onClose,
}: {
  text: string
  onText: (text: string) => void
  costNote: string
  finalChance: boolean
  pending: boolean
  busy: boolean
  modalOpen: boolean
  error: string | null
  onSubmit: (text: string) => void
  onClose: () => void
}) {
  const boxRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    boxRef.current?.focus()
  }, [])

  // 송신이 실패하면 초점을 추리 칸으로 돌려준다(누른 버튼은 송신 중에 막혀 초점을 잃는다).
  useEffect(() => {
    if (!pending && error) boxRef.current?.focus()
  }, [pending, error])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending && !modalOpen && !e.isComposing) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, pending, modalOpen])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const value = text.trim()
    if (!value || pending || busy) return
    onSubmit(value)
  }

  return (
    <section className="composer guess-composer" aria-labelledby="guess-title">
      <div className="terminal-head">
        <span>송신 단말 {'//'} 추리 작성</span>
      </div>
      <h2 id="guess-title" className="guess-title">
        추리 작성
      </h2>
      {finalChance && <p className="final-chance">질문을 모두 썼습니다. 마지막 추리 기회가 한 번 남았습니다.</p>}
      <p id="guess-notice" className="guess-notice" role="note">
        {GUESS_NOTICE}
      </p>
      <form onSubmit={submit}>
        <textarea
          ref={boxRef}
          value={text}
          maxLength={GUESS_LIMIT}
          rows={4}
          aria-label="추리"
          aria-describedby="guess-notice guess-cost"
          placeholder="사건의 전말을 송신하라. 무엇이 일어났고, 누가 왜 그랬는지."
          readOnly={pending}
          onChange={(e) => onText(e.target.value)}
        />
        <p className="guess-note">
          <span>
            {text.length}/{GUESS_LIMIT}
          </span>
          <span id="guess-cost">{costNote}</span>
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="guess-actions">
          <button type="button" className="guess-back" disabled={pending} onClick={onClose}>
            돌아가기
          </button>
          <button className="guess-send" disabled={!text.trim() || pending || busy}>
            {pending ? '수신 대기' : '추리 송신'}
          </button>
        </div>
      </form>
    </section>
  )
}
