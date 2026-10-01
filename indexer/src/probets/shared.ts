// The one place the PROBETS worker reaches into the frontend's PROBETS logic.
//
// These modules are pure (or take their database client as a parameter), and
// they are the single implementation: the bet page, the API routes and this
// worker must never disagree about when betting closes or how a pool is
// divided. The server checks out the whole repository, so the relative path
// holds there exactly as it does locally.
export { bettingClosesAt, checkSkew, MAX_OUTCOME_SHARE } from "../../../frontend/lib/probets/rules.js";
export { decideSync, describeNextDue } from "../../../frontend/lib/probets/schedule.js";
export { fetchAllFixtures } from "../../../frontend/lib/probets/espn.js";
export { isAutoOpenEligible, planCloseTime } from "../../../frontend/lib/probets/lifecycle.js";
export { roundEth } from "../../../frontend/lib/probets/odds.js";
export { resolveMarket } from "../../../frontend/lib/probets/resolve.js";
export { settleProbetsMarket } from "../../../frontend/lib/probets/settle.js";
export type { WorkerReport } from "../../../frontend/lib/probets/types.js";
