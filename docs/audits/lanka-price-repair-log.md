# Lanka Price repair log

15 December 2026. Changes are local to the workspace.

| Problem | Cause | Change |
| --- | --- | --- |
| The deterministic price path could depend on model setup during an outage | The live Ask runtime constructed its chat client before checking the exact-price route | `src/graphs/farmer/runtime.ts` defers chat construction until the graph actually calls `decide`. Added a runtime regression with an intentionally unavailable provider. |
| Some provider connection failures surfaced as HTTP 500 or led to a later model call | The tool-call adapter passed raw SDK transport exceptions through, and understanding treated provider unavailability like a recoverable interpretation error | `src/models/structured-output.ts` and `src/graphs/farmer/chat.ts` classify supported SDK transport failures. `src/graphs/farmer/runtime.ts` propagates typed unavailability and quota failures. The existing API status mapper returns 503 and the mobile client already handles it. Added a controlled transport regression. |
| No source revision could be identified in the deployed build | CI uploaded `dist` and package manifests without application source or a commit manifest | `.github/workflows/deploy.yml` records the build source revision in `dist/BUILD_SHA`. It will travel with the next build artifact. No workflow run was triggered. |
| Mobile context comment described outdated API behavior | The backend now accepts the field and resolves catalog IDs | Updated the comment in `frontend/mobile/src/services/intelligenceApi.ts`. Request serialization remains the same. |

Nginx upstream routing, HTTPS, provider connection diagnosis, and source reconciliation remain production work. The audit did not alter production data or infrastructure. See [test evidence](lanka-price-end-to-end-test-report.md) for verification.

The mobile compiler also found that the pinned React Native version no longer exports `StyleSheet.absoluteFillObject`. The splash now spreads the supported `StyleSheet.absoluteFill` so its root remains positioned across the screen. See the verification summary in the acceptance report.
