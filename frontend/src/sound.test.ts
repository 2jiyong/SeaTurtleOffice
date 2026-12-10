import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 소리를 만들지 않는 가짜 오디오. 목소리 파일을 받고 푸는 때만 본다. */
class FakeAudioContext {
  static last: FakeAudioContext | null = null
  constructor() {
    FakeAudioContext.last = this
  }
  sampleRate = 8000
  state = 'running'
  currentTime = 0
  destination = {}
  decodeAudioData = vi.fn(async () => ({ duration: 1 }))
  createGain() {
    return { gain: { value: 0 }, connect: () => ({}) }
  }
  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length)
    return { getChannelData: () => data }
  }
  resume() {
    return Promise.resolve()
  }
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.resetModules()
  FakeAudioContext.last = null
  vi.stubGlobal('AudioContext', FakeAudioContext)
  fetchMock = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('사건 열람 소리', () => {
  it('소리를 꺼 두었으면 오디오를 만들지 않는다', async () => {
    localStorage.setItem('sound-muted', '1')
    try {
      const sound = await import('./sound.ts')
      sound.playOpen()
      expect(FakeAudioContext.last).toBeNull()
    } finally {
      localStorage.removeItem('sound-muted')
    }
  })
})

describe('목소리 파일 받기', () => {
  it('오디오를 깨우기만 해서는(목록에서 사건을 누를 때) 목소리 파일을 받지 않는다', async () => {
    const sound = await import('./sound.ts')
    sound.unlockAudio()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('오디오가 먼저 깨어 있었으면, 사건 화면에서 받은 목소리를 바로 소리로 푼다', async () => {
    const sound = await import('./sound.ts')
    sound.unlockAudio()
    sound.preloadVoices()
    expect(fetchMock).toHaveBeenCalledTimes(9)
    expect(fetchMock).toHaveBeenCalledWith('/voice/yes.m4a')
    await vi.waitFor(() => expect(FakeAudioContext.last!.decodeAudioData).toHaveBeenCalledTimes(9))
  })
})

describe('목소리 켜고 끄기', () => {
  afterEach(() => localStorage.removeItem('voice-off'))

  it('처음에는 목소리가 켜져 있다', async () => {
    const sound = await import('./sound.ts')
    expect(sound.isVoiceOn()).toBe(true)
  })

  it('목소리를 끄면 이 기기에 남고, 다시 열어도 목소리 파일을 받지 않는다', async () => {
    const first = await import('./sound.ts')
    first.setVoiceOn(false)
    expect(localStorage.getItem('voice-off')).toBe('1')
    vi.resetModules()
    const sound = await import('./sound.ts')
    expect(sound.isVoiceOn()).toBe(false)
    sound.unlockAudio()
    sound.preloadVoices()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('다시 켜면 그때 목소리 파일을 받는다', async () => {
    localStorage.setItem('voice-off', '1')
    const sound = await import('./sound.ts')
    sound.setVoiceOn(true)
    expect(localStorage.getItem('voice-off')).toBe('0')
    expect(fetchMock).toHaveBeenCalledTimes(9)
  })

  it('목소리를 바꾸면 구독한 화면에 알린다', async () => {
    const sound = await import('./sound.ts')
    const listener = vi.fn()
    sound.subscribeVoice(listener)
    sound.setVoiceOn(false)
    expect(listener).toHaveBeenCalled()
  })
})
