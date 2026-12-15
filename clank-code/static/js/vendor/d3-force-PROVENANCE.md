# D3 graph layout

The graph worker loads the local ES module d3-force.js. It stops the simulation timer and advances the layout in bounded ticks.

The [browser bundle recipe](../../../scripts/browser-bundles/build.mjs) builds d3-force 3.0.1 with d3-dispatch, d3-quadtree and d3-timer 3.0.2. Its [lockfile](../../../scripts/browser-bundles/bun.lock) records the npm archive integrity for each input. [D3 Force](https://github.com/d3/d3-force) · [ISC notices](d3-force-LICENSE.txt)
