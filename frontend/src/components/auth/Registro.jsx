import { useState } from 'react';
import { apiFetch } from '../../utils';
import { useAuth } from '../../context/AuthContext';

function Registro({ brandName = 'Printly', onSwitchLogin, onEnterGuest }) {
  const { enterAsGuest } = useAuth();
  const [form, setForm] = useState({ nombre: '', apellido: '', email: '', telefono: '', password: '' });
  const [msg, setMsg] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMsg(null);
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/registro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'Error en registro');
      setMsg({ type: 'ok', text: data.message });
      setForm({ nombre: '', apellido: '', email: '', telefono: '', password: '' });
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ maxWidth: 440, margin: '24px auto', padding: '0 8px' }}>
      <div
        style={{
          background: '#fff',
          border: '1px solid var(--line, #A7E0DB)',
          borderRadius: 16,
          padding: '28px 26px',
          boxShadow: '0 10px 30px rgba(42, 47, 99, 0.08)'
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: 18 }}>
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
            Crear cuenta
          </h2>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-dim, #3E6D9C)' }}>
            Guardá tus datos, repetí pedidos y seguí todo tu historial
          </p>
        </div>

        {msg && (
          <div
            style={{
              padding: '10px 12px',
              marginBottom: 14,
              background: msg.type === 'ok' ? '#E8F5E9' : '#FEE2E2',
              color: msg.type === 'ok' ? '#2E7D32' : '#991B1B',
              border: `1px solid ${msg.type === 'ok' ? '#A5D6A7' : '#FCA5A5'}`,
              borderRadius: 8,
              fontSize: 13
            }}
          >
            {msg.text}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="grid2">
            <div className="field">
              <label htmlFor="reg-nombre">Nombre</label>
              <input
                id="reg-nombre"
                required
                type="text"
                value={form.nombre}
                onChange={e => setForm({ ...form, nombre: e.target.value })}
                placeholder="Tu nombre"
              />
            </div>
            <div className="field">
              <label htmlFor="reg-apellido">Apellido</label>
              <input
                id="reg-apellido"
                required
                type="text"
                value={form.apellido}
                onChange={e => setForm({ ...form, apellido: e.target.value })}
                placeholder="Tu apellido"
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="reg-email">Email</label>
            <input
              id="reg-email"
              required
              type="email"
              value={form.email}
              onChange={e => setForm({ ...form, email: e.target.value })}
              placeholder="ejemplo@correo.com"
            />
          </div>
          <div className="field">
            <label htmlFor="reg-tel">Teléfono (opcional)</label>
            <input
              id="reg-tel"
              type="text"
              value={form.telefono}
              onChange={e => setForm({ ...form, telefono: e.target.value })}
              placeholder="Ej: 11 5555-0101"
            />
          </div>
          <div className="field">
            <label htmlFor="reg-pass">Contraseña (mín. 8 caracteres)</label>
            <input
              id="reg-pass"
              required
              minLength={8}
              type="password"
              value={form.password}
              onChange={e => setForm({ ...form, password: e.target.value })}
              placeholder="••••••••"
            />
          </div>
          <button
            type="submit"
            className="btn primary"
            disabled={loading}
            style={{ width: '100%', marginTop: 8, padding: '11px 16px', borderRadius: 10, fontSize: 14 }}
          >
            {loading ? 'Creando cuenta...' : 'Crear cuenta'}
          </button>
        </form>

        <div style={{ marginTop: 14, textAlign: 'center', fontSize: 13, color: 'var(--text-dim, #3E6D9C)' }}>
          ¿Ya tenés cuenta?{' '}
          <button
            type="button"
            onClick={onSwitchLogin}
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
            Iniciar sesión
          </button>
        </div>

        {onEnterGuest && (
          <div style={{ marginTop: 12, textAlign: 'center' }}>
            <button
              type="button"
              onClick={() => {
                enterAsGuest();
                onEnterGuest();
              }}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-dim, #3E6D9C)',
                fontSize: 12.5,
                cursor: 'pointer',
                textDecoration: 'underline'
              }}
            >
              O continuar como invitado para hacer un pedido rápido
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default Registro;
