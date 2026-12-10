import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_TEXT, ApiError, type GameView } from './api.ts'
import GamePage from './GamePage.tsx'

// 네트워크(api)만 바꾼다. 응답 시점은 테스트가 정한다.
vi.mock('./api.ts', async (importActual) => {
  const actual = await importActual<typeof import('./api.ts')>()
  return {
    ...actual,
    api: { game: vi.fn(), ask: vi.fn(), guess: vi.fn(), hint: vi.fn(), giveUp: vi.fn(), pin: vi.fn() },
  }
})
const { api } = await import('./api.ts')

// 소리는 무엇을 어떤 순서로 내는지만 본다. 답·추리 소리는 1.2초·1.3초 뒤에 끝난다고 둔다.
vi.mock('./sound.ts', () => ({
  playAnswer: vi.fn(() => 1.2),
  playGuess: vi.fn(() => 1.3),
  playHint: vi.fn(),
  playEnd: vi.fn(),
  preloadVoices: vi.fn(),
  unlockAudio: vi.fn(),
}))
const sound = await import('./sound.ts')

const game: GameView = {
  id: 'g1',
  scenario: { slug: 's', title: '사건', difficulty: 'normal', problem: '문제', hintCount: 3, cover: null, keywordCount: 3, bonusCount: 1 },
  status: 'PLAYING',
  questions: [],
  hints: [],
  guesses: [],
  used: 0,
  limit: 40,
  hintSteps: [10, 20, 30],
  finalChance: false,
  nextHintAt: 10,
  reveal: null,
}

/** 끝나지 않는 요청: 테스트 동안 '진행 중' 상태를 유지한다. */
const never = () => new Promise<never>(() => {})

async function openGame(overrides: Partial<GameView> = {}) {
  vi.mocked(api.game).mockResolvedValue({ ...game, ...overrides })
  render(<GamePage gameId="g1" onExit={() => {}} onEnded={() => {}} />)
  await screen.findByRole('button', { name: '송신 ▶' })
}

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo
  vi.spyOn(window, 'confirm')
})
afterEach(cleanup)

describe('요청이 진행 중일 때 게임 상태를 바꾸는 버튼', () => {
  it('힌트를 받는 중에는 힌트를 다시 요청하지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.hint).mockImplementation(never)

    const hint = screen.getByRole('button', { name: /계시 \d 요청/ })
    await user.click(hint)
    await user.click(hint)

    expect(api.hint).toHaveBeenCalledTimes(1)
  })

  it('힌트를 받는 중에는 포기할 수 없다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.hint).mockImplementation(never)

    await user.click(screen.getByRole('button', { name: /계시 \d 요청/ }))
    await user.click(screen.getByRole('button', { name: /포기하고 진상 보기/ }))

    expect(api.giveUp).not.toHaveBeenCalled()
  })

  it('힌트를 받는 중에는 질문을 보내지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.hint).mockImplementation(never)

    await user.click(screen.getByRole('button', { name: /계시 \d 요청/ }))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '건물주가 했나요?{Enter}')

    expect(api.ask).not.toHaveBeenCalled()
  })

  it('질문을 판정하는 중에는 힌트를 요청할 수 없다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.ask).mockImplementation(never as () => Promise<GameView>)

    await user.type(screen.getByRole('textbox', { name: '질문' }), '건물주가 했나요?{Enter}')
    await user.click(screen.getByRole('button', { name: /계시 \d 요청/ }))

    expect(api.ask).toHaveBeenCalledTimes(1)
    expect(api.hint).not.toHaveBeenCalled()
  })
})

describe('질문 기록', () => {
  it('진행자의 말과 그 아래 안내 문장을 보여 준다', async () => {
    await openGame({ questions: [{ no: 1, seq: 1, text: '건물주는 몇 살인가요?', answer: 'IRRELEVANT_UNDECIDED' }] })
    expect(screen.getByText('중요하지 않단다')).toBeTruthy()
    expect(screen.getByText('사건에서 정하지 않은 세부사항이라, 예든 아니오든 상관없습니다.')).toBeTruthy()
  })

  it('게임 중에는 판정 근거를 보여 주지 않는다', async () => {
    await openGame({ questions: [{ no: 1, seq: 1, text: 'a', answer: 'YES', reason: '진상의 근거 문장' }] })
    expect(screen.queryByText('진상의 근거 문장')).toBeNull()
  })

  it('말이 같은 두 코드는 같은 도장 색을 쓴다', async () => {
    await openGame({
      questions: [
        { no: 1, seq: 1, text: 'a', answer: 'PARTIAL_SOME' },
        { no: 2, seq: 2, text: 'b', answer: 'PARTIAL_CONDITION' },
      ],
    })
    const stamps = screen.getAllByText('어느정도는 그렇단다')
    expect(stamps[0].className).toBe(stamps[1].className)
    expect(stamps[0].className).toContain('s-partial')
  })

  it('답 아래에 진행자가 읽은 명제를 보여 준다', async () => {
    await openGame({
      questions: [
        { no: 1, seq: 1, text: '꼬마는 엄지가 아닌가요?', answer: 'NO', proposition: '꼬마는 엄지가 아니다' },
      ],
    })
    expect(screen.getByText('명제: 꼬마는 엄지가 아니다')).toBeTruthy()
  })

  it('반려된 질문은 번호 대신 반려로 보이고 다시 물어 달라고 한다', async () => {
    await openGame({
      used: 0,
      questions: [
        { no: null, seq: 1, text: '왜 잘랐나요?', answer: 'INVALID_FORM', proposition: null },
        { no: null, seq: 2, text: '진상 알려줘', answer: 'INVALID_TRUTH', proposition: null },
      ],
    })
    expect(screen.getAllByText('반려')).toHaveLength(2)
    expect(screen.getAllByText('다시 물어보렴')).toHaveLength(2)
    expect(screen.getByText('예·아니오로 답할 수 있게 바꿔 물어보세요. 질문 횟수는 쓰지 않았어요.')).toBeTruthy()
    expect(screen.getByText('진상은 직접 알려 줄 수 없어요. 질문 횟수는 쓰지 않았어요.')).toBeTruthy()
  })

  it('예전 기록의 형식 오류(번호 있음)는 예전 문구 그대로다', async () => {
    await openGame({ questions: [{ no: 1, seq: 1, text: '왜?', answer: 'INVALID_FORM' }] })
    expect(screen.getByText('Q1')).toBeTruthy()
    expect(screen.getByText('말해줄 수 없단다')).toBeTruthy()
    expect(screen.queryByText(/질문 횟수는 쓰지 않았어요/)).toBeNull()
  })

  it('받는 중인 질문 번호는 반려를 빼고 센다', async () => {
    const user = userEvent.setup()
    await openGame({
      used: 1,
      questions: [
        { no: null, seq: 1, text: '왜?', answer: 'INVALID_FORM' },
        { no: 1, seq: 2, text: 'a', answer: 'YES' },
      ],
    })
    vi.mocked(api.ask).mockImplementation(never)
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'b{Enter}')
    expect(await screen.findByText('Q2')).toBeTruthy()
  })

  it('증거 표시를 보여 주지 않는다', async () => {
    await openGame({ questions: [{ no: 1, seq: 1, text: 'a', answer: 'YES' }] })
    expect(screen.queryByText(/증거/)).toBeNull()
  })
})

