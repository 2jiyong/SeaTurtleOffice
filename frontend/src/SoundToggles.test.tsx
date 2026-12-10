import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { isVoiceOn, setMuted, setVoiceOn } from './sound.ts'
import { SoundToggle, VoiceToggle } from './SoundToggles.tsx'

afterEach(() => {
  cleanup()
  setMuted(false)
  setVoiceOn(true)
  localStorage.removeItem('sound-muted')
  localStorage.removeItem('voice-off')
})

describe('목소리 버튼', () => {
  it('누르면 목소리만 끄고, 다시 누르면 켠다', async () => {
    const user = userEvent.setup()
    render(<VoiceToggle />)
    const button = screen.getByRole('button', { name: '목소리' })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(button.textContent).toContain('목소리 켜짐')
    await user.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.textContent).toContain('목소리 꺼짐')
    expect(isVoiceOn()).toBe(false)
    await user.click(button)
    expect(isVoiceOn()).toBe(true)
  })

  it('소리를 모두 끄면 목소리 버튼은 누를 수 없다', async () => {
    const user = userEvent.setup()
    render(
      <>
        <SoundToggle />
        <VoiceToggle />
      </>,
    )
    await user.click(screen.getByRole('button', { name: '효과음' }))
    expect((screen.getByRole('button', { name: '목소리' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
