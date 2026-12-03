import pool from '../config/db.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';

const JWT_SECRET = process.env.JWT_SECRET || 'freshbite_secret_key_123';
const resolveGoogleClientId = () =>
  (process.env.GOOGLE_CLIENT_ID || '').trim() || (process.env.VITE_GOOGLE_CLIENT_ID || '').trim();

export const register = async (req, res) => {
  const { name, email, password } = req.body || {};
  if ([name, email, password].some((value) => typeof value !== 'string')) {
    return res.status(400).json({ error: 'Name, email, and password are required.' });
  }
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanName || !cleanEmail || !password.trim()) {
    return res.status(400).json({ error: 'Name, email, and password are required.' });
  }
  if (cleanName.length > 100 || cleanEmail.length > 150) {
    return res.status(400).json({ error: 'Name or email is too long.' });
  }
  try {
    const [existing] = await pool.query('SELECT * FROM users WHERE email = ?', [cleanEmail]);
    if (existing.length > 0) {
      return res.status(400).json({ error: 'Email is already registered. Please log in instead.' });
    }
    // Public registration always creates customer accounts. Staff accounts use admin-only routes.
    const assignedRole = 'user';
    const hashedPassword = await bcrypt.hash(password, 10);
    const userId = `user-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    await pool.query('INSERT INTO users(id, name, email, password, role) VALUES(?,?,?,?,?)', [
      userId,
      cleanName,
      cleanEmail,
      hashedPassword,
      assignedRole,
    ]);
    const token = jwt.sign(
      { id: userId, name: cleanName, email: cleanEmail, role: assignedRole },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    res.status(201).json({ token, user: { id: userId, name: cleanName, email: cleanEmail, role: assignedRole } });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ error: 'Email is already registered. Please log in instead.' });
    }
    return res.status(500).json({ error: 'Unable to create your account right now. Please try again.' });
  }
};

export const login = async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password.trim()) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }
  const cleanEmail = email.trim().toLowerCase();
  if (cleanEmail.length > 150) {
    return res.status(400).json({ error: 'Email is too long.' });
  }
  try {
    const [users] = await pool.query('SELECT * FROM users WHERE email = ?', [cleanEmail]);
    if (users.length === 0) {
      return res.status(400).json({ error: 'Invalid email or password.' });
    }
    const user = users[0];
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid email or password.' });
    }
    const token = jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role }, JWT_SECRET, {
      expiresIn: '7d',
    });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  } catch (error) {
    return res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
  }
};

export const googleLogin = async (req, res) => {
  const { credential, access_token: accessToken } = req.body || {};
  if (!credential && !accessToken) {
    return res.status(400).json({ error: 'Google credential or access token is required.' });
  }

  const googleClientId = resolveGoogleClientId();
  if (!googleClientId) {
    return res.status(500).json({ error: 'Google OAuth Client ID is not configured on the server.' });
  }

  let googleProfile;
  try {
    // Resolve per request so startup-loaded dotenv values and deployed env vars are visible.
    const googleClient = new OAuth2Client(googleClientId);
    if (credential) {
      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: googleClientId,
      });
      googleProfile = ticket.getPayload();
    } else {
      const tokenInfo = await googleClient.getTokenInfo(accessToken);
      const tokenAudience = tokenInfo.aud || tokenInfo.audience;
      const authorizedParty = tokenInfo.azp;
      if (
        tokenAudience !== googleClientId
        || (authorizedParty && authorizedParty !== googleClientId)
      ) {
        return res.status(401).json({ error: 'Google access token audience does not match the configured OAuth Client ID.' });
      }
      const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!profileResponse.ok) {
        return res.status(401).json({ error: 'Google access token could not be verified.' });
      }
      googleProfile = await profileResponse.json();
    }
  } catch {
    return res.status(401).json({ error: 'Google authentication could not be verified. Check your OAuth configuration and try again.' });
  }

  const { name, email } = googleProfile || {};
  if (!googleProfile?.sub || typeof name !== 'string' || typeof email !== 'string') {
    return res.status(401).json({ error: 'Google account profile is incomplete.' });
  }
  if (googleProfile.email_verified !== true) {
    return res.status(401).json({ error: 'Google account does not have a verified email.' });
  }
  const cleanName = name.trim().slice(0, 100);
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanName) return res.status(401).json({ error: 'Google account profile is incomplete.' });
  if (cleanEmail.length > 150) return res.status(401).json({ error: 'Google account profile is incomplete.' });
  if (!cleanEmail) return res.status(401).json({ error: 'Google account profile is incomplete.' });

  try {
    let [users] = await pool.query('SELECT * FROM users WHERE email = ?', [cleanEmail]);
    let user = users[0];

    if (!user) {
      const assignedRole = 'user';
      const userId = `user-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
      const randomPassword = await bcrypt.hash(Math.random().toString(36), 10);

      try {
        await pool.query('INSERT INTO users(id, name, email, password, role) VALUES(?,?,?,?,?)', [
          userId,
          cleanName,
          cleanEmail,
          randomPassword,
          assignedRole,
        ]);
        user = { id: userId, name: cleanName, email: cleanEmail, role: assignedRole };
      } catch (insertError) {
        if (insertError.code !== 'ER_DUP_ENTRY') throw insertError;
        [users] = await pool.query('SELECT * FROM users WHERE email = ?', [cleanEmail]);
        user = users[0];
        if (!user) throw insertError;
      }
    }

    const token = jwt.sign(
      { id: user.id, name: user.name, email: user.email, role: user.role },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  } catch {
    return res.status(500).json({ error: 'Unable to complete Google sign-in right now. Please try again.' });
  }
};
