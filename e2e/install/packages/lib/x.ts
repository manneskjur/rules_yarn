export const x: number = 1;

declare global {
  // A second copy of this file, reached at another path, would declare this
  // again, which TypeScript refuses.
  const rulesYarnDeclaredOnce: unique symbol;
}
