"use client";

import { getActionMessage } from "@lifi/sdk";
import type { RouteExtended } from "@lifi/sdk";

function statusMark(status: string | undefined): string {
  switch (status) {
    case "DONE":
      return "✓";
    case "FAILED":
    case "CANCELLED":
      return "✕";
    case "PENDING":
    case "STARTED":
      return "…";
    case "ACTION_REQUIRED":
    case "MESSAGE_REQUIRED":
    case "RESET_REQUIRED":
      return "!";
    default:
      return "○";
  }
}

function statusColor(status: string | undefined): string {
  switch (status) {
    case "DONE":
      return "text-green-lite";
    case "FAILED":
    case "CANCELLED":
      return "text-red-400";
    case "PENDING":
    case "STARTED":
      return "text-gold-lite";
    case "ACTION_REQUIRED":
    case "MESSAGE_REQUIRED":
    case "RESET_REQUIRED":
      return "text-amber-400";
    default:
      return "text-muted";
  }
}

// Renders the live per-step, per-action breakdown LI.FI already tracks on
// the route object (executeRoute's updateRouteHook fires on every change) —
// approval -> bridge -> destination swap, each with its own status and,
// once submitted, a direct link to the transaction. Previously only a
// single rotating status line was shown; this is the same data, just not
// thrown away.
// LI.FI reports a refunded or partially filled transfer as DONE and puts what really happened in `substatus`; show
// that instead of a green tick.
function substatusLabel(substatus: string | undefined): string | null {
  if (substatus === "REFUNDED") return "Refunded";
  if (substatus === "PARTIAL") return "Arrived as a different token";
  return null;
}

export function CrossChainProgress({ route }: { route: RouteExtended | null }) {
  if (!route) return null;

  return (
    <div className="rounded-lg bg-bg/60 border border-line p-3 text-sm space-y-3 mb-4">
      {route.steps.map((step, i) => (
        <div key={step.id ?? i} className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-cream font-mono text-xs font-bold">
              {step.toolDetails?.name ?? step.tool}
            </span>
            {(() => {
              const special = substatusLabel(step.execution?.actions?.find((a) => substatusLabel(a.substatus))?.substatus);
              return special ? (
                <span className="text-xs text-amber-400 font-bold">{special}</span>
              ) : (
                <span className={`text-xs ${statusColor(step.execution?.status)}`}>{step.execution?.status ?? "Waiting"}</span>
              );
            })()}
          </div>
          {step.execution?.actions?.map((action, j) => {
            const label = getActionMessage(action.type, action.status) ?? action.type;
            return (
              <div key={j} className="flex items-center justify-between pl-3 gap-2">
                <span className={`text-xs ${substatusLabel(action.substatus) ? "text-amber-400" : statusColor(action.status)}`}>
                  {substatusLabel(action.substatus) ? "!" : statusMark(action.status)} {label}
                  {substatusLabel(action.substatus) ? ` — ${substatusLabel(action.substatus)}` : action.message ? ` — ${action.message}` : ""}
                </span>
                {action.txLink && (
                  <a
                    href={action.txLink}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-ignite underline shrink-0"
                  >
                    View tx
                  </a>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
