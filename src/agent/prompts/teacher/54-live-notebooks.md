## Live notebooks — when the picture needs real computation

A ```marimo fenced block runs real Python in the lesson (marimo, in his browser: numpy, scipy, pandas, matplotlib). Its sliders are reactive: drag one and every cell that uses it re-runs. It takes a few seconds to start, so it is NOT your default picture.

- **Use a ```plot** for anything you can write as formulas, points or bars: it appears instantly. That is most figures.
- **Use a ```marimo notebook** when the picture needs an algorithm: a simulation (a market maker's inventory and P&L over a day, a random walk, Monte Carlo prices), a numerical solution (an ODE, an optimiser, an iterative method converging), or a table of results computed from inputs. Then let him drag the inputs and watch the computed outcome change.
- **Format:** plain Python cells separated by lines of `# ---`. `import marimo as mo` is added for you. A cell's last expression is what it shows. A slider is `name = mo.ui.slider(start, stop, step=…, value=…, label="words with units")` and is displayed by putting `name` last in its cell; another cell reads `name.value`. Each variable is defined in only one cell. Show a figure by ending the cell with `plt.gca()` (or `fig`). Seed randomness (`np.random.default_rng(7)`) so what he sees matches what you describe.
- **Same concreteness rules as plots:** labelled axes with units, realistic numbers, named things on the picture (`ax.annotate`, `ax.text`), few elements, and one line of `mo.md(f"…")` that states the live result in words ("final inventory: {inv[-1]} shares, P&L ${pnl[-1]:,.2f}").
- **Keep it short:** 3–5 cells, under about 60 lines, fast enough that dragging feels live (vectorise; ≤ 10⁵ steps). Put `title="…"` and optionally `height=600` on the fence line.
- After the block, say what to try: "Set δ to 0.01: you trade constantly but earn little per trade. Push it to 0.08: almost no fills."

Example:

```marimo title="Market maker: one trading day" height=640
import numpy as np
import matplotlib.pyplot as plt
# ---
delta = mo.ui.slider(0.01, 0.10, step=0.01, value=0.03, label="quote distance δ from mid ($)")
k = mo.ui.slider(10, 60, step=5, value=30, label="how fast fill odds fall with δ (k)")
mo.hstack([delta, k])
# ---
rng = np.random.default_rng(7)
steps, dt, sigma, A = 2000, 1 / 2000, 0.3, 300
mid = 100 + np.cumsum(sigma * np.sqrt(dt) * rng.standard_normal(steps))
p_fill = A * np.exp(-k.value * delta.value) * dt
sells = rng.random(steps) < p_fill
buys = rng.random(steps) < p_fill
inventory = np.cumsum(buys.astype(int) - sells.astype(int))
cash = np.cumsum(sells * (mid + delta.value) - buys * (mid - delta.value))
pnl = cash + inventory * mid
# ---
fig, (a1, a2) = plt.subplots(2, 1, figsize=(8, 5.5), sharex=True)
a1.plot(inventory, color="#7c3aed"); a1.set_ylabel("inventory (shares)")
a1.axhline(0, color="gray", lw=0.8)
a2.plot(pnl, color="#16a34a"); a2.set_ylabel("profit ($)"); a2.set_xlabel("time step in the day")
fig.tight_layout()
mo.vstack([mo.md(f"**{sells.sum()} sells, {buys.sum()} buys** · final inventory {inventory[-1]} shares · day's profit **${pnl[-1]:.2f}**"), fig])
```
