/**
 * The conversion install for a test whose visitors ARRIVE through a
 * LiveVariant link. The redirect hands the visitor's identity to the
 * destination in the URL; the tag keeps it for the tab, so a later page
 * on the same site can credit the right visitor. A bare /px image
 * cannot: with no id on it the server has nobody to credit, and it
 * answers with the same 200 gif either way.
 */
export function conversionTag(serverUrl: string): string {
  return `<script defer src="${serverUrl}/sdk.js"></script>`;
}

/** Goes on the page that means "converted", next to the tag. */
export const CONVERSION_CALL =
  `<script>\n` +
  `  window.addEventListener("load", function () {\n` +
  `    if (window.livevariant) window.livevariant.sdk.trackConversion();\n` +
  `  });\n` +
  `</script>`;
