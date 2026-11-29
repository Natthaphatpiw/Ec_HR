/** Allow a local dashboard destination only, after URL normalization. */
export function safeDashboardNext(value: unknown): string {
  if (typeof value !== "string" || value.length > 512 || !value.startsWith("/") || value.startsWith("//")) return "/dashboard";
  try {
    const url = new URL(value, "https://ec-aihr.invalid");
    if (url.origin !== "https://ec-aihr.invalid" || (url.pathname !== "/dashboard" && !url.pathname.startsWith("/dashboard/"))) return "/dashboard";
    return url.pathname + url.search;
  } catch { return "/dashboard"; }
}
