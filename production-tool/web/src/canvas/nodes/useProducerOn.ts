// Is Pro mode on (config flags.producer; features/pt-producer.clan)? The config as useConfig reads it, from the stores
// alone, so a card rendered without the config's own hooks (server rendering in tests) reads it too.

import { useServices, useUi } from '../../app/context'
import { effectiveConfig } from '../../capabilities'
import { producerOn, stepControlsOn } from '../../jobs/producer'

export function useProducerOn(): boolean {
  const { remoteConfig } = useServices()
  const ui = useUi()
  return producerOn(effectiveConfig(ui.configChoice, ui.providerChoice, undefined, remoteConfig))
}

/** Are the step controls on (config flags.stepControls; features/pt-step-controls.clan)? Read as useProducerOn is. */
export function useStepControlsOn(): boolean {
  const { remoteConfig } = useServices()
  const ui = useUi()
  return stepControlsOn(effectiveConfig(ui.configChoice, ui.providerChoice, undefined, remoteConfig))
}
