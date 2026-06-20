---
type: PLAN
status: candidate
created: 2026-06-08
source: REQ__lazy-device-mcp.md
---

# Device Lab MCP Implementation Plan

## Goal

Add lazy, per-container-isolated device and VM environments that AI agents can
manage through CCC-managed MCP tools. Normal CCC startup must remain lightweight:
device definitions may be discoverable, but Windows Sandbox, Android Emulator,
iOS Simulator, macOS VMs, and other heavy targets should start only after an MCP
tool call requests them.

## Architecture

## Source layout

`device-lab-mcp` should keep a small entrypoint and split behavior by
responsibility:

```text
device-lab-mcp/
  server.mjs                  # stdio entrypoint only
  src/
    server.mjs                # MCP server wiring and top-level routing
    tools.mjs                 # MCP tool schemas
    context.mjs               # owner identity and package context
    responses.mjs             # MCP response helpers
    commands.mjs              # process/command helpers
    state/
      device-store.mjs        # generic owner-scoped backend state helpers
      android-state.mjs       # owner-scoped Android state store
      android-device-state.mjs # owner-scoped physical Android attachment store
      ios-state.mjs           # owner-scoped iOS Simulator state store
      ios-device-state.mjs    # owner-scoped physical iOS attachment store
      physical-lease-store.mjs # host-wide physical hardware lease locks
      windows-state.mjs       # owner-scoped Windows Sandbox state store
      macos-state.mjs         # owner-scoped macOS VM state store
    display/
      x11.mjs                 # current display target and display_* tools
    backends/
      android.mjs             # Android lifecycle and Appium Android tools
      android-device.mjs      # physical Android USB/ADB attachment
      ios-simulator.mjs       # iOS Simulator lifecycle via simctl
      ios-device.mjs          # physical iOS USB/Xcode attachment
      windows-sandbox.mjs     # Windows Sandbox lifecycle via wsb CLI
      macos-vm.mjs            # macOS VM provider discovery and definitions
```

Future backends should add files under `src/backends/` and keep persistent
state helpers under `src/state/` instead of expanding the MCP entrypoint.

## Reference patterns to adopt

Existing mobile MCP projects suggest several useful patterns for CCC:

1. Appium/WebDriver bridge
   - Strength: broad Android/iOS support through UiAutomator2 and XCUITest,
     session management, mature app automation vocabulary.
   - CCC should borrow the idea of explicit session ownership and
     backend-specific capabilities.
   - If CCC can install and manage Appium, drivers, and host prerequisites
     without user configuration, Appium should become the default high-level
     mobile automation layer rather than a purely optional integration.

2. Native accessibility-first control
   - Strength: exposes UI trees and stable element metadata before falling back
     to screenshots or coordinates.
   - CCC should prefer accessibility/UI hierarchy snapshots for mobile actions
     because they are more deterministic and token-efficient than visual-only
     control.

3. ADB plus scrcpy for Android
   - Strength: direct shell/package/input control and fast screen streaming.
   - CCC should use ADB as the baseline Android backend and consider scrcpy or
     a similar frame-stream path for low-latency visual evidence.

4. iOS simctl plus IDB/WebDriverAgent
   - Strength: `simctl` handles simulator lifecycle, screenshots, app launch,
     URLs, and location; IDB or WebDriverAgent fills gaps for taps, typing, and
     UI hierarchy.
   - CCC should use `simctl` as the baseline iOS Simulator backend and treat
     IDB/WebDriverAgent as optional capability providers.

5. Batched DSL execution
   - Strength: reduces MCP round trips and lets the server own waits, retries,
     assertions, and conditional branching.
   - CCC should add a `device_run_flow` or `mobile_run_flow` tool after the
     primitive tools are stable.

6. On-device bridge
   - Strength: device-local UIAutomator/XCUITest helpers can expose normalized
     UI trees and accept commands through a small HTTP server.
   - CCC should reserve this for advanced real-device support and for cases
     where host tools cannot provide enough control. It should require
     owner-scoped auth and cleanup.

Patterns to avoid as defaults:

- Requiring users to configure SDK paths through environment variables.
- Showing all host-connected devices to every CCC container.
- Relying only on coordinate clicks when accessibility metadata is available.
- Starting device bridges or emulators at normal CCC startup.
- Making users manually install Appium drivers or edit Appium capabilities for
  normal Android/iOS simulator use.

### Components

1. `device-lab-mcp`
   - In-container MCP server exposed to Claude/Codex.
   - Provides a common device lifecycle API plus screen-control tools for the
     current container display.
   - Does not directly start VMs, emulators, simulators, Windows Sandbox,
     macOS VMs, or other heavyweight host providers as its default ownership
     model.
   - Talks to the host broker through CCC's existing host reachability path.

2. `ccc-device-broker`
   - Host-side broker process started lazily by the MCP server.
   - Owns device inventory, locking, lifecycle, and backend adapters.
   - Owns authoritative runtime state for host-backed devices and automation
     helpers, including Appium sessions and recording processes. Container
     state is allowed only as a transient cache or compatibility bridge.
   - Runs only when a device MCP call needs host control.
   - Stores state under `~/.ccc/devices`.
   - Current implementation exposes the broker contract through
    `device_broker_status` and `device_backends.broker` without starting a
    daemon by default. Broker tools can explicitly autolaunch the HTTP broker
    and record MCP-owned runtime metadata. Normal backend lifecycle tools use
    direct-provider mode when no broker is reachable, but `device_status`,
    `device_start`, `device_stop`, and `device_delete` now route through a
    reachable owner broker automatically when broker inventory confirms the
    target device. They still support explicit broker routing with
    `broker: true`, `viaBroker: true`, or `autolaunch: true`, and
    `implicitBroker: false` keeps direct-provider behavior for diagnostics.
    Explicit broker routing also covers Android emulator/device and iOS
    Simulator video recording start/stop. Windows Sandbox and macOS VM video
    recording stay on their guest-helper/SSH direct-provider bridges because
    artifact transfer and helper availability are backend-local concerns.

3. Backend adapters
   - `android-emulator`: Android SDK emulator and `adb`.
   - `android-device`: host-connected physical Android devices through `adb`.
   - `ios-simulator`: Xcode `xcrun simctl` on macOS hosts.
   - `ios-device`: host-connected physical iOS devices through macOS Xcode
     tooling (`xcrun xctrace`, `xcodebuild`) and Appium/XCUITest where
     available.
   - `windows-sandbox`: Windows Sandbox `.wsb` and `wsb` CLI on Windows hosts.
   - `macos-vm`: Apple Virtualization.framework or provider-backed macOS VM on
     macOS hosts.
   - Future backends can implement the same lifecycle contract.

4. Optional guest helper
   - Used only when the guest control API cannot return enough output or
     capture evidence directly.
   - Installed into disposable Windows/macOS guests through scoped mounts or
     initialization scripts.
   - Not needed for Android `adb` or iOS `simctl` first versions.

5. Current display target
   - The existing X11 display controls are folded into `device-lab-mcp` as a
     non-creatable, always-current display target, and generated CCC MCP config
     no longer includes the standalone `x11-display` entry.
   - X11 supports screenshot, click, key, type, scroll, cursor, and related
     screen control tools through `device-lab` `display_*` tools.
   - X11 does not expose create/delete lifecycle tools because it represents
     the current CCC container's display bridge rather than an inventory-managed
     VM or emulator.

## Host virtualization and Appium authority

CCC must not rely on nested virtualization inside the CCC container for the
normal device-lab flow. Windows Sandbox runs on Windows hosts, iOS Simulator and
macOS VMs run on macOS hosts, and Android Emulator should run on the host unless
the user explicitly opts into a special container/KVM setup. The MCP server in
the container is a client and router, not the owner of host virtualization.

The host boundary is a security boundary, not just an implementation detail.
CCC must not give an AI agent a general-purpose host command channel merely so
it can run provider E2E tests. Host-provider verification should run through a
separate lab MCP whose authority is limited to isolated lab lifecycle,
console/session connection, bounded file/artifact transfer, and lab teardown.
The public concept is a `lab`, not a raw VM controller: VM, cloud worker,
physical bench host, and privileged KVM container are provider implementations
hidden behind the same contract. Installing CCC, syncing the candidate build,
starting CCC inside the lab, and calling device-lab tools are test steps
performed inside that isolated lab, not privileged host operations exposed to
the agent.

Lab terminology should remain small and stable:
- `lab`: isolated execution environment rented by the agent.
- `target`: OS, device, screen, simulator, sandbox, or app surface inside a lab.
- `session`: current observable/control connection to a target.
- `provider`: backend that creates labs; hidden from normal agent workflows.
- `lease`: scoped permission to use a physical device.

The primary debugging UX is an interactive lab session, not an opaque job
queue. The agent starts or resumes a lab, syncs the candidate workspace, opens
a session to a target, calls allowlisted device-lab tools step by step,
inspects screenshots/logs/artifacts, edits code in its normal workspace, syncs
again, and repeats. Batch smoke jobs are still useful for CI and nightly runs,
but they should be a shortcut over the same lab/session model rather than a
separate product path. The lab MCP must not expose arbitrary host shell,
service-manager, filesystem, Hyper-V, or device-control authority. If a fully
isolated Windows validation environment is needed, use a disposable Windows VM
as the lab host and run Windows Sandbox, Android Emulator, and CCC inside that
lab; do not treat Windows Sandbox itself as the privileged orchestration host
for nested providers.

Running the lab MCP inside a Linux container is allowed when CCC has configured
the container with the bounded VM contract. The ordinary project container and
the built-in `lab-runner` profile can both receive the per-container lab-state
volume, `CCC_LAB_*` diagnostics, and `/dev/kvm` only when the host/runtime passes
the native non-rootless KVM gates. They still must not receive broad host mounts,
`--privileged`, host TUN/TAP exposure, or host shell access. If KVM/nested
virtualization is unavailable, the same lab MCP should degrade to an
unsupported/remote/disposable lab provider instead of falling back to slow or
privileged host control.

Lab-runner container profile status:
- `lab-runner` is a built-in CCC profile, so it can be selected without creating
  a custom profile directory first.
- `ccc labs status` and `ccc labs smoke` expose a zero-configuration,
  non-starting readiness view for agents and users. `ccc labs shell` and
  `ccc labs run <command>` enter the built-in `lab-runner` profile without
  requiring the user to set `CCC_PROFILE`. The status/smoke view now reports
  the ordinary default container VM contract and the built-in `lab-runner`
  profile contract as separate entries, so automation can verify whether
  ordinary in-container `lab-mcp` VM execution is available without starting a
  lab or host runner.
- The default CCC container is also VM-capable when the host/runtime satisfies
  the same bounded KVM gates. CCC mounts a per-container durable named volume,
  injects `CCC_LAB_RUNNER=1`, `CCC_LAB_RUNNER_STATUS`, `CCC_LAB_STATE_DIR`, and
  `CCC_LAB_NET_MODE=user`, and exposes `/dev/kvm` only on supported native
  Linux/rootful runtimes. This lets agents call `lab-mcp` from the ordinary
  project container without host shell control or user-provided environment
  variables.
- CCC mounts a per-container durable named
  volume at `/home/ccc/.ccc/labs` for lab metadata, VM disks, overlays, caches,
  snapshots, and artifacts. The volume name is derived from the container name,
  so recreating the same container/profile preserves named-lab state without
  sharing it with other CCC containers.
- On native Linux Docker/rootful Podman with `/dev/kvm`, CCC adds only bounded
  KVM wiring: `--device /dev/kvm:/dev/kvm` and the detected KVM group via
  `--group-add`. It does not enable `--privileged`.
