# Registering an item and its artwork

An item needs a name the game can look up. Think of its namespace as the mod's own folder of names. Registration gives the item its identity. Model and texture files tell the client what to draw for that identity.

- Save the complete classes below under `src/main/java/org/example/targetsquare/`. When the mod starts, its initializer causes the item to be registered. This example does not add the item to the creative menu. Use the `/give` command below to inspect it.

`TargetSquare.java`
```java
package org.example.targetsquare;

import net.fabricmc.api.ModInitializer;

public final class TargetSquare implements ModInitializer {
    public static final String MOD_ID = "target_square";

    @Override
    public void onInitialize() {
        MarkerItems.initialize();
    }
}
```

`MarkerItems.java`
```java
package org.example.targetsquare;

import net.minecraft.core.Registry;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.item.Item;

public final class MarkerItems {
    private static final ResourceKey<Item> MARKER_KEY = ResourceKey.create(
        Registries.ITEM,
        Identifier.fromNamespaceAndPath(TargetSquare.MOD_ID, "marker")
    );
    public static final Item MARKER = Registry.register(
        BuiltInRegistries.ITEM,
        MARKER_KEY,
        new Item(new Item.Properties().setId(MARKER_KEY))
    );

    private MarkerItems() { }
    public static void initialize() { }
}
```

`src/main/resources/fabric.mod.json`
```json
{
  "schemaVersion": 1,
  "id": "target_square",
  "version": "${version}",
  "name": "Target Square",
  "description": "An original marker item and one-stick practice recipe.",
  "environment": "*",
  "entrypoints": {
    "main": [
      "org.example.targetsquare.TargetSquare"
    ]
  },
  "depends": {
    "fabricloader": ">=0.19.5",
    "minecraft": "1.21.11",
    "java": ">=21",
    "fabric-api": "*"
  }
}
```

- The manifest may allow a range of compatible versions. For this exercise, test with the exact Loader and API versions from setup.
- Beneath `src/main/resources/assets/target_square/`, add:

`lang/en_us.json`
```json
{"item.target_square.marker":"Target Marker"}
```

`models/item/marker.json`
```json
{"parent":"minecraft:item/generated","textures":{"layer0":"target_square:item/marker"}}
```

`items/marker.json`
```json
{"model":{"type":"minecraft:model","model":"target_square:item/marker"}}
```

- Make a 16×16 PNG at `textures/item/marker.png` with red, green, blue, and alpha channels (RGBA). Start transparent. Fill the square from (2,2) through (13,13) with cyan (0,190,220,255). Color its border dark (20,30,40,255) and the central square from (6,6) through (9,9) white. Save it in PNG format.
- Build and run. Enter `/give @s target_square:marker 1` and check for the name Target Marker and your image. In a copy, misspell the model reference as `target_square:item/makrer`. Rebuild and relaunch. Record what the game draws, then restore the correct reference. This lets you check item registration separately from its appearance.

**Self-check:** Show the item in the development game. Include its registration code and the paths to its resources. Misspell one model reference, describe the effect and how you found the error, then restore the correct name.
