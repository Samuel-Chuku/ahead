"use client";

/**
 * Runs tries on the simulator worker, one at a time, in the order pressed. Each press builds a fresh practice
 * chain, runs the try's steps on the real contracts and the agent's code, and returns the result.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { SimRequest } from "@/sim/sim.worker";
import { TRIES, type Try } from "@/sim/tries";
import type { SimView } from "@/sim/view";

export interface Run {
  key: number;
  tryId: string;
  seed: number;
  status: "running" | "done" | "error";
  view?: SimView;
  error?: string;
}

type Reply = { id: number; view?: SimView; error?: string };

export function useTries() {
  const worker = useRef<Worker | null>(null);
  const waiting = useRef(new Map<number, (r: Reply) => void>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextKey = useRef(1);
  const [runs, setRuns] = useState<Run[]>([]);

  useEffect(() => {
    const w = new Worker(new URL("../../sim/sim.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<Reply>) => {
      waiting.current.get(e.data.id)?.(e.data);
      waiting.current.delete(e.data.id);
    };
    worker.current = w;
    return () => w.terminate();
  }, []);

  const press = useCallback((t: Try) => {
    const key = nextKey.current++;
    // A new seed each press: buyers and basket sizes change a little, the rules' answers don't.
    const seed = 100 + key;
    setRuns((r) => [{ key, tryId: t.id, seed, status: "running" }, ...r]);
    queue.current = queue.current.then(
      () =>
        new Promise<void>((done) => {
          waiting.current.set(key, (reply) => {
            setRuns((r) => r.map((x) => (x.key === key ? { ...x, status: reply.error ? "error" : "done", view: reply.view, error: reply.error } : x)));
            done();
          });
          const req: SimRequest = { id: key, op: "load", data: { scenarioId: t.id, seed, actions: t.actions }, upTo: Infinity };
          worker.current!.postMessage(req);
        }),
    );
  }, []);

  return { runs, press, clear: () => setRuns((r) => r.filter((x) => x.status === "running")), tryById: (id: string) => TRIES.find((t) => t.id === id)! };
}
