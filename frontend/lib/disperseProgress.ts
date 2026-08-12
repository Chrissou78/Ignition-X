// lib/disperseProgress.ts
//
// What the disperse button says, and what the user is told between batches.
//
// This exists because of a real, reported loss: a 36-recipient disperse sent
// 30 and stopped. The page splits recipients into batches of 30 and requires
// one click per batch (deliberately — see the effect in the disperse page for
// why auto-chaining broke wallet prompts), but between batches the button
// still read a plain "Disperse" and no message said a batch was outstanding.
// The user counted two wallet confirmations — approve, then batch one —
// reasonably concluded it was done, and six recipients were never paid.
//
// So the rule here: whenever a batch is still owed, the button must say so in
// words, and a status line must state what has gone out and what has not.

export interface DisperseProgress {
  /** Button label. Names the batch whenever there is more than one. */
  label: string;
  /** Line under the button. Null when there is nothing worth saying. */
  status: string | null;
  /** Every batch confirmed. */
  complete: boolean;
  /** A batch has been sent and at least one more is owed — the state that
   *  silently lost recipients before. Callers style this as a warning. */
  hasPendingBatch: boolean;
}

export function disperseProgress(opts: {
  /** Index of the next batch to send; equals batchCount when all are done. */
  batchIndex: number;
  batchCount: number;
  sentRecipients: number;
  totalRecipients: number;
  isBusy: boolean;
}): DisperseProgress {
  const { batchIndex, batchCount, sentRecipients, totalRecipients, isBusy } = opts;

  if (batchCount === 0) {
    return { label: "Disperse", status: null, complete: false, hasPendingBatch: false };
  }

  const complete = batchIndex >= batchCount;
  const multi = batchCount > 1;
  const currentBatch = Math.min(batchIndex + 1, batchCount);
  const waiting = Math.max(0, totalRecipients - sentRecipients);
  const hasPendingBatch = !complete && batchIndex > 0;

  let label: string;
  if (isBusy) {
    label = multi ? `Sending batch ${currentBatch} of ${batchCount}…` : "Sending…";
  } else if (complete) {
    label = "Disperse";
  } else if (hasPendingBatch) {
    // The wording that was missing. "Send batch 2 of 2" is an instruction;
    // "Disperse" was not.
    label = `Send batch ${currentBatch} of ${batchCount}`;
  } else {
    label = multi ? `Disperse batch 1 of ${batchCount}` : "Disperse";
  }

  let status: string | null = null;
  if (complete) {
    status = `${sentRecipients} of ${totalRecipients} recipients sent.`;
  } else if (hasPendingBatch) {
    status = `${sentRecipients} of ${totalRecipients} recipients sent — ${waiting} recipient${waiting === 1 ? "" : "s"} still waiting. Send the next batch to finish.`;
  } else if (multi) {
    status = `${totalRecipients} recipients will be sent as ${batchCount} transactions — you'll confirm each one.`;
  }

  return { label, status, complete, hasPendingBatch };
}
