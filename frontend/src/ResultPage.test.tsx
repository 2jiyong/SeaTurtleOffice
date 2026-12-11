import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type GameView } from './api.ts'
import ResultPage from './ResultPage.tsx'

vi.mock('./api.ts', async (importActual) => {
  const actual = await importActual<typeof import('./api.ts')>()
  return { ...actual, api: { game: vi.fn(), reset: vi.fn(), start: vi.fn(), report: vi.fn() } }
})
const { api } = await import('./api.ts')

const solved: GameView = {
  id: 'g1',
  scenario: { slug: 's', title: '사건', difficulty: 'normal', problem: '문제 문장', hintCount: 3, cover: null, keywordCount: 3, bonusCount: 1 },
  status: 'SOLVED',
  questions: [{ no: 1, seq: 1, text: '첫 질문', answer: 'YES' }],
  hints: [{ no: 1, seq: 2, text: '첫 계시', image: null }],
  guesses: [{ seq: 3, text: '추리', correct: true, closeness: 'CORRECT' }],
  used: 23,
  limit: 40,
  hintSteps: [10, 20, 30],
  finalChance: false,
  nextHintAt: null,
  reveal: {
    truth: '진상 문장',
    keywords: [
      { name: '청소부', description: '청소부가 쓸어 갔다.', found: true },
      { name: '월세', description: '월세를 못 냈다.', found: false },
    ],
    bonuses: [
      { name: '월세 체납', description: 'd1', found: true },
      { name: '증거가 남지 않음', description: 'd2', found: false },
    ],
    grade: 'B',
    bonusSaved: 5,
    adjustedUsed: 18,
    hints: [
      { no: 1, text: '첫 계시', image: null, opened: true },
      { no: 2, text: '둘째 계시', image: null, opened: false },
    ],
  },
}

async function openResult(
  overrides: Partial<GameView> = {},
  handlers: { onExit?: () => void; onResume?: () => void; onRestarted?: (id: string) => void } = {},
) {
  vi.mocked(api.game).mockResolvedValue({ ...solved, ...overrides })
  render(
    <ResultPage
      gameId="g1"
      onExit={handlers.onExit ?? (() => {})}
      onResume={handlers.onResume ?? (() => {})}
      onRestarted={handlers.onRestarted ?? (() => {})}
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
})
afterEach(cleanup)

describe('결과 페이지 머리', () => {
  it('정답이면 사건 해결, 지금 등급, 계산 줄(등급 기준표는 없다)', async () => {
    await openResult()
    expect(await screen.findByText('교신 종료 // 사건 기록 봉인')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '사건 해결' })).toBeTruthy()
    expect(screen.getByLabelText('B등급')).toBeTruthy()
    expect(screen.getByText('사용 23 − 보너스 5 = 18')).toBeTruthy()
    expect(screen.queryByRole('list', { name: /등급 기준/ })).toBeNull()
  })

  it('보너스가 없으면 사용 횟수만', async () => {
    await openResult({ reveal: { ...solved.reveal!, bonusSaved: 0, adjustedUsed: 23 } })
    expect(await screen.findByText('사용 23')).toBeTruthy()
  })

  it('실패와 포기는 미해결 종결과 보조 문구', async () => {
    const reveal = { ...solved.reveal!, grade: 'D' as const, bonusSaved: 0, adjustedUsed: 23 }
    await openResult({ status: 'FAILED', reveal })
    expect(await screen.findByRole('heading', { name: '미해결 종결' })).toBeTruthy()
    expect(screen.getByText('마지막 추리 실패 // 핵심 1/2 밝힘')).toBeTruthy()
    expect(screen.getByLabelText('D등급')).toBeTruthy()
    cleanup()
    await openResult({ status: 'GAVE_UP', reveal })
    expect(await screen.findByText('조사 중단 // 핵심 1/2 밝힘')).toBeTruthy()
  })

  it('들어오면 맨 위로 올리고 판정에 초점을 둔다', async () => {
    await openResult()
    const heading = await screen.findByRole('heading', { name: '사건 해결' })
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0)
    expect(document.activeElement).toBe(heading)
  })

  it('목록으로 버튼은 onExit', async () => {
    const onExit = vi.fn()
    await openResult({}, { onExit })
    await userEvent.click(await screen.findByRole('button', { name: '목록으로' }))
    expect(onExit).toHaveBeenCalledTimes(1)
  })
})

