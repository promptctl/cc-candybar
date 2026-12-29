# Light at a moving sign

[Related source experiments](FIELDS.md) · [Illumination in the register](../discovery/REGISTER.md#a-light-in-the-room) · [Prerequisite order](../discovery/ORDER.md)

**What changed when the sign got darker?** Tilt a varnished letter, put a thicker piece of stained glass in the beam, then flash a bright corner of one camera image. Measure the light arriving at the letter, the fraction it reflects and the brightness of a reference patch in each view. The three experiments leave different readings unchanged.

| Supplied problem | Blender | Unreal Engine | Houdini |
| --- | --- | --- | --- |
| [L05a · A coated spot](#l05a-a-coated-spot) | Mask the Principled coat | Layer two Substrate slabs | OpenPBR coat over the base |
| [L05b · Two path lengths](#l05b-two-path-lengths) | Absorption per distance | Calibrate transmittance at a reference depth | Beer absorption or a depth-independent tint |
| [L10 · Exposure in one view](#l10-exposure-in-one-view) | Compose a meter and gain with authored history | Automatic adaptation and persistent view state | Compose image statistics, feedback and tone mapping |

**Evidence.** I checked primary documentation on 29 December 2026. Direct Blender manual fetches returned HTTP 403. I checked indexed manual and API text, inspected the nodes in `bpy` 5.3.1 and ran three small headless experiments. Each used Cycles on one CPU thread, 4 × 4 pixels, one sample, denoising off and the first RGB pixel of a 32-bit linear OpenEXR. The orthographic camera looked down −Z from (0, 0, 5) over a width of 0.05 scene units. I evaluated the analytical controls separately in JavaScript.

Epic and SideFX references below cover Unreal Engine 5.9 and Houdini 22.0 unless marked otherwise. Those comparisons are documentary. No GPU cost or equivalence between renderers was measured.

## L05a A coated spot

**Question.** A printmaker varnishes one spot. Can a second author tilt the letter in a fixed beam and measure the change without knowing the printing process?

**Blender.** The [Principled BSDF coat in the 5.2 LTS manual](https://docs.blender.org/manual/en/latest/render/shader_nodes/shader/principled.html) takes a textured weight, roughness, index of refraction, tint and a coat normal. Use a mask attached to the printed material and compare weights zero and one over the same base. A smooth top can cover a rough print. Oblique paths also deepen a tinted coat, so use a neutral coat for the angle test. The [5.2 Fresnel node](https://docs.blender.org/manual/en/5.2/render/shader_nodes/input/fresnel.html) exposes a mixing weight for the shading ray. A camera ray and an incident beam need separate directions even when both happen to face the surface head-on.

**Unreal Engine.** In [Substrate operators and slab inputs](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine), Coverage Weight controls where the upper material applies. Vertical Layer places it over the print and lets thickness affect how much of the lower slab shows. A fully opaque top hides the print. A horizontal blend instead allocates surface area between alternatives. The IOR-to-F0 helper gives normal reflectance and F90 describes grazing response. Holding those endpoints fixed leaves the intermediate curve to the shading model. Check the compiled material when evaluating the comparison. Parameter blending can collapse slabs into one for cheaper lighting and lose distinct responses.

**Houdini.** [MtlX OpenPBR Surface](https://www.sidefx.com/docs/houdini/nodes/vop/mtlxopen_pbr_surface.html) gives the coat its own weight, roughness, absorption color, index and influence on base darkening. The lower-level [MtlX Dielectric BSDF](https://www.sidefx.com/docs/houdini/nodes/vop/mtlxdielectric_bsdf.html) explicitly combines a microfacet response with dielectric Fresnel. An author can place a reflective lobe over another surface. Index zero disables the Fresnel curve in that node. Reflection and transmission require the appropriate scattering mode. A constant weight can look right in a single pose even with angular response disabled.

**Numerical control.** Use a smooth air-to-dielectric interface over an ideal black absorber. Supply an unpolarized parallel beam measuring 8 W/m² on a plane perpendicular to its travel direction. Transform the marked point’s outward normal by the accepted rigid rotation. With both unit vectors in world space, take the cosine against the direction **toward** the source. The illuminated side receives [the projected irradiance](https://www.pbr-book.org/4ed/Radiometry%2C_Spectra%2C_and_Color/Radiometry). Multiply it once by [unpolarized Fresnel reflectance](https://www.pbr-book.org/4ed/Reflection_Models/Specular_Reflection_and_Transmission) at relative index 1.5. Record reflected power per unit letter area across outgoing directions. A camera may miss the reflection entirely.

| Incidence from the normal | Incident on letter, W/m² | Reflected fraction | Reflected, W/m² | Constant fraction of 0.04, W/m² |
| --- | ---: | ---: | ---: | ---: |
| 0° | 8 | 0.04 | 0.32 | 0.32 |
| 60° | 4 | 0.08918671 | 0.35674685 | 0.16 |

**Measured in Blender.** I fed the Fresnel factor at index 1.5 to an emission shader at unit strength on a 2 × 2 × 0.02 box centered at the origin. Rotating the box around Y from 0° to 60° gave **0.040000003 and 0.089186750**. This places the probe ray along the hypothetical beam. It isolates the fraction. The projected power and the complete coated print are separate predictions.

Remove the coat from the same black spot and it reflects zero at both angles. The untreated neighbor stays black throughout. Moving only the camera leaves the incident and reflected readings unchanged. Translate the letter across the uniform beam and the treatment follows the material point. These controls distinguish a screen mask, a fixed gloss multiplier and a measurement taken from the camera. One sampled point needs its own material and orientation. The renderer may evaluate many lighting directions for a picture. None of the shader references establishes a headless radiometer.

## L05b Two path lengths

**Question.** A glazier has the same stain in two panes. How much reaches a meter behind each? Supply the actual length inside the material. At normal incidence this equals the pane thickness. A slanted internal ray can travel farther. Finding or refracting that ray is a different operation.

**Blender.** [Volume Coefficients in 5.3](https://docs.blender.org/manual/en/5.3/render/shader_nodes/shader/volume_coefficients.html) accepts per-channel absorption per unit distance. Connect its result to the material’s volume input, with separate scatter and emission coefficients zero. Choose one scene distance unit per metre for the comparison. The manual relates the older Volume Absorption inputs by `coefficient = (1 − color) × density`. Entering the desired transmitted fraction as color would generally produce a different fraction at the reference distance. Keep the surface unchanged as the interior distance changes.

**Unreal Engine.** [Substrate layer thickness and transmittance](https://dev.epicgames.com/documentation/en-us/unreal-engine/overview-of-substrate-materials-in-unreal-engine) describe a Transmittance-To-MeanFreePath helper. Give it the desired color at normal incidence and a reference thickness in centimetres. Keep the resulting per-channel mean free path fixed and vary the top slab thickness in Vertical Layer. Changing both thickness inputs in lockstep recalibrates the material on every trial. The bottom layer has an implicit 0.01 cm thickness. The mean free path can include scattering as well as absorption. A translucent render alone cannot establish the absorbed amount.

**Houdini.** [OpenPBR transmission](https://www.sidefx.com/docs/houdini/nodes/vop/mtlxopen_pbr_surface.html) takes the color reached at the specified Transmission Depth. A zero **reference depth** switches to an artistic tint. A zero **distance traveled** in a calibrated absorber transmits everything. [Karma Volume](https://www.sidefx.com/docs/houdini/nodes/vop/kma_volume.html) exposes absorption directly in m⁻¹ per component. For a patterned pane check [Karma XPU’s MaterialX limitations](https://www.sidefx.com/docs/houdini/solaris/karma_xpu.html) before relying on a shader mix to blend absorption properties. Test two separately specified paths first.

**Numerical control.** Take one spectral band just inside a fixed entrance surface. Use 8 W/m² and a homogeneous absorbing medium with coefficient `a = ln(2) / 0.01` m⁻¹. For [Beer’s law](https://www.pbr-book.org/4ed/Volume_Scattering/Transmittance), the fraction surviving distance `d` metres is `exp(−a d)`. Exclude interface losses, scattering and emission from this measurement.

| Path | Surviving fraction | Transmitted, W/m² | Absorbed, W/m² |
| --- | ---: | ---: | ---: |
| 0 cm | 1 | 8 | 0 |
| 1 cm | 0.5 | 4 | 4 |
| 2 cm | 0.25 | 2 | 6 |

A fixed half-opacity overlay passes the 1 cm test. It predicts 4 at 2 cm. Two successive 1 cm paths with no intervening surface give 2. Repeat with three independent bands each starting at 8 and coefficients `(0, a, 2a)`. The meter reads `(8, 4, 2)` then `(8, 2, 0.5)`. This catches a neutral darkening applied after display conversion. Reuse the same calculation for a liquid sample. Each band needs a coefficient and one supplied length, with no history or volume traversal. Reject negative distance before replacing a live reading. An absent length gives no measurement.

**Measured in Blender.** I kept the 2 × 2 face perpendicular to the ray, disconnected the surface shader and used Volume Coefficients with the three rates above. A unit white world supplied the input. For box depths 0.01 and 0.02 scene units the linear RGB fractions were **(1, 0.50000858, 0.25000858)** and **(1, 0.25000033, 0.06250016)**. These test channel attenuation. Converting a camera’s RGB reading to calibrated W/m² would need additional information.

## L10 Exposure in one view

**Question.** Two views of a resting sign show the same gray patch. A bright insert appears in the corner of one image for a second. Can the viewer still see its effect after it disappears?

**Blender.** In the 5.3 compositor, [Levels](https://docs.blender.org/manual/en/5.3/compositing/types/utilities/levels.html) can supply a channel mean. [Exposure](https://docs.blender.org/manual/en/5.3/compositing/types/color/adjust/exposure.html) takes a scalar and an image. The [display settings API](https://docs.blender.org/api/main/bpy.types.ColorManagedViewSettings.html) defines a stop as a factor of two before the display transform. Split the linear input, meter the chosen crop and drive one branch. Averaging the current image supplies no earlier value. The author would retain the gain and elapsed time for that branch and avoid applying the correction again in shared scene settings. Automatic independent adaptation remains unverified here.

**Unreal Engine.** [Auto Exposure](https://dev.epicgames.com/documentation/en-us/unreal-engine/auto-exposure-in-unreal-engine) supplies native adaptation. Basic downsamples to average log luminance. Histogram offers finer control using 64 bins. An image-space mask weights the meter. The target follows the measured luminance and the actual value moves toward it with separate speeds in stops per second, switching from linear to exponential near the target. Pre-exposure can scale scene color with the prior frame’s exposure before storage. A raw pixel there can already contain history. The [5.8 persistent view state API](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/FSceneViewStateInterface?application_version=5.8) exposes the last adaptation exposure and a destruction operation. Test the lifetime of each view state explicitly when switching cameras.

**Houdini.** In Copernicus, convert the linear image to [Mono](https://www.sidefx.com/docs/houdini/nodes/cop/mono.html) with weights for its actual color space. [Statistics](https://www.sidefx.com/docs/houdini/nodes/cop/statistics.html) averages selected pixels. An active map selects values above 0.5, so a graded Unreal weighting mask would behave differently. Feed the result into a separate [simulation block](https://www.sidefx.com/docs/houdini/nodes/cop/block_end.html) per adapting view, retain a scalar gain and apply it before the [Tone Map curve](https://www.sidefx.com/docs/houdini/nodes/cop/tonemap.html). This is an authored composition. Reset clears the block cache. Without caching, a later frame can require cooking from the start. Live Simulation runs independently of the timeline and provides no deterministic replay guarantee.

**Numerical control.** Choose a local metering patch in view A. Its linear value rises from 0.2 to 0.8 for one presentation second. Aim for gain in stops `log₂(0.2 / metered value)`. Start at zero. Move at most two stops per second toward lower gain and one toward higher gain, stopping exactly at the target. View B sees only the steady 0.2 patch and stays at zero stops. Multiply a separate constant 0.2 reference by `2^gain` before tone mapping. This bounded linear adaptation is a test policy. Unreal’s exponential approach would give a different trace.

| Presentation time | A gain, stops | A reference | B reference | Physical meter behind 1 cm, W/m² |
| --- | ---: | ---: | ---: | ---: |
| Before insert | 0 | 0.2 | 0.2 | 4 |
| Insert removed at 1 s | −2 | 0.05 | 0.2 | 4 |
| 2 s | −1 | 0.1 | 0.2 | 4 |
| 3 s | 0 | 0.2 | 0.2 | 4 |

A stateless adjustment jumps straight to 0.2 at removal. Shared gain dims B. With the insert outside A’s metering patch both stay at 0.2. Split the first recovery second into 0.25 and 0.75 s or draw once at its end. Both give 0.1 when the presenter receives the same timed changes. No image processing can recover an unseen flash from a later dark image alone. Here the host supplies the two change instants even if paints are skipped.

**Measured in Blender.** A uniform emissive patch of 0.2 fed the compositor’s Exposure node through Render Layers. Supplying −2, −1 and 0 stops gave **0.050000001, 0.100000001 and 0.200000003**. The gain sequence came from outside Blender. This checks the image operation alone.

## Putting the three readings together

Use the [accepted printed mark](../../../../packages/motion-v2/README.md#follow-a-printed-mark-through-two-landings) on moving pieces behind stained glass. Put the pane between the supplied beam and the pieces. Put a meter just downstream, facing the beam. For the 1 cm path it reads 4 W/m². Tilt the coated mark to 60° and its incident reading becomes 2 W/m². The reflected amount is about 0.178373 W/m². Move the pane only into a camera’s sightline in a separate trial. The meter then reads 8. This distinction requires specifying which path contains glass.

The delivered [light and force example](../../../../packages/motion-v2/README.md#add-an-interaction-to-a-live-world) demonstrates a supplied sample and a mechanical consequence. These trials need only observations. Keep the beam prescribed, the two material calculations independent of cameras and the exposure state local to each presenter. A refused pose or path edit leaves the previous meter reading in place. Replace it once on acceptance. Compare the same accepted motion and meter samples headlessly, with both views and with irregular paints. At rest let only A request paints until recovery ends. Destroying A cancels its work and discards its history. A fresh view starts at zero stops. No change to a presentation gain should create a physical tick or a load. This follows the [approved separation of geometry, views and state](../../CORE.DESIGN.md#38-geometry-and-correspondence).
