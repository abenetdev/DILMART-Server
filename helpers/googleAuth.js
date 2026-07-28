/**
 * googleAuth.js
 * Wraps google-auth-library token verification.
 * The GOOGLE_CLIENT_ID env var must match the client ID used on the frontend.
 */

const { OAuth2Client } = require("google-auth-library");

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;

// Re-use a single client instance across requests
const client = new OAuth2Client(CLIENT_ID);

/**
 * Verifies a Google ID token issued to our client.
 *
 * @param {string} idToken  — the credential value from Google Identity Services
 * @returns {Promise<{googleId, name, email, picture, emailVerified}>}
 * @throws  if the token is invalid, expired, or issued for a different client
 */
async function verifyGoogleToken(idToken) {
  if (!CLIENT_ID) {
    throw new Error("GOOGLE_CLIENT_ID environment variable is not set");
  }

  const ticket = await client.verifyIdToken({
    idToken,
    audience: CLIENT_ID,   // rejects tokens not issued for our app
  });

  const payload = ticket.getPayload();

  // Sanity-check: email_verified must be true
  if (!payload.email_verified) {
    throw new Error("Google account email is not verified");
  }

  return {
    googleId:      payload.sub,              // stable, unique Google user ID
    name:          payload.name,
    email:         payload.email.toLowerCase().trim(),
    picture:       payload.picture || null,
    emailVerified: payload.email_verified,
  };
}

module.exports = { verifyGoogleToken };
