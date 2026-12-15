# Downloaded weights are not a running endpoint

Running a model locally takes more than downloading its files. A program must be able to read the files, load the model into memory and accept a request. Test each step to find where startup stopped.

- Weights, a compatible runtime, a running server and a loaded/healthy model are separate states.
- Check model format/license, hardware resources, endpoint compatibility and observed readiness. No provider fee does not imply zero machine or electricity cost.
- Download, serve, status and cancel operations vary by runtime; inspect its supported controls before optional use.

Synthetic card: model Q downloaded; license permits this local use; compatible runtime R installed; server stopped; available memory unknown. Requests cannot run yet. Inspect resource requirements and serve configuration before any separately chosen launch. This exercise does not require installation or startup.
