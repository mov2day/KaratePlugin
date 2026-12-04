/** When to offer setting up run recording, which is opt-in. No vscode dependency. */
export const RECORDING_KARATE_VERSION = '2.1.4';

export interface OfferState {
    status: string;
    notSetUp: boolean;
    /** The user set karateDsl.execution.recordRuns to false somewhere: a choice, not a missing setup. */
    turnedOff: boolean;
    dismissed: boolean;
    offeredThisSession: boolean;
}

/** Only after a failed run, when the evidence would have helped, at most once per window and never against the user's choice. */
export function shouldOfferRecording(state: OfferState): boolean {
    return state.notSetUp && state.status === 'failed' && !state.turnedOff && !state.dismissed && !state.offeredThisSession;
}