- Because CCC containers currently use host networking, VM-capable containers
  do not expose `/dev/net/tun`; doing so would create a host-network
  namespace TUN/TAP control surface. CCC instead sets `CCC_LAB_NET_MODE=user`
  and expects QEMU user-mode networking for in-container VM smoke and provider
  flows. Unsupported containers also receive that user-mode networking
  diagnostic, but no container receives `/dev/net/tun` in this host networking
  model.
- On Docker Desktop, podman-machine, rootless Docker/Podman, non-Linux hosts, or
  hosts without `/dev/kvm`, CCC still creates containers with the durable state
  volume and sets `CCC_LAB_RUNNER_STATUS=unsupported` plus a reason. The later
  lab provider must report SKIP/unsupported instead of falling back to host
  control.
- The Docker and Podman image definitions now include QEMU/KVM userland
  prerequisites (`qemu-system-x86`, `qemu-utils`, `ovmf`, and `cpu-checker`) so
  a supported default container or lab-runner profile can run container-local
  VMs without manual package installation or user-provided environment
  variables.
- `lab-mcp` is now a separate CCC-managed MCP package registered alongside
  `device-lab-mcp`. It is always discoverable in generated Claude/Codex MCP
  config, but container-QEMU VM starts are gated by the internal
  `CCC_LAB_RUNNER=1` and `CCC_LAB_RUNNER_STATUS=ready` diagnostics injected by
  CCC. Default containers receive those diagnostics too, so they can run
  container-QEMU labs when bounded KVM is available and otherwise report
  unsupported/SKIP.
- The initial container-QEMU provider stores owner-scoped named lab metadata
  under `/home/ccc/.ccc/labs` or `CCC_LAB_STATE_DIR`, supports `lab_status`,
  `lab_list`, `lab_image_list`, `lab_image_import`, `lab_create`, `lab_start`,
  `lab_disk_materialize`, `lab_stop`, `lab_delete`, and qemu-img snapshot
  create/restore/delete operations, and constrains image/disk paths to the lab
  state root. The base image catalog can copy/register images that already
  exist inside the lab state volume and create labs from `baseImageId`.
  `lab_disk_materialize` creates a writable owner-scoped qcow2 overlay/root disk
  from the validated source/base image, and `lab_start` materializes that disk
  before booting when it is missing. Actual OS image download remains out of
  scope; users or CI should place base images inside the lab state volume.
- `lab_sync_workspace` and `lab_export_artifacts` are implemented as bounded
  lab-state file transfer primitives. They copy through owner-scoped lab state
  paths only, reject path traversal and out-of-root destinations, preflight the
  full tree before copying, reject symlinks and unsupported file types, cap file
  count and byte totals, and reject common secret-looking filenames such as
  `.env`, private keys, and package-manager auth files. This is the local
  lab-state transfer layer.
- `lab_guest_push` and `lab_guest_pull` define the bounded in-guest transport
  contract. They require a running owner-scoped lab, validate guest paths
  against provider allowlisted prefixes, reuse the lab-state file policy for
  staged host data, record auditable file operations, support dry-run plans, and
  use a bounded provider transport runner. The container-QEMU provider can now
  store owner-scoped SSH guest metadata on `lab_create`, probe readiness through
  that channel, use `ssh`/`scp` for push/pull when configured, and run bounded
  `lab_guest_exec` commands through SSH with timeout/command validation and
  redacted public results; labs without SSH metadata still return explicit
  unavailable/skipped diagnostics. `lab_open_session` also supports bounded
  `guest-ssh` and `guest-agent` session metadata that advertises `lab_guest_exec`,
  `lab_guest_agent_status`, `lab_guest_agent_provision`, and guest transfer
  tools without exposing raw interactive shell authority. `lab_guest_agent_status`
  records sanitized persistent health state for explicitly configured guest
  agents. `lab_guest_agent_provision` runs an explicitly configured bounded
  provisioning command through the same guest SSH channel, records sanitized
  provisioning state/history, and `lab_start` runs it automatically only when
  the lab opted into `guestAgentAutoProvision`.
- `npm run smoke:lab-mcp` runs a fake-provider lab-mcp smoke job for CI and
  local automation. It uses temporary lab state plus injected fake QEMU and guest
  transport runners to exercise provider status, image import, lab creation,
  disk materialization, start, readiness, guest push/pull, snapshot, stop, and
  delete without requiring KVM, real QEMU, SSH, or host virtualization tools.
  This complements the opt-in `ccc devices smoke --real-provider` job, which
  verifies real host provider readiness/inventory commands without creating or
  starting devices.
- Real-environment validation should be test-code first, with levels split by
  cost and authority instead of hidden behind a separate CLI workflow:
  - Level 0 default unit/contract tests run on every CI host with fake providers
    and no virtualization, hardware, or host authority. Run with `npm test` or
    `npm run test:level0`.
  - Level 1 non-destructive real-provider readiness tests are opt-in and may run
    on Windows or macOS lab hosts. They verify provider discovery, inventory,
    and bounded readiness only; unavailable providers should skip with explicit
    diagnostics. Run with `npm run test:level1`. The suite is backend-specific
    so Android emulator, Android physical device, iOS Simulator, iOS physical
    device, Windows Sandbox, and macOS VM readiness show as separate tests.
  - Level 2 real lab integration tests are opt-in and may create/start
    disposable owner-scoped VMs, emulators, simulators, or sandboxes on the host
    that owns that virtualization authority. They must tear down owned
    resources and leave reports/artifacts for agent iteration. Run with
    `npm run test:level2`; the Linux VM test reports SKIP unless `/dev/kvm`,
    QEMU, `qemu-img`, and an owner-safe base image under
    `$CCC_LAB_STATE_DIR/images` or `$CCC_REAL_LINUX_VM_IMAGE` are available.
    Host-backed Android emulator, iOS Simulator, Windows Sandbox, and macOS VM
    integration slots also appear separately and skip unless their Level 1
    readiness is present. On Windows hosts with the `wsb` provider available,
    Level 2 includes an owner-scoped Windows Sandbox lifecycle test that creates,
    starts, stops, and deletes a disposable sandbox definition.
  - Level 3 destructive or physical-device tests are explicit opt-in only and
    require leased hardware or disposable images because they may mutate device
    state, app data, snapshots, or guest files. Run with `npm run test:level3`
    only with the additional destructive-test opt-in variables required by the
    specific test file.

Provider direction should stay simple: from the agent's perspective there is
one lab MCP and one lab abstraction. The default provider is a host-level or
remote disposable lab runner because it keeps virtualization outside the
default agent container and works across Windows/macOS/Linux labs. A privileged
Linux KVM container is only an optional implementation provider for CI hosts
that explicitly enable a lab-runner profile. Direct host Windows Sandbox is a
device-lab backend or a target tested inside a Windows lab VM, not the lab
control layer itself. Do not build separate first-class control paths for
"host sandbox runner", "container VM runner", and "host VM runner"; implement
provider plugins behind the same lab MCP contract so the agent workflow does
not change.

Persistence should be explicit rather than always disposable. Development uses
a named lab with snapshot/restore by default so SDK caches, Appium installs,
workspace state, and OS readiness do not disappear on every test or host
reboot. CI uses throwaway labs by default. A retain-on-failure run starts from a
clean snapshot, cleans up on success, and preserves the failed lab plus
artifacts for debugging. Persistent pieces are lab definitions, base images,
cache disks, optional workspace disks, snapshots, and exported artifacts.
Disposable pieces are run overlays, transient Appium/container processes, temp
logs, and device leases. Host repository bind mounts, host home mounts,
Docker socket access, raw host disks, and arbitrary VM filesystem export remain
out of scope; workspace sync and artifact export must use bounded paths and
policy checks for symlinks, size, executable bits, and secrets.

Persistence is tied to the provider's durable state root, not to whether the
provider launches VMs from the host or from a privileged lab-runner container.
Every provider must expose the same lab state model: a durable metadata record,
base image reference, writable overlay/root disk, cache disk, optional workspace
disk, snapshot list, artifact export directory, TTL, owner, and current runtime
PID/handle if running. For a host-level provider, that state root lives in the
host broker namespace, for example under an owner-scoped `~/.ccc/labs` or
service-managed data directory. For a container-KVM provider, the state root is
a named persistent volume or explicitly mounted lab-runner data directory owned
by the lab service, not the short-lived CCC agent container filesystem. The
default CCC container may be deleted without deleting named labs; it should only
hold client-side connection metadata.

`lab.stop` stops runtime processes but keeps named-lab state. `lab_reboot` is
implemented for the container-QEMU provider as a stop/start sequence through
the same provider readiness gates; it preserves the lab identity, disks,
snapshots, workspace/artifact paths, and metadata. `lab.delete` removes the
named lab's metadata, overlays, workspace disk, snapshots, and artifacts after
the provider confirms no runtime handle remains. `lab.prune` removes expired
throwaway labs, old retained-failure labs, and cache entries according to
quotas. `lab_list_targets` and `lab_open_session` now provide baseline
target/session metadata for named labs, including runtime state, readiness,
workspace/artifact paths, and durable session records without exposing raw QEMU
monitor socket paths or host shell authority. `lab_probe_readiness` records a
bounded readiness result for a running lab target: by default it verifies only
the recorded VM process handle and stores `process-running` metadata; future
guest-agent, SSH, or monitor-backed readiness checks must be mediated by
bounded provider hooks rather than exposed as raw control channels.

Host reboot is not the same operation as `lab.reboot`. After a host or
lab-runner service restart, providers must recover by reconciling durable
metadata against actual runtime handles. Labs with disks but no running VM
become `stopped` by default, stale locks/leases are cleared only after owner
and TTL checks, and automatic restart is allowed only for labs that explicitly
opt into an `auto_start` policy. This avoids surprise compute spend and avoids
recreating long-lived processes after a machine restart unless the operator
asked for that behavior.

Appium follows the same rule. Appium is an automation bridge, not a VM or
simulator runtime. For iOS Simulator, physical iOS, and host-backed Android
emulators/devices, the durable target state and Appium process/session metadata
should live in the host broker namespace so deleting or recreating the CCC
container cannot lose the process owner and leave a host process behind.

Current implementation note: the host broker exposes `broker.appium.status`,
`broker.appium.list`, `broker.appium.record`, `broker.appium.clear`,
`broker.appium.start`, `broker.appium.stop`,
`broker.appium.session.ensure`, `broker.appium.session.delete`, and
`broker.appium.request` for Android emulator, Android real device, iOS
Simulator, and iOS real-device backends. The MCP exposes this through
`device_broker_appium`, so AI agents can inspect and mutate owner-scoped Appium
server/session metadata in the host broker namespace without starting devices by
default. `start` launches an owner-scoped Appium server process through the
broker command runner, `session.ensure` creates or reuses a broker-owned
WebDriver session, and `request` proxies bounded session-relative WebDriver
requests. High-level broker-routed mobile tools now opt into this path when
called with `broker`, `viaBroker`, or `autolaunch`: `mobile_session_status`,
`mobile_dump_ui`, touch gestures, text/key input, home/back/forward/recents,
power, lock/unlock, rotate/orientation, screenshots, URLs, app
install/launch/stop/uninstall, Android app-data clearing, location, clipboard,
`mobile_wait_for_text`, and `mobile_wait_for_app` ensure a broker-owned Appium
session and then proxy bounded session-relative WebDriver requests. Android
broker keycode controls use Appium `press_keycode`; Android reverse
orientations and app-data clearing use bounded Appium `mobile: shell` requests
for the same settings or `pm clear` operations that direct ADB paths mutate. The
host broker starts Android Appium with `--allow-insecure adb_shell` for those
owner-scoped Android servers; iOS Appium startup does not receive that flag.
`broker.appium.request` now enforces a broker-side allowlist before forwarding
to Appium: supported requests are limited to the method/path pairs generated by
device-lab MCP mobile tools, and sensitive bodies are validated per endpoint.
`POST /execute/sync` accepts only scoped iOS mobile scripts
(`activeAppInfo`, home button, lock, unlock) or bounded Android `mobile: shell`
commands for rotation settings, component launch, and `pm clear <package>`.
Unsupported WebDriver endpoints, arbitrary mobile scripts, and arbitrary shell
commands are rejected before a request reaches the Appium server.
Broker-routed app installation passes the app path to the host-owned Appium
server, so the path must be visible to that host process. Physical Android and
iOS devices keep the direct-provider safety rule for location mutation and
reject broker-routed `mobile_set_location`; iOS `mobile_wait_for_app` checks
`mobile: activeAppInfo` rather than only installed/running state.
The broker also exposes `broker.cleanup.owner` so a CCC owner can stop
broker-owned Appium processes, clear owner recording metadata, stop
owner-scoped virtual devices where provider metadata is sufficient, detach
physical-device owner leases without powering off hardware, and preserve other
owners' state. MCP-owned broker shutdown calls this cleanup RPC before
terminating the broker process and includes cleanup evidence in the shutdown
response; if owner cleanup reports failed devices, shutdown still stops the
MCP-owned broker but reports `broker-owner-cleanup-failed` instead of masking
the failure.
Direct-provider mobile paths still start Appium from the in-container MCP
process as a compatibility bridge for fake-provider tests and explicitly
reachable transports.

