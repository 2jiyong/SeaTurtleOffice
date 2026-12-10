import { ANSWER_TEXT, type Closeness, type Tone } from './api.ts'
import { useEffect, useState } from 'react'
import { isVoiceOn, playAnswer, playEnd, playGuess, playHint, playOpen, preloadVoices, setVoiceOn, unlockAudio } from './sound.ts'

const TONES: Tone[] = ['yes', 'no', 'partial', 'irrelevant', 'invalid']
const toneSay = (t: Tone) => Object.values(ANSWER_TEXT).find((a) => a.tone === t)!.say
const GUESSES: [Exclude<Closeness, 'CORRECT'>, string][] = [
  ['ONE_SHORT', '거의 다 왔구나'],
  ['TWO_SHORT', '아직 부족하구나'],
  ['FAR', '아직 멀었단다'],
]

/** 개발 서버에서만 여는 효과음 미리 듣기(#/sounds). 게임을 하지 않고 소리를 들어 보고 다듬을 때 쓴다. */
export default function SoundLab() {
  useEffect(preloadVoices, [])
  const [voice, setVoice] = useState(isVoiceOn)
  const play = (fn: () => void) => () => {
    unlockAudio()
    fn()
  }
  return (
    <section className="sound-lab">
      <h2>효과음 미리 듣기</h2>
      <h3>사건 열람</h3>
      <div className="sound-lab-row">
        <button className="btn" onClick={play(() => playOpen())}>사건 열람</button>
      </div>
      <h3>질문의 답</h3>
      <div className="sound-lab-row">
        <button
          className={`btn ${voice ? 'btn-primary' : ''}`}
          aria-pressed={voice}
          onClick={() => {
            unlockAudio()
            setVoiceOn(!voice)
            setVoice(!voice)
          }}
        >
          목소리 {voice ? '켜짐' : '꺼짐'}
        </button>
      </div>
      <div className="sound-lab-row">
        {TONES.map((t) => (
          <button key={t} className="btn" onClick={play(() => playAnswer(t))}>
            {toneSay(t)}
          </button>
        ))}
        <button className="btn" onClick={play(() => playAnswer('retry'))}>
          다시 물어보렴
        </button>
      </div>
      <h3>틀린 추리</h3>
      <div className="sound-lab-row">
        {GUESSES.map(([c, label]) => (
          <button key={c} className="btn" onClick={play(() => playGuess(c))}>
            {label}
          </button>
        ))}
      </div>
      <h3>계시</h3>
      <div className="sound-lab-row">
        <button className="btn" onClick={play(() => playHint())}>계시 열림</button>
      </div>
      <h3>게임 끝</h3>
      <div className="sound-lab-row">
        <button className="btn" onClick={play(() => playEnd('SOLVED'))}>해결</button>
        <button className="btn" onClick={play(() => playEnd('FAILED'))}>미해결(추리 실패·포기)</button>
      </div>
    </section>
  )
}
