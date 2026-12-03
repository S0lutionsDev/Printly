import { useState } from 'react';
import { getTenantSubdomain, toLocalActivationUrl } from '../../utils';

function OperadoresEditor({
  operadores = [],
  maxOperadores = null,
  canEdit = true,
  subdominio = null,
  onCreate,
  onUpdate,
  onResetLink,
}) {
  const [nombre, setNombre] = useState('');
  const [apellido, setApellido] = useState('');
  const [email, setEmail] = useState('');
  const [rol, setRol] = useState('operador');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [ultimoEnlace, setUltimoEnlace] = useState(null);
  const [copiado, setCopiado] = useState(false);

  const activos = operadores.filter((o) => o.activo).length;

  const handleCrear = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await onCreate({
        nombre,
        apellido,
        email,
        rol,
        password: password.trim() || null,
      });
      if (res?.enlace_activacion) {
        setUltimoEnlace({
          email: res.operador?.email || email,
          enlace: toLocalActivationUrl(res.enlace_activacion, subdominio || getTenantSubdomain()),
        });
      }
      setNombre('');
      setApellido('');
      setEmail('');
      setPassword('');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async (u) => {
    const res = await onResetLink(u.id);
    if (res?.enlace_activacion) {
      setUltimoEnlace({
        email: res.email || u.email,
        enlace: toLocalActivationUrl(res.enlace_activacion, subdominio || getTenantSubdomain()),
      });
    }
  };

  const copiarEnlace = async () => {
    if (!ultimoEnlace?.enlace) return;
    try {
      await navigator.clipboard.writeText(ultimoEnlace.enlace);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      setCopiado(false);
    }
  };

  if (!canEdit) {
    return (
      <div style={{ padding: 16, borderRadius: 8, background: 'var(--paper-dim)', border: '1px solid var(--line)', fontSize: 13.5, color: 'var(--text-dim)' }}>
        La gestión de equipo y permisos administrativos está reservada para usuarios con rol <b>admin</b>.
      </div>
    );
  }

  return (
    <div>
      <div style={{ marginBottom: 12 }}>
        <strong style={{ fontSize: 14 }}>Equipo de operadores y administradores</strong>
        {maxOperadores !== null && (
          <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-dim)' }}>
            ({activos} activos de {maxOperadores} permitidos)
          </span>
        )}
      </div>

      {ultimoEnlace && (
        <div style={{ padding: 12, marginBottom: 14, borderRadius: 8, background: '#E6F1FB', border: '1px solid #93C5FD', color: '#1E3A8A', fontSize: 13 }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            Enlace de un solo uso para {ultimoEnlace.email} (válido 7 días):
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <code style={{ flex: 1, fontSize: 12, background: '#fff', padding: '5px 8px', borderRadius: 4, overflowWrap: 'anywhere' }}>
              {ultimoEnlace.enlace}
            </code>
            <button type="button" className="btn" style={{ fontSize: 12, padding: '4px 10px' }} onClick={copiarEnlace}>
              {copiado ? '✓ Copiado' : 'Copiar link'}
            </button>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
        {operadores.map((u) => (
          <div key={u.id} style={{ padding: 12, borderRadius: 8, border: '1px solid var(--line)', background: '#fff', opacity: u.activo ? 1 : 0.65, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                {u.nombre} {u.apellido}{' '}
                <span style={{ fontSize: 11, padding: '2px 7px', borderRadius: 999, background: u.rol === 'admin' ? '#FEF3C7' : '#E2E8F0', color: u.rol === 'admin' ? '#92400E' : '#334155', marginLeft: 4 }}>
                  {u.rol}
                </span>
                {u.pendiente_activacion && (
                  <span style={{ fontSize: 11, marginLeft: 6, color: '#185FA5' }}>· Pendiente activación</span>
                )}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{u.email}</div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 9px' }}
                onClick={() => handleReset(u)}
              >
                🔗 Link activación/reset
              </button>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 9px' }}
                onClick={() => onUpdate(u.id, { rol: u.rol === 'admin' ? 'operador' : 'admin' })}
              >
                {u.rol === 'admin' ? 'Pasar a operador' : 'Hacer admin'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 9px' }}
                onClick={() => onUpdate(u.id, { activo: !u.activo })}
              >
                {u.activo ? 'Desactivar' : 'Activar'}
              </button>
            </div>
          </div>
        ))}
      </div>

      <form onSubmit={handleCrear} style={{ padding: 14, borderRadius: 8, background: 'var(--paper-dim, #EDE9DE)', border: '1px solid var(--line)' }}>
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10 }}>Sumar integrante del equipo</div>
        <div className="grid2">
          <div className="field">
            <label>Nombre</label>
            <input required value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </div>
          <div className="field">
            <label>Apellido</label>
            <input value={apellido} onChange={(e) => setApellido(e.target.value)} />
          </div>
        </div>
        <div className="grid2">
          <div className="field">
            <label>Email</label>
            <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="equipo@tulocal.com" />
          </div>
          <div className="field">
            <label>Rol</label>
            <select value={rol} onChange={(e) => setRol(e.target.value)}>
              <option value="operador">Operador (cola y cobros)</option>
              <option value="admin">Administrador (equipo completo)</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label>Contraseña inicial (opcional — si la dejás vacía se genera enlace de activación)</label>
          <input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Mínimo 8 caracteres o dejar vacío" />
        </div>
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Creando integrante...' : '+ Invitar / Crear Integrante'}
        </button>
      </form>
    </div>
  );
}

export default OperadoresEditor;
