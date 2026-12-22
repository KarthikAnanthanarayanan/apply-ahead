
export function siteUrlFrom(configuredUrl: string | undefined): string | null {
  const trimmed = configuredUrl?.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  const url = new URL(trimmed);
  if (url.origin !== trimmed) throw new Error(`VITE_SITE_URL must be an origin such as https://example.com, got "${configuredUrl}"`);
  return trimmed;
}

// Allows search engines to look at website
export function robotsTxt(siteUrl: string | null): string {
  return ["User-agent: *", "Allow: /", ...(siteUrl ? [`Sitemap: ${siteUrl}/sitemap.xml`] : [])].join("\n") + "\n";
}

// Gives search engines the website's pages and siteUrl
export function sitemapXml(siteUrl: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    `  <url><loc>${siteUrl}/</loc><changefreq>daily</changefreq></url>`,
    "</urlset>",
    "",
  ].join("\n");
}

// Preview when adding a link (fix after deployment)
export function absoluteTags(siteUrl: string | null): string {
  if (!siteUrl) return "";
  return [
    `<link rel="canonical" href="${siteUrl}/" />`,
    `<meta property="og:url" content="${siteUrl}/" />`,
    `<meta property="og:image" content="${siteUrl}/og-image.png" />`,
    `<meta name="twitter:title" content="ApplyAhead: graduate jobs and internships in Australia, ranked for you" />`,
    `<meta name="twitter:description" content="Upload your resume and see Australian graduate jobs and internships ranked by how well they fit you." />`,
    `<meta name="twitter:image" content="${siteUrl}/og-image.png" />`,
  ].join("\n    ");
}
