/** When to offer Karate 2.1 for run recording. No vscode dependency. */
export const RECORDING_KARATE_VERSION = '2.1.4';

export interface OfferState {
    status: string;
    needsKarate2: boolean;
    dismissed: boolean;
    offeredThisSession: boolean;
}

/** Only after a failed run, when the evidence would have helped, at most once per window and never after "Don't ask again". */
export function shouldOfferKarate2(state: OfferState): boolean {
    return state.needsKarate2 && state.status === 'failed' && !state.dismissed && !state.offeredThisSession;
}
