import { COPY } from '@/src/lib/i18n'
import { CYCLE_PHASES, type CyclePhase } from '@/src/lib/data/schema/conventions'
import { nextLegalPhases } from '@/src/lib/cycleRules'
import { Button } from '@/src/components/primitives/Button'

/**
 * Phase control (PLAN §4.4/§4.7): every state is shown, only the legal next step
 * from the server's transition table is tappable, and the reason the rest are
 * disabled is written in text rather than carried by colour alone (FE-9).
 * `closed` is never offered here — `POST /cycles/:id/close` owns it.
 */
export function PhaseControl({
  phase,
  busy,
  onMove,
}: {
  phase: CyclePhase
  busy: boolean
  onMove: (to: CyclePhase) => void
}): React.JSX.Element {
  const allowed = nextLegalPhases(phase)
  return (
    <section aria-label={COPY.chamber.phaseAdvance} className="flex flex-col gap-2">
      <p className="text-sm text-ink-2">
        {`${COPY.cycle.phaseCurrent}: `}
        <span className="font-semibold text-brand-700">{COPY.phases[phase]}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {CYCLE_PHASES.filter((candidate) => candidate !== 'closed').map((candidate) => {
          const tappable = allowed.includes(candidate)
          return (
            <Button
              key={candidate}
              variant={tappable ? 'primary' : 'secondary'}
              disabled={!tappable}
              loading={tappable && busy}
              aria-current={candidate === phase ? 'true' : undefined}
              onClick={() => {
                onMove(candidate)
              }}
            >
              {COPY.phases[candidate]}
            </Button>
          )
        })}
      </div>
      <p className="text-xs text-ink-3">{COPY.cycle.phaseBlockedHint}</p>
    </section>
  )
}
