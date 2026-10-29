import { COPY } from '@/src/lib/i18n'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/src/components/primitives/Button'
import { EmptyState } from '@/src/components/primitives/EmptyState'

/** `*` — a URL that matches no route says so, with one way back. */
export function NotFoundScreen(): React.JSX.Element {
  const navigate = useNavigate()
  return (
    <div className="py-10">
      <EmptyState
        title={COPY.states.notFound}
        helper={COPY.states.notFoundHelp}
        action={
          <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
            {COPY.common.backHome}
          </Button>
        }
      />
    </div>
  )
}