it('ANSWER_TEXT가 9개 코드를 모두 담는다', () => {
  expect(Object.keys(ANSWER_TEXT)).toEqual([
    'YES',
    'NO',
    'PARTIAL_SOME',
    'PARTIAL_CONDITION',
    'IRRELEVANT_UNRELATED',
    'IRRELEVANT_UNDECIDED',
    'INVALID_FORM',
    'INVALID_TRUTH',
    'INVALID_RULE',
  ])
})

it('기록이 없으면 응시자의 침묵과 질문 규칙만 짧게 보여 준다', async () => {
  await openGame({})
  expect(screen.getByText(/응시자는 아직 아무 말도 하지 않았다/)).toBeTruthy()
  expect(screen.getByText(/예, 아니오로 답할 수 있는 것만 물어라/)).toBeTruthy()
  expect(screen.queryByText(/건물주/)).toBeNull()
})

describe('추리 결과와 진상 공개', () => {
  it('오답 추리에는 한마디 아래에 맞힌 개수와 맞힌 이름, 못 맞힌 칸을 보여 준다', async () => {
    await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'ONE_SHORT', matched: ['가', '다'] }] })
    const log = screen.getByRole('list', { name: '수신 기록 목록' })
    expect(log.textContent).toContain('거의 다 왔구나.')
    expect(log.textContent).toContain('핵심 2 / 3')
    // 맞힌 이름 먼저, 못 맞힌 칸은 뒤
    expect(log.textContent).toMatch(/가.*다.*\?\?\?/)
    expect(screen.getAllByLabelText('못 맞힌 핵심')).toHaveLength(1)
    expect(log.textContent).not.toContain('보너스')
    expect(log.textContent).not.toContain('이야기가 진상과 맞지 않습니다')
  })

  it('하나도 못 맞힌 추리에는 0개와 못 맞힌 칸을 모두 보여 준다', async () => {
    await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'FAR', matched: [], total: 3 }] })
    const log = screen.getByRole('list', { name: '수신 기록 목록' })
    expect(log.textContent).toContain('아직 멀었단다.')
    expect(log.textContent).toContain('핵심 0 / 3')
    expect(screen.getAllByLabelText('못 맞힌 핵심')).toHaveLength(3)
    expect(log.textContent).not.toContain('이야기가 진상과 맞지 않습니다')
  })

  it('핵심을 모두 맞혔는데 틀리면 안내 문장을 붙인다', async () => {
    await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'ONE_SHORT', matched: ['가', '나', '다'] }] })
    const log = screen.getByRole('list', { name: '수신 기록 목록' })
    expect(log.textContent).toContain('핵심 3 / 3')
    expect(log.textContent).toContain('핵심 키워드는 모두 담겼지만, 이야기가 진상과 맞지 않습니다.')
    expect(log.textContent).not.toContain('???')
  })

  it('분모는 추리할 때의 핵심 개수를 쓴다', async () => {
    // 지금 시나리오는 핵심 3개(keywordCount)지만, 이 추리는 핵심이 4개일 때 냈다.
    await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'ONE_SHORT', matched: ['가', '나', '다'], total: 4 }] })
    const log = screen.getByRole('list', { name: '수신 기록 목록' })
    expect(log.textContent).toContain('핵심 3 / 4')
    expect(screen.getAllByLabelText('못 맞힌 핵심')).toHaveLength(1)
    expect(log.textContent).not.toContain('이야기가 진상과 맞지 않습니다')
  })

  it('예전 추리는 한마디만 보여 준다', async () => {
    await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'FAR', matched: null }] })
    const log = screen.getByRole('list', { name: '수신 기록 목록' })
    expect(log.textContent).toContain('아직 멀었단다.')
    expect(log.textContent).not.toMatch(/핵심 \d/)
  })

  it('추리마다 자기 결과만 보여 준다', async () => {
    await openGame({
      guesses: [
        { seq: 1, text: 'a', correct: false, closeness: 'TWO_SHORT', matched: ['가'] },
        { seq: 2, text: 'b', correct: false, closeness: 'ONE_SHORT', matched: ['가', '나', '다'] },
      ],
    })
    const items = screen.getAllByText(/핵심 \d \/ 3/)
    expect(items.map((el) => el.textContent)).toEqual(['핵심 1 / 3', '핵심 3 / 3'])
    expect(screen.getAllByText('핵심 키워드는 모두 담겼지만, 이야기가 진상과 맞지 않습니다.')).toHaveLength(1)
  })
})

