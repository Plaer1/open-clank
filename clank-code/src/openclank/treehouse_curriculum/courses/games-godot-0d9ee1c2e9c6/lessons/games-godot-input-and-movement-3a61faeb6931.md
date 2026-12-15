# Moving a shape with the keyboard

The player shape has a position measured from the scene's origin. Each update reads the arrow keys, moves that position, and asks Godot to draw the shape there. A speed of 90 pixels per second moves about 9 pixels in a tenth of a second.

- Attach the script below to the scene root. The script stores the player's position. Godot calls `_draw` to draw the player at that position. Calling `queue_redraw` asks Godot to draw it again.
- `get_vector` keeps a diagonal key press from moving the player faster than a horizontal one. Multiplying pixels per second by the seconds since the last update gives the distance to move.

```gdscript
extends Node2D
var player := Vector2(80, 180)

func _physics_process(delta):
    var direction := Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down")
    player += direction * 180.0 * delta
    player.x = clampf(player.x, 12.0, 628.0)
    player.y = clampf(player.y, 60.0, 348.0)
    queue_redraw()

func _draw():
    draw_circle(player, 12.0, Color(0.2, 0.7, 1.0))
```

- The script draws the player and limits its position itself. It does not use Godot's rigid-body physics.

**Self-check:** Run the game and check movement at all four edges and on a diagonal. Set the speed to 90 and try the same movement again. What did you observe? Explain why the script multiplies speed by the elapsed time, delta.
