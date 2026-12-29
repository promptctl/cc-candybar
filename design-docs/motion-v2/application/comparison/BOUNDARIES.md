# Which edge belongs to the glass?

[Order of work](../discovery/ORDER.md#level-1) · [Geometry choices](../discovery/REGISTER.md#shape-marks-and-construction) · [Geometry and correspondence](../../CORE.DESIGN.md#38-geometry-and-correspondence)

In a kinetic sign, a piece moves behind stained glass. A pin needs the nearest rim, a ray needs the point where it leaves glass, and a clipped pattern needs to know which pane supplied an edge. All three can give plausible answers on a solid rectangle. Put an opening in it and change only the order of its edges.

| Question | Blender | Unreal Engine | Houdini |
| --- | --- | --- | --- |
| [G06a · Which rim and how far?](#g06a-nearest-boundary-and-sign) | Proximity on outline edges gives one position and unsigned distance | A polygon with holes gives one nearest segment and a containment query | Primitive distance plus approximate XY winding |
| [G06b · Where does the ray leave?](#g06b-first-true-exit) | Raycast sees the first target surface | Segment intersections distinguish a point from an overlap | All hits can be kept or merged by tolerance |
| [G01 · Whose wall survives?](#g01-combine-regions-and-trace-their-edges) | Solid Boolean and an intersection edge selection | Direct 2D polygon list operations | Solid Boolean with source groups and seams |

**Evidence.** I ran Blender `bpy` 5.3.1 headlessly, reading evaluated mesh attributes and volumes. The linked Blender manuals describe the operations in 4.5 LTS and 5.0. Epic’s 5.8 and 5.9 references and SideFX’s Houdini 22.0 manuals are documentary evidence. The proposed combinations below are analytical checks. I ran the separate collision comparison against CandyMotion 0.1.0 with the 2D Rapier fork 0.21.0-promptctl.10. No timings are inferred from these probes.

**Shared fixture.** Pane A occupies the square [0,4]² with [1,3]² open in the middle. Use one local XY frame, one length unit per coordinate and identity object transforms. In Blender the outline consists of eight loose mesh edges. The solid is a box spanning z = −0.5 to 0.5 with the opening cut through it from z = −1 to 1. Every query is at z = 0. A projected screen distance or a scaled collision proxy would change the question.

## G06a Nearest boundary and sign

**Blender · measured.** I fed the outline to [Geometry Proximity in Edges mode](https://docs.blender.org/manual/en/5.0/modeling/geometry_nodes/geometry/sample/geometry_proximity.html) and stored Position, Distance and Is Valid on the probe points. The outer edge list ran from (0,0) along +x and counterclockwise. The hole ran from (1,1) along +y and clockwise. Reversing just the eight edge rows gave these results.

| Probe | First nearest point | After reversal | Distance in both | Coverage from the pane |
| --- | --- | --- | --- | --- |
| (0.75,2) | (1,2) | (1,2) | 0.25 | material |
| (1.25,2) | (1,2) | (1,2) | 0.25 | void |
| (4.25,2) | (4,2) | (4,2) | 0.25 | exterior |
| (1,2) | (1,2) | (1,2) | 0 | boundary |
| (0.5,2) | (0,2) | (1,2) | 0.5 | material |
| (2,2) | (1,2) | (2,1) | 1 | void |

Sampling empty group 1 with every edge in group 0 returned zero distance and Is Valid false. A valid point directly on the rim also reads zero. Using every edge of a triangulated pane would admit its diagonals into the search.

**Unreal · direct ingredients.** GeometryCore’s [TGeneralPolygon2](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/GeometryCore/TGeneralPolygon2?application_version=5.8) holds an outer loop and holes. The caller can check hole orientation and containment on insertion. `DistanceSquared` supplies a hole index, segment index and parameter. Test containment separately and take the square root to return lengths. A caller needing all ties can compare [segment distances and nearest points](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/GeometryCore/TSegment2?application_version=5.8) across every loop. That scan costs one projection per edge. Segment indices describe the queried polygon version.

**Houdini · composed, approximate sign.** In a SOP wrangle query the outline polylines with [xyzdist](https://www.sidefx.com/docs/houdini/vex/functions/xyzdist). It gives distance, primitive number and parametric coordinates for sampling that input. A maximum radius can prune the search. Primitive −1 means no candidate. Nonuniformly scaled packed primitives can give a different nearest point. For [windingnumber2d](https://www.sidefx.com/docs/houdini/vex/functions/windingnumber2d.html), orient holes opposite the outer loop so their windings cancel. The estimate depends on the accuracy setting. Reversing just the hole can turn zero into two. A direct threshold then fills the opening.

**Distinguishing check.** Use negative inside material, positive in either empty region and zero on the boundary for this comparison. The first three distances must be −0.25, +0.25, +0.25. At the hole centre preserve four distinct nearest points across reordering. At (1,1) there is one nearest point and two incident normals. [V2 coverage and boundary normals](../../../../packages/motion-v2/README.md#locate-material-in-a-flat-part) already distinguish the sides and corner directions. A pin author can choose among tied positions using the approach direction.

## G06b First true exit

**Measured intersections inside glass.** From (0.25,2) aim along +x. I used [V2 collision conversion](../../../../packages/motion-v2/README.md#use-an-outline-for-collision), origin (0,0), one metre per unit, identity pose and `shape.castRayAndGetNormal` with maximum distance 8 and `solid=false`. The compound reported 1.75 on the filled square and 0.25 on A. Both reported points are still `material` according to `locate`. The actual exits are **3.75** at x = 4 and **0.75** at x = 1. Internal edge correction during contact solving leaves this distinction intact.

**Blender · measured.** [Raycast](https://docs.blender.org/manual/en/4.5/modeling/geometry_nodes/geometry/sample/raycast.html) on the evaluated solid A, same direction and length, gave 0.75 and normal +x. Shortening the ray to 0.375 returned 0.375 with Is Hit false. From (2,2) in the hole it hit at distance 1 with normal −x. That is an entry. From (1,2) on the wall it hit at zero. The consumer needs a start-side rule before interpreting a hit as an exit.

**Unreal · composed.** For a finite ray in polygon coordinates, [TIntrSegment2Segment2](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/GeometryCore/TIntrSegment2Segment2?application_version=5.8) distinguishes empty, point and collinear interval results. Epic warns of shared-endpoint roundoff when converting to centre and extent. Sort candidate points along the ray and classify the intervening spans. For a 3D pane, [Geometry Script spatial queries](https://dev.epicgames.com/documentation/en-us/unreal-engine/geometry-scripting-reference-in-unreal-engine) instead let the caller build a mesh hierarchy, query many rays and rebuild in place after invalidation. The [nearest hit](https://dev.epicgames.com/documentation/unreal-engine/BlueprintAPI/GeometryScript/Spatial/FindNearestRayIntersectionwithMe-?lang=en-US) depends on the supplied mesh. A miss clears the hit flag.

**Houdini · composed.** [intersect_all](https://www.sidefx.com/docs/houdini/vex/functions/intersect_all.html) takes a geometry input, optional group, origin and displacement whose length limits travel. For this ray use (8,0,0). It returns a count, world hit positions and primitive and UVW arrays. Zero means a miss. The default ray tolerance of 0.01 can merge nearby hits in ray parameter space. Setting `ttol` to −1 retains them for classification, with storage proportional to hit count. The separate 3D tolerance still applies.

**Distinguishing check.** From (0.5,1.5) aim along (1,−1). Blender reported a hit at distance 0.70710677. The ray grazes (1,1) and continues in glass until **(2,0), distance 1.5√2**. Group coincident hits and compare occupancy on the open spans before and after each group. The first transition out of material gives the exit. Reorder or retriangulate the display. The exit and its material edge must survive. A shadow author can independently use the first entry from a light in the opening.

## G01 Combine regions and trace their edges

**Blender · measured solid operations.** Add box B covering [2,5] × [1.5,2.5] with A’s z span. After cutting A’s hole, I changed the second [Boolean modifier](https://docs.blender.org/manual/en/5.0/modeling/modifiers/generate/booleans.html) on A, using Exact for both modifiers. Signed mesh volumes rounded to **14 for union, 1 for intersection and 11 for A minus B**. Unit thickness makes those the planar areas. Exact handles coplanar overlap at extra cost. The separate [Mesh Boolean node](https://docs.blender.org/manual/en/5.0/modeling/geometry_nodes/mesh/operations/mesh_boolean.html) can select edges created at intersections. That selection alone gives no source interval for every surviving edge.

**Unreal · direct planar operations.** [Geometry Script polygon lists](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/GeometryScriptingCore/UGeometryScriptLibrary_PolygonLi-?application_version=5.8) carry polygons with holes. Combine both lists for union or pass separate lists for intersection and ordered difference. [Polygons Union](https://dev.epicgames.com/documentation/en-us/unreal-engine/BlueprintAPI/GeometryScript/PolygonList/PolygonsUnion) exposes Copy Input on Failure. A nonempty result alone cannot certify success. These signatures return polygon lists. Per-edge source correspondence remains unproved.

**Houdini · native solid evidence.** [Boolean 2.0](https://www.sidefx.com/docs/houdini/nodes/sop/boolean.html) classifies two solids, triangulates internally and can merge triangles back into polygons. Request primitive groups for A and B inside or outside the other and edge groups for A–B seams. Unique Points Along Seams keeps opposing attributes separate. Inconsistent winding and non-manifold edges can produce a warning and ambiguous coverage. Preserve source labels through the cook before consuming output groups. Reconstructing planar source intervals from those groups needs a separate check.

**Distinguishing check.** On A minus B, (3,1.25) still belongs to A’s hole wall. At (3.5,1.5) the newly exposed rim follows B’s lower edge with reversed material side. At (3,2) the old wall disappears in the difference, survives in the intersection and is internal to the union.

**Overlapping holes.** I replaced B with [0,4]² opened over [2,3.5] × [1,3]. The same Blender setup gave volumes 14, 11 and 1 respectively. By construction the union leaves the opening [2,3] × [1,3]. Its lower edge coincides with **both** original rims. At (2.5,1) measure along +x from each opening’s left corner. The fractions are 3/4 on A and 1/3 on the second pane. An arbitrary single source can pass every area check and switch ink when operands swap. The volumes establish coverage in aggregate. The two source fractions remain an independent test.

**Live use.** [V2 line cuts](../../../../packages/motion-v2/README.md#cut-along-a-line) already separate inherited fronts from exposed walls. A two-input conversion must also account for removed and coincident spans. Keep each source frame and covered interval with the accepted geometry. Leave ink priority to the sign author. Moving the piece behind unchanged glass changes the local query, while reshaping the opening invalidates the boundary itself. Measure these costs separately from initial construction. Retain an earlier answer across the change and check that a refused shape leaves the accepted rim and its provenance available headlessly.
