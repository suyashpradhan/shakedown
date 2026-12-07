import { ShakedownError } from "@shakedownhq/schemas";

// A caller's AbortSignal (createShakedown().check({ signal })) stops a check
// wherever it is. Every place that waits on something slow, a model call,
// a docs request, an agent run, checks it and throws this one error, which
// no phase treats as one item's failure.

export function abortedError(): ShakedownError {
  return new ShakedownError("ABORTED", "the check was stopped by its AbortSignal", {
    hint: "Runs that finished before the stop are saved under .shakedown/runs/.",
  });
}

/** @throws ShakedownError `ABORTED` once `signal` has fired */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortedError();
}