Toolchain and persistence status:

- `device_broker_status`, broker `/status`, and `broker.status` now report a
  `persistence` manifest. It identifies the host `~/.ccc/devices` root,
  owner-scoped backend `devices.json` files, recording/helper artifact
  directories, broker auth/runtime/log/service roots, and the cleanup boundary
  between owner-owned state and shared host toolchains.
- Host-managed state is intentionally under the host user's home, not only in a
  disposable CCC container filesystem. Recreating a CCC container preserves
  owner device definitions, broker auth, Appium process/session metadata,
  recording metadata, Windows/macOS helper workspace metadata, physical leases,
  and broker runtime logs until owner cleanup or explicit admin commands mutate
  them.
- Appium, Android SDK/AVD storage, Xcode/CoreSimulator, Windows Sandbox, and
  macOS VM provider installations/catalogs remain host-owned toolchains. CCC
  discovers them through zero-configuration PATH/provider discovery and reports
  missing prerequisites instead of deleting, recreating, or hiding them during
  owner cleanup.
- Owner cleanup may mutate only the current owner namespace plus that owner's
  physical lease files. It clears stale owner Appium/recording metadata and
  retries provider stop commands, but preserves foreign owner namespaces,
  broker auth/service/log roots, shared/base VM images, and host toolchain
  caches. Tests pin these persistence boundaries.

## Per-container isolation

CCC should derive a stable `ownerId` from the same identity used for container
isolation: project path hash, profile, and worktree identity. The MCP server
passes this owner identity to the broker on every request.

Owner identity status:
- CCC now computes the canonical owner basis as
  `<full-ccc-container-name>:/project/<project-id>`, where the container name is
  derived from the resolved project path plus optional `CCC_PROFILE`. Different
  profiles and worktree/project paths therefore produce different owner
  namespaces.
- Container creation injects this basis into the container through the internal
  `CCC_DEVICE_LAB_OWNER_BASIS` environment variable. This is generated by CCC,
  not user configuration. `device-lab-mcp` hashes that basis before falling back
  to legacy `hostname + cwd` behavior for direct/manual MCP execution.
- Host-side `ccc devices ...`, `ccc devices broker ...`, container stop/remove
  cleanup, and session cleanup use the same profile-aware owner calculation, so
  host CLI operations and in-container MCP operations point at the same owner
  state root.
- No automatic migration is performed for older host/cwd-derived owner
  directories. Admin `--all` commands can still inspect or prune legacy owner
  namespaces explicitly.

State layout:

```text
~/.ccc/devices/
  owners/<owner-id>/manifest.json
  owners/<owner-id>/android/<device-id>/
  owners/<owner-id>/ios/<device-id>/
  owners/<owner-id>/windows/<device-id>/
  owners/<owner-id>/macos/<device-id>/
  broker/locks/
  broker/logs/
```

Rules:

1. User-facing MCP tools only list and mutate devices owned by their `ownerId`.
2. Device IDs generated by CCC must include or map to the owner namespace.
3. Running process metadata must include owner, backend, pid or provider ID,
   ports, creation time, and last-seen time.
4. Cross-owner cleanup is allowed only through explicit host admin commands,
   not through regular in-container MCP tools.

Broker contract status:

- `device_broker_status` reports the current host-control mode, owner ID,
  lazy startup policy, deterministic zero-config host candidates
  (`host.docker.internal`, `host.containers.internal`, `gateway.docker.internal`,
  `172.17.0.1`, `10.0.2.2`), default broker port, and owner/broker state
  roots without starting a daemon, emulator, simulator, sandbox, or VM.
- When called with `probe: true`, `device_broker_status` performs bounded
  HTTP `GET /health` checks against the supplied or default host candidates and
  reports structured success/failure attempts. The default call path and
  `device_backends` still do not probe or start anything. Explicit probes are
  capped at eight host candidates and 2000ms per candidate.
- When called with `autolaunch: true`, `device_broker_status`,
  `device_broker_rpc`, `device_broker_lease`, `device_broker_attach`,
  `device_broker_apple`, `device_broker_command`, `device_broker_service`, and
  opt-in lifecycle tools first reuse a healthy broker if one is reachable, then
  check owner-scoped runtime metadata, and finally start `ccc devices broker
  serve --host <host> --port <port>` only for the broker process. This does
  not start emulators, simulators, sandboxes, VMs, Appium, or provider tools.
- MCP-owned broker launches write runtime metadata under
  `~/.ccc/devices/broker/runtime.json`, including `pid`, `ownerId`, `host`,
  `port`, command/args, log path, `startedAt`, and `managedBy:
  device-lab-mcp`. Stale metadata is removed when the recorded pid is gone or
  health checks fail.
- Broker owner RPC uses a zero-configuration per-owner random secret stored at
  `~/.ccc/devices/broker/auth/<owner-id>.json` with 0600 permissions. Both the
  in-container MCP client and host broker derive `x-ccc-device-token` from the
  owner ID plus this secret, so the token is no longer predictable from owner
  ID alone.
- `device_broker_shutdown` first asks the host broker to clean the current
  owner runtime, then stops the MCP-owned broker recorded for the current owner
  and removes runtime metadata. The MCP process also registers a best-effort
  exit cleanup hook for broker children it launched.
- `device_broker_service` calls an authenticated host broker RPC for
  service-manager status/install/uninstall/start/stop. The tool does not start
  devices; `autolaunch: true` starts only the broker process when needed.
  `dryRun: true` returns planned definition files and manager commands without
  mutating the host service manager. Mutating service actions are bound to the
  CCC owner that installed the host service through CCC; other owners can read
  status or dry-run plans but receive an authorization diagnostic for
  install/start/stop/uninstall attempts against that owner-bound service.
- `device_backends` includes the same broker diagnostics so agents can decide
  whether they are in direct-provider mode or explicit host-broker mode before
  requesting lifecycle work.
- `device_broker_rpc` provides an explicit diagnostic transport to an
  already-running or explicitly autolaunched host broker. It posts to
  `/v1/owners/<owner-id>/rpc` with a secret-backed owner token, supports
  diagnostic `broker.status`, `broker.inventory`, and `broker.echo` methods,
  and reports structured per-candidate attempts. The public RPC tool still does
  not expose physical lease or mutating lifecycle methods; those remain behind
  dedicated tools.
- `device_broker_lease` explicitly claims, lists, and releases host-wide
  physical hardware leases for `android-device` and `ios-device` through a
  running or explicitly autolaunched broker. Claims are owner-scoped and backed
  by atomic lock files under
  `~/.ccc/devices/physical-leases/<backend>/locks`, so one CCC owner cannot
  overwrite or release another owner's USB/Wi-Fi real-device reservation.
  Lease records include `ttlMs`, `heartbeatAt`, and `expiresAt`.
  `device_broker_lease` also supports `heartbeat` to extend a current-owner
  lease and `prune` to remove only expired leases owned by the current CCC
  owner. Expired foreign locks are recoverable by a new claim, while unexpired
  foreign locks still conflict. Pruning removes only lock metadata; it never
  powers off, disconnects, erases, pairs, or otherwise mutates physical
  hardware.
- `device_broker_attach` explicitly attaches, detaches, or lists physical
  Android/iOS devices through a running or explicitly autolaunched broker.
  Android Wi-Fi attach claims the host-wide lease before `adb connect`, verifies
  `adb devices -l` reports the target in `device` state, and writes owner state.
  iOS attach validates visibility through `xcrun xctrace list devices`; Wi-Fi
  attach is accepted only for devices already visible as network/Wi-Fi devices.
  Detach removes only owner state and owner leases, never powering off, erasing,
  globally disconnecting, or pairing the real device.
- `device_broker_apple` reports iOS real-device Apple trust, Developer Mode,
  and Xcode network-pairing readiness through the host broker. It uses
  `xcrun xctrace list devices` to report USB/network visibility, selected UDID
  state, attach readiness, and manual remediation steps. It does not bypass or
  automate the iOS Trust This Computer prompt, Developer Mode approval, or
  Xcode network-pairing UI. `pair` and `connect` return explicit
  manual-required diagnostics unless the device is already visible as a network
  device, in which case `connect` is a no-op readiness acknowledgement.
- `device_broker_command` explicitly plans, dry-runs, or invokes owner-scoped
  lifecycle commands through a running or explicitly autolaunched broker. It
  supports allowlisted `device_status`, `device_start`, `device_stop`, and
  `device_delete` command envelopes for existing owner device definitions
  across Android, iOS, Windows, and macOS backends. Non-dry-run invoke builds
  bounded provider commands without shell interpolation, applies timeout/output
  caps, handles emulator starts as detached launches, and reports structured
  missing-metadata/provider failures. Physical Android/iOS stop/delete commands
  are safety no-ops rather than host power/disconnect operations.
- `device_status`, `device_start`, `device_stop`, and `device_delete` preserve
  direct-provider behavior when no broker is reachable. When a broker endpoint
  is explicitly supplied or an MCP-owned broker runtime is recorded, these
  lifecycle tools first read broker inventory and route matching owner devices
  through `broker.command.invoke` without requiring `broker` or `viaBroker`
  flags. If `backend` is omitted, broker inventory can infer it from the owner
  device id; `implicitBroker: false` skips this automatic route. Explicit
  broker routing with `broker: true`, `viaBroker: true`, or `autolaunch: true`
  remains supported.
- `device_inventory` and `device_record_video_status` can also use a reachable
  owner broker for read-only owner-state routing. Explicit `broker: true`,
  `viaBroker: true`, or `autolaunch: true` routes these tools through
  `broker.device.tool.invoke`; implicit routing is enabled for backend-specific
  inventory calls and device-id recording status checks when a broker is already
  reachable. These routes never start devices and fall back to direct providers
  when no broker is reachable.
- `device_record_video_start` and `device_record_video_stop` can route through
  `broker.device.tool.invoke` only when the caller explicitly requests broker
  mode. The broker starts/stops owner-scoped Android `adb screenrecord` and iOS
  Simulator `simctl recordVideo` processes, records host-broker ownership in the
  owner device definition, keeps foreign owner state untouched, and reports
  explicit `directProviderFallback` diagnostics for Windows Sandbox, macOS VM,
  and physical iOS recording paths that remain helper/direct-provider backed.
- Environment variables are not required for broker discovery, RPC, physical
  lease/lifecycle command operations, broker-routed Appium mobile actions, or
  broker-routed Android/iOS Simulator recording operations. Remaining
  non-lifecycle helper/file/app/image routes are classified as explicit
  direct-provider paths until they need host-broker process ownership.

