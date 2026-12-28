import React, { createContext, useCallback, useMemo, useState } from 'react';

export const AuthContext = createContext();

const clearStoredAuth = () => {
  try {
    localStorage.removeItem('freshbite_user');
    localStorage.removeItem('freshbite_token');
  } catch {
    // State still clears when storage is unavailable.
  }
};

const readJwtPayload = (token) => {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const payload = JSON.parse(atob(padded));
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
};

const readStoredAuth = () => {
  try {
    const savedUser = localStorage.getItem('freshbite_user');
    const savedToken = localStorage.getItem('freshbite_token');
    if (!savedUser || !savedToken) {
      clearStoredAuth();
      return { user: null, token: '' };
    }

    const user = JSON.parse(savedUser);
    const payload = readJwtPayload(savedToken);
    if (!user || typeof user !== 'object' || !payload || payload.id !== user.id || payload.role !== user.role) {
      clearStoredAuth();
      return { user: null, token: '' };
    }

    return { user, token: savedToken };
  } catch {
    clearStoredAuth();
    return { user: null, token: '' };
  }
};

export const AuthProvider = ({ children }) => {
  const [storedAuth] = useState(readStoredAuth);
  const [user, setUser] = useState(storedAuth.user);
  const [token, setToken] = useState(storedAuth.token);

  const logoutUser = useCallback(() => {
    setUser(null);
    setToken('');
    clearStoredAuth();
  }, []);

  const loginUser = useCallback((userData, userToken) => {
    const payload = readJwtPayload(userToken);
    if (!userData || typeof userData !== 'object' || !payload || payload.id !== userData.id || payload.role !== userData.role) {
      logoutUser();
      return false;
    }
    setUser(userData);
    setToken(userToken);
    try {
      localStorage.setItem('freshbite_user', JSON.stringify(userData));
      localStorage.setItem('freshbite_token', userToken);
    } catch {
      logoutUser();
      return false;
    }
    return true;
  }, [logoutUser]);

  const handleAuthFailure = useCallback((response) => {
    if (response?.status === 401 || response?.status === 403) {
      logoutUser();
      return true;
    }
    return false;
  }, [logoutUser]);

  const value = useMemo(() => ({
    user,
    token,
    login: loginUser,
    logout: logoutUser,
    handleAuthFailure,
  }), [handleAuthFailure, loginUser, logoutUser, token, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
