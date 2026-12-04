import { useState } from 'react';
import { apiFetch } from '../../utils';
import { useAuth } from '../../context/AuthContext';

function Login({ brandName = 'Printly', onSwitchRegistro, onLoginSuccess, onEnterGuest }) {
  const { login, enterAsGuest } = useAuth();
  const [roleTab, setRoleTab] = useState('cliente'); // cliente | admin
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const formData = new URLSearchParams();
    formData.append('username', email);
    formData.append('password', password);

    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        let errMsg = 'Credenciales incorrectas o error al iniciar sesión';
        if (typeof data.detail === 'string') {
          errMsg = data.detail;
        } else if (Array.isArray(data.detail)) {
          errMsg = data.detail.map(d => d.msg || JSON.stringify(d)).join(', ');
        }
        throw new Error(errMsg);
      }

      const rol = data.usuario?.rol;
      if (roleTab === 'admin' && rol !== 'admin' && rol !== 'operador') {
        throw new Error('Esta cuenta no tiene permisos de administrador ni operador.');
      }

      login(data.access_token, data.usuario || null);
      if (onLoginSuccess) onLoginSuccess(data.usuario || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleGuest = () => {
    enterAsGuest();
    if (onEnterGuest) onEnterGuest();
  };

  return (
    <div style={{ maxWidth: 430, margin: '24px auto', padding: '0 8px' }}>
      <div
        style={{
          background: '#fff',
          border: '1px solid var(--line, #A7E0DB)',
          borderRadius: 16,
          padding: '28px 26px',
          boxShadow: '0 10px 30px rgba(42, 47, 99, 0.08)'
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: 20 }}>
          <div
            style={{
              display: 'inline-block',
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.06em',
              textTransform: 'uppercase',
              color: 'var(--text-dim, #3E6D9C)',
              background: 'var(--paper-dim, #E3F6F5)',
              padding: '4px 10px',
              borderRadius: 999,
              marginBottom: 8
            }}
          >
            {brandName}
          </div>
          <h2 style={{ margin: '0 0 4px', fontSize: 22, color: 'var(--ink, #2A2F63)' }}>
            Bienvenido
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-dim, #3E6D9C)' }}>
            {roleTab === 'cliente'
              ? 'Ingresá para ver tus pedidos e historial completo'
              : 'Acceso para administradores y operadores del local'}
          </p>
        </div>

        {/* Selector minimalista de perfil */}
        <div
          role="tablist"
          aria-label="Tipo de acceso"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 4,
            borderRadius: 10,
            background: 'var(--paper-dim, #E3F6F5)',
            border: '1px solid var(--line, #A7E0DB)',
            marginBottom: 18
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={roleTab === 'cliente'}
            onClick={() => { setRoleTab('cliente'); setError(null); }}
            style={{
              border: 'none',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              background: roleTab === 'cliente' ? '#fff' : 'transparent',
              color: roleTab === 'cliente' ? 'var(--ink, #2A2F63)' : 'var(--text-dim, #3E6D9C)',
              boxShadow: roleTab === 'cliente' ? '0 2px 6px rgba(42,47,99,0.08)' : 'none',
              transition: 'all 0.15s ease'
            }}
          >
            Usuario
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={roleTab === 'admin'}
            onClick={() => { setRoleTab('admin'); setError(null); }}
            style={{
              border: 'none',
              borderRadius: 8,
              padding: '8px 10px',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              background: roleTab === 'admin' ? '#fff' : 'transparent',
              color: roleTab === 'admin' ? 'var(--ink, #2A2F63)' : 'var(--text-dim, #3E6D9C)',
              boxShadow: roleTab === 'admin' ? '0 2px 6px rgba(42,47,99,0.08)' : 'none',
              transition: 'all 0.15s ease'
            }}
          >
            Admin
          </button>
        </div>

        {error && (
          <div style={{ padding: '10px 12px', marginBottom: 14, background: '#FEE2E2', color: '#991B1B', border: '1px solid #FCA5A5', borderRadius: 8, fontSize: 13 }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              required
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="ejemplo@correo.com"
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">Contraseña</label>
            <input
              id="login-password"
              required
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>
          <button
            type="submit"
            className="btn primary"
            disabled={loading}
            style={{ width: '100%', marginTop: 8, padding: '11px 16px', borderRadius: 10, fontSize: 14 }}
          >
            {loading
              ? 'Ingresando...'
              : roleTab === 'admin'
                ? 'Entrar al panel Admin'
                : 'Iniciar sesión'}
          </button>
        </form>

        {roleTab === 'cliente' && (
          <div style={{ marginTop: 14, textAlign: 'center', fontSize: 13, color: 'var(--text-dim, #3E6D9C)' }}>
            ¿Primera vez acá?{' '}
            <button
              type="button"
              onClick={onSwitchRegistro}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--ink, #2A2F63)',
                fontWeight: 700,
                cursor: 'pointer',
                textDecoration: 'underline',
                padding: 0,
                fontSize: 13
              }}
            >
              Crear cuenta
            </button>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '20px 0 14px' }}>
          <div style={{ flex: 1, height: 1, background: 'var(--line, #A7E0DB)' }} />
          <span style={{ fontSize: 11.5, color: 'var(--text-dim, #3E6D9C)', fontWeight: 600 }}>o</span>
          <div style={{ flex: 1, height: 1, background: 'var(--line, #A7E0DB)' }} />
        </div>

        <button
          type="button"
          onClick={handleGuest}
          style={{
            width: '100%',
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid var(--line, #A7E0DB)',
            background: 'var(--paper-dim, #E3F6F5)',
            color: 'var(--ink, #2A2F63)',
            fontWeight: 600,
            fontSize: 13.5,
            cursor: 'pointer'
          }}
        >
          Entrar como invitado
        </button>
        <p style={{ margin: '6px 0 0', textAlign: 'center', fontSize: 11.5, color: 'var(--text-dim, #3E6D9C)' }}>
          Solo para enviar un pedido rápido de impresión sin registrarte
        </p>
      </div>
    </div>
  );
}

export default Login;
