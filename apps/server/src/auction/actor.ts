/** Only internal engine jobs and unit tests can hold this non-serializable actor. */
export const SYSTEM_ACTOR = Symbol("boundary-system");
export type AuctionActor = string | typeof SYSTEM_ACTOR;
