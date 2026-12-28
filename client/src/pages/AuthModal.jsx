import React, { useState, useContext, useEffect } from 'react';
import { useGoogleLogin } from '@react-oauth/google';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';

const GOOGLE_CLIENT_ID_CONFIGURED = Boolean((import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim());

export default function AuthModal({ isOpen, onClose, onAuthenticated }) {
  const [isRegister, setIsRegister] = useState(false);
  const [formData, setFormData] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const { login } = useContext(AuthContext);

  const resetForm = () => {
    setFormData({ name: '', email: '', password: '' });
    setError('');
    setIsSubmitting(false);
    setGoogleLoading(false);
  };

  useEffect(() => {
    if (isOpen) {
      resetForm();
    }
  }, [isOpen]);

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const [showPassword, setShowPassword] = useState(false);
  
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting || googleLoading) return;
    setError('');
    setIsSubmitting(true);
    const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login';
    const payload = {
      name: formData.name.trim(),
      email: formData.email.trim(),
      // Passwords are opaque credentials; preserve whitespace exactly as entered.
      password: formData.password,
    };
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await readJsonResponse(res);
      if (!res.ok) {
        throw new Error(data.error || 'Authentication failed');
      }
      login(data.user, data.token);
      onAuthenticated?.();
      handleClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGoogleSuccess = async (tokenResponse) => {
    try {
      if (typeof tokenResponse?.access_token !== 'string' || !tokenResponse.access_token.trim()) {
        throw new Error('Google did not return an access token. Please try again.');
      }
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: tokenResponse.access_token }),
      });
      const data = await readJsonResponse(res);
      if (!res.ok) {
        throw new Error(data.error || 'Google login failed');
      }
      login(data.user, data.token);
      onAuthenticated?.();
      handleClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setGoogleLoading(false);
    }
  };

  const startGoogleLogin = useGoogleLogin({
    scope: 'openid email profile',
    onSuccess: handleGoogleSuccess,
    onError: () => {
      setGoogleLoading(false);
      setError('Google Sign-In was unsuccessful.');
    },
    onNonOAuthError: () => {
      setGoogleLoading(false);
      setError('Google Sign-In could not be completed.');
    },
  });

  if (!isOpen) return null;

  return (
    <div className="auth-backdrop">
      <div className="auth-modal">
        <h3 className="auth-title">{isRegister ? 'Create Account' : 'Welcome Back'}</h3>

        {error && <div className="auth-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          {isRegister && (
            <div className="auth-form-group">
              <label className="auth-label">Name</label>
              <input
                type="text"
                required
                maxLength={100}
                placeholder="Your Full Name"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="auth-input"
              />
            </div>
          )}
          <div className="auth-form-group">
            <label className="auth-label">Email</label>
            <input
              type="email"
              required
              maxLength={150}
              placeholder="email@example.com"
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              className="auth-input"
            />
          </div>

          <div className="auth-form-group">
            <label className="auth-label">Password</label>
            <div className="password-input-wrapper">
              <input
                type={showPassword ? "text" : "password"}
                required
                placeholder=""
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="auth-input"
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <button type="submit" className="auth-btn-primary" disabled={isSubmitting || googleLoading}>
            {isSubmitting ? 'Please wait…' : isRegister ? 'Sign Up' : 'Log In'}
          </button>
        </form>

        <div className="auth-google">
          <button
            type="button"
            className="auth-btn-google"
            disabled={isSubmitting || googleLoading}
            onClick={() => {
              setError('');
              if (!GOOGLE_CLIENT_ID_CONFIGURED) {
                setError('Google sign-in is not configured. You can still use email and password.');
                return;
              }
              if (isSubmitting || googleLoading) return;
              setGoogleLoading(true);
              startGoogleLogin();
            }}
          >
            <svg aria-hidden="true" viewBox="0 0 48 48" focusable="false">
              <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.7c3.9-3.6 6-8.8 6-15Z" />
              <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.7-5.1c-1.8 1.2-4 1.9-6.8 1.9-5.2 0-9.6-3.5-11.2-8.2H5.9v5.2A20 20 0 0 0 24 44Z" />
              <path fill="#FBBC05" d="M12.8 27.8a12 12 0 0 1 0-7.6V15H5.9a20 20 0 0 0 0 18Z" />
              <path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 6 29.5 4 24 4A20 20 0 0 0 5.9 15l6.9 5.2C14.4 15.5 18.8 12 24 12Z" />
            </svg>
            {googleLoading ? 'Connecting to Google…' : 'Sign in with Google'}
          </button>
        </div>

        <button
          className="auth-btn-toggle"
          disabled={isSubmitting || googleLoading}
          onClick={() => {
            setIsRegister(!isRegister);
            resetForm();
          }}
        >
          {isRegister ? 'Already have an account? Log In' : "Don't have an account? Sign Up"}
        </button>

        <button className="auth-btn-cancel" onClick={handleClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
