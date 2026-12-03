import { useEffect, useState } from 'react';

const CUENTA_VACIA = () => ({
  id: '',
  etiqueta: '',
  alias: '',
  cbu_cvu: '',
  titular: '',
  instrucciones: '',
  sucursal_id: '',
  activo: true,
  principal: false,
});

function CobrosEditor({ cobros, sucursales = [], saving = false, onSave }) {
  const [politica, setPolitica] = useState('solo_local');
  const [porcentaje, setPorcentaje] = useState(100);
  const [cuentas, setCuentas] = useState([]);

  useEffect(() => {
    if (!cobros) return;
    setPolitica(cobros.politica_pago || 'solo_local');
    setPorcentaje(cobros.porcentaje_sena ?? 100);
    setCuentas(
      Array.isArray(cobros.cuentas_cobro)
        ? cobros.cuentas_cobro.map((c) => ({
            ...CUENTA_VACIA(),
            ...c,
            sucursal_id: c.sucursal_id ?? '',
          }))
        : []
    );
  }, [cobros]);

  const agregarCuenta = () => {
    setCuentas((prev) => [
      ...prev,
      { ...CUENTA_VACIA(), principal: prev.length === 0 },
    ]);
  };

  const actualizarCuenta = (idx, campo, valor) => {
    setCuentas((prev) =>
      prev.map((c, i) => {
        if (campo === 'principal' && valor) {
          return { ...c, principal: i === idx };
        }
        return i === idx ? { ...c, [campo]: valor } : c;
      })
    );
  };

  const eliminarCuenta = (idx) => {
    setCuentas((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const cuentasPayload = cuentas.map((c) => ({
      id: c.id || undefined,
      etiqueta: c.etiqueta.trim(),
      alias: c.alias.trim(),
      cbu_cvu: (c.cbu_cvu || '').trim(),
      titular: (c.titular || '').trim(),
      instrucciones: (c.instrucciones || '').trim(),
      sucursal_id: c.sucursal_id === '' || c.sucursal_id === null ? null : Number(c.sucursal_id),
      activo: Boolean(c.activo),
      principal: Boolean(c.principal),
    }));
    onSave({
      politica_pago: politica,
      porcentaje_sena: Number(porcentaje) || 100,
      cuentas_cobro: cuentasPayload,
    });
  };

  return (
    <form onSubmit={handleSubmit}>
      <div className="grid2">
        <div className="field">
          <label>Modalidad de cobro al cliente</label>
          <select value={politica} onChange={(e) => setPolitica(e.target.value)}>
            <option value="solo_local">Solo pago presencial en el local</option>
            <option value="transferencia_opcional">Transferencia opcional (muestra monto y alias)</option>
            <option value="transferencia_obligatoria">Transferencia requerida (sube comprobante)</option>
          </select>
        </div>
        <div className="field">
          <label>Porcentaje a transferir (% del total)</label>
          <input
            type="number"
            min="10"
            max="100"
            step="5"
            value={porcentaje}
            onChange={(e) => setPorcentaje(e.target.value)}
            disabled={politica === 'solo_local'}
          />
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '12px 0 10px', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong style={{ fontSize: 13.5 }}>Cuentas y Alias bancarios / billeteras</strong>
          <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
            Podés cargar uno o varios alias (generales o por sucursal) para que el cliente elija y copie al confirmar el pedido.
          </div>
        </div>
        <button type="button" className="btn" style={{ fontSize: 12.5, padding: '6px 12px' }} onClick={agregarCuenta}>
          + Agregar alias
        </button>
      </div>

      {cuentas.length === 0 ? (
        <div style={{ padding: 16, background: 'var(--paper-dim, #EDE9DE)', borderRadius: 8, fontSize: 13, color: 'var(--text-dim)', marginBottom: 14, textAlign: 'center', border: '1px dashed var(--line)' }}>
          Sin alias cargados. Hacé clic en «+ Agregar alias» para sumar un CBU/CVU o alias de cobro.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 14 }}>
          {cuentas.map((c, idx) => (
            <div
              key={c.id || idx}
              style={{
                padding: 14,
                borderRadius: 8,
                border: '1px solid var(--line, #D8D2C2)',
                background: '#fff',
                opacity: c.activo ? 1 : 0.65,
              }}
            >
              <div className="grid2">
                <div className="field">
                  <label>Etiqueta / Banco o Billetera</label>
                  <input
                    type="text"
                    required
                    placeholder="Ej: Mercado Pago, Banco Nación"
                    value={c.etiqueta}
                    onChange={(e) => actualizarCuenta(idx, 'etiqueta', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Alias</label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    placeholder="Ej: grafica.centro.mp"
                    value={c.alias}
                    onChange={(e) => actualizarCuenta(idx, 'alias', e.target.value)}
                  />
                </div>
              </div>

              <div className="grid2">
                <div className="field">
                  <label>Titular</label>
                  <input
                    type="text"
                    placeholder="Nombre completo o razón social"
                    value={c.titular}
                    onChange={(e) => actualizarCuenta(idx, 'titular', e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>CBU / CVU (opcional)</label>
                  <input
                    type="text"
                    placeholder="22 dígitos"
                    value={c.cbu_cvu}
                    onChange={(e) => actualizarCuenta(idx, 'cbu_cvu', e.target.value)}
                  />
                </div>
              </div>

              <div className="grid2">
                <div className="field">
                  <label>Sucursal asignada</label>
                  <select
                    value={c.sucursal_id ?? ''}
                    onChange={(e) => actualizarCuenta(idx, 'sucursal_id', e.target.value)}
                  >
                    <option value="">Todas las sucursales</option>
                    {sucursales.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.nombre}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Instrucciones breves (opcional)</label>
                  <input
                    type="text"
                    placeholder="Ej: Enviar captura con número de pedido"
                    value={c.instrucciones}
                    onChange={(e) => actualizarCuenta(idx, 'instrucciones', e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', gap: 16, fontSize: 13 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(c.activo)}
                      onChange={(e) => actualizarCuenta(idx, 'activo', e.target.checked)}
                    />
                    <span>Activa</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="alias_principal"
                      checked={Boolean(c.principal)}
                      onChange={() => actualizarCuenta(idx, 'principal', true)}
                    />
                    <span>Principal</span>
                  </label>
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 12, padding: '4px 10px', color: '#991B1B', borderColor: '#FCA5A5' }}
                  onClick={() => eliminarCuenta(idx)}
                >
                  Eliminar
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <button type="submit" className="btn primary" disabled={saving} style={{ width: '100%' }}>
        {saving ? 'Guardando cobros...' : 'Guardar Configuración de Cobros y Alias'}
      </button>
    </form>
  );
}

export default CobrosEditor;
