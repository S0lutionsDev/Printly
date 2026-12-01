import { useState } from 'react';
import { apiFetch } from '../../utils';

function ActivarCuenta({ token, onGoToLogin }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('form'); // form | ok | error
  const [msg, setMsg] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!token) {
      setStatus('error');
      setMsg('Enlace de activación inválido (token ausente).');
      return;
    }
    if (password.length < 8) {
      setMsg('La contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (password !== confirmPassword) {
      setMsg('Las contraseñas no coinciden.');
      return;
    }

    setLoading(true);
    setMsg('');
    try {
      const res = await apiFetch('/api/auth/activar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errorDetail = typeof data.detail === 'string' ? data.detail : 'No se pudo activar la cuenta.';
        throw new Error(errorDetail);
      }
      setStatus('ok');
      setMsg(data.message || 'Cuenta activada exitosamente.');
    } catch (err) {
      setMsg(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="form-card" style={{ maxWidth: 440, margin: '40px auto' }}>
      <h2 style={{ marginTop: 0, textAlign: 'center' }}>Activá tu cuenta de comercio</h2>
      <p style={{ fontSize: 14, color: 'var(--text-dim)', textAlign: 'center', marginBottom: 20 }}>
        Establecé tu contraseña para comenzar a gestionar tu local de impresión en Printly.
      </p>

      {status === 'ok' ? (
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 36, margin: '16px 0' }}>✅</div>
          <p style={{ color: 'var(--accent)', fontWeight: 500 }}>{msg}</p>
          <button className="btn primary" onClick={onGoToLogin} style={{ marginTop: 16 }}>
            Iniciar sesión
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {msg && (
            <div style={{ padding: 10, background: '#fee2e2', color: '#b91c1c', borderRadius: 6, fontSize: 13 }}>
              {msg}
            </div>
          )}

          <div>
            <label style={{ display: 'block', fontSize: 13, marginBottom: 4, fontWeight: 500 }}>
              Nueva contraseña
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mínimo 8 caracteres"
              required
              disabled={loading}
              style={{ width: '100%', boxSizing: 'border-box' }}
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 13, marginBottom: 4, fontWeight: 500 }}>
              Confirmar contraseña
            </label>
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repetí tu contraseña"
              required
              disabled={loading}
              style={{ width: '100%', boxSizing: 'border-box' }}
            />
          </div>

          <button type="submit" className="btn primary" disabled={loading} style={{ marginTop: 8 }}>
            {loading ? 'Activando...' : 'Fijar contraseña y activar'}
          </button>
        </form>
      )}
    </div>
  );
}

export default ActivarCuenta;

