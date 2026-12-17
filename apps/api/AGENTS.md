## Development Tips
- We should not add code to `frontlit-client.ts` which runs during the rendering of the page i.e. when it is being displayed on the storefront public website. All FrontLit configuration code should run during the school provisioning.

## Testing
- `bun run test` runs files across 4 worker processes with `--no-isolate`: each worker keeps one global and module registry across the files it runs, as a single `bun test` process does, so the migrated PGlite template is built once per worker. Don't rely on test files running in a set order or in the same process.
- Close every runtime a test creates (`createPgliteRuntime`), in an `afterEach` when a helper creates them. An open runtime keeps its PGlite instance and auth server alive, and its `fetch` wrapper keeps every earlier runtime in memory, so one leaking file can add gigabytes to a worker.
