---
type: AUDIT
status: active
source: PLAN__device-lab-mcp.md
created: 2026-06-18
---

# Device Lab Plan Completion Audit

This audit records the current completion state for
`doc/common/PLAN__device-lab-mcp.md`. It is intentionally evidence-based:
requirements are classified from the current plan, source tree, tests, and
harness handoffs rather than from conversation memory.

## Status Legend

- `implemented`: Source and tests/docs show the requirement is implemented.
- `explicit-deferred`: The plan intentionally leaves the item as future,
  provider-specific, manual, or out of scope.
- `remaining`: The plan still names this as implementation work.
- `needs-verification`: Source appears present, but the audit did not yet prove
  the full requirement with a matching verification path.

## Implemented Requirement Groups

| Area | Status | Evidence |
| --- | --- | --- |
| Source layout and small MCP entrypoint | implemented | `device-lab-mcp/src/{server,tools,context,responses,commands}.mjs`, backend modules under `device-lab-mcp/src/backends/`, state modules under `device-lab-mcp/src/state/`, and package tests in `src/__tests__/package.test.ts`. |
| Current display/X11 integration | implemented | `device-lab-mcp/src/display/x11.mjs`, `display_*` tool schemas in `device-lab-mcp/src/tools.mjs`, MCP forwarding tests showing standalone X11 retirement, and `TASK__retire-standalone-x11-display-mcp`. |
| Owner identity and per-container isolation | implemented | `src/device-lab-owner.ts`, owner-basis injection in `src/docker.ts`, owner context tests, profile/worktree tests, physical lease store tests, and broker attach tests. |
| Host broker foundation, auth, service manager, cleanup, routing | implemented | `src/device-lab-broker.ts`, `device-lab-mcp/src/broker.mjs`, broker tools in `tools.mjs`, broker/status/service/command/appium/route tests, and handoffs for broker auth/routing/cleanup. |
| Common lifecycle tools | implemented | `device_create`, `device_attach`, `device_detach`, `device_start`, `device_stop`, `device_delete`, `device_status`, `device_inventory`, and `device_list` schemas plus backend handlers and backend-specific test suites. |
| Android emulator foundation and direct ADB controls | implemented | `device-lab-mcp/src/backends/android.mjs`, Android emulator tests, direct UIAutomator dump, ADB primitive controls, file/app primitives, video recording, and mobile action tests. |
| Physical Android attach, Wi-Fi attach, leases, and controls | implemented | `device-lab-mcp/src/backends/android-device.mjs`, physical lease store, broker attach, wireless bootstrap, Android real-device tests, and direct-provider lease heartbeat/cleanup behavior. |
| iOS Simulator lifecycle, simctl actions, Appium/XCUITest, recording, files | implemented | `device-lab-mcp/src/backends/ios-simulator.mjs`, fake iOS MCP fixture, iOS simulator tests, Appium/XCUITest tests, and broker-routed iOS simulator recording tests. |
| Physical iOS attach, leases, Apple readiness diagnostics, Appium/XCUITest | implemented | `device-lab-mcp/src/backends/ios-device.mjs`, broker Apple diagnostics, iOS real-device tests, fake Xcode/Appium coverage, and manual-required trust/pairing diagnostics. |
| Windows Sandbox lifecycle, helper file channel, GUI controls, accessibility, recording, file transfer | implemented | `device-lab-mcp/src/backends/windows-sandbox.mjs`, Windows backend tests, guest helper foundation/control/file-channel/accessibility/video handoffs. |
| macOS VM definitions, provider discovery, Tart image/clone/snapshot, SSH helper bridge, GUI/accessibility/video/file operations | implemented | `device-lab-mcp/src/backends/macos-vm.mjs`, macOS VM tests, macOS desktop/video tests, fake `tart`/`ssh`/`scp` fixtures, and macOS handoff artifacts. |
| Mobile Appium dependencies and high-level mobile action vocabulary | implemented | `device-lab-mcp/package.json`, Appium broker validation in `src/device-lab-broker.ts`, mobile tool schemas, Android/iOS Appium test suites, and broker Appium tests. |
| Bounded mobile/device flow runners | implemented | `mobile_run_flow` and `device_run_flow` schemas, flow routing in `device-lab-mcp/src/server.mjs`, and foundation/flow tests. |
| Video recording across supported backends | implemented | Android ADB, iOS Simulator simctl, Windows helper, macOS SSH helper, broker-routed Android/iOS simulator paths, and video recording tests/handoff. |
| File/path/secret policy hardening | implemented | `device-lab-mcp/src/policy/files.mjs`, `lab-mcp` file policy, file policy tests, and `TASK__file-secret-content-policy`. |
| Lab MCP, container-QEMU provider, workspace/artifact sync, base images, snapshots, reboot, targets, sessions | implemented | `lab-mcp/src/provider.mjs`, `lab-mcp/src/tools.mjs`, `src/lab-runner-admin.ts`, lab-mcp provider/foundation/smoke tests, and lab-runner/container VM commits. |
| Bounded guest SSH, guest exec, guest push/pull, guest-agent status/session | implemented | `lab-mcp/src/provider.mjs`, `lab_guest_*` schemas, provider tests, `TASK__lab-mcp-ssh-guest-transport`, `TASK__lab-mcp-guest-exec`, and `TASK__lab-guest-agent-session`. |
| CLI support and package integration | implemented | `src/device-lab-admin.ts`, `src/lab-runner-admin.ts`, `src/mcp-forward.ts`, package file tests, admin smoke/prune/cleanup tests, and README/PLAN docs. |
| Zero-configuration default container VM contract | implemented | `src/docker.ts`, `src/lab-runner-admin.ts`, docker/docker-args/lab-runner-admin tests, `ccc labs smoke`, and `TASK__container-native-vm-e2e-contract`. |

