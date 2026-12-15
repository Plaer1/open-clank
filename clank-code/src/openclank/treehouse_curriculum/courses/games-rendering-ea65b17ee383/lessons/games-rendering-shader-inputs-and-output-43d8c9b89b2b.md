# How a shader uses coordinates and settings

A shader is a small program used during drawing. A coordinate can vary from the rectangle's left edge to its right edge. A setting such as overall brightness can stay the same for the entire rectangle.

- A vertex shader runs on the points that make up shapes. A fragment shader calculates outputs for candidate pieces of the image. A uniform is a setting shared across the draw. A varying carries values between stages, usually blended across a triangle. Bindings tell the shader where to find resources such as textures.
- This original Godot 4.7 canvas shader makes a left-to-right ramp on a ColorRect. Running it is optional; the required exercise is a numerical prediction.

```glsl
shader_type canvas_item;
render_mode unshaded;
uniform float strength : hint_range(0.0, 1.0) = 1.0;
void fragment() {
    float level = mix(0.2, 0.8, UV.x) * strength;
    COLOR = vec4(level, level, level, 1.0);
}
```

- A shader compiler translates the source for a particular target. GLSL, HLSL, WGSL, and Metal Shading Language have different syntax and rules. Vulkan tools often translate shader code into an intermediate form called SPIR-V.

**Self-check:** Set strength to 0.5. Work out level at the left, middle, and right of the rectangle, where UV.x is 0, 0.5, and 1. Which input changes across the rectangle, and which stays the same?
