// Empty external catalog responses for tests that exercise only local D1 behavior.
// Tests for the adapters/proxy install their own explicit fixtures.
export function installEmptyOpenCatalogs(t) {
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return Response.json({ response: { docs: [] } });
    }
    if (url.hostname === "ccmixter.org" && url.pathname === "/api/query") {
      return Response.json([]);
    }
    if (url.hostname === "api.audius.co" && url.pathname === "/v1/tracks/search") {
      return Response.json({ data: [] });
    }
    if (url.hostname === "api.deezer.com") return Response.json({ data: [] });
    if (url.hostname === "itunes.apple.com") return Response.json({ results: [] });
    return previous(input, init);
  };
  t.after(() => { globalThis.fetch = previous; });
}