Host broker daemon skeleton status:

- `ccc devices broker status` prints the host broker's default bind address,
  port, current owner namespace, state roots, implemented HTTP status/health
  surface, secret-backed owner RPC auth, Appium broker routing coverage, and
  host service-manager availability without starting any devices.
- `ccc devices broker serve [--host HOST] [--port PORT]` starts a small
  host-side HTTP server. The server currently exposes `GET /health`,
  `GET /status`, and owner-scoped `POST /v1/owners/<owner-id>/rpc` for
  broker status/inventory/echo, owner runtime cleanup, physical lease
  claim/list/release, lifecycle command plan/invoke methods, and
  `broker.device.tool.invoke` routes for `device_inventory`,
  `device_record_video_status`, `device_record_video_start`, and
  `device_record_video_stop`. It also exposes `broker.apple.trust` for iOS
  real-device trust/network-pairing diagnostics and `broker.service.manager`
  for authenticated status/install/uninstall/start/stop service-manager actions.
  Linux hosts use a user `systemd` unit, macOS hosts use a user LaunchAgent,
  Windows hosts use a user scheduled task, and unsupported or missing managers
  return explicit diagnostics. Host service-manager mutation records the
  installing CCC owner in `~/.ccc/devices/broker/service/owner.json`; later
  mutating RPC calls from other owners are rejected instead of changing the
  shared host service. It returns JSON errors for
  unsupported methods/routes and rejects missing owner tokens, owner mismatches,
  invalid JSON, oversized requests, invalid lease or command params,
  cross-owner lease operations, unknown methods, missing provider metadata, and
  failed provider commands.
- `ccc devices broker service <status|install|uninstall|start|stop>` exposes
  the same platform-specific service-manager contract from the host CLI.
  `--dry-run` prints the planned definition files and manager commands without
  writing files or running host service commands.
- MCP can now explicitly autolaunch and shut down this broker for broker tools
  plus mobile Appium tools; lifecycle tools and read-only owner-state
  inventory/recording status tools can automatically use an already reachable
  owner broker. Recording start/stop uses explicit broker routing for Android
  and iOS Simulator when requested, while helper-backed desktop recording and
  file/app/image operations remain direct-provider unless a later slice needs
  central broker ownership for their host processes.

## MCP tools

Start with one common MCP namespace, then expose backend-specific fields in
structured responses.

Required common tools:

1. `device_backends`
   - Lists detected backends, host support, missing prerequisites, and
     capabilities.
   - Includes `x11-current-display` as an always-current screen-control target
     when the CCC X11 bridge is available.

2. `device_list`
   - Lists owned device definitions and running instances.
   - Does not show devices owned by other CCC containers.
   - Includes current non-creatable targets, such as X11, with
     `creatable=false`.

3. `device_inventory`
   - Lists owner-scoped device definitions and backend host/provider inventory
     without starting heavy resources.
   - Supports Android Emulator, physical Android, iOS Simulator, physical iOS,
     Windows Sandbox, and macOS VM backends.

4. `device_create`
   - Creates a device definition in the current owner namespace.
   - Inputs: backend, name, image/runtime, device type, preset.

5. `device_delete`
   - Deletes an owned stopped device definition.
   - Refuses running devices unless `force` is true.

6. `device_attach`
   - Attaches a host-connected physical device to the current owner namespace.
   - Android USB attach requires a visible `adb devices -l` serial in `device`
     state. Android Wi-Fi attach accepts `connection: "wifi"` with `host` and
     optional `port`, runs `adb connect <host>:<port>`, then requires the
     resulting `host:port` serial to be visible in `device` state.
   - iOS USB or Wi-Fi attach requires a visible `xcrun xctrace list devices`
     UDID on a macOS host. Wi-Fi attach records network transport metadata only
     after Xcode/network pairing and trust already make that UDID visible.
   - Does not create, power on, or globally lock physical hardware outside the
     current CCC owner state.

7. `device_detach`
   - Removes an owned physical-device attachment and clears local volatile
     session metadata.
   - Does not power off, erase, disconnect, or otherwise mutate the physical
     device.

8. `device_start`
   - Starts or attaches to an owned device instance.
   - Returns readiness state, endpoint metadata, and next useful actions.

9. `device_stop`
   - Stops an owned running instance.
   - For physical devices, this is metadata/session cleanup only and leaves the
     device attached to the host.

10. `device_status`
   - Reports lifecycle, boot readiness, logs, ports, and known errors.

11. `device_exec`
   - Runs a command where supported.
   - Android uses `adb shell`; iOS uses `simctl spawn` where supported; Windows
     and macOS VM may use a guest helper for stdout/stderr.

12. `device_screenshot`
   - Captures screen evidence to an owner-scoped artifact path.

13. `device_click` / `device_double_click` / `device_key` /
    `device_type` / `device_scroll` / `device_cursor_position`
    - Provides desktop-style GUI control for VM/sandbox backends where a guest
      control channel is available.
    - Windows Sandbox implements these through the guest helper file channel.

14. `device_base_image_create` / `device_base_image_clone`
    - Creates and clones owner-scoped VM base-image/device definitions where
      supported.
    - macOS Tart uses provider clone operations to create a stopped device
      definition from a provider base image or existing owned provider
      instance.
    - `device_image_create` / `device_image_clone` remain compatibility aliases
      for existing callers and report the matching base-image operation.
    - Unsupported macOS VM providers must return explicit diagnostics.

15. `device_snapshot_create` / `device_snapshot_restore` /
    `device_snapshot_delete`
    - Manages owner-scoped VM snapshots where supported.
    - macOS Tart represents snapshots as owner-scoped provider clones and
      refuses running-device snapshot/restore operations unless `force` is set.

16. `device_record_video_start` / `device_record_video_stop` /
    `device_record_video_status`
    - Starts, stops, and inspects owner-scoped video recording state.
    - Android uses `adb shell screenrecord`, with a bounded
      `--time-limit` and an optional local artifact path.
    - iOS Simulator uses `xcrun simctl io <target> recordVideo`.
    - Windows Sandbox uses the guest-helper file channel to produce an
      owner-scoped frame archive artifact when a native guest encoder is not
      guaranteed to exist.
    - macOS VM uses the configured SSH bridge to start `screencapture` video
      capture, stop it, and download the owner-scoped artifact.
    - `device_record_video_status` is read-only and can route through a
      reachable owner broker to inspect owner recording metadata without
      starting devices. `device_record_video_start` and
      `device_record_video_stop` use explicit broker routing for Android
      emulator/device and iOS Simulator processes; Windows Sandbox, macOS VM,
      and physical iOS recording paths return direct-provider fallback
      diagnostics from the broker and continue to use their existing helpers.

17. `device_upload` / `device_download`
    - Transfers files through owner-scoped scratch paths.

18. `device_install_app` / `device_launch_app`
    - Installs and launches APK, `.app`, `.ipa` where supported, or Windows/macOS
      app bundles where a backend supports it.

19. `device_reset`
    - Resets owned device state without deleting the definition.

Optional future tools:

- `device_network_set`
- `device_artifacts`

Mobile interaction tools:

- `mobile_tap`
- `mobile_double_tap`
- `mobile_long_press`
- `mobile_swipe`
- `mobile_drag`
- `mobile_pinch`
- `mobile_rotate`
- `mobile_type_text`
- `mobile_key`
- `mobile_home`
- `mobile_back`
- `mobile_forward`
- `mobile_recents`
- `mobile_power`
- `mobile_lock`
- `mobile_unlock`
- `mobile_rotate_left`
- `mobile_rotate_right`
- `mobile_set_orientation`
- `mobile_open_url`
- `mobile_install_app`
- `mobile_uninstall_app`
- `mobile_launch_app`
- `mobile_stop_app`
- `mobile_clear_app_data`
- `mobile_grant_permission`
- `mobile_revoke_permission`
- `mobile_set_location`
- `mobile_set_battery`
- `mobile_set_network`
- `mobile_toggle_airplane_mode`
- `mobile_set_clipboard`
- `mobile_get_clipboard`
- `mobile_screenshot`
- `mobile_record_video`
- `mobile_dump_ui`
- `mobile_wait_for_text`
- `mobile_wait_for_app`

These tools should map to backend-specific primitives:

- Android: `adb shell input`, `adb shell am`, `adb shell pm`, emulator console,
  `uiautomator dump`, `screencap`, and provider APIs where available.
- iOS Simulator: `xcrun simctl`, Simulator UI scripting where needed, and
  supported runtime controls such as boot, shutdown, install, launch,
  screenshot, video, privacy, status bar, and location.

Not every mobile action is available on every backend. Tool responses should
return a clear unsupported capability error instead of silently approximating a
different action.

Android direct-ADB action status:

- Android primitive mobile actions now cover tap, double tap, long press,
  swipe, text input, arbitrary keyevent, home, back, forward, recents, power,
  lock, unlock, open URL, and screenshot through direct `adb` commands.
- These primitive actions require only an owner-scoped Android device
  definition and `adb`; they do not start Appium or create an Appium session.
- `mobile_dump_ui` remains Appium-backed because UI hierarchy is stronger
  through WebDriver/Appium until a direct `uiautomator dump` layer is added.
- Tests use fake Android SDK commands to verify serial-targeted ADB command
  mapping and missing-prerequisite behavior without requiring a real emulator.

Android direct UI hierarchy status:

- `mobile_dump_ui` now uses direct `adb shell uiautomator dump` plus
  `adb exec-out cat` for owner-scoped Android devices when `adb` is available.
- This path returns provider metadata, the remote XML path, and XML/source text
  without starting Appium or creating an Appium session.
- Unknown/non-Android device IDs still no-match the Android handler so later
  backends can respond, while Android definitions without `adb` receive clear
  missing-prerequisite diagnostics.
- Appium remains available for future richer provider selection, but direct
  UIAutomator is the default Android UI dump path in this slice.

Android advanced mobile action status:

- The MCP surface now exposes richer mobile experiment primitives:
  drag, rotation/orientation, permission grant/revoke, location, battery,
  network, airplane mode, clipboard, wait-for-text, and wait-for-app.
- Android implements these through direct owner-targeted ADB commands and
  emulator console commands where appropriate. These actions do not start
  Appium, boot an emulator, or create a WebDriver session.
- `mobile_wait_for_text` uses the direct UIAutomator dump path with bounded
  polling, while `mobile_wait_for_app` polls `pidof` through ADB.
- Tests verify fake-ADB command mapping for these advanced actions without a
  real Android SDK or emulator.

iOS simctl mobile action status:

- Shared `mobile_*` routing now lets Android handlers return no-match for
  non-Android device IDs, so iOS Simulator definitions can handle supported
  mobile tools in the same MCP namespace.
- iOS Simulator supports `mobile_open_url`, `mobile_install_app`,
  `mobile_launch_app`, and `mobile_screenshot` through direct `simctl`
  commands.
- Coordinate gestures and keyboard-style mobile controls are routed through the
  lazy Appium/XCUITest layer when direct `simctl` does not provide the action.
- Tests use fake `xcrun` commands and a fake Appium HTTP server to verify iOS
  mobile action routing and command mapping without requiring macOS or Xcode.

File and app primitive status:

- Common MCP tools now expose `device_upload`, `device_download`,
  `device_reset`, `device_install_app`, and `device_launch_app` so agents can
  run basic app verification flows through backend-neutral tool names.
- Android implements file transfer and app lifecycle primitives through direct
  serial-targeted `adb` commands: `push`, `pull`, `install`, `monkey` or
  `am start`, `pm clear`, `uninstall`, and `am force-stop`.
- Android mobile app aliases (`mobile_install_app`, `mobile_launch_app`,
  `mobile_uninstall_app`, `mobile_stop_app`, and `mobile_clear_app_data`) use
  the same direct ADB path and do not start Appium.
