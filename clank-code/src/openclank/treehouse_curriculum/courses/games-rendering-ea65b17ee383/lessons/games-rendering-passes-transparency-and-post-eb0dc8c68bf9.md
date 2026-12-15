# Drawing a frame in stages

A pass is one stage of drawing. For shadows, one pass records what the light can see. A later pass uses that result to darken the parts in shadow. Write down what each stage needs and what it produces.

- A forward path shades visible objects as they are drawn; a deferred path stores surface data for later lighting. Different transparency, bandwidth and lighting constraints motivate the choice.
- Alpha blending is generally order-dependent. Two half-transparent layers need not give the same result in reverse order.
- After drawing the scene, bloom spreads the brightest areas into a glow. Tone mapping fits a wide range of brightness into the range the display can show. Antialiasing reduces jagged edges and other sampling effects. Each step works with the information in its input image.
- A render graph records pass/resource dependencies. A shadow pass may produce a map that a lighting pass reads.

**Self-check:** List the inputs and outputs for drawing a shadow map, lighting the scene, and fitting the result to the display. On a black background, blend a half-opaque red layer followed by a half-opaque blue one. Compare the result with drawing the same layers in reverse.
