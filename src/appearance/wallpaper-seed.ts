export function isWallpaperSeed(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{1,3},\d{1,3},\d{1,3},\d{1,3}$/.test(value)) return false;
  const [h, s, accent, b] = value.split(",").map(Number);
  return h <= 359 && s <= 100 && accent <= 359 && b <= 100;
}
