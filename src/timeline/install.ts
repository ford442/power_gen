/**
 * The timeline's lazy chunk: start recording and put up the transport bar.
 * main.ts loads this after boot, so none of it costs the entry bundle.
 */
import type { LabSession } from '../session/lab-session';
import { Timeline } from './timeline';
import { mountTransportBar } from './transport-bar';

export function installTransport(session: LabSession): Timeline {
  const timeline = new Timeline(session);
  timeline.attach();
  mountTransportBar(session, timeline);
  window.labTimeline = timeline;
  return timeline;
}