describe('결과 페이지 탭', () => {
  it('처음에는 진상 탭: 진상, 핵심 키워드, 보너스', async () => {
    await openResult()
    const tab = await screen.findByRole('tab', { name: '진상' })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('진상 문장')).toBeTruthy()
    expect(screen.getByText('청소부')).toBeTruthy()
    expect(screen.getByText('보너스 1/2')).toBeTruthy()
    expect(screen.getByText('맞힘')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '포기하고 진상 보기' })).toBeNull()
  })

  it('진상 탭은 정답 조건(핵심·보너스)을 먼저, 사건의 전말을 그다음에 보여 준다', async () => {
    await openResult()
    const conditions = await screen.findByRole('region', { name: '정답 조건' })
    const story = screen.getByRole('region', { name: '사건의 전말' })
    expect(conditions.compareDocumentPosition(story) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(conditions.textContent).toContain('핵심 01')
    expect(conditions.textContent).toContain('청소부')
    expect(conditions.textContent).toContain('놓침')
    expect(story.textContent).toContain('진상 문장')
  })

  it('추리로 맞힌 핵심과 보너스는 맞힘으로 표시한다', async () => {
    await openResult({ status: 'GAVE_UP', reveal: { ...solved.reveal!, grade: 'D' } })
    const conditions = await screen.findByRole('region', { name: '정답 조건' })
    const cards = conditions.querySelectorAll('.key-card')
    expect(cards[0].className).toContain('found')
    expect(cards[0].textContent).toContain('밝힘')
    expect(cards[1].className).not.toContain('found')
    expect(cards[1].textContent).toContain('놓침')
    expect(conditions.textContent).toContain('밝힌 핵심 1/2')
  })

  it('기록 탭은 사건 기록과 수신 기록을 함께, 읽기 전용으로', async () => {
    await openResult({ status: 'GAVE_UP', nextHintAt: 30, hints: [], reveal: { ...solved.reveal!, grade: 'D' } })
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    expect(screen.getByText('문제 문장')).toBeTruthy()
    expect(screen.getByText('첫 질문')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '수신 기록' })).toBeTruthy()
    expect(screen.queryByText('응시자와 연결됨')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /계시 \d 요청/ })).toBeNull()
  })

  it('기록 탭은 질문마다 판정 근거를 보여 준다', async () => {
    await openResult({ questions: [{ no: 1, seq: 1, text: '첫 질문', answer: 'YES', proposition: '첫 명제', reason: '진상의 근거 문장' }] })
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    expect(screen.getByText('판정 근거')).toBeTruthy()
    expect(screen.getByText('진상의 근거 문장')).toBeTruthy()
  })

  it('기록 탭은 추리마다 판정 근거를 보여 준다', async () => {
    await openResult({ guesses: [{ seq: 3, text: '추리', correct: true, closeness: 'CORRECT', reason: '추리 채점 근거 문장' }] })
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    expect(screen.getByText('판정 근거')).toBeTruthy()
    expect(screen.getByText('추리 채점 근거 문장')).toBeTruthy()
  })

  it('판정 근거가 없는 질문(예전 기록)에는 근거 칸을 두지 않는다', async () => {
    await openResult()
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    expect(screen.queryByText('판정 근거')).toBeNull()
  })

  it('기록 탭은 표시한 질문에 ★를 보여 주지만 바꿀 수는 없다', async () => {
    await openResult({ questions: [{ no: 1, seq: 1, text: '첫 질문', answer: 'YES', pinned: true }] })
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    expect(screen.queryByRole('button', { name: /표시$/ })).toBeNull()
    expect(screen.getByRole('img', { name: '표시한 질문' })).toBeTruthy()
  })

  it('기록 탭에서도 ★ 표시만으로 거를 수 있다', async () => {
    await openResult({
      questions: [
        { no: 1, seq: 1, text: '첫 질문', answer: 'YES', pinned: true },
        { no: 2, seq: 2, text: '둘째 질문', answer: 'NO', pinned: false },
      ],
    })
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    await userEvent.click(screen.getByRole('button', { name: '★ 표시만' }))
    expect(screen.getByText('첫 질문')).toBeTruthy()
    expect(screen.queryByText('둘째 질문')).toBeNull()
  })

  it('기록 탭에서 열린 계시를 다시 본다', async () => {
    await openResult()
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    await userEvent.click(screen.getByRole('button', { name: '계시 1' }))
    expect(screen.getByRole('dialog', { name: '계시 1' })).toBeTruthy()
  })

  it('기록 탭에서 열지 않은 계시도 눌러 본다', async () => {
    await openResult()
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
    await userEvent.click(screen.getByRole('button', { name: '계시 2 (열지 않음)' }))
    const dialog = screen.getByRole('dialog', { name: '계시 2' })
    expect(dialog.textContent).toContain('둘째 계시')
    expect(dialog.textContent).toContain('게임 중 열지 않은 계시')
  })

  it('진상 탭의 계시 칸에서 모든 계시를 보고, 계시창에서 넘겨 본다', async () => {
    await openResult()
    const section = await screen.findByRole('region', { name: '계시' })
    expect(section.textContent).toContain('연 계시 1/2')
    expect(section.textContent).toContain('열지 않음')
    await userEvent.click(within(section).getByRole('button', { name: '계시 1 보기' }))
    expect(screen.getByRole('dialog', { name: '계시 1' }).textContent).not.toContain('게임 중 열지 않은 계시')
    await userEvent.click(screen.getByRole('button', { name: '다음 계시' }))
    expect(screen.getByRole('dialog', { name: '계시 2' }).textContent).toContain('둘째 계시')
  })
})

