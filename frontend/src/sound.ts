import type { Closeness, GameStatus, Tone } from './api.ts'

/**
 * 효과음과 응시자의 목소리.
 * - 효과음(사건 열람, 무전 잡음, 신호음, 계시, 끝 장면)은 음원 파일 없이 Web Audio로 그 자리에서 만든다.
 * - 목소리는 대사 하나에 녹음 파일 하나(frontend/public/voice/)를 낸다.
 * AudioContext가 없는 곳(테스트의 jsdom 등)에서는 아무 소리도 내지 않는다.
 * 음소거 여부와 목소리 켜짐 여부는 이 기기의 localStorage에 남는다. 소리는 개발 서버의 #/sounds에서 미리 들을 수 있다.
 */

const MUTE_KEY = 'sound-muted'
/** 목소리만 끈다('1'). 효과음은 그대로 난다. */
const VOICE_KEY = 'voice-off'
/** 전체 음량. 효과음 하나하나의 gain은 이 아래에서 곱해진다. */
const MASTER = 0.5
/** 무전 글자가 맞춰지는 시간(Transmission의 DECODE_MS와 같다). 판정음은 이때 울린다. */
const DECODE_S = 0.8

let ctx: AudioContext | null = null
let master: GainNode | null = null
let noiseBuf: AudioBuffer | null = null
let crackleBuf: AudioBuffer | null = null

function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1'
  } catch {
    return false
  }
}

let muted = readMuted()
const listeners = new Set<() => void>()

export function isMuted() {
  return muted
}

export function setMuted(next: boolean) {
  muted = next
  try {
    localStorage.setItem(MUTE_KEY, next ? '1' : '0')
  } catch {
    // 저장할 수 없으면 이번 방문에서만 유지한다.
  }
  if (master) master.gain.value = next ? 0 : MASTER
  listeners.forEach((l) => l())
}

