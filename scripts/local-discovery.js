// Used exclusively by the local dev server when --local-discovery is passed.
function localDiscoveryAccess(env, host, port) {
  if (env.NODE_ENV === "production" || env.AWS_LAMBDA_FUNCTION_NAME ||
      host !== "127.0.0.1" || !["localhost", "127.0.0.1", "::1"].includes(env.PGHOST || "localhost")) {
    throw new Error("Local discovery requires a loopback listener and local PostgreSQL in development.");
  }
  const hosts = new Set(["localhost:" + port, "127.0.0.1:" + port]);
  return req => {
    const h = req.headers;
    return req.socket.remoteAddress === "127.0.0.1" && hosts.has(h.host) &&
      h["sec-fetch-site"] === "same-origin" && (!h.origin || h.origin === "http://" + h.host) &&
      !Object.keys(h).some(key => key === "forwarded" || key.startsWith("x-forwarded-"));
  };
}
module.exports = { localDiscoveryAccess };
