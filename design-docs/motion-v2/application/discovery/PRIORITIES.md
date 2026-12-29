# Four systems and twelve missing fundamentals

[Full catalogue](README.md) · [Detailed register](REGISTER.md) · [Application cases](../CASES.md) · [Earlier evidence](../EVIDENCE.md)

**Selected for comparative research.** [Read the second-pass findings](../comparison/README.md). I ranked the systems by how many different applications they unlock and how directly they extend the [public v2 package](../../../../packages/motion-v2/README.md). Each row names an outcome an author should be able to request and a small test that would reveal whether it works. A capability can be missing from CandyMotion even when our Rapier fork already exposes the underlying operation.

## 1. Mechanical connections

The [Rapier assembly](../../../../packages/motion-v2/src/rigid.ts) already supports bodies, contacts and membership changes. [Off-centre loads and force couples](../../../../packages/motion-v2/example/rapier-couple.ts) already produce rotation. The missing step is controlling how two live bodies can move relative to each other.

| Capability | First proof |
| --- | --- |
| 1. Fixed attachment | Fasten a marked plate to a free carriage. Push the plate off-centre. Both bodies respond while preserving their relative position and angle. |
| 2. Hinge | Pin the same plate at one corner. Under the same push the pin points stay together while the plate turns relative to the carriage. |
| 3. Release | Disconnect the moving plate without a kick. Both bodies survive. The plate carries its current linear and angular velocity into free flight. |

This is my first pick. The same three operations give us a machine arm, a swinging sign and the deliberate release of a supported fragment. See [P01 and P02](REGISTER.md#what-matter-does) and [S1](../CASES.md#s--support-and-failure).

## 2. Material bonds and fracture

The [geometric cut](../../../../packages/motion-v2/src/cut.ts) gives us regions. The [fracture example](../../../../packages/motion-v2/example/fracture.ts) demonstrates one authored split and pin remapping. We still need to know which regions physically hold together as individual bonds fail.

| Capability | First proof |
| --- | --- |
| 1. Bond connectivity | Join two regions along two independent bonds. Remove either one and they still form one connected piece. Remove the last one and there are two pieces. |
| 2. Failure under load | Give one bond an authored breaking rule strictly above 10 N of applied tension. Test 9, 10 and 12 N. Only the last breaks it. A refused break followed by retry yields one failure. |
| 3. Physical separation | Break the last bond in a translating, spinning plate. Each new body starts with the velocity its centre had on the plate. Check total mass, linear and angular momentum, and the surviving mark. |

A cut determines material boundaries. A bond determines whether material across a boundary still holds together. This distinction supports both a fractured sheet and a failing mechanical link. See [P04, P11](REGISTER.md#what-matter-does) and [S2–S3](../CASES.md#s--support-and-failure).

## 3. Particle populations

The [wind example](../../../../packages/motion-v2/example/wind.ts) already applies a common law to dust and an ember selected from packed storage. The next need is a moving population whose members can come and go and interact with one another.

| Capability | First proof |
| --- | --- |
| 1. Individual membership | Emit three grains, remove the middle one and reuse its storage. The surviving grains keep their identities. The retired identity cannot address its replacement. |
| 2. Independent flight | Give two grains different launch velocities under the same acceleration. Check both trajectories at the same tick. Removing one leaves the other's trajectory unchanged. |
| 3. Local pair interaction | Bring two members from different populations within an authored interaction radius. Apply one equal and opposite impulse pair. A distant third grain is unaffected. Reverse storage order and obtain the same changes. |

These are the prerequisites I would choose for dust, sparks, seeds and granular motion. See [P06](REGISTER.md#what-matter-does), [F08 and F10](REGISTER.md#sampling-space-and-fields) and [the population cases](../CASES.md#p--populations-and-fields).

## 4. Spatial field sources

The [beam](../../../../packages/motion-v2/example/sunshine.ts) and [radiation pressure](../../../../packages/motion-v2/example/solar-pressure.ts) examples already sample intensity and deliver a load. I would next give authors three ways to control the influence itself. Light, air and magnetic fields each retain their own quantities and physical laws.

| Capability | First proof |
| --- | --- |
| 1. Position and aim | Fasten a directional source to a rotating arm. Two stationary probes on different bearings exchange which one lies in the beam as the arm turns. |
| 2. Spatial falloff and extent | For a point lamp with an authored inverse-square law, doubling distance gives a quarter of the normal irradiance. For a finite fan, cross its boundary and return while another probe stays inside. |
| 3. Combine compatible sources | Superpose two equal, opposing vector fields at a probe. Read zero with both active. Remove either source and recover the other's direction and magnitude. |

This gives lighting and magnetic pickup concrete starting points. The probes work with the view detached. A field reading, the material's response to it and a retained mechanical grip remain separate choices. See [L01 and L11](REGISTER.md#a-light-in-the-room), [M02 and M10](REGISTER.md#a-magnet-on-a-moving-crane) and [F04 and F09](REGISTER.md#sampling-space-and-fields).

## One scene that connects the choices

Hang a scored plate from a moving arm. Swing it through a beam, break one bond while the plate holds, then break the last bond and follow the marked piece. Release grains from the moving piece into a finite gust. Hide the view during the break and check the same physical readings when it returns. Each of the twelve choices can also be tested independently of this scene.
