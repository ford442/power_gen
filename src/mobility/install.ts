/** Home ↔ scooter link (ADR-0023), lazy chunk: attach the bus to the session and build its controls. */
import type { LabSession } from '../session/lab-session';
import { mountMobilityControls } from './controls';
import { MobilityNetwork } from './network';

/** The session's bus, made on first use. */
export function installMobility(session: LabSession): MobilityNetwork {
  let net = session.mobility;
  if (!(net instanceof MobilityNetwork)) {
    net = new MobilityNetwork(session);
    session.mobility = net;
    mountMobilityControls(net as MobilityNetwork);
  }
  return net as MobilityNetwork;
}

export { openMobilityPanel } from './controls';
