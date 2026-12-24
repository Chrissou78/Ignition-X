// How a finished LI.FI cross-chain route really ended. LI.FI marks a refunded or partially filled transfer as status
// "DONE" and says what happened in a separate `substatus` on the step's actions ("REFUNDED", "PARTIAL"), so a route
// can be "DONE" without the funds having arrived. Every caller that reports success must check this first.

export type RouteOutcomeKind = "completed" | "refunded" | "partial" | "failed" | "pending";

export interface RouteOutcome {
  kind: RouteOutcomeKind;
  /** LI.FI's own explanation, when it gave one. */
  detail: string | null;
  /** The source-chain transaction, for looking the transfer up on LI.FI's explorer. */
  sourceTxHash: string | null;
  /** A link to the last transaction LI.FI reported (the refund or the receiving transaction), when there is one. */
  lastTxLink: string | null;
}

type ActionLike = { status?: string; substatus?: string; substatusMessage?: string; message?: string; txHash?: string; txLink?: string };
type StepLike = { execution?: { status?: string; actions?: ActionLike[] } };
type RouteLike = { steps: StepLike[] };

export function routeOutcome(route: RouteLike): RouteOutcome {
  const actions = route.steps.flatMap((s) => s.execution?.actions ?? []);
  const sourceTxHash = actions.find((a) => a.txHash)?.txHash ?? null;
  const lastTxLink = [...actions].reverse().find((a) => a.txLink)?.txLink ?? null;
  const detailOf = (a: ActionLike | undefined) => a?.substatusMessage ?? a?.message ?? null;

  const refunded = actions.find((a) => a.substatus === "REFUNDED");
  if (refunded) return { kind: "refunded", detail: detailOf(refunded), sourceTxHash, lastTxLink };
  const partial = actions.find((a) => a.substatus === "PARTIAL");
  if (partial) return { kind: "partial", detail: detailOf(partial), sourceTxHash, lastTxLink };

  const statuses = route.steps.map((s) => s.execution?.status);
  if (statuses.some((s) => s === "FAILED" || s === "CANCELLED")) {
    const failed = actions.find((a) => a.status === "FAILED");
    return { kind: "failed", detail: detailOf(failed), sourceTxHash, lastTxLink };
  }
  if (statuses.length > 0 && statuses.every((s) => s === "DONE")) return { kind: "completed", detail: null, sourceTxHash, lastTxLink };
  return { kind: "pending", detail: null, sourceTxHash, lastTxLink };
}

/** LI.FI's explorer page for a transfer, from its source transaction. */
export function lifiScanUrl(sourceTxHash: string): string {
  return `https://scan.li.fi/tx/${sourceTxHash}`;
}
