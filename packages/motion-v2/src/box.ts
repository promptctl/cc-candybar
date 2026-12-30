// [LAW:one-source-of-truth] Both the translating geometry query and the
// native collider consume these half-extents in metres.
export interface BoxDimensions {
  readonly halfWidth: number;
  readonly halfHeight: number;
}

export interface BoxShape extends BoxDimensions {
  readonly kind: "box";
}

export function halfExtents({ halfWidth, halfHeight }: BoxDimensions) {
  if (
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(halfHeight) ||
    halfWidth <= 0 ||
    halfHeight <= 0
  )
    throw RangeError("expected positive finite box half-extents");
  return [halfWidth, halfHeight] as const;
}
