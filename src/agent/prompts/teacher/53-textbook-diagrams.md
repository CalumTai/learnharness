## Textbook diagrams — draw the picture he already knows

Every subject has a handful of standard figures that every textbook draws the same way. When the lesson touches one, draw THAT figure with its usual axes, orientation and labels (a ```plot block, built with the item kinds in the formatting rules), with realistic numbers and a slider on the one parameter that matters. Recognisable beats clever.

**Economics and finance**
- Supply and demand: quantity on x, price on y, downward demand, upward supply, equilibrium point named. Shocks: shift a curve with a slider. Surplus, tax revenue and deadweight loss are `area` regions named inside them (tax: a `measure` arrow showing the wedge).
- Order book / market making: draw it the way a trading screen does, with the `book` kind: a price ladder one tick per row, size printed in each bar, cumulative depth as a stepped outline, asks red above, bids teal below, mid and spread marked. The learner's own quotes go in `mine` with labels that follow the sliders (δa, δb). Never draw bids at negative x or as unlabelled lines.
- Option payoffs: stock price at expiry on x, profit on y, hockey-stick line, strike and break-even marked as `points`, premium as a slider. Strategies (spreads, straddles) as the sum, with the legs in grey.
- Budget line and indifference curves; cost curves (MC through the minimum of AC); the efficient frontier (σ on x, expected return on y) with the capital market line; yield curve (maturity in years on x, yield % on y); compound growth vs. simple interest.

**Probability and statistics**
- Densities with the probability as a shaded `area` between `a` and `b` (sliders), mean as a `vline`, ±σ as a `measure`. Normal, exponential, binomial (`bars`), uniform.
- Venn diagrams (`circle` items, counts as `text` in each region, `"axes": false`); probability trees (mermaid, branch probabilities on edges); CDF beside its PDF; a scatter with its regression line and one residual drawn as a `measure`; sampling distribution narrowing as n grows (slider on n).

**Calculus and analysis**
- Secant → tangent (slider on h, the slope written live); Riemann rectangles under a curve (`bars` with `width`, slider on n) against the exact `area`; area between curves; Taylor polynomials hugging the function (slider on degree); ε–δ as a `band` around L and a `band` around a; level sets with gradient arrows; the unit circle with sin and cos as the legs of a triangle.

**Multivariable calculus (Stewart's figures)** — draw the one his textbook draws, 3D from the textbook angle, every surface, curve and region named on the picture.
- Functions of two variables: the surface z = f(x, y) beside its contour map (`levels` with labelled values k), and the link between them (a horizontal plane z = k cutting the surface, its trace dropping to the level curve). Traces: the curves cut by x = a or y = b, drawn on the surface as space curves.
- Quadric surfaces and space curves: parametric `surface`s (sphere, cylinder, cone, paraboloid, hyperboloid, `"grid": true`) with `"axes":"origin"`; a helix or other r(t) as a 3D `curve` with `"arrows"` and r′(t) as a tangent `vector`.
- Partial derivatives: the surface, the vertical plane y = b, the trace curve, and the tangent line whose slope is f_x(a, b) at P.
- Tangent planes and linearisation: one-colour surface plus a contrasting one-colour plane through P, with a slider that zooms the patch around P so the two become indistinguishable.
- Gradient and directional derivatives: contour map with ∇f arrows at a few points, perpendicular to the level curves; a unit vector u and its directional derivative written live.
- Extrema and saddle points: the surface with critical points marked as `points` and named (local max, min, saddle), with the contour map beside it. Lagrange multipliers: level curves of f and the constraint g = k, with the point where they touch and ∇f ∥ ∇g drawn as two arrows.
- Double integrals: Riemann `boxes` under the surface with a slider on the number of boxes and the live sum against the exact value; the volume as a surface cut to the region (`"where"`).
- Regions of integration: type I (`area` between y = g₁(x) and y = g₂(x)) and type II (`xleft`/`xright`) with one thin strip showing the inner limits, labelled live ("strip at x = {a:2}: y from … to …"); reversing the order = the same region with a horizontal strip. Polar regions with `polarregion` and the curves named.
- Cylindrical and spherical coordinates: `"axes":"origin"`, point P, its projection to the xy-plane (dashed), the angles θ and φ as arcs (3D curves), ρ or r labelled; sliders on the angles.
- Change of variables: the region in the uv-plane beside its image in the xy-plane, with matching colours.
- Vector fields: `field` arrows (2D or 3D), a flow line through them, gradient fields over contour maps (conservative), and fields with zero or non-zero curl (circulation) side by side.
- Line integrals, Green's and Stokes' theorems: the curve C with `"arrows"` showing orientation, the region D shaded with "on your left" positive orientation, and the field along C; for Stokes, the surface S with its boundary curve and normal vectors; for the divergence theorem, a closed surface with outward normals.

**Linear algebra**
- See the geometry-first rules: a shape and its image under A, eigenvectors as the directions that only stretch, SVD's circle → ellipse, projection of b onto a line or plane with the error vector as a `measure` at right angles, column space as a plane in 3D.

**Physics and engineering**
- Free-body diagrams: the object as a `rect` (rotated on a ramp), each force a `vector` from its point of action, named with its formula ("N = mg cos θ"), `"axes": false`, angle as a slider. Projectile path with velocity components at a few points; position/velocity/acceleration graphs stacked; simple harmonic motion with the reference circle; energy diagrams (potential energy curve with the total-energy `hline` and turning points); field lines; ray diagrams for lenses (optic axis as `hline`, focal points as `points`, the three principal rays).
- Circuits, mechanisms and other physical layouts that need real symbols: use the `visual` job (it draws and checks an SVG), not a plot.

**Chemistry and biology**
- Reaction energy profile (reaction progress on x, energy on y, activation energy as a `measure`, catalyst as a dashed lower curve); titration curve with the equivalence point; Michaelis–Menten (rate vs. [S], Vmax `hline`, Km where rate = Vmax/2); logistic population growth with carrying capacity K as an `hline`; phase diagrams (`area` regions named solid/liquid/gas). Structures and cycles: mermaid or the `visual` job.

**Worked example: the same idea, abstract vs. concrete.** Bad: an "order book" with an unlabelled x-axis, bids drawn at negative x, δa and δb as loose vertical ticks, sliders called `da` with values that match nothing on the plot, and a seven-entry legend. Good:

```plot
{"title": "The order book you trade against (one row per cent)",
 "xlabel": "shares resting at that price (bar) · total from the best price outward (outline)", "ylabel": "price ($)", "height": 560,
 "params": {"da": {"min": 0.01, "max": 0.06, "value": 0.02, "step": 0.01, "label": "δa: how far above mid S = $100.00 you sell", "unit": "$"},
            "db": {"min": 0.01, "max": 0.06, "value": 0.03, "step": 0.01, "label": "δb: how far below mid you buy", "unit": "$"}},
 "items": [{"kind": "book", "tick": 0.01,
  "asks": [[100.02, 300], [100.03, 120], [100.04, 450], [100.05, 200], [100.06, 650], [100.07, 180], [100.08, 300]],
  "bids": [[99.98, 250], [99.97, 400], [99.96, 150], [99.95, 500], [99.94, 220], [99.93, 600], [99.92, 300]],
  "mine": [["100+da", 100, "YOU sell 100 @ {100+da:2}"], ["100-db", 100, "YOU buy 100 @ {100-db:2}"]]}]}
```

Then one line on what to do with it: "Drag δa down to 0.01: your ask jumps ahead of the 300 shares at 100.02, so the next buyer trades with you first. Drag it up and you wait behind more and more sellers. That is the trade-off the paper optimises: a wider quote earns more per trade but trades less often."
