/// <reference lib="webworker" />
/**
 * Runs the simulator off the main thread: the in-page chain, Ahead's contracts and the agent's code all live
 * here. One session at a time; the page sends operations and gets back a plain view.
 */
import { SimSession, type Action, type SessionData } from "./engine";
import { viewOf } from "./view";

export type SimRequest =
  | { id: number; op: "load"; data: SessionData; upTo: number }
  | { id: number; op: "step" }
  | { id: number; op: "run" }
  | { id: number; op: "act"; action: Action };

let session: SimSession | null = null;

self.onmessage = async (e: MessageEvent<SimRequest>) => {
  const req = e.data;
  try {
    if (req.op === "load") session = await SimSession.start(req.data, req.upTo);
    else if (!session) throw new Error("No session loaded.");
    else if (req.op === "step") await session.step();
    else if (req.op === "run") await session.runTo(Infinity);
    else if (req.op === "act") await session.act(req.action);
    (self as unknown as Worker).postMessage({ id: req.id, view: await viewOf(session!), actions: session!.data.actions });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};