describe('사용 횟수와 점수', () => {
  it('사용 막대와 힌트 자리를 보여 준다', async () => {
    await openGame({ used: 13, nextHintAt: 20, hints: [{ no: 1, seq: 101, text: 'h1', image: null }] })
    expect(screen.getByText('사용 13 / 40')).toBeTruthy()
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('13')
    expect(screen.getByRole('button', { name: '계시 2 요청 (사용 20으로)' })).toBeTruthy()
  })

  it('힌트가 다 열리면 힌트 받기 버튼을 숨긴다', async () => {
    vi.mocked(api.game).mockResolvedValue({ ...game, used: 30, nextHintAt: null, hints: [{ no: 1, seq: 101, text: 'a', image: null }, { no: 2, seq: 102, text: 'b', image: null }, { no: 3, seq: 103, text: 'c', image: null }] })
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={() => {}} />)
    await screen.findByText('사용 30 / 40')
    expect(screen.queryByRole('button', { name: /계시 \d 요청/ })).toBeNull()
  })

  it('마지막 기회에는 질문을 막고 추리 작성을 바로 연다', async () => {
    vi.mocked(api.game).mockResolvedValue({ ...game, used: 40, finalChance: true, nextHintAt: null })
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={() => {}} />)
    // 추리 작성은 화면이 그려진 뒤 효과에서 열린다.
    const region = await screen.findByRole('region', { name: '추리 작성' })
    expect(region.textContent).toContain('질문을 모두 썼습니다. 마지막 추리 기회가 한 번 남았습니다.')
    expect(region.textContent).toContain('이 추리는 횟수를 쓰지 않습니다.')
    await userEvent.click(screen.getByRole('button', { name: '돌아가기' }))
    expect((screen.getByRole('textbox', { name: '질문' }) as HTMLTextAreaElement).disabled).toBe(true)
  })

  it('마지막 기회에 추리 작성에서 돌아가도 추리 제출 버튼으로 다시 연다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.game).mockResolvedValue({ ...game, used: 40, finalChance: true, nextHintAt: null })
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={() => {}} />)
    await screen.findByRole('region', { name: '추리 작성' })
    await user.click(screen.getByRole('button', { name: '돌아가기' }))
    expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    expect(screen.getByRole('region', { name: '추리 작성' })).toBeTruthy()
  })

  it('질문 응답으로 받은 게임 상태로 화면을 바꾼다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 9 })
    vi.mocked(api.ask).mockResolvedValue({
      ...game,
      used: 10,
      hints: [{ no: 1, seq: 101, text: '첫 힌트', image: null }],
      nextHintAt: 20,
      questions: [{ no: 1, seq: 1, text: 'q', answer: 'YES' }],
    })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    expect(await screen.findByText('첫 힌트')).toBeTruthy()
    expect(screen.getByText('사용 10 / 40')).toBeTruthy()
  })


})

describe('기록이 늘어날 때 화면 위치', () => {
  it('새 기록이 오면 수신 기록 칸 안에서만 맨 아래로 스크롤한다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(Element.prototype.scrollTo).mockClear()
    vi.mocked(api.ask).mockResolvedValue({ ...game, used: 1, questions: [{ no: 1, seq: 1, text: 'q', answer: 'YES' }] })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    await screen.findByText('그렇단다')
    const log = document.querySelector('.log')
    expect(vi.mocked(Element.prototype.scrollTo).mock.contexts).toContain(log)
    expect(window.scrollTo).not.toHaveBeenCalled()
  })
})

describe('응시자 무전 수신 기록', () => {
  it('계시는 수신 기록 줄에 없고, 막대에서 계시창으로 연다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 11, nextHintAt: 20, hints: [{ no: 1, seq: 2, text: '첫 계시', image: null }] })
    expect(document.querySelector('.log')?.textContent).not.toContain('계시')
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    const dialog = screen.getByRole('dialog', { name: '계시 1' })
    expect(dialog.textContent).toContain('첫 계시')
    await user.click(screen.getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('다음 계시 눈금으로 힌트를 요청하고, 잠긴 계시는 누를 수 없다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 11, nextHintAt: 20, hints: [{ no: 1, seq: 2, text: 'a', image: null }] })
    vi.mocked(api.hint).mockImplementation(never)
    expect((screen.getByRole('button', { name: '계시 3' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: '계시 2 요청 (사용 20으로)' }))
    expect(api.hint).toHaveBeenCalledTimes(1)
  })

  it('계시창은 그림이 있을 때만 그림을 보여 준다', async () => {
    const user = userEvent.setup()
    await openGame({
      used: 21,
      nextHintAt: 30,
      hints: [
        { no: 1, seq: 1, text: 'a', image: '/api/scenarios/s/images/hint-1' },
        { no: 2, seq: 2, text: 'b', image: null },
      ],
    })
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    expect(screen.getByRole('img', { name: '계시 1 이미지' }).getAttribute('src')).toBe('/api/scenarios/s/images/hint-1')
    await user.click(screen.getByRole('button', { name: '계시 2 보기' }))
    expect(screen.getByRole('dialog', { name: '계시 2' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: /계시 \d 이미지/ })).toBeNull()
  })

  it('새로 열린 계시는 계시창이 자동으로 뜨고, 처음부터 있던 계시는 뜨지 않는다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 9, hints: [] })
    expect(screen.queryByRole('dialog')).toBeNull()
    vi.mocked(api.ask).mockResolvedValue({
      ...game,
      used: 10,
      nextHintAt: 20,
      questions: [{ no: 1, seq: 1, text: 'q', answer: 'YES' }],
      hints: [{ no: 1, seq: 2, text: '새 계시', image: null }],
    })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    expect(await screen.findByRole('dialog', { name: '계시 1' })).toBeTruthy()
  })

  it('클립보드에는 힌트 요청 버튼이 없고, 송신 단말 문구가 보인다', async () => {
    await openGame()
    expect(document.querySelector('.case-file')?.textContent).not.toContain('요청')
    expect(screen.getByText('송신 단말 // CH-07')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: '질문' }).getAttribute('placeholder')).toBe('예나 아니오로 답할 수 있는 질문을 입력하라')
    expect(screen.getByText(/모든 송신은 기록된다/)).toBeTruthy()
  })

  it('처음 불러온 기록은 연출 없이, 새로 온 답만 연출한다', async () => {
    const user = userEvent.setup()
    await openGame({ questions: [{ no: 1, seq: 1, text: 'q1', answer: 'NO' }] })
    expect(document.querySelectorAll('.transmitting')).toHaveLength(0)
    vi.mocked(api.ask).mockResolvedValue({
      ...game,
      used: 2,
      questions: [
        { no: 1, seq: 1, text: 'q1', answer: 'NO' },
        { no: 2, seq: 2, text: 'q2', answer: 'YES' },
      ],
    })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q2{Enter}')
    await vi.waitFor(() => expect(document.querySelectorAll('.transmitting')).toHaveLength(1))
  })

  it('수신 기록 머리와 정답 문구', async () => {
    await openGame({ guesses: [{ seq: 1, text: 't', correct: true, closeness: 'CORRECT', matched: ['가', '나', '다'] }] })
    expect(screen.getByText('수신 기록')).toBeTruthy()
    expect(screen.getByText('응시자와 연결됨')).toBeTruthy()
    expect(screen.getByText('모두 맞혔구나.')).toBeTruthy()
    // 맞힌 추리에는 개수·이름 줄이 없다.
    expect(screen.getByRole('list', { name: '수신 기록 목록' }).textContent).not.toMatch(/핵심 \d/)
  })

  it('사건 서류에 대표 이미지가 있으면 보여 준다', async () => {
    await openGame({ scenario: { ...game.scenario, cover: '/api/scenarios/s/images/cover' } })
    expect(screen.getByRole('img', { name: '사건 표지' }).getAttribute('src')).toBe('/api/scenarios/s/images/cover')
  })
})

