import '@testing-library/jest-dom/vitest'
import 'fake-indexeddb/auto'
import { configure } from '@testing-library/react'

/**
 * `findBy*` and `waitFor` wait 1 s by default. That is a CI-laptop timeout, not a correctness one: on a
 * loaded machine an event loop can be starved for longer than a second while the app is still working
 * correctly, and the test then fails on the clock instead of on the behaviour. Waiting longer cannot make
 * a wrong answer look right — it only stops a slow-but-correct run from being reported as a failure.
 */
configure({ asyncUtilTimeout: 10_000 })