describe('결과 페이지로 올 수 없는 게임', () => {
  it('진행 중인 게임이면 onResume', async () => {
    const onResume = vi.fn()
    await openResult({ status: 'PLAYING', reveal: null }, { onResume })
    await vi.waitFor(() => expect(onResume).toHaveBeenCalledTimes(1))
  })

  it('만료된 게임은 오류와 목록으로', async () => {
    vi.mocked(api.game).mockRejectedValue(new ApiError('없음', 404))
    render(<ResultPage gameId="g1" onExit={() => {}} onResume={() => {}} onRestarted={() => {}} />)
    expect(await screen.findByText('기록을 찾을 수 없습니다.')).toBeTruthy()
    expect(screen.getByRole('button', { name: '목록으로' })).toBeTruthy()
  })
})

describe('초기화', () => {
  async function openConfirm(onRestarted = vi.fn()) {
    const user = userEvent.setup()
    await openResult({}, { onRestarted })
    await user.click(await screen.findByRole('button', { name: '초기화' }))
    return { user, onRestarted }
  }

  it('초기화를 누르면 확인창이 뜬다', async () => {
    await openConfirm()
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('사건 기록 초기화')
    expect(dialog.textContent).toContain('이 사건의 질문, 추리, 계시 기록을 비우고 처음부터 다시 시작합니다.')
  })

  it('확인하면 지우고 새 판을 시작해 onRestarted로 넘긴다', async () => {
    vi.mocked(api.reset).mockResolvedValue(undefined)
    vi.mocked(api.start).mockResolvedValue({ ...solved, id: 'g2', status: 'PLAYING', reveal: null })
    const { user, onRestarted } = await openConfirm()
    const dialog = screen.getByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '초기화' }))
    await vi.waitFor(() => expect(onRestarted).toHaveBeenCalledWith('g2'))
    expect(api.reset).toHaveBeenCalledWith('g1')
    expect(api.start).toHaveBeenCalledWith('s')
    expect(vi.mocked(api.reset).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(api.start).mock.invocationCallOrder[0])
  })

  it('초기화가 끝나면 통계에 case_reset을 남긴다', async () => {
    const track = vi.fn()
    window.umami = { track }
    vi.mocked(api.reset).mockResolvedValue(undefined)
    vi.mocked(api.start).mockResolvedValue({ ...solved, id: 'g2', status: 'PLAYING', reveal: null })
    const { user, onRestarted } = await openConfirm()
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '초기화' }))
    await vi.waitFor(() => expect(onRestarted).toHaveBeenCalled())
    expect(track).toHaveBeenCalledWith('case_reset', { scenario: 's' })
    delete window.umami
  })

  it('취소하면 아무 요청도 하지 않는다', async () => {
    const { user } = await openConfirm()
    await user.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.reset).not.toHaveBeenCalled()
  })

  it('지우기에 실패하면 오류를 보이고 결과 페이지에 머문다', async () => {
    vi.mocked(api.reset).mockRejectedValue(new ApiError('서버 오류', 500))
    const { user, onRestarted } = await openConfirm()
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '초기화' }))
    expect(await screen.findByText('서버 오류')).toBeTruthy()
    expect(onRestarted).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: '사건 해결' })).toBeTruthy()
  })

  it('지운 뒤 새 판 시작만 실패했으면, 다시 누를 때 이미 지워진 판(404)을 넘기고 새로 시작한다', async () => {
    vi.mocked(api.reset).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError('게임을(를) 찾을 수 없습니다', 404))
    vi.mocked(api.start)
      .mockRejectedValueOnce(new ApiError('응답이 너무 늦습니다. 다시 시도해 주세요.', 0))
      .mockResolvedValueOnce({ ...solved, id: 'g2', status: 'PLAYING', reveal: null })
    const { user, onRestarted } = await openConfirm()
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '초기화' }))
    expect(await screen.findByText('응답이 너무 늦습니다. 다시 시도해 주세요.')).toBeTruthy()
    expect(onRestarted).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '초기화' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '초기화' }))
    await vi.waitFor(() => expect(onRestarted).toHaveBeenCalledWith('g2'))
  })
})