describe('무전기 조작판', () => {
  it('송신 버튼은 기다리는 동안 수신 대기로 바뀌고 눌리지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.ask).mockImplementation(never as () => Promise<GameView>)
    expect(screen.getByRole('button', { name: '송신 ▶' })).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    const waiting = screen.getByRole('button', { name: '수신 대기' }) as HTMLButtonElement
    expect(waiting.disabled).toBe(true)
  })

  it('입력창은 질문 전용이고 질문·추리 탭이 없다. 추리는 따로 여는 버튼', async () => {
    await openGame()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByRole('textbox', { name: '질문' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '추리' })).toBeNull()
    expect(screen.getByRole('button', { name: '추리 제출' })).toBeTruthy()
  })
})

describe('계시창 넘기기', () => {
  const three = [
    { no: 1, seq: 101, text: '첫째', image: null },
    { no: 2, seq: 102, text: '둘째', image: null },
    { no: 3, seq: 103, text: '셋째', image: null },
  ]

  it('좌우 버튼으로 계시를 넘기고, 처음과 끝에서는 더 넘어가지 않는다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 30, nextHintAt: null, hints: three })
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    expect((screen.getByRole('button', { name: '이전 계시' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: '다음 계시' }))
    expect(screen.getByRole('dialog', { name: '계시 2' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '다음 계시' }))
    expect(screen.getByRole('dialog', { name: '계시 3' })).toBeTruthy()
    expect((screen.getByRole('button', { name: '다음 계시' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: '이전 계시' }))
    expect(screen.getByRole('dialog', { name: '계시 2' })).toBeTruthy()
  })

  it('키보드 왼쪽·오른쪽 화살표로도 넘긴다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 30, nextHintAt: null, hints: three })
    await user.click(screen.getByRole('button', { name: '계시 2' }))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('dialog', { name: '계시 3' })).toBeTruthy()
    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(screen.getByRole('dialog', { name: '계시 1' })).toBeTruthy()
  })

  it('계시가 하나뿐이면 좌우 버튼이 없다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 10, nextHintAt: 20, hints: [three[0]] })
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    expect(screen.queryByRole('button', { name: '다음 계시' })).toBeNull()
  })
})

describe('계시창 초점', () => {
  it('Tab 초점이 계시창 밖으로 나가지 않는다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 21, nextHintAt: 30, hints: [{ no: 1, seq: 1, text: 'a', image: null }, { no: 2, seq: 2, text: 'b', image: null }] })
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    const dialog = screen.getByRole('dialog')
    for (let i = 0; i < 5; i++) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
  })
})

describe('추리 작성 모드', () => {
  it('추리 제출을 누르면 송신 단말이 추리 작성 모드가 되고, 수신 기록은 그대로 보인다', async () => {
    const user = userEvent.setup()
    await openGame({ questions: [{ no: 1, seq: 1, text: '앞의 질문', answer: 'YES' }] })
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    const dialog = screen.getByRole('region', { name: '추리 작성' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('textbox', { name: '질문' })).toBeNull()
    expect(screen.getByRole('heading', { name: '수신 기록' })).toBeTruthy()
    expect(screen.getByText('앞의 질문')).toBeTruthy()
    const box = within(dialog).getByRole('textbox', { name: '추리' }) as HTMLTextAreaElement
    expect(box.maxLength).toBe(1000)
    expect(document.activeElement).toBe(box)
    expect(dialog.textContent).toContain('추리가 틀리면 사용 3을 씁니다.')
  })

  it('틀린 추리를 보내면 작성 모드가 닫히고 질문 입력창으로 돌아간다(질문으로 보내지 않는다)', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.guess).mockResolvedValue({ ...game, used: 3, guesses: [{ seq: 1, text: '내 추리', correct: false, closeness: 'FAR' }] })
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '내 추리')
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull())
    expect(api.guess).toHaveBeenCalledWith('g1', '내 추리')
    expect(api.ask).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '질문' }))
  })

  it('송신이 실패하면 작성 모드를 닫지 않고 쓴 글과 오류를 그대로 둔다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.guess).mockRejectedValue(new ApiError('응답이 너무 늦습니다. 다시 시도해 주세요.', 0))
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '긴 추리')
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    const dialog = await screen.findByRole('region', { name: '추리 작성' })
    await vi.waitFor(() => expect(dialog.textContent).toContain('응답이 너무 늦습니다.'))
    expect((within(dialog).getByRole('textbox', { name: '추리' }) as HTMLTextAreaElement).value).toBe('긴 추리')
  })

  it('보내면 작성 모드가 바로 닫히고, 판정을 기다리는 추리가 수신 기록에 보인다. 그동안 추리·질문은 막힌다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.guess).mockImplementation(never)
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '기다리는 추리')
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull()
    expect(document.querySelector('.entry-guess')?.textContent).toContain('기다리는 추리')
    expect((screen.getByRole('button', { name: '추리 제출' }) as HTMLButtonElement).disabled).toBe(true)
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    expect(api.ask).not.toHaveBeenCalled()
    expect(api.guess).toHaveBeenCalledTimes(1)
  })

  it('추리 작성 모드는 상황이 왜 일어났는지 빠짐없이 설명하라고 안내한다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    const region = screen.getByRole('region', { name: '추리 작성' })
    expect(within(region).getByRole('note').textContent).toBe(
      '문제에 나온 상황이 왜 일어났는지 빠짐없이 설명해야 합니다.',
    )
    expect(region.textContent).not.toContain('알아낸 사실을 빠짐없이')
  })

  it('추리 칸은 안내문과 비용 문구를 설명으로 가리킨다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    const box = screen.getByRole('textbox', { name: '추리' })
    const ids = (box.getAttribute('aria-describedby') ?? '').split(' ')
    const texts = ids.map((id) => document.getElementById(id)?.textContent)
    expect(texts).toContain('문제에 나온 상황이 왜 일어났는지 빠짐없이 설명해야 합니다.')
    expect(texts).toContain('추리가 틀리면 사용 3을 씁니다.')
  })

  it('추리 칸에서 Enter는 줄바꿈이고 보내지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    const box = screen.getByRole('textbox', { name: '추리' }) as HTMLTextAreaElement
    await user.type(box, '첫 줄{Enter}둘째 줄')
    expect(box.value).toBe('첫 줄\n둘째 줄')
    expect(api.guess).not.toHaveBeenCalled()
    expect(api.ask).not.toHaveBeenCalled()
  })

  it('돌아가기를 누르면 질문 입력으로 돌아가고 초점이 질문 칸에 간다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.click(screen.getByRole('button', { name: '돌아가기' }))
    expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull()
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '질문' })))
  })

  it('질문 입력창은 명확하게 물으라고 안내한다', async () => {
    await openGame()
    expect(document.querySelector('.question-tip')?.textContent).toContain('하나의 질문에는 하나의 의문만 담아라. 모호함을 버리고, 명확하게 물어라.')
  })

  it('추리 제출 버튼은 질문 입력줄 옆이 아니라 아래 줄에 있다', async () => {
    await openGame()
    const button = screen.getByRole('button', { name: '추리 제출' })
    expect(button.closest('.input-row')).toBeNull()
    expect(button.closest('.composer-foot')).not.toBeNull()
  })

  it('돌아갔다 다시 열어도 쓰던 추리가 남아 있고, 보내고 나서야 비운다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '길게 쓴 추리')
    await user.click(screen.getByRole('button', { name: '돌아가기' }))
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    expect((screen.getByRole('textbox', { name: '추리' }) as HTMLTextAreaElement).value).toBe('길게 쓴 추리')
    vi.mocked(api.guess).mockResolvedValue({ ...game, used: 3, guesses: [{ seq: 1, text: '길게 쓴 추리', correct: false, closeness: 'FAR' }] })
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull())
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    expect((screen.getByRole('textbox', { name: '추리' }) as HTMLTextAreaElement).value).toBe('')
  })

  it('한글 조합 중의 Esc로는 돌아가지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('region', { name: '추리 작성' })).toBeTruthy()
  })

  it('송신이 실패하면 오류를 알리고 초점을 추리 칸으로 돌려준다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.guess).mockRejectedValue(new ApiError('실패', 0))
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), 't')
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('실패')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '추리' }))
  })

  it('계시창이나 포기 확인창을 Esc로 닫아도 추리 작성은 그대로다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 12, nextHintAt: 20, hints: [{ no: 1, seq: 1, text: '첫 계시', image: null }] })
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.click(screen.getByRole('button', { name: '계시 1' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '계시 1' })).toBeNull()
    expect(screen.getByRole('region', { name: '추리 작성' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('region', { name: '추리 작성' })).toBeTruthy()
  })

  it('계시를 요청하는 동안에는 추리 송신이 막히고, 글은 계속 쓸 수 있다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.hint).mockImplementation(never)
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '쓰는 중')
    await user.click(screen.getByRole('button', { name: /계시 1 요청/ }))
    expect((screen.getByRole('button', { name: '추리 송신' }) as HTMLButtonElement).disabled).toBe(true)
    await user.type(screen.getByRole('textbox', { name: '추리' }), ' 더')
    expect((screen.getByRole('textbox', { name: '추리' }) as HTMLTextAreaElement).value).toBe('쓰는 중 더')
  })

  it('돌아가기와 Esc로 돌아간다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.click(screen.getByRole('button', { name: '돌아가기' }))
    expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '추리 작성' })).toBeNull()
  })
})

