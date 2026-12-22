// The cookie that keeps a person signed in (the refresh token).
//
// Apps live on sibling names of the dashboard (shop.<base> next to homeport.<base>, or <base> itself). For a browser those are
// the "same site", so SameSite does not keep them apart. Two things do:
//   - over HTTPS the cookie is called __Host-refreshToken: browsers refuse that name from any other host, so an app cannot
//     plant its own session in somebody's browser;
//   - sameSiteOnly refuses requests that use the cookie but come from a page on another host.

const NAME = 'refreshToken';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

const nameFor = (req) => (req.secure ? `__Host-${NAME}` : NAME);
// req.secure is true when the browser reached us over HTTPS (the tunnel/nginx say so: trust proxy). __Host- needs path "/".
const optionsFor = (req) => ({ httpOnly: true, secure: req.secure, sameSite: 'strict', path: req.secure ? '/' : '/auth' });

function set(req, res, token) { res.cookie(nameFor(req), token, { ...optionsFor(req), maxAge: MAX_AGE }); }
function clear(req, res) { res.clearCookie(nameFor(req), optionsFor(req)); }
function read(req) { return (req.cookies && req.cookies[nameFor(req)]) || null; }

function fromOtherSite(req) {
  const { origin } = req.headers;
  if (!origin) return false; // not a browser page (the CLI)
  if ((process.env.CORS_ORIGIN || 'http://localhost:3001,http://localhost:3000').split(',').includes(origin)) return false;
  try {
    const from = new URL(origin); const here = new URL(`${from.protocol}//${req.headers.host}`);
    // Apps are other ports of the same host when there is no domain. (A proxy may drop the port: then only the name can be compared.)
    return /:\d+$/.test(req.headers.host) ? from.host !== here.host : from.hostname !== here.hostname;
  } catch { return true; }
}

function sameSiteOnly(req, res, next) {
  if (fromOtherSite(req)) return res.status(403).json({ message: 'This request came from another site' });
  return next();
}

// Short-lived cookies that tie a sign-in at another site (GitHub, the central account) to this browser. Locked to our host over
// HTTPS like the session, or an app could plant its own and make somebody finish the app's sign-in.
const stateName = (req, name) => (req.secure ? `__Host-${name}` : name);
function setState(req, res, name, value, path) {
  res.cookie(stateName(req, name), value, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 10 * 60 * 1000, path: req.secure ? '/' : path });
}
function readState(req, name) { return (req.cookies && req.cookies[stateName(req, name)]) || undefined; }
function clearState(req, res, name, path) { res.clearCookie(stateName(req, name), { secure: req.secure, path: req.secure ? '/' : path }); }

module.exports = { setState, readState, clearState, set, clear, read, sameSiteOnly };