## Explicitly Deferred Or Non-Goal Items

| Area | Status | Rationale |
| --- | --- | --- |
| Automatic OS image download for lab VMs | explicit-deferred | PLAN states OS image download is out of scope; users or CI place base images inside lab state. |
| Direct raw host command, Hyper-V, service-manager, filesystem, or VM control for agents | explicit-deferred | PLAN explicitly routes host authority through broker/lab contracts only. |
| iOS trust prompt, Developer Mode, Xcode network pairing, signing/provisioning automation | explicit-deferred | PLAN requires normal Apple/macOS UI workflows and exposes manual-required diagnostics instead. |
| Unsupported physical iOS controls such as power, battery, airplane mode, location simulation, permission mutation, app data clear, open URL, uninstall | explicit-deferred | Backend returns explicit unsupported diagnostics because these are unsafe or unavailable for real hardware through CCC. |
| OCR, target-by-window actions, and richer target-by-element desktop actions | explicit-deferred | PLAN names these as later hardening slices, not current completion blockers. |
| Optional future backend/provider plugins and optional future tools | explicit-deferred | PLAN reserves extension points but does not require all possible future backends before current completion. |
| Full real hardware/macOS/Windows host E2E in ordinary CI | explicit-deferred | Current tests use fake host tools; real-provider smoke is opt-in and reports readiness/inventory without starting devices. |

## Remaining Implementation Work

These items are still named by the plan as remaining work and have been queued
as explicit follow-up tasks.

| ID | Remaining item | Evidence in plan | Follow-up task |
| --- | --- | --- | --- |
| R1 | Automatic in-guest daemon installation/provisioning for lab guest agents where safe. | PLAN states automatic in-guest daemon installation/provisioning remains provider-specific follow-up and remaining in-guest daemon work. | `TASK__lab-guest-agent-provisioning` |
| R2 | Android provider hardening beyond the current Appium/direct-ADB surface. | PLAN states remaining Android work is provider hardening. | `TASK__android-provider-hardening` |
| R3 | Real provider-specific in-guest transfer implementations behind bounded lab transport contracts. | PLAN states remaining policy work is real provider-specific in-guest transfer implementations. | `TASK__provider-inguest-transfer-hardening` |
| R4 | macOS automatic SSH credential provisioning and real macOS host smoke diagnostics where feasible. | PLAN states automatic SSH credential provisioning and real macOS host smoke tests remain deferred. | `TASK__macos-real-host-smoke-ssh-provisioning` |

## Needs Stronger Final Verification

The following are implemented in source but should be rechecked during final
completion before marking the native goal complete:

| Area | Needed evidence |
| --- | --- |
| Full required common MCP tool list | Compare every required tool in PLAN with `device-lab-mcp/src/tools.mjs`, server routing, and backend handlers; run the foundation test suite. |
| Backend matrix completeness | Run focused Android, iOS simulator, iOS real-device, Windows, macOS, broker, and lab-mcp suites and confirm each backend's documented supported/unsupported behavior is covered. |
| Security invariants | Re-run file policy, broker auth/allowlist, destructive policy, owner isolation, physical lease, container VM contract, and lab-mcp redaction tests. |
| Real-provider smoke boundary | Run `ccc devices smoke --real-provider` and `ccc labs smoke`; expected result may be `SKIP` on hosts without provider prerequisites, but output must remain non-starting and diagnostic. |
| Native goal completion | Re-read this audit plus PLAN remaining markers after R1-R4 are addressed; only then consider calling native `update_goal complete`. |

## Current Follow-Up Queue

1. `TASK__lab-guest-agent-provisioning`
2. `TASK__android-provider-hardening`
3. `TASK__provider-inguest-transfer-hardening`
4. `TASK__macos-real-host-smoke-ssh-provisioning`

The native `PLAN__device-lab-mcp.md` goal remains active until these tasks are
closed or explicitly reclassified with durable rationale and the final
completion verification passes.