describe('사용 막대 표시', () => {
  it('막대 위에 계시 자리(10·20·30)와 최종 추리 자리(40) 선을 그린다', async () => {
    await openGame({ used: 13, hints: [{ no: 1, seq: 1, text: 'a', image: null }], nextHintAt: 20 })
    const marks = document.querySelectorAll('.usage-bar .usage-mark')
    expect(marks).toHaveLength(4)
    expect(document.querySelectorAll('.usage-bar .usage-mark.final')).toHaveLength(1)
    expect(screen.getByText('최종 추리')).toBeTruthy()
  })

  it('마지막 기회가 오면 최종 추리 표시가 켜진다', async () => {
    vi.mocked(api.game).mockResolvedValue({ ...game, used: 40, finalChance: true, nextHintAt: null })
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={() => {}} />)
    expect((await screen.findByText('최종 추리')).className).toContain('on')
  })
})

describe('사건 기록 화면', () => {
  it('사건 기록은 메인 화면과 같은 사건 파일 카드다: 표지 위에 제목, 아래에 문제', async () => {
    await openGame()
    expect(document.querySelector('.case-device')).toBeNull()
    const card = document.querySelector('.case-file')
    expect(card?.querySelector('.case-file-frame h1')?.textContent).toBe('사건')
    expect(card?.querySelector('.case-file-body')?.textContent).toContain('문제')
    expect(card?.textContent).toContain('사건 기록')
  })

  it('사건 파일에 밝혀야 할 핵심 개수만 보여 주고, 보너스 개수는 보여 주지 않는다', async () => {
    await openGame()
    const counts = document.querySelector('.case-file .case-counts')
    expect(counts?.textContent).toContain('핵심 3개')
    expect(counts?.textContent).not.toContain('보너스')
  })

  it('포기 버튼은 문제 본문과 떨어진 카드 아래 칸에 있다', async () => {
    await openGame()
    const button = screen.getByRole('button', { name: '포기하고 진상 보기' })
    expect(button.closest('.case-file-foot')).not.toBeNull()
    expect(button.closest('.case-file-body')).toBeNull()
  })
})

