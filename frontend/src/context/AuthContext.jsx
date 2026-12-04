import { createContext, useState, useEffect, useContext } from 'react';
import { apiFetch } from '../utils';

const AuthContext = createContext();

const GUEST_KEY = 'printly_guest';

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem('token'));
  const [isGuest, setIsGuest] = useState(() => !localStorage.getItem('token') && sessionStorage.getItem(GUEST_KEY) === '1');
  const [loading, setLoading] = useState(true);

  const fetchMe = (activeToken) => {
    return apiFetch('/api/auth/me', {
      headers: { 'Authorization': `Bearer ${activeToken}` }
    })
      .then(res => {
        // BUG-11: Solo cerrar sesión si el servidor rechaza explícitamente el token (401/403)
        if (res.status === 401 || res.status === 403) {
          logout();
          return null;
        }
        if (!res.ok) throw new Error(`HTTP error ${res.status}`);
        return res.json();
      })
      .then(data => {
        if (data) setUser(data);
        return data;
      })
      .catch(err => {
        // Si es un error de red o timeout, preservamos la sesión local
        console.warn('Aviso de conectividad al verificar sesión:', err);
        return null;
      });
  };

  useEffect(() => {
    if (token) {
      localStorage.setItem('token', token);
      sessionStorage.removeItem(GUEST_KEY);
      setIsGuest(false);
      fetchMe(token).finally(() => {
        setLoading(false);
      });
    } else {
      setLoading(false);
    }
  }, [token]);

  const login = (newToken, userData = null) => {
    sessionStorage.removeItem(GUEST_KEY);
    setIsGuest(false);
    if (userData) setUser(userData);
    setToken(newToken);
  };

  const enterAsGuest = () => {
    setToken(null);
    setUser(null);
    localStorage.removeItem('token');
    sessionStorage.setItem(GUEST_KEY, '1');
    setIsGuest(true);
  };

  const exitGuest = () => {
    sessionStorage.removeItem(GUEST_KEY);
    setIsGuest(false);
  };

  const logout = () => {
    setToken(null);
    setUser(null);
    setIsGuest(false);
    localStorage.removeItem('token');
    sessionStorage.removeItem(GUEST_KEY);
  };

  const refreshUser = () => (token ? fetchMe(token) : Promise.resolve(null));

  return (
    <AuthContext.Provider value={{ user, token, isGuest, loading, login, logout, enterAsGuest, exitGuest, refreshUser, updateUser: setUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
