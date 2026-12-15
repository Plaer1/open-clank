# Choosing a file format for a game asset

Choose a file type by asking what the next person or program must still be able to change. A picture is enough to see a character's pose. Animating its arm also requires the joints and their connection to the surface.

- glTF and its binary form GLB carry scene data into programs such as game engines. The original art file preserves editing features specific to its authoring tool. Even when Godot opens a Blender file directly, it converts through glTF.
- Choose among FBX, OBJ, glTF, USD, and Alembic by testing the features you need. USD can assemble a scene from layers. Alembic can carry the already-calculated shape of a model over time (“baked” animation). MaterialX describes how the pieces of a material connect. Try your own export and import programs together.
- PNG can deliver ordinary textures; EXR can carry high-range image data. Neither promises to preserve every layer or procedural node of an authoring document.
- Select tools by the operation: painting/compositing, vector design, modeling/sculpting, rigging, material authoring, procedural construction. A familiar tool plus a tested interchange path can be more useful than a larger untested stack.

**Self-check:** Choose a file format to try for each handoff: a static prop, an animated character, and a layered scene edited by several artists. List what each file must preserve and one feature you would test before choosing the format.