/** useSyncExternalStore용 구독(음소거·목소리 어느 쪽이 바뀌어도 알린다) */
export function subscribeMuted(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function audio(): AudioContext | null {
  if (ctx) return ctx
  const Ctor = typeof window !== 'undefined' ? window.AudioContext : undefined
  if (!Ctor) return null
  try {
    ctx = new Ctor()
  } catch {
    return null
  }
  master = ctx.createGain()
  master.gain.value = muted ? 0 : MASTER
  master.connect(ctx.destination)
  // 1초짜리 흰 잡음. 잡음 소리는 모두 이것을 걸러서 쓴다.
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
  const data = noiseBuf.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  crackleBuf = makeCrackle(ctx)
  decodeVoices(ctx)
  return ctx
}

/** 튀는 소리를 count개 무작위 자리에 더한다. 하나는 minMs~maxMs 동안 빠르게 사그라든다. */
function addPops(d: Float32Array, sr: number, count: number, minMs: number, maxMs: number) {
  for (let p = 0; p < count; p++) {
    const start = Math.floor(Math.random() * d.length)
    const len = Math.max(2, Math.floor((sr * (minMs + Math.random() * (maxMs - minMs))) / 1000))
    const amp = 0.3 + Math.random() * 0.7
    for (let k = 0; k < len && start + k < d.length; k++) d[start + k] += (Math.random() * 2 - 1) * amp * (1 - k / len) ** 2
  }
}

/**
 * 2초짜리 무전 잡음: 쉬이 소리가 20ms마다 세기를 바꾸며 출렁이고(전파가 흔들리는 느낌),
 * 그 위에 치직 하는 잡음 덩어리가 1초에 12번쯤, 탁 튀는 소리가 1초에 15번쯤 섞인다.
 * 아주 짧은 튀는 소리를 촘촘히 깔면 기름에 지지는 소리(지글지글)가 되므로 덩어리를 길고 드물게 둔다.
 */
function makeCrackle(c: AudioContext) {
  const sr = c.sampleRate
  const buf = c.createBuffer(1, sr * 2, sr)
  const d = buf.getChannelData(0)
  const step = Math.floor(sr * 0.02)
  const smooth = 1 / (sr * 0.008)
  let level = 0.7
  let target = 0.7
  for (let i = 0; i < d.length; i++) {
    if (i % step === 0) target = 0.3 + Math.random() * 0.7
    level += (target - level) * smooth
    d[i] = (Math.random() * 2 - 1) * 0.25 * level
  }
  addPops(d, sr, 24, 15, 50)
  addPops(d, sr, 30, 2, 6)
  return buf
}

/** 무전 대역(약 400Hz~3kHz)으로 좁힌 뒤 되찾는 크기. 좁히면 잡음의 힘이 크게 줄어든다. */
const RADIO_MAKEUP = 3

/**
 * 무전 잡음(지직): at초부터 dur초. 무전기 소리처럼 가운데 음역만 남기고 1.8kHz 언저리를 살짝 띄운다.
 * 시작할 때 치익 하고 크게 열렸다가 가라앉고, 끝날 때 다시 칙 하고 끊긴다(무전기 스퀠치).
 */
function crackle(c: AudioContext, at: number, dur: number, gain: number) {
  const t = c.currentTime + at
  const src = c.createBufferSource()
  src.buffer = crackleBuf
  src.loop = true
  const hp = c.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 450
  hp.Q.value = 0.7
  const lp = c.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 3000
  lp.Q.value = 0.7
  const peak = c.createBiquadFilter()
  peak.type = 'peaking'
  peak.frequency.value = 1800
  peak.Q.value = 1.2
  peak.gain.value = 5
  const g = c.createGain()
  const level = gain * RADIO_MAKEUP
  const open = Math.min(0.1, dur * 0.3)
  const tail = Math.min(0.07, dur * 0.2)
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(level * 2.5, t + 0.01)
  g.gain.exponentialRampToValueAtTime(level, t + open)
  g.gain.setValueAtTime(level, t + dur - tail)
  g.gain.linearRampToValueAtTime(level * 2, t + dur - tail + 0.01)
  g.gain.setValueAtTime(level * 2, t + dur - 0.01)
  g.gain.linearRampToValueAtTime(0, t + dur)
  src.connect(hp).connect(lp).connect(peak).connect(g).connect(master!)
  src.start(t, Math.random() * 1.5)
  src.stop(t + dur + 0.02)
}

/** 질문의 답 대사: 판정마다 하나, retry는 반려된 질문의 "다시 물어보렴" */
export type AnswerVoice = Tone | 'retry'
/** 틀린 추리의 대사: 하나 모자람 "거의 다 왔구나", 둘 모자람 "아직 부족하구나", 멂 "아직 멀었단다" */
type GuessVoice = 'guess-one' | 'guess-two' | 'guess-far'
/**
 * 응시자의 목소리. 대사 하나에 파일 하나(frontend/public/voice/<이름>.m4a).
 * 사건 화면을 열 때 파일을 받아 두고, 오디오를 깨울 때 소리로 푼다. 받지 못한 대사는 신호음으로 대신한다.
 */
type Voice = AnswerVoice | GuessVoice
const GUESS_VOICE: Record<Exclude<Closeness, 'CORRECT'>, GuessVoice> = {
  ONE_SHORT: 'guess-one',
  TWO_SHORT: 'guess-two',
  FAR: 'guess-far',
}
const VOICES: Voice[] = ['yes', 'no', 'partial', 'irrelevant', 'invalid', 'retry', 'guess-one', 'guess-two', 'guess-far']
/** 목소리 크기(전체 음량 MASTER에 곱한다) */
const VOICE_GAIN = 1.0
const voiceBufs = new Map<Voice, AudioBuffer>()
let voiceBytes: Map<Voice, Promise<ArrayBuffer>> | null = null
function readVoiceOn() {
  try {
    return localStorage.getItem(VOICE_KEY) !== '1'
  } catch {
    return true
  }
}

/** 목소리를 낼까. 끄면 효과음만 나고 목소리 파일도 받지 않는다. */
let voiceOn = readVoiceOn()

export function isVoiceOn() {
  return voiceOn
}

/** 목소리를 켜고 끈다. 이 기기에 남는다. 켜면 그때 파일을 받는다. */
export function setVoiceOn(on: boolean) {
  voiceOn = on
  try {
    localStorage.setItem(VOICE_KEY, on ? '0' : '1')
  } catch {
    // 저장할 수 없으면 이번 방문에서만 유지한다.
  }
  if (on) preloadVoices()
  listeners.forEach((l) => l())
}

/** useSyncExternalStore용 구독(목소리). 음소거와 같은 알림을 쓴다. */
export const subscribeVoice = subscribeMuted

/**
 * 목소리 파일을 미리 받아 둔다(사건 화면을 열 때). 오디오는 사용자가 누르기 전에는 깨울 수 없어서,
 * 파일만 먼저 받고 소리로 푸는 것은 오디오를 깨울 때 한다(이미 깨어 있으면 바로 푼다).
 * 목록에서 사건을 누르며 오디오를 깨워도 파일은 받지 않는다. 받는 것은 이 함수를 부르는 화면에서만이다.
 * 오디오를 못 쓰는 곳에서는 받지 않는다.
 */
export function preloadVoices() {
  if (!voiceOn || voiceBytes || typeof window === 'undefined' || !window.AudioContext) return
  voiceBytes = new Map(
    VOICES.map((v) => [
      v,
      fetch(`/voice/${v}.m4a`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status))))),
    ]),
  )
  // 받지 못한 파일은 소리로 풀 때 건너뛴다. 여기서는 처리되지 않은 거절 경고만 막는다.
  voiceBytes.forEach((p) => p.catch(() => {}))
  if (ctx) decodeVoices(ctx)
}

