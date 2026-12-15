# Scoring, timing, and restarting a round

A round has a score, time remaining, and an outcome. Touching a target changes the score. Running out of time ends the round. Restarting should restore the starting values, including the flag that lets the player move again.

- Replace the movement script with the complete version below. Collect three squares before time runs out. The drawing shows a circle and a square. The game counts collection when the distance between their centers is at most 24, without testing their outlines.
- The script sends a message called `collected` when it detects a pickup. A separate function hears it and updates the score. Connect that function once. Restarting restores the round variables and timer using the existing connection.

```gdscript
extends Node2D
signal collected
var player := Vector2(80, 180)
var targets := [Vector2(260, 180), Vector2(460, 100), Vector2(460, 280)]
var score := 0
var running := false

func _ready():
    collected.connect(_on_collected)
    $Restart.pressed.connect(reset_round)
    $RoundTimer.timeout.connect(_on_timeout)
    reset_round()

func reset_round():
    player = Vector2(80, 180)
    score = 0
    running = true
    $Status.text = "0 / 3 — arrows move; R restarts"
    $RoundTimer.start(20.0)
    queue_redraw()

func _physics_process(delta):
    if Input.is_action_just_pressed("restart"):
        reset_round()
    if running:
        player += Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down") * 180.0 * delta
        player.x = clampf(player.x, 12.0, 628.0)
        player.y = clampf(player.y, 60.0, 348.0)
        if player.distance_to(targets[score]) <= 24.0:
            collected.emit()
    queue_redraw()

func _on_collected():
    score += 1
    $Status.text = "%d / 3" % score
    if score == targets.size():
        running = false
        $RoundTimer.stop()
        $Status.text = "3 / 3 — complete; R restarts"

func _on_timeout():
    running = false
    $Status.text = "%d / 3 — time ended; R restarts" % score

func _draw():
    draw_circle(player, 12.0, Color(0.2, 0.7, 1.0))
    if running:
        draw_rect(Rect2(targets[score] - Vector2(10, 10), Vector2(20, 20)), Color(1.0, 0.8, 0.2))
```

- The player and target use different shapes as well as colors. The timer is a design choice; an untimed assist can stop it after reset.

**Self-check:** Play once to a win and once until time runs out. Restart after each outcome. Change one rule, write what you expect, and try it. Submit your script, what happened, and the steps someone else could use to repeat your checks.
