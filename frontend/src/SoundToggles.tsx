import { useSyncExternalStore } from 'react'
import { isMuted, isVoiceOn, setMuted, setVoiceOn, subscribeMuted, subscribeVoice, unlockAudio } from './sound.ts'

/** 머리말의 소리 버튼 두 개. 상태는 이 기기에 남는다. */
export default function SoundToggles() {
  return (
    <div className="sound-toggles">
      <VoiceToggle />
      <SoundToggle />
    </div>
  )
}

/** 효과음(목소리 포함) 켜고 끄기. */
export function SoundToggle() {
  const muted = useSyncExternalStore(subscribeMuted, isMuted)
  return (
    <button
      type="button"
      className={`sound-toggle ${muted ? 'off' : ''}`}
      aria-pressed={!muted}
      aria-label="효과음"
      title={muted ? '효과음 켜기' : '효과음 끄기'}
      onClick={() => {
        setMuted(!muted)
        unlockAudio()
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden>
        <path className="body" d="M4 9h4l5-4v14l-5-4H4Z" />
        {muted ? (
          <path d="m16 9 5 6m0-6-5 6" />
        ) : (
          <>
            <path d="M16 9.5a3.5 3.5 0 0 1 0 5" />
            <path d="M18.5 7a7 7 0 0 1 0 10" />
          </>
        )}
      </svg>
      <span>{muted ? '소리 꺼짐' : '소리 켜짐'}</span>
    </button>
  )
}

/** 응시자의 목소리만 켜고 끄기. 끄면 효과음만 난다. 소리를 모두 껐으면 누를 수 없다. */
export function VoiceToggle() {
  const muted = useSyncExternalStore(subscribeMuted, isMuted)
  const voice = useSyncExternalStore(subscribeVoice, isVoiceOn)
  return (
    <button
      type="button"
      className={`sound-toggle ${voice && !muted ? '' : 'off'}`}
      aria-pressed={voice}
      aria-label="목소리"
      title={muted ? '소리가 꺼져 있습니다' : voice ? '목소리 끄기' : '목소리 켜기'}
      disabled={muted}
      onClick={() => setVoiceOn(!voice)}
    >
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M5 5h14v10H10l-4 4v-4H5Z" />
        {voice ? <path d="M9 10h6" /> : <path d="m4 4 16 16" />}
      </svg>
      <span>{voice ? '목소리 켜짐' : '목소리 꺼짐'}</span>
    </button>
  )
}
