# Exporting a model from Blender to Godot

Optional practice.

A model can look right in Blender and arrive in the game facing sideways. The box gives you a known size and direction to compare in both programs. GLB is the file that travels between them.

- Start a new scene in Blender 4.5.14 LTS. You will export the box as GLB and import it into Godot 4.7.2. The exercise provides the settings. The export and import still need to be tested in the actual programs.
- Select the cube and name it MarkerBox. Set its dimensions to 2×1×1 meters, its location to zero, and its rotation to zero. Use Apply Scale so all three scale values read 1. Keep the basic UV layer, which maps the faces to a flat image.
- Create two materials: gray Base and red Mark. In Edit Mode, use Face Select and assign Mark to the face pointing along local +X (the positive red axis). Assign Base to the other five faces. Keep six four-sided faces, equivalent to 12 triangles. Leave out modifiers, a skeleton, and textures.
- Set playback to 24 frames per second and the frame range to 1–25. On frame 1, set Z rotation to 0° and insert a rotation keyframe. On frame 25, insert another with Z at 90°. Choose Linear interpolation so the turn advances evenly. Name the action Spin and save marker-box.blend.
- Select only MarkerBox; export glTF2 binary GLB, selected objects, mesh/materials/UV/animation enabled. Exclude lights/cameras. Save marker-box.glb. Record actual exporter controls; if candidate menus differ, record the mismatch before claiming success.
- Import GLB into a separate Godot Node3D scene. Add Camera3D with Current enabled and position it to see the model; add a light. Inspect the imported hierarchy to locate its animation player rather than assuming a path. Play the imported Spin-equivalent animation.
- Check that the dimensions are in a 2:1:1 ratio, the two materials survive, the marked face points where expected, and the model makes a quarter-turn in one second (24 frame intervals). Blender uses Z as up. glTF and Godot use Y as up, so the rotation numbers can differ even when the model moves correctly.

**Self-check:** Include your editable Blender file, the GLB, and the program versions. Describe what happened to the dimensions, materials, marked face, and animation after import. Name one piece of information you had to check in the receiving program.