- iOS Simulator keeps app install/launch on `simctl install` and
  `simctl launch`. File upload/download resolve an app container through
  `simctl get_app_container <target> <bundleId> <containerType>` and copy files
  only inside that container. `device_reset` can clear app-container contents
  by `bundleId` or erase an owner-prefixed simulator through `simctl erase`.
- Tests use fake Android SDK and fake `xcrun` commands to verify command
  mapping without requiring real devices or SDK installations.

Current-display tools:

- `display_current`
- `display_screenshot`
- `display_click`
- `display_double_click`
- `display_key`
- `display_type`
- `display_scroll`
- `display_cursor_position`

These replace the standalone generated X11 MCP entry in CCC-managed MCP config.

## Backend plans

### Android Emulator

Prerequisites:

- Android SDK detected on host.
- `emulator`, `adb`, and at least one system image or an installed AVD.
- CCC-managed Appium server and UiAutomator2 driver installed or installable by
  CCC without user configuration.

Implementation:

1. Discover SDK paths and AVDs.
2. Create CCC-owned AVDs with names prefixed or tagged by owner ID.
3. Allocate deterministic, owner-scoped emulator ports from a broker-managed
   pool.
4. Start emulator lazily and wait for `adb shell getprop sys.boot_completed`.
5. Start an owner-scoped Appium session for high-level app/UI automation.
6. Expose shell, install APK, screenshot, logcat tail, Appium actions, and
   shutdown.

Foundation status:

- The first implementation slice exposes owner-scoped Android device
  definitions through `device_create`, `device_list`, `device_status`, and
  `device_delete`.
- It discovers `adb` and `emulator` from PATH and standard SDK locations, then
  reports missing prerequisites without requiring CCC-specific environment
  variables.
- `device_start`, `device_stop`, `device_exec`, and `device_screenshot` are
  wired to Android command-line tools when available, but MCP startup and
  discovery calls remain lazy and do not start emulator or adb processes.
- Appium integration is implemented for high-level Android UI/app automation,
  app lifecycle, file/app state helpers, device controls, and environment
  controls. Android provider hardening now covers explicit backend-hint
  collision handling between emulator and physical-device state.

Appium Android layer status:

- `device-lab-mcp` declares CCC-managed `appium` and
  `appium-uiautomator2-driver` dependencies so normal users do not manually
  install Appium drivers for Android automation.
- Android mobile tools cover session/UI inspection, screenshots, taps and
  gestures, text/key input, navigation/device controls, app install/launch/
  lifecycle, permissions, location, battery, network, clipboard, and wait
  helpers.
- Broker-routed mobile tools share the host-broker Appium session/request path
  used by iOS and physical devices when invoked with `broker`, `viaBroker`, or
  `autolaunch`; the container remains the MCP router, not the Appium process
  owner. This route covers UI inspection, gestures, device controls,
  screenshots, URL navigation, app lifecycle, location, clipboard, and app/text
  waits through Appium endpoints where available.
- Android broker-routed key and hardware controls use `press_keycode`, and
  reverse orientation plus app-data clearing route through Appium
  `mobile: shell` so the tool schema and runtime behavior remain aligned with
  direct Android paths.
- Appium server/session startup remains lazy. Discovery, device listing, and
  session status report metadata and missing prerequisites without starting
  Appium.
- Mobile tools operate through owner-scoped Android device definitions and
  return missing-prerequisite diagnostics when Appium/adb are unavailable.
- Host-backed Android emulator and physical-device Appium server/session
  metadata can now be started, stopped, recorded, listed, inspected, cleared,
  created, deleted, and accessed through bounded broker WebDriver requests. The
  existing high-level Android mobile handlers for UI, gestures, navigation,
  screenshots, app lifecycle, URLs, location, clipboard, and waits can opt into
  this broker path via `broker`, `viaBroker`, or `autolaunch`; the
  container-local Appium dependency remains an explicit fallback when the device
  transport is reachable from the container.

AVD provisioning hardening status:

- Android discovery now reports `avdmanager` separately from lifecycle
  prerequisites. Missing `adb`/`emulator` blocks lifecycle actions, while
  missing `avdmanager` blocks only real AVD create/delete provisioning.
- `device_inventory` reports owner-scoped Android definitions and host AVD
  names through `emulator -list-avds` without starting emulators.
- `device_create` can create a real AVD when `createAvd=true` is explicitly
  provided, but only for CCC owner-prefixed AVD names.
- `device_delete` deletes a real AVD only when `deleteAvd=true`, the definition
  is stopped or forced, and the AVD name belongs to the current owner prefix.
- `device_start` remains lazy, refuses non-owned AVD names when lifecycle tools
  are available, and now waits for `adb shell getprop sys.boot_completed` by
  default when `adb` is available, while preserving an explicit
  `waitForBoot=false` path for callers that only need process launch.

Android provider routing hardening status:

- Direct Android emulator and physical-device handlers now honor explicit
  `backend` hints before touching provider state or running ADB/emulator
  commands.
- If a caller supplies a backend hint that conflicts with the only matching
  owner-scoped device id, the dispatcher returns a structured
  `device-backend-mismatch` diagnostic instead of falling through to the first
  Android handler in dispatch order.
- When the same owner-scoped `deviceId` exists in both Android emulator and
  physical-device state, explicit `backend` hints route to the requested
  provider, so Android real-device commands cannot accidentally operate on an
  emulator with the same id and emulator commands cannot accidentally operate on
  the physical attachment.
- Fake Android tests cover the collision, mismatch, no-provider-command, and
  no-real-hardware paths without requiring a real Android SDK, emulator, Appium
  server, or physical phone.

Physical Android device attachment status:

- `android-device` is a separate non-creatable backend for real devices
  connected to the CCC host over USB or an already configured ADB transport.
- Users connect the device to the host, enable Developer Options and USB
  debugging, approve the RSA trust prompt, and CCC verifies that
  `adb devices -l` reports the serial in `device` state.
- For Android Wi-Fi debugging, callers may pass `connection: "wifi"`, `host`,
  and optional `port` to `device_attach`; the backend runs `adb connect` and
  stores the `host:port` ADB serial plus owner-scoped Wi-Fi transport metadata.
  The owner/lease checks run before `adb connect` when the target `host:port`
  is known, so an already-leased device cannot trigger a host-global ADB
  connection attempt. Android pairing/authorization must already be accepted by
  Android/ADB.
- `device_wireless` exposes the pre-attachment wireless bootstrap steps without
  creating an owner device record or lease. For a USB-trusted phone it can run
  `adb -s <serial> tcpip <port>` and optionally `adb connect <host>:<port>`.
  For Android 11+ wireless debugging it can run `adb pair <pairHost>:<pairPort>
  <pairingCode>` and optionally `adb connect <host>:<port>`. The user still
  needs to provide the pairing code shown by Android, and `device_attach`
  remains the step that claims owner-scoped access after the transport is
  visible.
- `device_inventory` reports host ADB devices, including unauthorized/offline
  states and Wi-Fi ADB transports, without claiming or starting anything.
- `device_attach` stores an owner-scoped lease for a real serial and refuses
  `emulator-*`, unauthorized, offline, missing, duplicate, or already-owned
  serials in the current owner namespace.
- Physical serials are additionally protected by host-wide hardware lock files
  under `~/.ccc/devices/physical-leases/android-device/locks`, so two CCC
  owners cannot attach and command the same phone at the same time.
- The host broker exposes Android physical leases through `device_broker_lease`
  and physical attach/detach/list through `device_broker_attach`. Broker Wi-Fi
  attach performs lease-before-`adb connect`, verifies `adb devices -l`, and
  records owner-scoped attached-device state.
- `device_start` is a no-op readiness acknowledgement for physical Android
  devices; `device_stop` clears Appium/recording/pid metadata and leaves the
  phone attached; `device_detach` removes only the CCC owner lease.
- Safe ADB-backed actions are exposed for shell exec, screenshot, UI dump,
  tap/key/navigation, app install/launch/reset, file transfer, clipboard, and
  wait helpers. Emulator-only mutation such as battery/network simulation
  returns explicit diagnostics for real devices.
- Cleanup on container teardown may stop owner-scoped Appium/screenrecord
  helper processes, clear volatile metadata, mark the physical attachment
  detached, and release the host-wide hardware lock, but it never sends
  `adb emu kill` to physical-device serials.
- In a dedicated real-device lab, an Android phone that is already connected by
  USB, trusted by ADB, and visible as `device` can participate in unattended
  smoke tests after the lab runner assigns an owner lease. The test harness may
  attach, run non-destructive commands, collect screenshots/UI dumps/Appium
  evidence, and detach/release the lease, but it must not assume it can approve
  the Android trust prompt or physically reconnect the cable.

### iOS Simulator

Prerequisites:

- macOS host.
- Xcode installed and selected.
- `xcrun simctl` available.
- CCC-managed Appium server and XCUITest driver installed or installable by CCC
  without user configuration.

Implementation:

1. Discover runtimes and device types with `simctl list`.
2. Create owner-prefixed simulator devices.
3. Boot with `simctl boot`, wait for readiness, and open Simulator only when GUI
   interaction is requested.
4. Start an owner-scoped Appium session for high-level app/UI automation, using
   XCUITest/WebDriverAgent where available.
5. Expose app install, app launch, screenshot, video where available, Appium
   actions, reset, and shutdown.

Foundation status:

- The first iOS implementation slice exposes owner-scoped iOS Simulator
  definitions through the common `device_create`, `device_list`,
  `device_status`, and `device_delete` tools.
- `ios-simulator` backend discovery reports `xcrun` availability and missing
  prerequisites without requiring macOS/Xcode in normal Linux CI.
- `device_start`, `device_stop`, and `device_screenshot` are wired to
  `xcrun simctl` when available, but MCP startup, backend discovery, and device
  listing remain lazy and do not boot simulators.
- Real `simctl create/delete`, app install/launch, screenshot, recording,
  Appium/XCUITest UI dump, app-container file transfer, and reset flows are
  implemented with fake-`xcrun` CI coverage so normal Linux tests do not
  require macOS/Xcode.

simctl provisioning hardening status:

- `device_inventory` reports owner-scoped iOS Simulator definitions and host
  `simctl list -j` inventory without booting simulators.
- `device_create` stores iOS metadata by default. It calls `simctl create` only
  when `createSimulator=true`, `deviceType`, and `runtime` are provided, and
  the simulator name uses the current CCC owner prefix.
- `device_delete` removes metadata by default. It calls `simctl delete` only
  when `deleteSimulator=true`, the stored simulator name is owner-prefixed, and
  the definition is stopped unless `force=true`.
- `device_start` remains lazy, refuses non-owned simulator names when `xcrun`
  is available, and waits for `simctl bootstatus <target> -b` by default with a
  bounded timeout.
- Linux CI coverage uses fake `xcrun` commands, so the provisioning behavior is
  tested without requiring macOS or Xcode.

iOS Simulator file transfer and reset status:

- `device_upload` requires `bundleId`, resolves the requested app container
  with `simctl get_app_container`, strips leading slashes from `remotePath`,
  rejects path traversal, and copies the host file into the container.
- `device_download` uses the same container resolution and path containment
  checks before copying a container file back to the requested host path.
- `device_reset` with `bundleId` clears the resolved app container contents.
- `device_reset` with `eraseSimulator=true` calls `simctl erase` only for
  owner-prefixed simulator definitions, marks the stored simulator stopped, and
  clears boot readiness metadata.
- Tests cover successful upload/download/reset, missing bundle diagnostics,
  path traversal refusal, owner-guarded erase, and fake `xcrun`
  `get_app_container`/`erase` command traces.

iOS Appium/XCUITest foundation status:

- `device-lab-mcp` declares CCC-managed `appium-xcuitest-driver` alongside
  Appium so users do not manually install the iOS automation driver.
- `ios-simulator` advertises `mobile_session_status` and `mobile_dump_ui`
  capabilities through the common mobile tool surface.
- `mobile_session_status` reports owner-scoped device metadata,
  Appium/XCUITest discovery, `automationName: "XCUITest"`, `session: null`, and
  `lazy: true` without starting Appium, booting simulators, or creating a
  WebDriver session.
- `mobile_dump_ui` returns explicit missing-prerequisite diagnostics when
  `xcrun`, Appium, the XCUITest driver, or `xcodebuild` are unavailable.
- Tests cover both Linux missing-prerequisite diagnostics and fake
  Appium/XCUITest discovery without requiring real macOS, Xcode, or Appium.
- iOS and iOS Simulator Appium/XCUITest server/session metadata can now be
  started, stopped, recorded, listed, inspected, cleared, created, deleted, and
  accessed through bounded broker WebDriver requests because Xcode, Simulator,
  WebDriverAgent, and device trust state are host resources. Existing
  high-level iOS mobile handlers for UI, gestures, navigation, screenshots, app
  lifecycle, URLs, location, clipboard, and waits can opt into this broker path
  via `broker`, `viaBroker`, or `autolaunch`; container-local Appium remains a
  compatibility bridge for tests and explicitly reachable transports.

Physical iOS device attachment status:

- `ios-device` is a separate non-creatable backend for real iPhones/iPads
  connected to a macOS host over USB or already paired for Xcode network use
  and trusted through the iOS "Trust This Computer" prompt.
- Host prerequisites are `xcrun` and `xcodebuild`; full automation still relies
  on the Appium/XCUITest layer and normal Apple signing/provisioning
  requirements.
- `device_inventory` parses `xcrun xctrace list devices` and excludes simulator
  entries so agents see only physical-device UDIDs.
- `device_attach` accepts `connection: "wifi"` for iOS only when the UDID is
  already visible to `xctrace` as a network device; it records network transport
  metadata but does not attempt to create or bypass Apple network pairing.
- `device_wireless` for `ios-device` reports Xcode/xctrace network visibility
  and returns explicit diagnostics for pairing/connect actions. Apple trust,
  Developer Mode, and Xcode network pairing must already be satisfied on the
  macOS host; CCC does not automate or bypass the iOS trust prompt.
- `device_attach` stores an owner-scoped lease for a visible UDID and refuses
  missing or duplicate UDIDs in the current owner namespace.
- Physical UDIDs are additionally protected by host-wide hardware lock files
  under `~/.ccc/devices/physical-leases/ios-device/locks`, so two CCC owners
  cannot attach and command the same iPhone/iPad at the same time.
- The host broker exposes iOS physical leases through `device_broker_lease` and
  physical attach/detach/list through `device_broker_attach`. It also exposes
  `device_broker_apple` for Apple trust and Xcode network-pairing readiness
  diagnostics. Broker attach validates the UDID through `xcrun xctrace list
  devices`; Apple trust and network pairing must still be completed through the
  normal macOS/iOS prompts and Xcode UI, but agents can now inspect the current
  host-visible state and manual-required remediation through the broker before
  attach.
- `device_start` is a no-op readiness acknowledgement; `device_stop` and
  teardown cleanup clear owner-scoped Appium/recording/pid metadata but never
  call `simctl shutdown`, erase, power off, or disconnect the physical device.
  Teardown cleanup also marks the attachment detached and releases the
  host-wide hardware lock so later CCC owners can attach the same trusted
  device.
- In a dedicated real-device lab, an iPhone/iPad that is already connected by
  USB, trusted by the macOS host, has Developer Mode/signing prerequisites
  satisfied, and is visible to Xcode tooling can participate in unattended smoke
  tests after the lab runner assigns an owner lease. The harness may attach,
  validate Xcode/Appium/XCUITest readiness, run non-destructive screenshot/UI/app
  checks, collect artifacts, and detach/release the lease, but it must not try
  to bypass the iOS trust prompt, unlock the device, accept Developer Mode
  prompts, or create signing/provisioning state on behalf of the user.
- `mobile_session_status` reports lazy Appium/XCUITest discovery and current
  session metadata for the attached physical device.
- `mobile_dump_ui`, `device_screenshot`, and `mobile_screenshot` lazily start
  an owner-scoped Appium/XCUITest session bound to the physical UDID and use
  WebDriver `/source` and `/screenshot`.
- `device_install_app`/`mobile_install_app` and
  `device_launch_app`/`mobile_launch_app` use `xcrun devicectl` against the
  attached UDID. These operations still depend on normal Apple trust, signing,
  provisioning, and Xcode device-control availability.

iOS Appium/XCUITest session status:

- `mobile_dump_ui` now starts an owner-scoped Appium server lazily only when an
  explicit iOS UI dump is requested and all Appium/XCUITest prerequisites are
  available.
- The iOS Appium server port is derived from the current owner and device id,
  and session metadata is stored on the owner-scoped iOS device definition.
- Healthy Appium sessions are reused after `mobile_dump_ui`; stale sessions are
  detected through Appium status/session checks and cleared before creating a
  replacement session.
- XCUITest sessions use deterministic capabilities:
  `platformName: "iOS"`, `appium:automationName: "XCUITest"`, device name from
  the simulator definition, and UDID when available.
- `mobile_dump_ui` returns Appium source output through
  `GET /session/<id>/source` with provider `appium-xcuitest`.
- Appium/XCUITest also handles iOS Simulator and physical iOS
  `mobile_tap`, `mobile_double_tap`, `mobile_long_press`, `mobile_swipe`,
  `mobile_drag`, `mobile_type_text`, `mobile_key`, `mobile_home`,
  `mobile_lock`, `mobile_unlock`, rotation/orientation commands, and bounded
  `mobile_wait_for_text`. Physical iOS additionally supports
  `mobile_wait_for_app` through Appium active-app inspection and
  `mobile_stop_app` through the owner-scoped XCUITest session.
- Linux CI coverage uses a fake Appium HTTP server plus fake `xcrun`,
  `appium-xcuitest-driver`, and `xcodebuild`, so lazy start, session reuse,
  stale session cleanup, UI source retrieval, and Appium command payloads are
  tested without real macOS/Xcode/Appium.

iOS advanced mobile action status:

- iOS Simulator handles base `simctl` advanced actions for permission
  grant/revoke, location, clipboard set/get, and wait-for-app, and handles
  coordinate/system UI controls through Appium/XCUITest.
- These actions remain lazy and require only an owner-scoped iOS Simulator
  definition plus `xcrun` for direct simctl paths; Appium-backed paths lazily
  start the owner-scoped XCUITest server only when needed.
- iOS Simulator still returns explicit unsupported diagnostics for actions
  without a reliable iOS Simulator mapping in this backend, including Android
  style back/forward/recents/power and battery/network/airplane controls.
- Physical iOS devices return explicit unsupported diagnostics for controls
  that are unavailable or unsafe on real hardware through CCC, including
  back/forward/recents/power, battery/network/airplane simulation, clipboard
  simulation, location simulation, permission mutation, app data clear,
  open-url, and uninstall.
- Tests use fake `xcrun` command logs and fake Appium request logs to verify
  supported mappings and remaining diagnostics without requiring macOS or
  Xcode.

Batched mobile flow status:

- `mobile_run_flow` runs a bounded sequence of mobile verification steps through
  the same backend handlers as normal MCP tool calls.
- Flow execution preserves owner-scoped routing, lazy startup, missing
  prerequisite diagnostics, and backend-specific unsupported-capability
  behavior because it does not bypass the existing tool handlers.
- Allowed steps are mobile tools plus read-only `device_status` and
  `device_screenshot`. Lifecycle mutation such as `device_create`,
  `device_start`, `device_stop`, and `device_delete` is rejected with a clear
  per-step diagnostic.
- Responses return structured per-step summaries. JSON/text results are parsed
  or summarized, and image results report MIME type and byte count without
  embedding large screenshot payloads in the flow JSON.
- Tests verify successful Android flow sequencing, UI wait result parsing,
  image summary behavior, disallowed lifecycle step rejection, and that direct
  Android flows do not start Appium.

Batched target-neutral flow status:

- `device_run_flow` runs a bounded sequence of verification steps through the
  existing device-lab handlers for current X11 display targets, desktop
  VM/sandbox targets, mobile automation targets, and read-only device queries.
- It shares the same per-step summary format as `mobile_run_flow`, including
  parsed JSON/text summaries and compact image summaries with MIME type and byte
  count.
- The target-neutral flow intentionally rejects lifecycle, destructive,
  file-transfer, snapshot mutation, recording status/start/stop paths with
  backend cleanup or copy side effects, and unknown steps with per-step
  diagnostics. `stopOnError` controls whether later allowed steps still run
  after a rejected or failed step, including allowed handlers that return
  structured `{ ok: false }` diagnostics.
- Tests verify tool exposure, display-only flow execution, `name`/`tool` step
  aliases, stop-on-error behavior, disallowed lifecycle/file-transfer/app
  mutation/recording diagnostics, semantic `{ ok: false }` failures, mixed
  Android device/mobile flow execution, and image summary behavior.

### Windows Sandbox

Prerequisites:

- Windows host.
- Windows Sandbox enabled.
- `wsb` CLI available on supported Windows versions.

Implementation:

1. Generate owner-scoped `.wsb` configs.
2. Default to conservative presets: read-only tool mount, writeable owner
   scratch folder only, minimal clipboard, minimal network, vGPU off unless
   requested.
3. Start sandbox through `wsb start --id <sandbox-guid> --config <xml>`.
   The owner-scoped device id remains human-readable; the Windows Sandbox
   runtime id stored as `sandboxId` is a GUID because `wsb --id` requires a
   `System.Guid`.
4. Use `wsb share`, `wsb ip`, and guest helper when command output or screenshots
   are needed.
5. Stop through `wsb stop --id <sandbox-guid>` and clean owner-scoped scratch
   artifacts.

Foundation status:

- The first Windows implementation slice exposes owner-scoped Windows Sandbox
  definitions through the common `device_create`, `device_list`,
  `device_status`, and `device_delete` tools.
- `windows-sandbox` backend discovery reports `wsb` availability and missing
  prerequisites without requiring Windows in normal Linux CI.
- `device_inventory` reports owner-scoped Windows Sandbox definitions,
  helper/config paths, and `wsb` discovery metadata without starting the
  sandbox or helper.
- `device_start` writes an owner-scoped `.wsb` configuration and runs
  `wsb start --id <sandbox-guid> --config <xml>` only on explicit calls when
  available. `device_stop` calls `wsb stop --id <sandbox-guid>` only on explicit
  calls and reports stop failures instead of
  marking a still-running sandbox as stopped.
- `device_delete` removes the owner-scoped scratch/helper workspace for stopped
  definitions. Running definitions are refused unless `force: true`; forced
  delete first performs the same `wsb stop` path, clears recording metadata,
  and only removes state/workspace after stop succeeds. Stop failure preserves
  state and scratch so cleanup can be retried.
- Guest helper installation, command stdout/stderr capture, screenshot,
  upload/download, frame-archive recording, and first-pass GUI control are
  implemented. Windows Sandbox now handles `device_click`,
  `device_double_click`, `device_key`, `device_type`, `device_scroll`, and
  `device_cursor_position` through owner-scoped guest-helper requests. It also
  handles `device_window_list` and `device_accessibility_snapshot` for
  structured desktop inspection through bounded helper requests. OCR and
  richer target-by-window/target-by-element actions remain later hardening
  slices.

Guest-helper foundation status:

- Windows Sandbox definitions now include owner-scoped scratch/tools/helper
  metadata under the current owner namespace.