/** 받아 둔(또는 받는 중인) 목소리 파일을 소리로 푼다. 받아 둔 것이 없으면 아무것도 하지 않는다. */
function decodeVoices(c: AudioContext) {
  voiceBytes?.forEach((bytes, v) =>
    !voiceBufs.has(v) &&
    bytes
      .then((b) => c.decodeAudioData(b))
      .then((buf) => voiceBufs.set(v, buf))
      .catch(() => {
        // 목소리 없이 신호음으로 대신한다.
      }),
  )
}

/** 목소리를 at초에 낸다. 낸 목소리의 길이(초)를 돌려주고, 받아 둔 목소리가 없으면 0. */
function speak(c: AudioContext, at: number, voice: Voice) {
  const buf = voiceBufs.get(voice)
  if (!buf) return 0
  const src = c.createBufferSource()
  src.buffer = buf
  const g = c.createGain()
  g.gain.value = VOICE_GAIN
  src.connect(g).connect(master!)
  src.start(c.currentTime + at)
  return buf.duration
}

/**
 * 사용자가 누른 순간에 불러 오디오를 깨운다. 사파리는 클릭·키 입력 안에서 깨워야 소리를 낸다.
 * 판정 응답은 기다린 뒤에 오므로, 송신 버튼을 누를 때 미리 깨워 둔다.
 */
export function unlockAudio() {
  const c = audio()
  if (c && c.state === 'suspended') void c.resume()
}

/** 음 하나: 주파수 freq로 at초에 시작해 dur초 동안. 짧게 올라갔다가 지수로 줄어든다. */
function beep(c: AudioContext, at: number, freq: number, dur: number, gain: number, type: OscillatorType = 'square', toFreq?: number) {
  const t = c.currentTime + at
  const osc = c.createOscillator()
  const g = c.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t)
  if (toFreq) osc.frequency.exponentialRampToValueAtTime(toFreq, t + dur)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(g).connect(master!)
  osc.start(t)
  osc.stop(t + dur + 0.02)
}

/** 천천히 차오르는 음: at초부터 attack초 동안 커지고, dur초가 끝날 때까지 서서히 사라진다. */
function pad(c: AudioContext, at: number, freq: number, dur: number, attack: number, gain: number, type: OscillatorType = 'sine') {
  const t = c.currentTime + at
  const osc = c.createOscillator()
  const g = c.createGain()
  osc.type = type
  osc.frequency.value = freq
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + attack)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(g).connect(master!)
  osc.start(t)
  osc.stop(t + dur + 0.02)
}

