import { PLAYER, type ControlInput, type Quat, type Vec3 } from '../sim';

// Multiplayer-ready session transport boundary separating local input & remote pilot replication
// from `src/main.ts` and `src/sim/`.

export type SessionMode = 'local' | 'host' | 'client';

export interface RemotePilotState {
  pilotId: string;
  aircraftId: string;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  storesRcsM2: number;
  alive: boolean;
}

export interface SessionTransport {
  readonly mode: SessionMode;
  readonly localPilotId: string;
  submitLocalInput(input: ControlInput, tick: number): void;
  pollRemotePilots(): ReadonlyArray<RemotePilotState>;
}

const EMPTY_REMOTE_PILOTS: ReadonlyArray<RemotePilotState> = [];

/** Zero-overhead single-player SessionTransport for offline/local sorties. */
export class LocalSessionTransport implements SessionTransport {
  readonly mode: SessionMode = 'local';
  readonly localPilotId: string;

  constructor(localPilotId: string = PLAYER) {
    this.localPilotId = localPilotId;
  }

  submitLocalInput(_input: ControlInput, _tick: number): void {
    // Local mode steps `Simulation` directly without network framing.
  }

  pollRemotePilots(): ReadonlyArray<RemotePilotState> {
    return EMPTY_REMOTE_PILOTS;
  }
}