describe('답 신고', () => {
  const two = {
    questions: [
      { no: 1, seq: 1, text: '첫 질문', answer: 'YES' as const },
      { no: 2, seq: 2, text: '둘째 질문', answer: 'NO' as const },
    ],
  }
  async function openRecords(overrides: Partial<GameView> = two) {
    await openResult(overrides)
    await userEvent.click(await screen.findByRole('tab', { name: '기록' }))
  }

  it('질문마다 신고 버튼이 있고, 누르면 메모 칸과 보내기 버튼이 열린다', async () => {
    await openRecords()
    expect(screen.getAllByRole('button', { name: '신고' })).toHaveLength(2)
    await userEvent.click(screen.getAllByRole('button', { name: '신고' })[0])
    const memo = screen.getByRole('textbox', { name: '신고 메모' }) as HTMLTextAreaElement
    expect(memo.maxLength).toBe(200)
    expect(memo.placeholder).toBe('무엇이 이상한가요? (선택)')
    expect(screen.getByRole('button', { name: '신고 보내기' })).toBeTruthy()
  })

  it('메모를 쓰고 보내면 신고됨으로 바뀐다', async () => {
    vi.mocked(api.report).mockResolvedValue(undefined)
    await openRecords()
    await userEvent.click(screen.getAllByRole('button', { name: '신고' })[0])
    await userEvent.type(screen.getByRole('textbox', { name: '신고 메모' }), '답이 이상해요')
    await userEvent.click(screen.getByRole('button', { name: '신고 보내기' }))
    expect(api.report).toHaveBeenCalledWith('g1', 1, '답이 이상해요')
    await screen.findByText('신고됨')
    expect(screen.queryByRole('textbox', { name: '신고 메모' })).toBeNull()
    expect(screen.getAllByRole('button', { name: '신고' })).toHaveLength(1)
  })

  it('이미 신고한 질문은 처음부터 신고됨이다', async () => {
    await openRecords({ questions: [{ no: 1, seq: 1, text: '첫 질문', answer: 'YES', reported: true }] })
    expect(screen.getByText('신고됨')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '신고' })).toBeNull()
  })

  it('보내기가 실패하면 메모와 칸을 두고 오류를 보인다', async () => {
    vi.mocked(api.report).mockRejectedValue(new ApiError('이미 신고한 질문입니다', 409))
    await openRecords()
    await userEvent.click(screen.getAllByRole('button', { name: '신고' })[0])
    await userEvent.type(screen.getByRole('textbox', { name: '신고 메모' }), '메모')
    await userEvent.click(screen.getByRole('button', { name: '신고 보내기' }))
    expect((await screen.findByRole('alert')).textContent).toBe('이미 신고한 질문입니다')
    expect((screen.getByRole('textbox', { name: '신고 메모' }) as HTMLTextAreaElement).value).toBe('메모')
  })

  it('다른 질문의 신고를 누르면 앞의 칸은 닫힌다', async () => {
    await openRecords()
    const [first, second] = screen.getAllByRole('button', { name: '신고' })
    await userEvent.click(first)
    await userEvent.click(second)
    expect(screen.getAllByRole('textbox', { name: '신고 메모' })).toHaveLength(1)
  })

  it('앞의 신고가 늦게 끝나도 지금 쓰고 있는 다른 질문의 메모 칸은 닫지 않는다', async () => {
    let finish: () => void = () => {}
    vi.mocked(api.report).mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    await openRecords()
    const [first, second] = screen.getAllByRole('button', { name: '신고' })
    await userEvent.click(first)
    await userEvent.click(screen.getByRole('button', { name: '신고 보내기' }))
    await userEvent.click(second)
    await userEvent.type(screen.getByRole('textbox', { name: '신고 메모' }), '둘째 메모')
    finish()
    await screen.findByText('신고됨')
    expect((screen.getByRole('textbox', { name: '신고 메모' }) as HTMLTextAreaElement).value).toBe('둘째 메모')
  })

  it('보내는 중인 질문은 다른 칸을 열거나 탭을 옮겨도 응답 전까지 다시 보낼 수 없다', async () => {
    let finish: () => void = () => {}
    vi.mocked(api.report).mockImplementationOnce(() => new Promise<void>((r) => (finish = r)))
    await openRecords()
    const [first, second] = screen.getAllByRole('button', { name: '신고' })
    await userEvent.click(first)
    await userEvent.click(screen.getByRole('button', { name: '신고 보내기' }))
    await userEvent.click(second)
    const busy = screen.getByRole('button', { name: '보내는 중' }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
    await userEvent.click(screen.getByRole('tab', { name: '진상' }))
    await userEvent.click(screen.getByRole('tab', { name: '기록' }))
    expect((screen.getByRole('button', { name: '보내는 중' }) as HTMLButtonElement).disabled).toBe(true)
    finish()
    await screen.findByText('신고됨')
    expect(api.report).toHaveBeenCalledTimes(1)
  })

  it('네트워크 오류는 한국어로 다시 시도하라고 알린다', async () => {
    vi.mocked(api.report).mockRejectedValue(new TypeError('Failed to fetch'))
    await openRecords()
    await userEvent.click(screen.getAllByRole('button', { name: '신고' })[0])
    await userEvent.click(screen.getByRole('button', { name: '신고 보내기' }))
    expect((await screen.findByRole('alert')).textContent).toBe('신고를 보내지 못했습니다. 다시 시도해 주세요.')
  })

  it('취소로 닫는다', async () => {
    await openRecords()
    await userEvent.click(screen.getAllByRole('button', { name: '신고' })[0])
    await userEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('textbox', { name: '신고 메모' })).toBeNull()
  })
})