/** 띠 잡음: at초부터 dur초. 띠 통과 필터로 좁힌다. shape는 음량이 움직이는 모양. */
function noise(c: AudioContext, at: number, dur: number, gain: number, shape: 'flat' | 'swell' = 'flat', center = 1800) {
  const t = c.currentTime + at
  const src = c.createBufferSource()
  src.buffer = noiseBuf
  src.loop = true
  const bp = c.createBiquadFilter()
  bp.type = 'bandpass'
  bp.frequency.value = center
  bp.Q.value = 0.9
  const g = c.createGain()
  if (shape === 'swell') {
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.9)
    g.gain.setValueAtTime(gain, t + dur - 0.01)
    g.gain.linearRampToValueAtTime(0, t + dur)
  } else {
    g.gain.setValueAtTime(gain, t)
    g.gain.linearRampToValueAtTime(0, t + dur)
  }
  src.connect(bp).connect(g).connect(master!)
  src.start(t, Math.random() * 0.5)
  src.stop(t + dur + 0.02)
}

function ready(): AudioContext | null {
  if (muted) return null
  const c = audio()
  if (!c || !master || !noiseBuf || !crackleBuf) return null
  if (c.state === 'suspended') void c.resume()
  return c
}

/** 판정 신호음. at초에 울린다. */
function verdict(c: AudioContext, at: number, tone: Tone) {
  switch (tone) {
    case 'yes': // 높게 두 번, 올라가며
      beep(c, at, 880, 0.09, 0.16)
      beep(c, at + 0.11, 1320, 0.14, 0.16)
      break
    case 'no': // 낮게 두 번, 내려가며
      beep(c, at, 392, 0.1, 0.16)
      beep(c, at + 0.12, 262, 0.18, 0.16)
      break
    case 'partial': // 높고 낮게 흔들리며 세 번
      beep(c, at, 660, 0.07, 0.13)
      beep(c, at + 0.09, 880, 0.07, 0.13)
      beep(c, at + 0.18, 660, 0.12, 0.13)
      break
    case 'irrelevant': // 부드럽게 한 번
      beep(c, at, 520, 0.22, 0.2, 'triangle')
      break
    case 'invalid': // 거친 경고음
      beep(c, at, 150, 0.26, 0.12, 'sawtooth')
      break
  }
}

/** 답이 온 뒤 목소리가 시작하는 때(초). 지직 소리가 먼저 살짝 열린 뒤 말이 들어온다. */
const VOICE_AT = 0.06
/** 목소리 밑에 깔리는 지직 소리의 크기(목소리가 묻히지 않게 혼자 날 때보다 작다) */
const CRACKLE_UNDER_VOICE = 0.05

/**
 * 질문의 답이 들어왔다. 반려(retry)는 invalid 신호음을 낸다.
 * - 목소리를 끄면: 글자가 다 맞춰지는 순간 판정 신호음만 난다(지직 소리는 내지 않는다).
 * - 목소리를 켜면: 지직 소리와 응시자의 목소리만 함께 난다(판정 신호음은 내지 않는다).
 *   목소리를 받지 못했으면 끈 것과 같다.
 * 소리가 끝나는 때(초)를 돌려준다. 이어서 낼 소리(계시)를 그 뒤에 놓을 때 쓴다.
 */
export function playAnswer(voice: AnswerVoice) {
  const c = ready()
  if (!c) return 0
  const tone = voice === 'retry' ? 'invalid' : voice
  const spoken = voiceOn ? speak(c, VOICE_AT, voice) : 0
  if (spoken) {
    crackle(c, 0, VOICE_AT + spoken + 0.05, CRACKLE_UNDER_VOICE)
    return VOICE_AT + spoken + 0.05
  }
  verdict(c, DECODE_S, tone)
  return DECODE_S + 0.35
}

/**
 * 틀린 추리의 답이 들어왔다. 목소리를 켜면 지직 소리와 응시자의 대사가 함께 나고,
 * 끄면(또는 받지 못했으면) 지직거리다가 신호음: 가까울수록 덜 거칠다. 소리가 끝나는 때(초)를 돌려준다.
 */
