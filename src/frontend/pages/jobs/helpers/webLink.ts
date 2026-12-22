export function webLink(url: string | null): string | null {
  const link = url?.trim() ?? "";
  return /^https?:\/\//i.test(link) ? link : null;
}
