# Investigating Rapier bindings

Start with the smallest scene that answers the caller's question. Can Rapier already produce the needed value? Can the installed JavaScript package read it?

## Locate the gap

1. Check [the motion dependency](../../packages/motion/package.json), the lockfile and the version reported by the running package. Use the exact installed version to find the release commit, for example `npm view @dimforge/rapier2d-compat@0.21.0 gitHead`. The npm package and the Rust crates have separate version numbers.
2. Reproduce the behavior in a small world using the published package. Include a control that should work. Check the physical outcome separately from the reported data. A missing callback alone tells you very little about the solve.
3. At the matching [Rapier revision](https://github.com/dimforge/rapier), follow the value through the layers below. Check upstream's current branch and open PRs before starting a change.

| Where the value is available | What to do |
| --- | --- |
| Public JavaScript API | Use it. Check units, feature flags, subscriptions and when the value is valid. |
| JavaScript runtime with incorrect declarations | Correct the declarations upstream. A type assertion cannot create a missing export. |
| Generated WebAssembly exports only | Check the installed `dist/rapier_wasm2d.d.ts` and runtime. Expose the existing operation in `bindings/typescript/src.ts`. |
| Public Rust API only | Bind it in `bindings/typescript/src` and wrap it in `src.ts`. Build it into the same module that owns the live world. |
| Internal solver state only | Check where Rust computes, writes back and discards the value. Prove a native failure in Rust before changing the solver or event pipeline. |

If the solver lacks the phenomenon itself, decide which part belongs in Rapier and which is Candybar policy. A UI-specific interpretation such as pressure over a known patch area belongs with the caller that knows the area. Keep one simulation authoritative.

## Contribute and verify

- Read [Rapier's contribution guide](https://github.com/dimforge/rapier/blob/master/CONTRIBUTING.md). Reuse the [fork](https://github.com/brandon-fryslie/rapier) when available. Branch from current upstream in an isolated checkout. Keep native fixes and binding changes independently reviewable.
- Change the Rust and TypeScript sources. The [TypeScript build](https://github.com/dimforge/rapier/tree/master/bindings/typescript#building-packages-manually) generates the packages. For collections, prefer one traversal across the boundary. Make ownership explicit so callers can tell which results survive a step. Keep borrowed pointers inside their valid lifetime.
- Test at the failing layer and through the rebuilt package. For shared bindings exercise 2D and 3D, including the package variant Candybar uses. Compare the original and rebuilt scenes with identical initial conditions, inputs and timestep. For an observation-only change, check that motion stays the same while the missing measurements become available.
- Run formatting on clean sources before generating packages. Follow the [bindings CI workflow](https://github.com/dimforge/rapier/blob/master/.github/workflows/typescript-bindings.yml) for the full build. The compatibility tests import the **deterministic** builds. Test the ordinary 2D compatibility build separately for Candybar.
- In the upstream PR include the reproducer, the expected observation, the actual cause and the checks run. Keep Candybar on the official dependency unless a consumer requires the fix before release. If a temporary fork is needed, pin a reproducible build, link the upstream PR and switch back once the released package passes the same reproducer.

## Example — soft contact impulses

With `@dimforge/rapier2d-compat@0.21.0`, two soft grids bounced apart. The collision event fired, yet `contactPair()` yielded no manifolds and the force event queue stayed empty. A rigid pair in the same world produced a force event.

Two independent paths explained the result.

- **Reading the contacts.** Two soft surfaces use [soft contact slots](https://github.com/dimforge/rapier/blob/b716d375efc0201003f0cd9ef7168eee0b62c177/src/geometry/narrow_phase/soft_contacts/soft_contacts_types.rs#L375-L410). The JS manifold iterator has nothing to visit. Rust already exposes the normal, normal impulse and friction impulse.
- **Receiving force events.** The [event list](https://github.com/dimforge/rapier/blob/b716d375efc0201003f0cd9ef7168eee0b62c177/src/geometry/narrow_phase/solver_graph.rs) required a qualifying rigid solver manifold. Deformable surfaces use the soft solver, including when the other body is rigid.

[dimforge/rapier#1115](https://github.com/dimforge/rapier/pull/1115) separates the event fix from the `world.softContactImpulses(a, b)` binding. Check the installed release before using that method. The [Rust regression](https://github.com/dimforge/rapier/blob/8af797f87451c94c7a9b10cdfb21a0d7fa7f661b/crates/rapier2d/tests/soft_bodies.rs) isolates event selection. The [JS regression](https://github.com/dimforge/rapier/blob/8af797f87451c94c7a9b10cdfb21a0d7fa7f661b/bindings/typescript/rapier-compat/tests/World2d.test.ts) compares the sum of the normal impulses against `totalForceMagnitude() * dt` for the same pair and solve.

Use the physics interval in seconds. A rendered frame can contain several solves. Neither the contact count nor an impulse supplies a physical contact area.

## Using the temporary release

[`packages/motion/package.json`](../../packages/motion/package.json) pins [`@promptctl/rapier2d-compat`](https://www.npmjs.com/package/@promptctl/rapier2d-compat) under the existing Rapier import using an npm alias. The fork carries [dimforge/rapier#1115](https://github.com/dimforge/rapier/pull/1115) (soft contact force events and `world.softContactImpulses`), typed spring/rope and attachment ownership queries (`js-joint-ownership`), [dimforge/rapier#1120](https://github.com/dimforge/rapier/pull/1120) (`castShapeNonlinear`, `castColliderNonlinear` and omitted `PhysicsHooks` on `world.step(events)`), and solid oriented 2D polyline contact queries plus `collider.computeAabb()` (`js-oriented-polyline-contact`). The [fork’s workflow](https://github.com/brandon-fryslie/rapier/actions/workflows/promptctl-rapier.yml) tests the ordinary 2D package as well as the deterministic builds. Keep release metadata and automation on the fork’s default branch so the upstream PR contains only the Rapier changes.

For a new package, publish the tested tarball once before configuring trusted publishing. Rejecting the only staged version removed our placeholder. The registry later showed the placeholder again while the OIDC exchange still reported “package not found.” Verify the real version with a signed-out install and compare `npm view <package>@<version> dist.integrity` with the SHA-512 of the tested archive.

To switch back, replace the alias with the official version once both [#1115](https://github.com/dimforge/rapier/pull/1115) and [#1120](https://github.com/dimforge/rapier/pull/1120) ship upstream, then regenerate the lockfile. Verify that a deformable mesh hitting a rigid control emits force events in the ordinary 2D build, that `collider.castColliderNonlinear` dates a pure-rotation compound hit and `world.step(events)` solves `FILTER_CONTACT_PAIRS` colliders without hooks, and that the [elastic contact](../../test/unit/motion-elastic.test.ts) and [rigid contact](../../test/unit/motion-contact.test.ts) tests pass. Check the two-mesh impulse regression above before relying on the new binding.
