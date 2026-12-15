# Trace a local model from download to readiness

Cookbook helps you download models and launch a local model server. Follow one model from a compatible file to a running process and then a successful readiness check. Each step answers a different question about what you can use.

In Cookbook, **Download** is where you scan for and download files. **Dependencies** shows the software a model needs, **Launch** starts a server, and **Settings** holds configuration.

## Choose a model for Laptop A

This example uses a Mac with an arm64 processor, 8 GiB of memory, and llama.cpp installed. MLX and vLLM are unavailable. The target folder is `fictional/practice/models`.

- **tiny** is a 3 GiB Q4 GGUF file compatible with this llama.cpp setup.
- **giant** is an 18 GiB safetensors model that requires the unavailable vLLM setup.

The example preset selects Laptop A, llama.cpp, tiny and port 8100. Read each observation to see how far the model got.

| Record | Observation | What you know |
| --- | --- | --- |
| D1 | Download at 50% | The file is incomplete. |
| D2 | Download complete, file cached | The file is present. No server has started. |
| S1 | Process running, loading at 45% | Wait for the readiness check. |
| S2 | Readiness succeeded, responding model is tiny | The selected model is responding. |
| S3 | Badge says Stopped, exit 1, output says `port 8100 occupied` | Another process is using the configured port. |

For S3, identify the conflicting process. Use an authorized unused port or deliberately stop the identified service if you have permission. You can answer the exercise from these records without downloading a model.