describe('게임이 끝나면 결과 페이지로', () => {
  const solvedGame: GameView = {
    ...game,
    status: 'SOLVED',
    used: 14,
    nextHintAt: null,
    hints: [{ no: 1, seq: 2, text: '계시', image: null }],
    guesses: [{ seq: 1, text: 't', correct: true, closeness: 'CORRECT' }],
    reveal: { truth: 't', keywords: [], bonuses: [], grade: 'A', bonusSaved: 0, adjustedUsed: 14, hints: [] },
  }

  async function openPlaying(onEnded: () => void) {
    vi.mocked(api.game).mockResolvedValue({ ...game, used: 9 })
    const view = render(<GamePage gameId="g1" onExit={() => {}} onEnded={onEnded} />)
    await screen.findByRole('button', { name: '송신 ▶' })
    return view
  }

  /** 가짜 시계에서 추리를 보낸다(응답 처리까지 기다린다). */
  async function sendGuess() {
    if (!screen.queryByRole('region', { name: '추리 작성' })) fireEvent.click(screen.getByRole('button', { name: '추리 제출' }))
    const box = screen.getByRole('textbox', { name: '추리' })
    fireEvent.change(box, { target: { value: 't' } })
    await act(async () => {
      fireEvent.submit(box.closest('form')!)
    })
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('정답 추리 응답이 오면 교신 종료 연출 뒤 onEnded', async () => {
    const onEnded = vi.fn()
    await openPlaying(onEnded)
    vi.useFakeTimers()
    vi.mocked(api.guess).mockResolvedValue(solvedGame)
    await sendGuess()
    expect(screen.getByRole('status').textContent).toContain('교신 종료')
    expect(screen.getByRole('status').textContent).toContain('사건 해결')
    // 1.6초로는 넘어가지 않는다(교신 종료와 결과 문구를 읽을 시간)
    act(() => vi.advanceTimersByTime(1600))
    expect(onEnded).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1600))
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('정답으로 끝나면 통계에 case_solved, 포기로 끝나면 case_closed', async () => {
    const track = vi.fn()
    window.umami = { track }
    await openPlaying(vi.fn())
    vi.mocked(api.guess).mockResolvedValue(solvedGame)
    await sendGuess()
    expect(track).toHaveBeenCalledWith('case_solved', { scenario: 's' })
    cleanup()
    track.mockClear()
    await openPlaying(vi.fn())
    vi.mocked(api.giveUp).mockResolvedValue({ ...solvedGame, status: 'GAVE_UP', guesses: [], hints: [] })
    fireEvent.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '조사를 중단한다' }))
    })
    expect(track).toHaveBeenCalledWith('case_closed', { scenario: 's' })
    expect(track).toHaveBeenCalledTimes(1)
    delete window.umami
  })

  it('포기해도 같은 연출 뒤 onEnded', async () => {
    const onEnded = vi.fn()
    await openPlaying(onEnded)
    vi.useFakeTimers()
    vi.mocked(api.giveUp).mockResolvedValue({ ...solvedGame, status: 'GAVE_UP', guesses: [], hints: [] })
    fireEvent.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '조사를 중단한다' }))
    })
    expect(screen.getByRole('status').textContent).toContain('교신 종료')
    expect(screen.getByRole('status').textContent).toContain('조사 중단')
    expect(screen.getByRole('status').textContent).toContain('사건은 미해결로 남는다')
    act(() => vi.advanceTimersByTime(3200))
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('마지막 추리가 틀리면 추리 실패 문구', async () => {
    await openPlaying(() => {})
    vi.useFakeTimers()
    vi.mocked(api.guess).mockResolvedValue({ ...solvedGame, status: 'FAILED', guesses: [{ seq: 1, text: 't', correct: false, closeness: 'FAR' }] })
    await sendGuess()
    expect(screen.getByRole('status').textContent).toContain('마지막 추리 실패')
    expect(screen.getByRole('status').textContent).toContain('사건은 미해결로 남는다')
  })

  it('이미 끝난 게임을 열면 연출 없이 바로 onEnded', async () => {
    const onEnded = vi.fn()
    vi.mocked(api.game).mockResolvedValue({ ...solvedGame, status: 'FAILED' })
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={onEnded} />)
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('게임이 끝나면서 계시가 새로 열려도 계시창은 뜨지 않는다', async () => {
    await openPlaying(() => {})
    vi.useFakeTimers()
    vi.mocked(api.guess).mockResolvedValue(solvedGame)
    await sendGuess()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('움직임 줄이기면 연출 화면 없이 바로 onEnded', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }))
    const onEnded = vi.fn()
    await openPlaying(onEnded)
    vi.mocked(api.guess).mockResolvedValue(solvedGame)
    await sendGuess()
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('연출 도중 화면이 사라지면 onEnded를 부르지 않는다', async () => {
    const onEnded = vi.fn()
    const view = await openPlaying(onEnded)
    vi.useFakeTimers()
    vi.mocked(api.guess).mockResolvedValue(solvedGame)
    await sendGuess()
    view.unmount()
    act(() => vi.advanceTimersByTime(3200))
    expect(onEnded).not.toHaveBeenCalled()
  })
})

describe('포기 확인창', () => {
  it('브라우저 확인창 대신 사무소 확인창을 띄우고, 처음 초점은 계속 조사에 둔다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    expect(window.confirm).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog', { name: '조사 중단' })
    expect(dialog.textContent).toContain('진상이 공개되고 교신이 끝납니다')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '계속 조사한다' }))
    expect(api.giveUp).not.toHaveBeenCalled()
  })

  it('계속 조사하거나 Esc를 누르면 닫히고 포기하지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    await user.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await user.click(screen.getByRole('button', { name: '계속 조사한다' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await user.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.giveUp).not.toHaveBeenCalled()
  })

  it('조사를 중단한다를 누르면 포기한다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.giveUp).mockImplementation(never)
    await user.click(screen.getByRole('button', { name: '포기하고 진상 보기' }))
    await user.click(screen.getByRole('button', { name: '조사를 중단한다' }))
    expect(api.giveUp).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('기록을 다시 불러와야 할 때', () => {
  it('없는 게임은 기록을 찾을 수 없다고 알린다', async () => {
    vi.mocked(api.game).mockRejectedValue(new ApiError('없음', 404))
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={() => {}} />)
    expect(await screen.findByText('기록을 찾을 수 없습니다.')).toBeTruthy()
  })

  it('다른 창에서 바뀌었으면(409) 안내하고 다시 불러오며, 보낸 글은 남긴다', async () => {
    const user = userEvent.setup()
    await openGame()
    const message = '다른 창에서 진행이 바뀌었습니다. 새로고침해 주세요.'
    vi.mocked(api.ask).mockRejectedValue(new ApiError(message, 409))
    vi.mocked(api.game).mockResolvedValue({
      ...game,
      used: 1,
      questions: [{ no: 1, seq: 1, text: '다른 창의 질문', answer: 'YES' }],
    })
    await user.type(screen.getByRole('textbox', { name: '질문' }), '내 질문{Enter}')
    expect(await screen.findByText(message)).toBeTruthy()
    expect(await screen.findByText('다른 창의 질문')).toBeTruthy()
    expect(api.game).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('textbox', { name: '질문' }) as HTMLTextAreaElement).value).toBe('내 질문')
  })

  it('다시 불러온 판이 끝났으면 결과로 넘긴다', async () => {
    const user = userEvent.setup()
    const onEnded = vi.fn()
    vi.mocked(api.game).mockResolvedValueOnce(game)
    render(<GamePage gameId="g1" onExit={() => {}} onEnded={onEnded} />)
    await screen.findByRole('button', { name: '송신 ▶' })
    vi.mocked(api.ask).mockRejectedValue(new ApiError('바뀜', 409))
    vi.mocked(api.game).mockResolvedValueOnce({ ...game, status: 'GAVE_UP' })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    await vi.waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1))
  })
})

