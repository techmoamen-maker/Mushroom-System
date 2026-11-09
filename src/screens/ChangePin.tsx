import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { COPY } from '@/src/lib/i18n'
import { isPin } from '@/src/lib/adminModel'
import { postPinChange } from '@/src/hooks/api'
import { useAction } from '@/src/hooks/useWrites'
import { useSession } from '@/src/hooks/useSession'
import { Button } from '@/src/components/primitives/Button'
import { PinField } from '@/src/components/primitives/PinField'
import { Card, ScreenTitle } from '@/src/components/primitives/Surface'

/**
 * `/change-pin` — the first-login prompt's destination and a permanent place to
 * rotate the PIN without digging into Settings. The PINs live in component state
 * only: the request carries them once and the server stores an scrypt hash
 * (`api/lib/pin.ts`), so nothing is cached or queued (INV-8).
 */
export function ChangePinScreen(): React.JSX.Element {
  const navigate = useNavigate()
  const session = useSession()
  const action = useAction()
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    if (!isPin(currentPin) || !isPin(newPin)) {
      setError(COPY.settings.pinMismatch)
      return
    }
    if (newPin !== confirmPin) {
      setError(COPY.changePinScreen.mismatch)
      return
    }
    setError(null)
    const changed = await action.run(
      async (api) => {
        await postPinChange(api, { current_pin: currentPin, new_pin: newPin })
        return true
      },
      { success: COPY.changePinScreen.success, needsConnection: COPY.settings.needsConnection },
    )
    if (changed === true) {
      // The server now has a pin_changed_at stamp; mirror it locally so the prompt
      // disappears without a reload.
      session.markPinChanged()
      setCurrentPin('')
      setNewPin('')
      setConfirmPin('')
      navigate('/', { replace: true })
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ScreenTitle subtitle={session.user?.name ?? null}>{COPY.changePinScreen.title}</ScreenTitle>

      <Card as="section" className="flex flex-col gap-3">
        <p className="text-sm text-ink-2">{COPY.changePinScreen.subtitle}</p>
        <PinField
          id="change-pin-current"
          label={COPY.changePinScreen.current}
          value={currentPin}
          onValueChange={setCurrentPin}
          data-testid="change-pin-current"
        />
        <PinField
          id="change-pin-next"
          label={COPY.changePinScreen.next}
          value={newPin}
          onValueChange={setNewPin}
          data-testid="change-pin-next"
        />
        <PinField
          id="change-pin-confirm"
          label={COPY.changePinScreen.confirm}
          value={confirmPin}
          error={error}
          onValueChange={setConfirmPin}
          data-testid="change-pin-confirm"
        />
        <Button
          variant="primary"
          block
          loading={action.busy}
          disabled={!isPin(currentPin) || !isPin(newPin) || !isPin(confirmPin)}
          onClick={() => void save()}
        >
          {COPY.changePinScreen.submit}
        </Button>
        <Button variant="secondary" block onClick={() => navigate(-1)}>
          {COPY.changePinScreen.back}
        </Button>
      </Card>
    </div>
  )
}
