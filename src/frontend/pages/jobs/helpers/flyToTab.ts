export function cardOf(jobId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`article.job[data-id="${jobId.replace(/["\\]/g, "\\$&")}"]`);
}
