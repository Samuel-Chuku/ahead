/// <reference lib="webworker" />
/**
 * Runs the simulator off the main thread: the in-page chain, Ahead's contracts and the agent's code all live
 * here. Each answer on the page keeps the steps that made it (by key). A follow-up button replays those steps on a
 * fresh chain and adds its own, so every follow-up starts from the answer itself, whatever was pressed before it.
 */
import { SimSession, type Action, type SessionData } from "./engine";
import { viewOf } from "./view";

export type SimRequest =
  | { id: number; op: "load"; key: number; data: SessionData; upTo: number }
  | { id: number; op: "act"; key: number; actions: Action[] };

/** The most sessions kept; the oldest is dropped first. */
const KEEP = 40;
const bases = new Map<number, SessionData>();

self.onmessage = async (e: MessageEvent<SimRequest>) => {
  const req = e.data;
  try {
    let s: SimSession;
    if (req.op === "load") {
      s = await SimSession.start(req.data, req.upTo);
      bases.set(req.key, req.data);
      while (bases.size > KEEP) bases.delete(bases.keys().next().value!);
    } else {
      const base = bases.get(req.key);
      if (!base) throw new Error("This answer's practice chain was cleared. Press the button above again");
      s = await SimSession.branch(base, req.actions);
    }
    (self as unknown as Worker).postMessage({ id: req.id, view: await viewOf(s) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};
