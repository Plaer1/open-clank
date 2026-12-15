# Adding and testing a crafting recipe

A crafting recipe connects ingredients to an item result. The game checks whether the ingredients match. The player's screen displays the result. A new picture for the item can change its appearance while the same crafting rule still applies.

- First isolate recipe data: save this file as `src/main/resources/data/target_square/recipe/marker.json` (singular recipe).
```json
{"type":"minecraft:crafting_shapeless","category":"misc","ingredients":["minecraft:stick"],"result":{"id":"target_square:marker","count":1}}
```
- Build/run in survival. One stick in one slot yields one marker and consumes one stick. Cobblestone alone, stick+cobblestone in separate slots and two sticks in separate slots must fail. Two sticks stacked in one slot permit two successive crafts. Empty the grid between cases. `/give` proves registration, not crafting.
- Now preserve that checkpoint and switch to generated data. Remove the manual recipe from this staged copy so there is one authority. Append to build.gradle:
```groovy
fabricApi { configureDataGeneration { client = true; addToResources = true } }
```
- Add `"fabric-datagen":["org.example.targetsquare.datagen.MarkerDataGenerator"]` beside main in entrypoints. Add these complete files under `src/client/java/org/example/targetsquare/datagen/`:

`MarkerDataGenerator.java`
```java
package org.example.targetsquare.datagen;

import net.fabricmc.fabric.api.datagen.v1.DataGeneratorEntrypoint;
import net.fabricmc.fabric.api.datagen.v1.FabricDataGenerator;

public final class MarkerDataGenerator implements DataGeneratorEntrypoint {
    @Override
    public void onInitializeDataGenerator(FabricDataGenerator generator) {
        generator.createPack().addProvider(MarkerRecipeProvider::new);
    }
}
```

`MarkerRecipeProvider.java`
```java
package org.example.targetsquare.datagen;

import java.util.concurrent.CompletableFuture;
import net.minecraft.core.HolderLookup;
import net.minecraft.data.recipes.RecipeCategory;
import net.minecraft.data.recipes.RecipeOutput;
import net.minecraft.data.recipes.RecipeProvider;
import net.minecraft.world.item.Items;
import net.fabricmc.fabric.api.datagen.v1.FabricDataOutput;
import net.fabricmc.fabric.api.datagen.v1.provider.FabricRecipeProvider;
import org.example.targetsquare.MarkerItems;

public final class MarkerRecipeProvider extends FabricRecipeProvider {
    public MarkerRecipeProvider(FabricDataOutput output,
            CompletableFuture<HolderLookup.Provider> registries) {
        super(output, registries);
    }

    @Override
    protected RecipeProvider createRecipeProvider(HolderLookup.Provider lookup,
            RecipeOutput sink) {
        return new RecipeProvider(lookup, sink) {
            @Override
            public void buildRecipes() {
                shapeless(RecipeCategory.MISC, MarkerItems.MARKER)
                    .requires(Items.STICK)
                    .unlockedBy("has_stick", has(Items.STICK))
                    .save(output);
            }
        };
    }

    @Override
    public String getName() {
        return "Target Square marker recipe";
    }
}
```

- Run `./gradlew --no-daemon runDatagen`, then build. Inspect `src/main/generated/data/target_square/recipe/marker.json`; optional diagnostic depth: inspect the generated unlock advancement under `advancement/recipes/misc/`. inspect actual namespace/path rather than assuming output. Generated recipe must mean one stick→one marker; whitespace may differ. The provider is editable authority.
- For the generated recipe, repeat two required tests: craft with the intended ingredient, then try an unrelated one. You can also repeat the full set of cases and check whether finding a stick in a fresh world unlocks the recipe. The `/reload` command reloads active server data. Java source changes still need a build, and textures use a different reload path. Changing an item's picture cannot add it to a player's inventory.

**Self-check:** Generate the recipe and inspect the resulting file. Try crafting with the intended ingredient and with an unrelated ingredient. Explain which part of the game decides the crafting result and what changing a texture can do.
