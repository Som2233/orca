// Full 12-case SSOT Chapter 5 E2E Acceptance Matrix (E2E-01 ~ E2E-12) against real SQLite v59 + real stores/gateways/Dreamer/CAS/SkillVault.
import { describe } from 'vitest'
import { registerE2e01And02 } from './harness-e2e-01-02'
import { registerE2e03And04 } from './harness-e2e-03-04'
import { registerE2e05And06 } from './harness-e2e-05-06'
import { registerE2e07And08 } from './harness-e2e-07-08'
import { registerE2e09And10 } from './harness-e2e-09-10'
import { registerE2e11And12 } from './harness-e2e-11-12'

describe('SSOT Ch.5 Full 12-Case E2E Acceptance Matrix (E2E-01 ~ E2E-12)', () => {
  registerE2e01And02()
  registerE2e03And04()
  registerE2e05And06()
  registerE2e07And08()
  registerE2e09And10()
  registerE2e11And12()
})
