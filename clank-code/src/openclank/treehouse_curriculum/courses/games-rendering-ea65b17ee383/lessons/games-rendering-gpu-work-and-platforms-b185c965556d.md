# Ordering work on the graphics processor

The GPU is the processor that does much of the drawing. One operation may write positions into memory that another operation needs to draw. Arrange those jobs so the draw reads the completed positions.

- Buffers and images hold the data drawing commands use. If one command writes positions and another draws them, the second needs to see the finished writes. A barrier tells the GPU which operations depend on each other. A fence lets the host computer check when GPU work has finished.
- Compute dispatch performs parallel work outside a raster draw. Tessellation subdivides geometry; mesh/task pipelines offer another geometry-processing path where supported.
- Ray tracing follows a line to see what it hits. Data structures that organize scene objects speed up the search. Path tracing samples paths that light could follow through the scene. More samples usually reduce visible noise and take more processing time.
- Vulkan, Direct3D, Metal and WebGPU place different interfaces over GPU work. Do not assume every device/API exposes the same features. Query the actual target and profile its frame time.

**Self-check:** One GPU operation calculates positions. A later draw uses those positions. Say which result must be ready first. Name two things you would measure on the target device before choosing a more advanced renderer.