export function playGuess(closeness: Exclude<Closeness, 'CORRECT'>) {
  const c = ready()
  if (!c) return 0
  const spoken = voiceOn ? speak(c, VOICE_AT, GUESS_VOICE[closeness]) : 0
  if (spoken) {
    crackle(c, 0, VOICE_AT + spoken + 0.05, CRACKLE_UNDER_VOICE)
    return VOICE_AT + spoken + 0.05
  }
  crackle(c, 0, DECODE_S, 0.07)
  if (closeness === 'FAR') {
    beep(c, DECODE_S, 140, 0.2, 0.12, 'sawtooth')
    beep(c, DECODE_S + 0.24, 120, 0.3, 0.12, 'sawtooth')
  } else {
    // 하나·둘 모자람: 올라가다 멈추는 소리
    beep(c, DECODE_S, 520, 0.1, 0.14)
    beep(c, DECODE_S + 0.12, closeness === 'ONE_SHORT' ? 740 : 620, 0.22, 0.14)
  }
  return DECODE_S + 0.56
}

/**
 * 사건을 열람했다(목록에서 사건을 누른 순간). 응시자와의 교신 채널이 열리는 소리:
 * 무전기 스위치가 딸깍 켜지고 → 치익 하고 채널이 열렸다 닫힌 뒤 → 연결을 알리는 두 음이 올라간다.
 * 화면이 바로 넘어가므로 0.7초 안에 끝낸다.
 */
export function playOpen() {
  const c = ready()
  if (!c) return
  // 스위치: 높은 딸깍과 그 밑의 낮은 툭
  beep(c, 0, 1800, 0.03, 0.12, 'square', 900)
  beep(c, 0, 120, 0.07, 0.2, 'sine', 60)
  // 채널이 열리는 치익(무전 스퀠치)
  crackle(c, 0.05, 0.32, 0.06)
  // 연결음: 부드럽게 두 번, 올라가며
  beep(c, 0.42, 660, 0.08, 0.09, 'triangle')
  beep(c, 0.52, 990, 0.16, 0.09, 'triangle')
}

/** 계시가 열렸다. at초 뒤에 울린다(답 소리가 함께 나면 그 뒤에). */
export function playHint(at = 0) {
  const c = ready()
  if (!c) return
  // 바닥에서 차오르는 낮은 울림(살짝 어긋난 두 음이 맥놀이를 낸다)과 숨소리 같은 잡음
  pad(c, at, 73.4, 1.6, 0.55, 0.16, 'triangle')
  pad(c, at, 74.3, 1.6, 0.55, 0.12, 'sine')
  noise(c, at, 0.55, 0.06, 'swell', 700)
  // 다 차오른 순간, 맑은 고음 하나(종처럼 배음이 어긋나게 겹친다)
  beep(c, at + 0.55, 1245, 1.4, 0.07, 'sine')
  beep(c, at + 0.55, 1245 * 2.76, 0.6, 0.015, 'sine')
}

/**
 * 게임이 끝났다. SignalCut 연출에 맞춘다: 잡음(0~0.6초) → 화면이 닫히며 뚝 끊김(~1.0초) → "교신 종료"(1.05초~).
 * 그 뒤 해결이면 전보 소리(타건 소리가 이어지다 줄 끝의 작은 종 "띵"), 아니면 낮게 꺼져 가는 소리.
 * SignalCut이 3.2초에 끝나므로 그 안에 끝낸다.
 */
export function playEnd(status: Exclude<GameStatus, 'PLAYING'>) {
  const c = ready()
  if (!c) return
  noise(c, 0, 0.95, 0.12, 'swell', 1400)
  // 화면이 닫히는 순간 짧은 딸깍
  beep(c, 0.95, 90, 0.08, 0.2, 'square', 45)
  if (status === 'SOLVED') {
    ;[0, 0.07, 0.12, 0.2, 0.26, 0.31, 0.4].forEach((d) => noise(c, 1.1 + d, 0.025, 0.14, 'flat', 3200))
    beep(c, 1.6, 60, 0.12, 0.25, 'sine', 40)
    beep(c, 1.65, 1568, 1.5, 0.11, 'sine')
    beep(c, 1.65, 1568 * 2.4, 0.5, 0.025, 'sine')
  } else {
    // 낮게 꺼져 가는 소리
    beep(c, 1.1, 196, 1.4, 0.16, 'sawtooth', 55)
    beep(c, 1.1, 98, 1.6, 0.12, 'sine', 40)
  }
}