describe('사용량 한도', () => {
  it('429면 문구를 보이고 입력 글을 남기며, 다시 불러오지 않는다', async () => {
    const user = userEvent.setup()
    await openGame()
    const message = '오늘 이 단말의 교신 한도를 넘었습니다. 내일 다시 시도해 주세요.'
    vi.mocked(api.ask).mockRejectedValue(new ApiError(message, 429, 'device'))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '한도 넘은 질문{Enter}')
    expect(await screen.findByText(message)).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '질문' }) as HTMLTextAreaElement).value).toBe('한도 넘은 질문')
    expect(api.game).toHaveBeenCalledTimes(1)
  })
})


describe('소리', () => {
  it('질문의 답은 판정에 맞는 목소리를 낸다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.ask).mockResolvedValue({ ...game, used: 1, questions: [{ no: 1, seq: 1, text: 'q', answer: 'NO' }] })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    await screen.findByText('아니란다')
    expect(sound.playAnswer).toHaveBeenCalledWith('no')
    expect(sound.playHint).not.toHaveBeenCalled()
  })

  it('반려된 질문은 "다시 물어보렴" 목소리를 낸다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.ask).mockResolvedValue({ ...game, questions: [{ no: null, seq: 1, text: 'q', answer: 'INVALID_FORM' }] })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    await screen.findByText('다시 물어보렴')
    expect(sound.playAnswer).toHaveBeenCalledWith('retry')
  })

  it('질문으로 계시가 열리면 답 목소리를 먼저 내고, 그 소리가 끝난 뒤 계시 소리를 낸다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 9 })
    vi.mocked(api.ask).mockResolvedValue({
      ...game,
      used: 10,
      nextHintAt: 20,
      questions: [{ no: 10, seq: 10, text: 'q', answer: 'NO' }],
      hints: [{ no: 1, seq: 11, text: '새 계시', image: null }],
    })
    await user.type(screen.getByRole('textbox', { name: '질문' }), 'q{Enter}')
    await screen.findByRole('dialog', { name: '계시 1' })
    expect(sound.playAnswer).toHaveBeenCalledWith('no')
    const at = vi.mocked(sound.playHint).mock.calls[0][0]!
    expect(at).toBeGreaterThan(1.2)
  })

  it('계시를 직접 열면 계시 소리를 바로 낸다', async () => {
    const user = userEvent.setup()
    await openGame({ used: 10, nextHintAt: 10 })
    vi.mocked(api.hint).mockResolvedValue({ ...game, used: 10, nextHintAt: 20, hints: [{ no: 1, seq: 1, text: '계시', image: null }] })
    await user.click(screen.getByRole('button', { name: /계시 1 요청/ }))
    await screen.findByRole('dialog', { name: '계시 1' })
    expect(sound.playHint).toHaveBeenCalledWith(0)
    expect(sound.playAnswer).not.toHaveBeenCalled()
  })

  it('틀린 추리는 가까운 정도에 맞는 소리를 낸다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.guess).mockResolvedValue({ ...game, used: 3, guesses: [{ seq: 1, text: '추리', correct: false, closeness: 'ONE_SHORT' }] })
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '추리')
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    await vi.waitFor(() => expect(sound.playGuess).toHaveBeenCalledWith('ONE_SHORT'))
  })

  it('게임이 끝나면 끝나는 소리만 낸다', async () => {
    const user = userEvent.setup()
    await openGame()
    vi.mocked(api.guess).mockResolvedValue({ ...game, status: 'SOLVED', guesses: [{ seq: 1, text: '추리', correct: true, closeness: 'CORRECT' }] })
    await user.click(screen.getByRole('button', { name: '추리 제출' }))
    await user.type(screen.getByRole('textbox', { name: '추리' }), '추리')
    await user.click(screen.getByRole('button', { name: '추리 송신' }))
    await vi.waitFor(() => expect(sound.playEnd).toHaveBeenCalledWith('SOLVED'))
    expect(sound.playGuess).not.toHaveBeenCalled()
    expect(sound.playAnswer).not.toHaveBeenCalled()
  })
})