- `device_start` writes a conservative `.wsb` config only on explicit start,
  mapping a writable scratch folder and a read-only tools folder into the
  sandbox and adding a LogonCommand that starts the CCC guest helper.
- The generated PowerShell guest helper watches owner-scoped mapped
  `inbox/*.json` requests and writes `outbox/*.json` responses. The mapped
  scratch folder also contains owner-scoped `uploads/` and `downloads/`
  folders.
- `device_exec` writes an `exec` request and returns stdout/stderr/status from
  the helper response.
- Desktop GUI control tools write `click`, `double_click`, `key`, `type`,
  `scroll`, and `cursor_position` helper requests. The guest helper uses
  `System.Windows.Forms`, `SendKeys`, cursor positioning, and Win32 mouse
  events inside the sandbox, while the MCP side remains a lazy file-channel
  client and does not require an always-running daemon in the CCC container.
- Structured inspection tools write `window_list` and
  `accessibility_snapshot` requests. The guest helper returns process main
  window metadata via `Get-Process` and a bounded UIAutomation
  `ControlViewWalker` snapshot with `maxDepth`/`maxNodes` clamps so agents can
  inspect the desktop before choosing coordinates.
- `device_screenshot` writes a `screenshot` request and returns PNG image
  content from the helper response.
- `device_record_video_start`, `device_record_video_status`, and
  `device_record_video_stop` write recording requests through the helper. The
  zero-configuration provider returns a zip archive of captured frames as
  `windows-helper-frame-archive`; native encoded video can be added later when
  a guest encoder/helper is available.
- `device_upload` copies the local file into the mapped uploads folder, writes
  an `upload` request, and returns helper response metadata.
- `device_download` writes a `download` request, copies the mapped helper output
  to the requested local path, and returns helper response metadata.
- When no helper responds, helper-backed tools return bounded timeout
  diagnostics with the owner-scoped inbox path.
- Tests use a fake `wsb` command to verify lazy `.wsb` generation, mapped
  folders, helper bootstrap, file-channel request/response behavior, and
  timeout diagnostics without requiring a Windows host.

### macOS VM

Prerequisites:

- macOS host.
- Apple Silicon preferred for macOS guest virtualization.
- Provider available: first-party Virtualization.framework implementation or a
  supported wrapper/provider.

Implementation:

1. Provide a bootstrap flow to create a base macOS VM template from an Apple
   restore image or provider-supported image source.
2. Clone or snapshot per owner/device where supported.
3. Start lazily, wait for guest readiness, and connect through a scoped guest
   helper or SSH where configured by the provider.
4. Expose exec, screenshot, desktop GUI controls, upload/download, and stop.

Foundation status:

- The first macOS VM implementation slice exposes owner-scoped macOS VM
  definitions through the common `device_create`, `device_list`,
  `device_status`, and `device_delete` tools.
- `macos-vm` backend discovery reports whether the host is macOS and whether a
  practical provider command such as `tart`, `vz`, or `utmctl` is available.
- `device_inventory` reports owner-scoped macOS VM definitions, per-device
  provider plans, and provider command discovery metadata without running VM
  list/start commands.
- macOS VM definitions now include provider plan metadata: requested provider,
  selected provider, owner-scoped provider instance, owner-scoped workspace,
  helper metadata, start/stop command plans, missing prerequisites, and deferred
  image/helper work.
- `device_create` remains lazy and records metadata only. Provider commands are
  not called until an explicit `device_start`.
- `device_start` resolves `provider: "auto"` to the first available provider and
  currently maps `tart` to `tart run <providerInstance>`, `vz` to
  `vz start <providerInstance>`, and `utmctl` to
  `utmctl start <providerInstance>`. Missing macOS host/provider prerequisites
  return explicit diagnostics without trying to boot anything.
- `device_exec`, `device_screenshot`, desktop GUI control tools,
  `device_upload`, and `device_download` use configured SSH bridge metadata for
  macOS VM devices.
- Tests verify Linux-host missing diagnostics and fake `tart` provider
  start/stop/delete behavior without requiring a real macOS host or VM image.
- Tart-backed VM base-image create/clone aliases and snapshot operations are
  implemented through owner-scoped provider clones. Deleting managed Tart
  base-image/clone definitions deletes their provider instances after refusing
  running devices unless `force=true`; forced delete stops the VM first, and
  provider delete failures preserve owner state so cleanup can be retried.
  Successful snapshot/recovery candidate deletions are removed from state
  immediately, so a later partial delete failure does not block retry cleanup of
  remaining Tart resources.
- SSH-configured macOS VM starts now generate an owner-scoped
  `ccc-guest-helper.sh`, copy it to `/tmp/ccc-<device-id>-guest-helper.sh`
  with `scp`, and verify it with `chmod 700 ... && ... status` over SSH after
  provider start succeeds. Missing SSH metadata skips helper provisioning
  without failing start; provisioning failures preserve running owner state and
  helper failure metadata so cleanup can stop the VM later.

macOS helper/SSH bridge status:

- macOS VM definitions can now include optional SSH bridge metadata through
  `sshHost`, `sshPort`, `sshUser`, and `sshKeyPath`.
- Device status/helper metadata reports whether the bridge is missing or
  SSH-configured, while preserving owner-scoped workspace paths.
- `device_exec` uses configured SSH metadata and returns stdout/stderr/status.
  Without SSH metadata or host `ssh`/`scp` tools, it returns explicit bridge
  diagnostics.
- `device_upload` and `device_download` use `scp` with the configured bridge.
- `device_screenshot` runs `screencapture -x` through SSH, downloads the PNG via
  `scp` into the owner-scoped workspace, and returns MCP image content.
- `device_record_video_start`, `device_record_video_status`, and
  `device_record_video_stop` use the SSH bridge to run `screencapture` video
  capture, track the local SSH process, interrupt the remote capture on stop,
  download the artifact via `scp`, and clear state on stop/device shutdown.
- `device_click`, `device_double_click`, `device_key`, `device_type`,
  `device_scroll`, and `device_cursor_position` use the provisioned
  `ccc-guest-helper.sh` over SSH. The helper uses macOS built-in
  `osascript`, JavaScript for Automation/CoreGraphics, and System Events, so
  the MCP side does not need a persistent in-container daemon.
- `device_window_list` and `device_accessibility_snapshot` use the same
  provisioned helper over SSH. Window listing returns visible System Events
  process/window metadata. Accessibility snapshots are bounded by MCP-side
  clamps of `maxDepth` 0..8 and `maxNodes` 1..1000 before the helper traverses
  System Events UI elements.
- macOS guest GUI control still depends on normal macOS accessibility/input
  monitoring permissions inside the guest. OCR, target-by-window actions, and
  richer target-by-element actions remain later hardening slices.
- Tests use fake `ssh` and `scp` commands with the fake `tart` provider, so
  bridge behavior and helper auto-provisioning are covered without a real macOS
  VM.
- `ccc devices smoke --real-provider` checks macOS VM provider CLI readiness,
  SSH bridge command readiness, and local SCP bridge-tool presence without
  creating, starting, stopping, or deleting a VM.
- Automatic guest SSH credential installation is manual-required unless an
  existing trusted SSH channel or image customization step is supplied. CCC can
  provision its helper over an already trusted SSH/SCP bridge, but it must not
  bypass guest login, TCC, provider security prompts, or write
  `authorized_keys` without that trust boundary already being established.

## CLI support

Add host/user commands for visibility and explicit control. These commands
should not be required for normal use, but they make diagnosis and cleanup
predictable.

```text
ccc devices status
ccc devices doctor
ccc devices backends
ccc devices list
ccc devices stop <device-id>
ccc devices delete <device-id>
ccc devices admin list --all
ccc devices admin stop --all
ccc devices admin prune
```

No CCC-specific environment variables should be required.

CLI foundation status:

- `ccc devices status`, `ccc devices list`, `ccc devices backends`, and
  `ccc devices doctor` expose current owner-scoped device-lab state and local
  prerequisite diagnostics without starting devices, brokers, Appium, or
  emulators.
- The CLI reads the same owner namespace shape as `device-lab-mcp` under
  `~/.ccc/devices/owners/<owner-id>/...` and does not expose other owner
  directories.
- `ccc devices stop <device-id>` stops only a current-owner definition. It uses
  conservative backend stop hooks when available (`adb emu kill`,
  `simctl shutdown`, `wsb stop`, or provider VM stop) and then marks that owned
  definition stopped without scanning other owner directories.
- `ccc devices delete <device-id>` removes only current-owner stopped
  definitions and refuses running definitions so callers stop first.
- `ccc devices prune` removes stopped definitions from the current owner
  namespace while preserving running/booted definitions and foreign owner
  state.
- `ccc devices smoke` runs a non-destructive host prerequisite smoke matrix for
  Android, iOS Simulator, Windows Sandbox, and macOS VM provider tooling. It
  reports PASS/SKIP/FAIL with concrete command status or missing prerequisite
  details and does not start emulators, simulators, sandboxes, VMs, Appium, or
  brokers. Each smoke command is bounded by a timeout so a hanging host tool
  reports FAIL instead of blocking the CLI indefinitely.
- `ccc devices smoke --real-provider` and `ccc devices smoke --real-lab` are
  explicit opt-in real provider smoke modes for Android, iOS, Windows Sandbox,
  and macOS VM host tooling. They run the same bounded non-mutating readiness
  and inventory command matrix, label the output as real-provider mode, and
  keep fake-provider CI as the default.
- `ccc devices admin list --all` explicitly scans every owner namespace without
  mutating state. `ccc devices admin stop --all` applies the same conservative
  backend stop and physical lease release semantics across every owner namespace
  for host/container teardown. `ccc devices admin prune` removes stopped or
  detached definitions across every owner while preserving active definitions.
  Regular non-admin CLI commands intentionally stay owner-scoped.

Container cleanup hook status:

- CCC now runs owner-scoped device cleanup before stopping a project container
  through `ccc stop`, `ccc rm`, or last-session cleanup.
- Cleanup only reads and mutates the current owner namespace under
  `~/.ccc/devices/owners/<owner-id>/...`; foreign owner device definitions are
  not enumerated or changed.
- Android cleanup uses `adb -s <serial> emu kill` when an owner device has a
  serial/port, iOS cleanup uses `xcrun simctl shutdown <target>`, Windows
  Sandbox cleanup uses `wsb stop --id <sandbox-guid>`, and macOS VM cleanup uses whitelisted
  provider stop commands (`tart`, `vz`, or `utmctl`) when provider metadata is
  available.
- Cleanup does not rely only on lifecycle status. If an owned definition is
  already marked stopped but still has volatile process metadata such as
  `pid`, `appium.serverPid`, or `recording.pid`, cleanup attempts to kill those
  PIDs and clears `appium` / `recording` metadata. Android recording cleanup
  also sends `adb shell pkill -2 screenrecord` when serial metadata is
  available, without forcing an emulator shutdown for stopped-only stale
  recording metadata.
- Cleanup is best-effort, bounded, and idempotent. Stale PIDs are tolerated so
  CCC teardown continues. For lifecycle-active virtual devices, missing stop
  tools, hanging stop commands, and failed stop commands now return a `failed`
  cleanup result and preserve active owner state/process metadata so a later
  cleanup/admin pass can retry instead of hiding a potentially live host
  process behind a false `stopped` state. Already-stopped definitions that only
  contain stale volatile metadata are still cleared because no lifecycle stop
  command failed.
- Cleanup is not a host-wide process-table sweeper and cannot run after
  uncatchable termination such as `SIGKILL` or host power loss. The next
  explicit owner-scoped cleanup pass still clears stale owner-state process
  metadata without touching foreign owners.
