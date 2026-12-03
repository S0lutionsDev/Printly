import { useState } from 'react';
import { saFetch } from './api';

function LoginSuperadmin({ onSuccess }) {
  const [paso, setPaso] = useState(1); // 1 | 2
  const [usarRecovery, setUsarRecovery] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [preauthToken, setPreauthToken] = useState('');
  const [codigo, setCodigo] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handlePaso1 = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await saFetch('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setPreauthToken(data.preauth_token);
      setPassword('');
      setPaso(2);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handlePaso2 = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = usarRecovery ? '/auth/recovery' : '/auth/totp';
      const payload = usarRecovery
        ? { preauth_token: preauthToken, codigo_recuperacion: codigo }
        : { preauth_token: preauthToken, codigo };
      const data = await saFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onSuccess(data.admin);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div className="form-card" style={{ width: '100%', maxWidth: 420 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
          <div style={{ width: 34, height: 34, borderRadius: 8, background: 'var(--stamp)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800 }}>
            SA
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>Panel Superadmin</h2>
            <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Acceso operativo de plataforma (2FA obligatorio)</div>
          </div>
        </div>

        {error && (
          <div style={{ padding: 10, marginBottom: 14, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 13 }}>
            ⚠️ {error}
          </div>
        )}

        {paso === 1 ? (
          <form onSubmit={handlePaso1}>
            <div className="field">
              <label>Email de operador</label>
              <input
                type="email"
                required
                autoFocus
                placeholder="ops@printly.ar"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Contraseña</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <button type="submit" className="btn primary" disabled={loading} style={{ width: '100%', marginTop: 8 }}>
              {loading ? 'Verificando...' : 'Continuar al código 2FA →'}
            </button>
          </form>
        ) : (
          <form onSubmit={handlePaso2}>
            <div style={{ padding: 10, marginBottom: 12, background: 'var(--paper-dim)', borderRadius: 6, fontSize: 12.5, color: 'var(--text)' }}>
              {usarRecovery
                ? 'Ingresá uno de tus códigos de recuperación de un solo uso.'
                : 'Ingresá el código TOTP de 6 dígitos de tu app autenticadora.'}
            </div>
            <div className="field">
              <label>{usarRecovery ? 'Código de recuperación' : 'Código TOTP (6 dígitos)'}</label>
              <input
                type="text"
                required
                autoFocus
                placeholder={usarRecovery ? 'XXXX-XXXX-XXXX-XXXX' : '000000'}
                value={codigo}
                onChange={(e) => setCodigo(e.target.value)}
                style={{ fontFamily: 'monospace', fontSize: 16, letterSpacing: '0.08em' }}
              />
            </div>
            <button type="submit" className="btn primary" disabled={loading} style={{ width: '100%', marginTop: 6 }}>
              {loading ? 'Validando...' : 'Ingresar al Panel'}
            </button>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12, fontSize: 12.5 }}>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => {
                  setUsarRecovery((v) => !v);
                  setCodigo('');
                  setError('');
                }}
              >
                {usarRecovery ? 'Usar código TOTP' : 'Usar código de recuperación'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => {
                  setPaso(1);
                  setPreauthToken('');
                  setCodigo('');
                  setError('');
                }}
              >
                ← Volver
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default LoginSuperadmin;
