/** 浏览器用于报告系统减少动态效果设置的媒体查询。 */
export const reducedMotionQuery = "(prefers-reduced-motion: reduce)"

/** True when the user's OS/browser requests reduced motion. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(reducedMotionQuery).matches
}

/** Downgrades "smooth" to "auto" when reduced motion is requested; other values pass through. */
export function resolveScrollBehavior(behavior?: ScrollBehavior): ScrollBehavior {
  return behavior === "smooth" && !prefersReducedMotion() ? "smooth" : "auto"
}