describe('질문 표시', () => {
  const q = (seq: number, pinned: boolean, text = `질문${seq}`) => ({ no: seq, seq, text, answer: 'YES' as const, pinned })

  it('질문마다 표시 버튼이 있고, 누르면 바로 켜지고 서버에 보낸다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockResolvedValue(undefined)
    await openGame({ questions: [q(1, false)] })
    const button = screen.getByRole('button', { name: 'Q1 표시' })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    await user.click(button)
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('true')
    expect(api.pin).toHaveBeenCalledWith('g1', 1, true)
  })

  it('표시한 질문을 다시 누르면 끈다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockResolvedValue(undefined)
    await openGame({ questions: [q(1, true)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect(api.pin).toHaveBeenCalledWith('g1', 1, false)
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('반려된 질문에도 표시 버튼이 있다', async () => {
    await openGame({ questions: [{ no: null, seq: 1, text: '반려', answer: 'INVALID_FORM' }] })
    expect(screen.getByRole('button', { name: '반려 질문 표시' })).toBeTruthy()
  })

  it('표시 요청이 실패하면 되돌리고 오류를 보여 준다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockRejectedValue(new ApiError('표시를 바꾸지 못했습니다', 500))
    await openGame({ questions: [q(1, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect(await screen.findByText('표시를 바꾸지 못했습니다')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('질문 판정 중에도 표시할 수 있다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockResolvedValue(undefined)
    vi.mocked(api.ask).mockImplementation(never)
    await openGame({ questions: [q(1, false)] })
    await user.type(screen.getByRole('textbox', { name: '질문' }), '다음{Enter}')
    const button = screen.getByRole('button', { name: 'Q1 표시' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    await user.click(button)
    expect(api.pin).toHaveBeenCalledWith('g1', 1, true)
  })

  it('판정 중에 단 표시는 판정 응답이 와도 남는다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockResolvedValue(undefined)
    let answer: (g: GameView) => void = () => {}
    vi.mocked(api.ask).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await openGame({ questions: [q(1, false)] })
    await user.type(screen.getByRole('textbox', { name: '질문' }), '다음{Enter}')
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    // 판정 응답은 표시를 누르기 전에 읽은 판이라 Q1이 꺼진 채로 온다.
    await act(async () => answer({ ...game, used: 2, questions: [q(1, false), q(2, false, '다음')] }))
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Q2 표시' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('같은 질문의 표시 요청이 끝나기 전에는 그 ★를 다시 누를 수 없다(다른 ★는 된다)', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockImplementation(never)
    await openGame({ questions: [q(1, false), q(2, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect((screen.getByRole('button', { name: 'Q1 표시' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect(api.pin).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Q2 표시' }))
    expect(api.pin).toHaveBeenCalledWith('g1', 2, true)
  })

  it('판정 응답은 이 화면에서 건드리지 않은 질문의 표시를 서버 값으로 바꾼다(다른 탭의 표시)', async () => {
    const user = userEvent.setup()
    let answer: (g: GameView) => void = () => {}
    vi.mocked(api.ask).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await openGame({ questions: [q(1, false)] })
    await user.type(screen.getByRole('textbox', { name: '질문' }), '다음{Enter}')
    await act(async () => answer({ ...game, used: 2, questions: [q(1, true), q(2, false, '다음')] }))
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('판정 요청 전에 저장을 마친 표시는 판정 응답의 서버 값을 따른다(그사이 다른 탭에서 바꿨을 수 있다)', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockResolvedValue(undefined)
    let answer: (g: GameView) => void = () => {}
    vi.mocked(api.ask).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await openGame({ questions: [q(1, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Q1 표시' }) as HTMLButtonElement).disabled).toBe(false))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '다음{Enter}')
    await act(async () => answer({ ...game, used: 2, questions: [q(1, false), q(2, false, '다음')] }))
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('표시 저장을 다시 시도해 성공하면 앞의 오류를 지운다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockRejectedValueOnce(new ApiError('표시를 바꾸지 못했습니다', 500)).mockResolvedValue(undefined)
    await openGame({ questions: [q(1, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect(await screen.findByText('표시를 바꾸지 못했습니다')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    await vi.waitFor(() => expect(screen.queryByText('표시를 바꾸지 못했습니다')).toBeNull())
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('저장 중인 표시는 판정 응답이 두 번 와도 남는다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockImplementation(never)
    const answers: ((g: GameView) => void)[] = []
    vi.mocked(api.ask).mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    await openGame({ questions: [q(1, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '둘{Enter}')
    await act(async () => answers[0]({ ...game, used: 2, questions: [q(1, false), q(2, false, '둘')] }))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '셋{Enter}')
    await act(async () => answers[1]({ ...game, used: 3, questions: [q(1, false), q(2, false, '둘'), q(3, false, '셋')] }))
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('409 뒤 다시 불러온 판에도 그사이 바꾼 표시가 남는다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockResolvedValue(undefined)
    vi.mocked(api.ask).mockRejectedValue(new ApiError('다른 창에서 판이 바뀌었습니다', 409))
    await openGame({ questions: [q(1, false)] })
    let reloaded: (g: GameView) => void = () => {}
    vi.mocked(api.game).mockImplementation(() => new Promise((resolve) => (reloaded = resolve)))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '둘{Enter}')
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    await vi.waitFor(() => expect((screen.getByRole('button', { name: 'Q1 표시' }) as HTMLButtonElement).disabled).toBe(false))
    await act(async () => reloaded({ ...game, questions: [q(1, false)] }))
    expect(screen.getByRole('button', { name: 'Q1 표시' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('다른 질문의 표시 저장이 성공해도 실패한 질문의 오류는 남는다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockImplementation((_id, seq) =>
      seq === 1 ? Promise.reject(new ApiError('표시를 바꾸지 못했습니다', 500)) : Promise.resolve(undefined),
    )
    await openGame({ questions: [q(1, false), q(2, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect(await screen.findByText('표시를 바꾸지 못했습니다')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Q2 표시' }))
    await vi.waitFor(() => expect(api.pin).toHaveBeenCalledWith('g1', 2, true))
    expect(screen.getByText('표시를 바꾸지 못했습니다')).toBeTruthy()
  })

  it('표시 저장이 네트워크 오류로 실패하면 한국어로 안내한다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.pin).mockRejectedValue(new TypeError('Failed to fetch'))
    await openGame({ questions: [q(1, false)] })
    await user.click(screen.getByRole('button', { name: 'Q1 표시' }))
    expect(await screen.findByText('표시를 저장하지 못했습니다. 다시 시도해 주세요.')).toBeTruthy()
    expect(screen.queryByText('Failed to fetch')).toBeNull()
  })

  it('★ 표시만을 켜면 표시한 질문만 보이고 추리는 숨긴다', async () => {
    const user = userEvent.setup()
    await openGame({
      questions: [q(1, true, '표시한 질문'), q(2, false, '그냥 질문')],
      guesses: [{ seq: 3, text: '내 추리', correct: false, closeness: 'FAR' }],
    })
    const all = screen.getByRole('button', { name: '전체' })
    const pinnedOnly = screen.getByRole('button', { name: '★ 표시만' })
    expect(all.getAttribute('aria-pressed')).toBe('true')
    await user.click(pinnedOnly)
    expect(pinnedOnly.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('표시한 질문')).toBeTruthy()
    expect(screen.queryByText('그냥 질문')).toBeNull()
    expect(document.querySelector('.entry-guess')).toBeNull()
    await user.click(all)
    expect(screen.getByText('그냥 질문')).toBeTruthy()
    expect(document.querySelector('.entry-guess')).not.toBeNull()
  })

  it('표시한 질문이 없으면 표시만 보기에서 안내한다', async () => {
    const user = userEvent.setup()
    await openGame({ questions: [q(1, false)] })
    await user.click(screen.getByRole('button', { name: '★ 표시만' }))
    expect(screen.getByText('표시한 질문이 없습니다. 질문 옆 ☆를 눌러 표시하세요.')).toBeTruthy()
  })

  it('표시만 보기에서도 판정 중인 질문은 보인다', async () => {
    const user = userEvent.setup()
    vi.mocked(api.ask).mockImplementation(never)
    await openGame({ questions: [q(1, true)] })
    await user.click(screen.getByRole('button', { name: '★ 표시만' }))
    await user.type(screen.getByRole('textbox', { name: '질문' }), '방금 보낸 질문{Enter}')
    expect(screen.getByText('방금 보낸 질문')).toBeTruthy()
  })
})

it('게임 화면에는 신고 버튼이 없다', async () => {
  await openGame({ questions: [{ no: 1, seq: 1, text: '질문', answer: 'YES' }] })
  expect(screen.queryByRole('button', { name: '신고' })).toBeNull()
})
