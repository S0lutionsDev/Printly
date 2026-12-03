import { useState } from 'react';

function SucursalesEditor({ sucursales = [], maxSucursales = null, onCreate, onUpdate }) {
  const [nombre, setNombre] = useState('');
  const [direccion, setDireccion] = useState('');
  const [horario, setHorario] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [saving, setSaving] = useState(false);

  const [editId, setEditId] = useState(null);
  const [editData, setEditData] = useState({});

  const activas = sucursales.filter((s) => s.activa).length;

  const handleCrear = async (e) => {
    e.preventDefault();
    if (!nombre.trim()) return;
    setSaving(true);
    try {
      await onCreate({ nombre, direccion, horario, whatsapp });
      setNombre('');
      setDireccion('');
      setHorario('');
      setWhatsapp('');
    } finally {
      setSaving(false);
    }
  };

  const iniciarEdicion = (s) => {
    setEditId(s.id);
    setEditData({
      nombre: s.nombre || '',
      direccion: s.direccion || '',
      horario: s.horario || '',
      whatsapp: s.whatsapp || '',
    });
  };

  const guardarEdicion = async (id) => {
    setSaving(true);
    try {
      await onUpdate(id, editData);
      setEditId(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong style={{ fontSize: 14 }}>Sucursales del negocio</strong>
          {maxSucursales !== null && (
            <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--text-dim)' }}>
              ({activas} activas de {maxSucursales} permitidas)
            </span>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 18 }}>
        {sucursales.map((s) => (
          <div key={s.id} style={{ padding: 12, borderRadius: 8, border: '1px solid var(--line)', background: '#fff', opacity: s.activa ? 1 : 0.65 }}>
            {editId === s.id ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="grid2">
                  <input value={editData.nombre} onChange={(e) => setEditData({ ...editData, nombre: e.target.value })} placeholder="Nombre" />
                  <input value={editData.direccion} onChange={(e) => setEditData({ ...editData, direccion: e.target.value })} placeholder="Dirección" />
                </div>
                <div className="grid2">
                  <input value={editData.horario} onChange={(e) => setEditData({ ...editData, horario: e.target.value })} placeholder="Horario" />
                  <input value={editData.whatsapp} onChange={(e) => setEditData({ ...editData, whatsapp: e.target.value })} placeholder="WhatsApp" />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn primary" style={{ fontSize: 12, padding: '5px 12px' }} disabled={saving} onClick={() => guardarEdicion(s.id)}>
                    Guardar
                  </button>
                  <button type="button" className="btn" style={{ fontSize: 12, padding: '5px 12px' }} onClick={() => setEditId(null)}>
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                    {s.nombre} {!s.activa && <span style={{ fontSize: 11, color: '#991B1B' }}>(Inactiva)</span>}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                    {[s.direccion, s.horario, s.whatsapp ? `WA: ${s.whatsapp}` : null].filter(Boolean).join(' · ') || 'Sin dirección cargada'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => iniciarEdicion(s)}>
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 12, padding: '4px 10px' }}
                    onClick={() => onUpdate(s.id, { activa: !s.activa })}
                  >
                    {s.activa ? 'Desactivar' : 'Activar'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      <form onSubmit={handleCrear} style={{ padding: 14, borderRadius: 8, background: 'var(--paper-dim, #EDE9DE)', border: '1px solid var(--line)' }}>
        <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10 }}>Agregar nueva sucursal</div>
        <div className="grid2">
          <div className="field">
            <label>Nombre</label>
            <input required value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Ej: Sucursal Facultad" />
          </div>
          <div className="field">
            <label>Dirección</label>
            <input value={direccion} onChange={(e) => setDireccion(e.target.value)} placeholder="Av. Córdoba 2100" />
          </div>
        </div>
        <div className="grid2">
          <div className="field">
            <label>Horario (opcional)</label>
            <input value={horario} onChange={(e) => setHorario(e.target.value)} placeholder="Lun a Vie 8 a 20" />
          </div>
          <div className="field">
            <label>WhatsApp sucursal (opcional)</label>
            <input value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="+54 9 11..." />
          </div>
        </div>
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? 'Creando...' : '+ Crear Sucursal'}
        </button>
      </form>
    </div>
  );
}

export default SucursalesEditor;
