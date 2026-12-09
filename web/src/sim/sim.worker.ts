/// <reference lib="webworker" />
/**
 * Runs the simulator off the main thread: the in-page chain, Ahead's contracts and the agent's code all live
 * here. Each answer on the page keeps its own session (by key), so follow-up buttons continue the same chain.
 */
import { SimSession, type Action, type SessionData } from "./engine";
import { viewOf } from "./view";

export type SimRequest =
  | { id: number; op: "load"; key: number; data: SessionData; upTo: number }
  | { id: number; op: "act"; key: number; actions: Action[] };

/** The most sessions kept; the oldest is dropped first. */
const KEEP = 40;
const sessions = new Map<number, SimSession>();

self.onmessage = async (e: MessageEvent<SimRequest>) => {
  const req = e.data;
  try {
    let s: SimSession;
    if (req.op === "load") {
      s = await SimSession.start(req.data, req.upTo);
      sessions.set(req.key, s);
      while (sessions.size > KEEP) sessions.delete(sessions.keys().next().value!);
    } else {
      const found = sessions.get(req.key);
      if (!found) throw new Error("This answer's practice chain was cleared. Press the button above again");
      s = found;
      for (const a of req.actions) await s.act(a);
    }
    (self as unknown as Worker).postMessage({ id: req.id, view: await viewOf(s) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};
