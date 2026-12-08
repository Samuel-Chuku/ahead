"use client";

/**
 * The page's handle on the simulator worker. The session itself lives in the worker; the page keeps only what
 * it needs to rebuild it (scenario, seed, actions, how far it has run) in the URL and localStorage, so a reload
 * replays to the same state.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Action, SessionData } from "@/sim/engine";
import { scenarioById, SCENARIOS, startOf } from "@/sim/scenarios";
import type { SimView } from "@/sim/view";
import type { SimRequest } from "@/sim/sim.worker";

const STORE = "ahead-sim:v1";

export interface Saved extends SessionData {
  ran: number;
  /** Set when this session was forked: the action it was forked after. */
  forkedAt?: number;
}

type Pending = { resolve: (v: { view: SimView; actions: Action[] }) => void; reject: (e: Error) => void };
type Op = SimRequest extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

const toJson = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x));
const fromJson = <T,>(s: string) => JSON.parse(s, (_, x) => (typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x)) as T;

function readSaved(): Saved | null {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? fromJson<Saved>(raw) : null;
  } catch {
    return null;
  }
}

export function useSim() {
  const worker = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, Pending>());
  const nextId = useRef(1);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [view, setView] = useState<SimView | null>(null);
  const [busy, setBusy] = useState<string | null>("Building the world");
  const [error, setError] = useState<string | null>(null);

  const send = useCallback((op: Op) => {
    const id = nextId.current++;
    return new Promise<{ view: SimView; actions: Action[] }>((resolve, reject) => {
      pending.current.set(id, { resolve, reject });
      worker.current!.postMessage({ ...op, id });
    });
  }, []);

  /** Runs an operation, then stores the result and the session's recipe. */
  const run = useCallback(
    async (label: string, op: Op, base: Omit<Saved, "actions" | "ran">) => {
      setBusy(label);
      setError(null);
      try {
        const r = await send(op);
        const next: Saved = { ...base, actions: r.actions, ran: r.view.ran };
        setView(r.view);
        setSaved(next);
        localStorage.setItem(STORE, toJson(next));
        const url = new URL(window.location.href);
        url.searchParams.set("s", next.scenarioId);
        url.searchParams.set("seed", String(next.seed));
        window.history.replaceState(null, "", url);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [send],
  );

  const open = useCallback(
    (scenarioId: string, seed?: number) => {
      const sc = scenarioById(scenarioId) ?? SCENARIOS[0]!;
      const data: SessionData = { scenarioId: sc.id, seed: seed ?? sc.seed, actions: [...sc.actions] };
      return run("Building the world", { op: "load", data, upTo: startOf(sc) }, { scenarioId: sc.id, seed: data.seed });
    },
    [run],
  );

  useEffect(() => {
    const w = new Worker(new URL("../../sim/sim.worker.ts", import.meta.url), { type: "module" });
    worker.current = w;
    w.onmessage = (e: MessageEvent<{ id: number; view?: SimView; actions?: Action[]; error?: string }>) => {
      const p = pending.current.get(e.data.id);
      if (!p) return;
      pending.current.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve({ view: e.data.view!, actions: e.data.actions! });
    };
    // Restore: the URL picks the scenario and seed; localStorage brings back the steps taken in it.
    const q = new URLSearchParams(window.location.search);
    const s = q.get("s");
    const seed = q.get("seed") ? Number(q.get("seed")) : undefined;
    const prev = readSaved();
    if (prev && (!s || (prev.scenarioId === s && (seed === undefined || prev.seed === seed)))) {
      void run("Replaying your session", { op: "load", data: { scenarioId: prev.scenarioId, seed: prev.seed, actions: prev.actions }, upTo: prev.ran }, { scenarioId: prev.scenarioId, seed: prev.seed, forkedAt: prev.forkedAt });
    } else {
      void open(s ?? SCENARIOS[0]!.id, seed);
    }
    return () => w.terminate();
  }, [open, run]);

  const base = saved ? { scenarioId: saved.scenarioId, seed: saved.seed, forkedAt: saved.forkedAt } : null;
  return {
    view,
    saved,
    busy,
    error,
    open,
    step: () => base && run("Running the next step", { op: "step" }, base),
    runAll: () => base && run("Running to the end", { op: "run" }, base),
    act: (action: Action) => base && run("Running your action", { op: "act", action }, base),
    reset: () => saved && open(saved.scenarioId, saved.seed),
    reseed: (seed: number) => saved && open(saved.scenarioId, seed),
    /** A new session with this one's actions up to and including `action`, run to that point. */
    fork: (action: number) => {
      if (!saved) return;
      const actions = saved.actions.slice(0, action + 1);
      return run("Forking", { op: "load", data: { scenarioId: saved.scenarioId, seed: saved.seed, actions }, upTo: actions.length }, { scenarioId: saved.scenarioId, seed: saved.seed, forkedAt: action });
    },
    exportJson: () => (saved && view ? toJson({ engine: "ahead-sim/1", ...saved, events: view.events, snapshot: view.snapshot, invariants: view.invariants }) : null),
  };
}
