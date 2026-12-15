# Match the model to the input and output

Work backward from the result you want. Describing a picture needs a model that accepts an image and returns words. Reading those words aloud requires audio output. Check the model’s capabilities and the route available in your session.

- Text generation, image understanding and speech synthesis are different jobs. A registry entry alone does not prove that this browser can use it.

**Practice example**

A accepts text and images, returns text, and its route is available. B accepts text and returns audio. C's route is unavailable. Task 1: describe supplied pixels. Task 2: speak supplied text.

Choose A for task 1 and B for task 2, subject to the actual attachment/audio controls. An unavailable C cannot be made available by a prompt.

**Additional checks:** none of the supplied cards declares audio-to-text transcription. If a fallback fails, inspect its actual route, directional capability, attachment handling and result; selecting a fallback does not prove success.
