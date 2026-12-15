# Creating a first Godot scene

A Godot scene is a saved arrangement of objects called nodes. The root node holds the scene together. Start with one scene you can launch and recognize before adding movement or scoring.

- Use Godot 4.7.2, the standard edition with GDScript. To export the game you will also need the export templates for 4.7.2. The example was checked against the source. You will check what happens when you run and export it.
- Create a new project. Choose the Compatibility renderer if your platform supports it. Under Display → Window, set the viewport to 640×360. This is the area the game draws into. Create a Node2D named Main and save the scene as main.tscn. Add three children directly under Main. Put a Label named Status at (16,16). Put a Button named Restart at (500,16) and set its text to Restart. Add a Timer named RoundTimer with one_shot enabled and wait_time set to 20 seconds.
- In Input Map, add an action named restart and bind it to R. The arrow keys already use ui_left, ui_right, ui_up, and ui_down. Attach game.gd to Main, run the project, and choose main.tscn as the main scene. If the game stops, read the first error in Output or Debugger.
- The movement unit supplies the first script; the complete-round unit supplies its full replacement. Do not nest the named children in an extra container.

**Self-check:** Create and run the scene. List the editor version and the nodes, showing which ones sit inside Main. Name one control you saw on screen. Save the editable source in your own project folder.
