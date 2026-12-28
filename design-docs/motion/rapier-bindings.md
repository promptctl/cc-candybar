# Investigating Rapier bindings

**Only expose functionality Rapier already provides upstream.** A binding gives JavaScript access to an existing native operation or result. Follow [the repository's Rapier policy](../../AGENTS.md#rapier) for the development fork and review standards. Do not open Rapier pull requests.

Start with the smallest scene that answers the caller's question. Can unmodified upstream Rapier already produce the needed result? Can the installed JavaScript package read it?

## Locate the gap

1. Check the consuming package's own manifest, lockfile and running version. The [existing motion manifest](../../packages/motion/package.json) describes that package alone. [CandyMotion v2](../motion-v2/README.md) resolves native dependencies independently. Use the actual package name and version behind the alias to find its `gitHead`. Trace that commit to its upstream base. The npm package and the Rust crates have separate version numbers.
2. Reproduce the behavior in a small world using the published package. Include a control that should work. Check the physical outcome separately from the reported data. A missing callback alone tells you very little about the solve.
3. Trace the call through TypeScript and WebAssembly to the exact [upstream Rapier](https://github.com/dimforge/rapier) operation or accessible data. Check its inputs, outputs, side effects and cost. Behavior found only in our fork does not establish upstream support.

| Where the value is available | What to do |
| --- | --- |
| Public JavaScript API | Use it. Check units, feature flags, subscriptions and when the value is valid. |
| JavaScript runtime with incorrect declarations | Correct the declarations in our fork. A type assertion cannot create a missing export. |
| Generated WebAssembly exports only | Check the installed `dist/rapier_wasm2d.d.ts` and runtime. Expose the existing operation in `bindings/typescript/src.ts`. |
| Public Rust API only | Bind it in `bindings/typescript/src` and wrap it in `src.ts`. Build it into the same module that owns the live world. |
| No upstream operation or accessible result | Stop the binding work. Report what is missing and consider existing APIs that could meet the caller's need. |

Keep the engine unchanged. This includes solver, event, collision, storage and lifecycle behavior. Code in `bindings/typescript/src` may translate arguments, handles and results across WebAssembly. A new collision algorithm, an extra query to synthesize missing data or a change to existing hook behavior exceeds that scope. Candybar-specific interpretation, such as pressure over a known UI patch area, belongs with the caller.

## Check a binding against upstream standards

- Follow the surrounding bindings and [upstream conventions](https://github.com/dimforge/rapier/blob/master/CONTRIBUTING.md). Keep the change usable outside Candybar. Match naming, types, units, coordinate frames, errors and ownership. Document when borrowed data expires.
- Preserve native indexing, pruning and early exits. Check what runs per call, pair and step, including on misses and for callers that never use the new binding. Avoid repeated traversals, temporary conversions and per-element WebAssembly calls when the native API supports bulk access.
- Exercise the rebuilt JavaScript package against the same native operation with the same inputs. Check the returned data and side effects. A read must leave the simulation unchanged. Test shared bindings in both 2D and 3D.
- Run formatting on clean sources before generating packages. Follow the [bindings CI workflow](https://github.com/dimforge/rapier/blob/master/.github/workflows/typescript-bindings.yml) for the full build. The compatibility tests import the **deterministic** builds. Test the ordinary 2D compatibility build separately for Candybar.
- When Candybar needs a change from the fork, pin a reproducible build and link the tested revision.

## Optional fluid build

The fluid study uses a specific compatibility release from [promptctl/rapier](https://github.com/promptctl/rapier). Its build instructions below apply to that release. The repository's Rapier policy still governs new binding work.

Use [the Salva compatibility build](https://github.com/promptctl/rapier/tree/fb8c666e793d120182dbfa4431bac3723becf019/bindings/typescript/salva) for the entire fluid scene. Two WASM modules cannot share Rapier handles. Keep the ordinary npm alias for other applications. The fluid workspace has its own lockfile and inherits the .10 bindings on the [unmodified engine](https://github.com/dimforge/rapier/tree/475caa3ff4646fd9a796b67d14116256f4962bc7).

Run `salva/build.sh` and `salva/test.sh` from `bindings/typescript` after installing the tools in the linked README. Check the printed reverse dependency tree for one local `rapier2d 0.36.1`. The test installs the packed tarball and compares the same free wall and water with native Rust before advancing the rigid world. The uncoupled wall keeps its velocity. Moving a wall away, removing it or reusing its slot must also leave the fluid free of its former samples.

Call `liquid.step()` before `world.step()` on the same clock. Salva already applies the reaction. The [Salva fork](https://github.com/promptctl/salva/compare/34eda88e...e9a83d85) retires orphaned boundaries before grid insertion and commits DFSPH advection to the fluid. Otherwise removing a fluid and adding another before the next step transfers the old velocity change to the new particles.

Save `world.takeSnapshot()` and `liquid.takeSnapshot()` at the same completed interval. Open the rigid world first, then call `FluidsPipeline.restoreSnapshot(restoredWorld, fluidBytes)`. Use the [same build](https://github.com/promptctl/rapier/releases/tag/salva-0.21.0-4) for both sides. Fluid handles are opaque bigint values. Neither the handle generation nor the next vacant slot can be recovered from visible particle arrays. The [tank study](../../docs/design/probes/salva/README.md) checks subsequent positions and velocities in fresh browser workers.

## Example — soft contact impulses

With `@dimforge/rapier2d-compat@0.21.0`, two soft grids bounced apart. The collision event fired, yet `contactPair()` yielded no manifolds and the force event queue stayed empty. A rigid pair in the same world produced a force event.

Two independent paths explained the result.

- **Reading the contacts.** Two soft surfaces use [soft contact slots](https://github.com/dimforge/rapier/blob/b716d375efc0201003f0cd9ef7168eee0b62c177/src/geometry/narrow_phase/soft_contacts/soft_contacts_types.rs#L375-L410). The JS manifold iterator has nothing to visit. Rust already exposes the normal, normal impulse and friction impulse.
- **Receiving force events.** The [event list](https://github.com/dimforge/rapier/blob/b716d375efc0201003f0cd9ef7168eee0b62c177/src/geometry/narrow_phase/solver_graph.rs) required a qualifying rigid solver manifold. Deformable surfaces use the soft solver, including when the other body is rigid.

Reading the existing impulse slots through `world.softContactImpulses(a, b)` fits the binding policy. Changing [which pairs emit force events](https://github.com/brandon-fryslie/rapier/blob/8af797f87451c94c7a9b10cdfb21a0d7fa7f661b/crates/rapier2d/tests/soft_bodies.rs) changes the engine. The fork historically did both. Only the read belongs in a binding.

Use the physics interval in seconds. A rendered frame can contain several solves. Neither the contact count nor an impulse supplies a physical contact area.

## Existing fork dependencies

These version details and application tests concern the existing motion package. Verify v2 against its own resolved dependency and independent tests.

[`packages/motion/package.json`](../../packages/motion/package.json) pins [`@promptctl/rapier2d-compat`](https://www.npmjs.com/package/@promptctl/rapier2d-compat) under the existing Rapier import using an npm alias. The fork exposes solved soft impulse data, retained particle forces, joint adjacency, motor settings and rebinding, body transforms and kinetic energy, shape mass properties, collider bounds and [Parry spatial queries](https://github.com/brandon-fryslie/rapier/tree/e1ca2d886a1df75c76251576053e548edcc0ee0d/bindings/typescript). The [fork’s workflow](https://github.com/brandon-fryslie/rapier/actions/workflows/promptctl-rapier.yml) tests the ordinary 2D package as well as the deterministic builds. Keep release metadata and automation on the fork’s default branch.

Rapier handles collision detection, timing and response. Motion reads solved impulses and detaches particle clamps before retiring a support. To observe surfaces between solves, including fixed pairs and edits before a step, use a standalone `Bvh` for the current pose. The world's broad phase describes the last step. A soft collider represents the boundary, so use `computeParticleAabb()` for bounds including folded cells and a filled native shape for contact queries. Release the index and filled shapes as soon as the query finishes.

Use the fitted cuboid or compound for mass properties. In this Parry version the 2D triangle mesh gives a unit square made from two triangles an inertia of 2/3 about its centre instead of 1/6 at unit density. The same mesh works for locating a fragment centre. A point projection reports the winning triangle in `subshape`. Build the mesh once per split in metres so the nearest point stays correct on a wide strip.

A joint setter can wake sleeping material even when the value is unchanged. Compare a live motor with the requested values at solver precision. Move the joint with `setBodies` before removing a replaced body. Removal destroys any joints still attached to it.

For a new package, publish the tested tarball once before configuring trusted publishing. Rejecting the only staged version removed our placeholder. The registry later showed the placeholder again while the OIDC exchange still reported “package not found.” Verify the real version with a signed-out install and compare `npm view <package>@<version> dist.integrity` with the SHA-512 of the tested archive.

Switch back when an official release supports the capabilities Candybar uses. Replace the alias with that version and regenerate the lockfile. Check that the ordinary 2D build exposes rigid–soft impulses through `world.contactPair`, can query current particle bounds and overlapping boxes before a step, and passes the [elastic contact](../../test/unit/motion-elastic.test.ts), [rigid contact](../../test/unit/motion-contact.test.ts) and [thermal](../../test/unit/motion-thermal.test.ts) tests. Check the two-mesh impulse regression above before relying on the new binding.
