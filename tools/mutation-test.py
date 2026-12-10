#!/usr/bin/env python3
"""Mutation test: break each contract rule on purpose, one at a time, in throwaway copies of contracts/, and check that
a unit test fails. Prints every mutation a test missed. Usage: python3 tools/mutation-test.py (about 2 minutes)
"""
import os, re, shutil, subprocess, tempfile
from concurrent.futures import ThreadPoolExecutor
from queue import Queue

SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "contracts"))
WORK = tempfile.mkdtemp(prefix="ahead-mutation-")
N = 5
# The one guard whose loss changes nothing: a signature that recovers to address zero matches neither the root nor any
# session, so it is refused either way.
REDUNDANT = "if (err != ECDSA.RecoverError.NoError || signer == address(0)) return SIG_FAILED;"
muts = []
for f in ["AheadPool", "AheadCheckout", "AheadAccount"]:
    lines = open(f"{SRC}/src/{f}.sol").read().split("\n")
    for i, l in enumerate(lines):
        if re.match(r"\s*if \(.*\) revert \w+\([^;]*\);\s*$", l) or re.match(r"\s*if \(.*\) return SIG_FAILED;", l):
            muts.append((f, i, l, re.sub(r"\S.*", "// mutated: check removed", l, count=1)))
        if l.lstrip().startswith("function ") or re.search(r"\b(nonReentrant|onlyOwner|onlyRoot|onlyCheckout|whenNotPaused)\b", l):
            for m in ("nonReentrant", "onlyOwner", "onlyRoot", "onlyCheckout", "whenNotPaused"):
                if re.search(rf"\b{m}\b", l) and not l.strip().startswith(("//", "modifier", "///", "*")):
                    muts.append((f, i, l, re.sub(rf"\s\b{m}\b", "", l)))
extra = [
    ("AheadPool", "idleCash += amount;", "idleCash += amount + 1;"),
    ("AheadPool", "a.repaid += amount;", "a.repaid += amount - 1;"),
    ("AheadCheckout", "if (holdback > owed) holdback = owed;", "// mutated"),
    ("AheadCheckout", "_paid[key] = true;", "// mutated"),
    ("AheadCheckout", "toMerchant = amount - holdback;", "toMerchant = amount;"),
    ("AheadCheckout", "abi.encode(address(this), merchant, orderId, amount)", "abi.encode(address(this), orderId, amount)"),
    ("AheadAccount", "s.revoked = true;", "// mutated"),
]
for f, a, b in extra:
    for i, l in enumerate(open(f"{SRC}/src/{f}.sol").read().split("\n")):
        if a in l:
            muts.append((f, i, l, l.replace(a, b)))
q = Queue()
for n in range(N):
    d = f"{WORK}/mut{n}"
    if not os.path.isdir(d):
        shutil.copytree(SRC, d, symlinks=True, ignore=shutil.ignore_patterns("out", "cache", "broadcast"))
    q.put(d)


def one(m):
    f, i, old, new = m
    d = q.get()
    p = f"{d}/src/{f}.sol"
    orig = open(f"{SRC}/src/{f}.sol").read()
    try:
        L = orig.split("\n")
        L[i] = new
        open(p, "w").write("\n".join(L))
        env = dict(os.environ, FOUNDRY_FUZZ_RUNS="200", FOUNDRY_INVARIANT_RUNS="24", FOUNDRY_INVARIANT_DEPTH="64")
        r = subprocess.run(["forge", "test", "--no-match-path", "test/fork/*", "--fail-fast"], cwd=d, env=env, capture_output=True, text=True, timeout=600)
        out = r.stdout + r.stderr
        st = "COMPILE" if "Compiler run failed" in out else ("killed" if r.returncode else "SURVIVED")
    finally:
        open(p, "w").write(orig)
        q.put(d)
    if st != "killed":
        why = "  (redundant guard, expected)" if old.strip() == REDUNDANT else ""
        print(f"{st:9} {f}.sol:{i + 1}  {old.strip()}  =>  {new.strip()}{why}", flush=True)
    return st, old.strip() == REDUNDANT


try:
    with ThreadPoolExecutor(N) as ex:
        res = list(ex.map(one, muts))
finally:
    shutil.rmtree(WORK, ignore_errors=True)
caught = sum(st == "killed" for st, _ in res)
print(f"{caught} of {len(res)} broken rules caught by a test")
raise SystemExit(any(st != "killed" and not ok for st, ok in res))