- Automated tests cover Android, iOS, Windows Sandbox, and macOS VM cleanup
  command mapping, stopped-device no-op behavior, stopped-but-live process
  metadata cleanup, repeated cleanup, missing-tool retry preservation,
  hanging/timeout stop commands, failing stop commands, foreign-owner
  preservation, and lifecycle wiring through both session cleanup and explicit
  container stop.

Test-suite structure hardening:

- `src/__tests__/device-lab-mcp.foundation.test.ts` now owns common MCP
  schema/lazy-start checks plus metadata-only X11 display tools, Android, iOS,
  Windows, and macOS definition coverage.
- `src/__tests__/device-lab-mcp.broker.test.ts` now focuses on broker
  diagnostics, broker autolaunch tests, broker RPC, physical lease, physical
  attach/detach, and broker-routed lifecycle coverage.
- `src/__tests__/device-lab-mcp.macos.test.ts` and
  `src/__tests__/device-lab-mcp.windows.test.ts` own backend-focused macOS VM
  and Windows Sandbox coverage.
- `src/__tests__/device-lab-mcp.android-emulator.test.ts` owns Android
  emulator inventory, AVD provisioning, lifecycle, mobile action, file/app,
  recording, UI dump, and non-owned AVD guard coverage.
- `src/__tests__/device-lab-mcp.android-real-device.test.ts` owns
  host-connected Android USB/Wi-Fi attach, wireless bootstrap, safe physical
  actions, lease cleanup, and detach coverage.
- `src/__tests__/device-lab-mcp.ios-simulator.test.ts` owns iOS Simulator
  inventory, provisioning, lifecycle, file/container, recording,
  Appium/XCUITest, and non-owned simulator guard coverage.
- `src/__tests__/device-lab-mcp.ios-real-device.test.ts` owns physical iOS
  USB/Wi-Fi attach, XCUITest/Appium real-device actions, devicectl app
  install/launch, safe/unsafe action boundaries, lease cleanup, and detach
  coverage.
- The old aggregate `src/__tests__/device-lab-mcp.test.ts` file has been
  removed so backend tests have one clear platform owner.
- `src/__tests__/helpers/device-lab-mcp-fixture.ts` owns shared stdio MCP
  client setup/cleanup so split suites can run independently without copying
  HOME/PATH fixture wiring.
- `src/__tests__/helpers/fake-android-mcp-fixture.ts` and
  `src/__tests__/helpers/fake-ios-mcp-fixture.ts` own reusable fake host
  toolchains for the mobile split suites.
- Shared fake server/SDK helpers should continue moving into `src/__tests__/helpers/`
  so adding future device features does not require editing monolithic
  integration files.

## Integration with existing CCC

1. Add managed MCP entry generation in `src/mcp-forward.ts`.
2. Bundle `device-lab-mcp` similarly to the existing X11 MCP server.
3. Add owner identity calculation near existing container/session identity code.
4. Add host broker launcher and host reachability checks.
5. Add package tests for MCP config generation.
6. Add broker unit tests with mocked backend commands.
7. Add backend smoke tests that skip when prerequisites are unavailable.

## Design review follow-up

Independent review confirmed that the lazy-start, host-broker, owner-scoped
state, physical-device attach/lease, and non-creatable X11 target directions
are sound. The remaining risk is not the device matrix itself, but the security
and lifecycle contract around the lab boundary and high-privilege broker tools.

Required hardening before treating the design as production-ready:
- A separate `lab-mcp` contract is defined for `lab_start`, `lab_stop`,
  `lab_reboot`, `lab_delete`, `lab_sync_workspace`, `lab_export_artifacts`,
  `lab_open_session`, `lab_list_targets`, and `lab_probe_readiness`.
  VM/container/cloud provider details stay behind that contract, and device
  interaction stays in `device-lab-mcp`.
- Add bounded CCC container VM configuration for hosts/runtimes that can safely
  expose nested virtualization into a container. The ordinary project container
  and the built-in `lab-runner` profile may mount `/dev/kvm` and durable lab
  state only when supported; both must report unsupported diagnostics rather
  than falling back to unsafe host control.
- Container-native VM lab provider baseline is implemented behind the `lab-mcp`
  provider contract for ordinary CCC containers and the `lab-runner` profile.
  `ccc labs status` and `ccc labs smoke` now show default-container and
  lab-runner VM/KVM contract diagnostics separately without starting labs or
  VMs. Bounded local lab-state workspace sync, artifact export policy, reboot,
  target listing, and baseline metadata session/readiness records, base image
  catalog import/register flows, and qemu-img overlay materialization are
  implemented. A bounded guest transport contract for push/pull is implemented
  with provider-injected runner hooks, safe unavailable diagnostics by default,
  and provider-owned SSH readiness plus
  `ssh`/`scp` push/pull/exec when lab metadata includes an explicit guest SSH
  channel. A fake-provider lab-mcp smoke job is implemented for CI contract
  coverage without real VM prerequisites, and `ccc devices smoke --real-provider`
  provides explicit opt-in real provider readiness smoke coverage without
  starting devices. `lab_open_session` now records bounded `guest-ssh` and
  `guest-agent` session metadata for labs with configured SSH and an explicit
  guest-agent health command, and `lab_guest_agent_status` persists sanitized
  agent health state. `lab_guest_agent_provision` now covers explicit bounded
  guest-agent provisioning commands, including opt-in auto provisioning during
  `lab_start`, without exposing raw interactive shell authority.
- Owner identity hardening is implemented: host CLI and in-container MCP now
  share a canonical profile/worktree-aware owner basis, with tests covering
  profile separation, worktree separation, broker CLI routing, and MCP context
  env-basis priority.
- Appium proxy allowlists are implemented: broker `request` forwarding now
  restricts method/path pairs and validates sensitive bodies for `mobile: shell`,
  install/remove/clear-app-data, keycode/system controls, location, clipboard,
  app state, URL, orientation, and Appium mobile scripts before forwarding.
  Android network-control tools are exposed only behind the destructive action
  confirmation gate and a bounded broker request validator for `svc wifi|data
  enable|disable`, `settings put global airplane_mode_on 0|1`, and the matching
  airplane-mode broadcast. Arbitrary `mobile: shell` remains rejected.
- File and artifact policy is now centralized for `lab-mcp` workspace sync and
  artifact export: owner-scoped roots, path containment, symlink rejection,
  size/file-count limits, unsupported file-type rejection, and secret-looking
  filename rejection are enforced before copying. `device-lab-mcp` direct
  providers now reuse a local file path policy for device upload/download
  local paths, recording `localPath`, and macOS VM `sshKeyPath` references:
  invalid/control-character paths, symlink ancestors, symlink final paths,
  secret-looking upload/output filenames, oversized upload sources, and unsafe
  SSH key references are rejected before provider commands or local copies run.
  `lab-mcp` copy planning and `device-lab-mcp` local upload/input validation
  now also scan file content for common secret material such as private key
  blocks, cloud access keys, GitHub/Slack tokens, and generic secret
  assignments. Rejections expose only the path and bounded pattern label, never
  the matched secret value. Real provider-specific in-guest transfer hardening
  is now implemented for Android ADB, physical Android ADB, Windows Sandbox
  helper requests, and macOS VM SCP by validating guest/remote paths before
  provider commands, helper requests, or local staging copies run.
- Physical Android/iOS lease TTL, heartbeat, and recovery semantics are
  implemented for broker and direct-provider lease stores. Leases include
  expiry metadata, current-owner heartbeat refresh, owner-scoped expired lease
  pruning, expired same-owner lock rebinding, expired-foreign-lock recovery on
  claim, direct-provider attach heartbeat timers while the MCP process is alive,
  and broker-managed heartbeat timers for attached physical devices while the
  broker process is alive. `ccc devices doctor` now includes owner-scoped
  physical lab bench health checks that correlate attached Android/iOS records
  with lease locks and bounded host inventory diagnostics without starting
  devices or brokers.
- Destructive action policy gates are implemented in the device-lab MCP server
  before direct backend or broker routing. Calls that delete real AVD/simulator
  resources, erase/reset app or simulator state, uninstall apps, clear app
  data, restore/delete snapshots, force-delete devices, or change mobile
  network/system state must include `confirmDestructive=true`. Denials return
  a structured `destructive-action-confirmation-required` policy payload naming
  the required field and classified actions; read/status/screenshot/navigation
  tools remain ungated. Raw broker Appium requests that proxy uninstall,
  `pm clear`, or network/system shell changes use the same confirmation
  contract.
- Target status normalization is implemented across virtual devices, physical
  devices, X11 current display, Windows Sandbox, and macOS VM. Device list,
  inventory, status, attach, create, start, and stop responses that include a
  target now preserve backend-specific fields while adding a shared
  `targetStatus` object and top-level aliases for `targetKind`, `creatable`,
  `attachable`, `runtimeState`, `readiness`, `leaseState`, and `sessionState`.

## Completion audit status

`doc/common/DEVICE_LAB_PLAN_COMPLETION_AUDIT.md` records the current
requirement-by-requirement completion audit for this plan. As of the audit,
the broad device-lab MCP architecture, backend matrix, broker, Appium paths,
video recording, file policy, lab-mcp container VM contract, and guest
transport/status/session layers are implemented. The audit currently names no
remaining implementation items. The native plan goal should close only after
final verification proves the PLAN, source, tests, and audit still agree.

## Milestones

1. Foundation
   - Define lifecycle schema, owner ID, state store, and MCP tool shapes.
   - Add broker with fake backend for tests.

2. MCP integration
   - Register `device-lab` as CCC-managed MCP.
   - Verify normal CCC startup does not start any device process.
   - Retire the standalone generated `x11-display` MCP entry after exposing
     equivalent `display_*` tools from `device-lab`.

3. Android backend
   - Implement discovery, create, start, shell, screenshot, stop, delete.

4. iOS backend
   - Implement discovery, create, boot, install, launch, screenshot, shutdown,
     delete.

5. Windows Sandbox backend
   - Implement `.wsb` generation, start, stop, status, scoped folder transfer,
     and minimal guest helper.

6. macOS VM backend
   - Implement provider abstraction and one supported provider path.

7. Admin UX and cleanup
   - Add `ccc devices` commands, stale lock cleanup, owner-scoped prune, and
     explicit all-owner admin list/stop/prune.

8. Hardening
   - Add security review for folder mappings, network presets, port allocation,
     guest helper authentication, and cross-owner isolation.

9. X11 consolidation
   - Use `device-lab` `display_*` tools for current-display control.
   - Keep legacy cleanup logic that removes stale generated `x11-display`
     config tables during MCP config regeneration.

## Verification

1. Unit tests confirm MCP config is written without starting the broker.
2. Unit tests confirm owner A cannot list, stop, delete, or inspect owner B's
   devices.
3. Mocked backend tests cover create/start/status/stop/delete for every backend.
4. `ccc devices smoke` reports Android smoke PASS only when `adb version` and
   `emulator -list-avds` succeed; otherwise it reports SKIP or FAIL without
   starting an emulator.
5. `ccc devices smoke` reports iOS smoke PASS only when
   `xcrun simctl list -j` succeeds; otherwise it reports SKIP or FAIL without
   booting a simulator.
6. `ccc devices smoke` reports Windows Sandbox smoke PASS only when `wsb --help`
   succeeds; otherwise it reports SKIP or FAIL without opening a sandbox.
7. `ccc devices smoke` reports macOS VM smoke PASS only when an available
   provider command (`tart`, `vz`, or `utmctl`) responds to `--version`;
   otherwise it reports SKIP or FAIL without starting a VM.
8. `ccc devices admin list --all`, `ccc devices admin stop --all`, and
   `ccc devices admin prune` operate only through explicit admin subcommands;
   list is read-only, stop uses backend-safe cleanup semantics across owners,
   and prune removes stale stopped/detached resources without touching active
   resources.
9. X11 display tools remain available without creating a device definition and
   without starting a host broker.
