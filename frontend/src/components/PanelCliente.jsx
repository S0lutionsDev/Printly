import { useState, useEffect } from 'react';
import { apiFetch, formatOpcionElegida } from '../utils';
import { useAuth } from '../context/AuthContext';
import ClienteForm from './ClienteForm';
import ClienteConfirm from './ClienteConfirm';

function PanelCliente() {
  const { user, token, logout } = useAuth();
  const [pedidos, setPedidos] = useState([]);
  const [view, setView] = useState('list'); // list | new | confirm
  const [pedidoConfirmado, setPedidoConfirmado] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [loadingRepetir, setLoadingRepetir] = useState(null);
  const [filtroCliente, setFiltroCliente] = useState('activos'); // activos | todos

  const fetchPedidos = async () => {
    try {
      const res = await apiFetch('/api/pedidos/mis-pedidos', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      setPedidos(data);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    if (view === 'list') fetchPedidos();
  }, [view]);

  const handleRepetir = async (id) => {
    setErrorMsg(null);
    setLoadingRepetir(id);
    try {
      const res = await apiFetch(`/api/pedidos/${id}/repetir`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || 'Error al repetir el pedido');
      }
      setPedidoConfirmado(data);
      setView('confirm');
    } catch (e) {
      setErrorMsg(e.message);
      setTimeout(() => setErrorMsg(null), 5000);
    } finally {
      setLoadingRepetir(null);
    }
  };

  const fmt = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const estadoLabel = {
    recibido: 'Recibido',
    en_cola: 'En cola',
    imprimiendo: 'Imprimiendo',
    listo: 'Listo para retirar',
    entregado: 'Entregado',
    cancelado: 'Cancelado',
    expirado: 'Expirado'
  };

  if (view === 'new') {
    return (
      <div>
        <button className="btn" onClick={() => setView('list')} style={{ marginBottom: 16 }}>← Volver a mis pedidos</button>
        <ClienteForm onConfirm={(data) => {
          setPedidoConfirmado(data);
          setView('confirm');
        }} />
      </div>
    );
  }

  if (view === 'confirm') {
    return (
      <ClienteConfirm
        pedidoData={pedidoConfirmado}
        onNew={() => setView('list')}
        onVerSeguimiento={(token) => {
          window.location.href = `/seguimiento/${token}`;
        }}
      />
    );
  }

  return (
    <div id="panelCliente">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 20 }}>
        <h2 className="section" style={{ margin: 0 }}>Mis Pedidos</h2>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn primary" onClick={() => setView('new')}>+ Nuevo pedido</button>
          <button className="btn" onClick={logout}>Cerrar sesión</button>
        </div>
      </div>

      {errorMsg && (
        <div style={{ padding: 12, marginBottom: 16, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 13.5, border: '1px solid #FCA5A5' }}>
          ⚠️ {errorMsg}
        </div>
      )}

      <div className="form-card">
        <p style={{ marginTop: 0, marginBottom: 16, fontSize: 14, color: 'var(--text-dim)' }}>
          Hola <b>{user.nombre}</b>, este es tu historial de impresiones.
        </p>

        <div className="tabs" style={{ marginBottom: 16 }}>
          <button 
            className={filtroCliente === 'activos' ? 'active' : ''} 
            onClick={() => setFiltroCliente('activos')}
            style={{ fontSize: 12.5, padding: '5px 12px' }}
          >
            En curso ({pedidos.filter(p => ['recibido', 'en_cola', 'imprimiendo', 'listo'].includes(p.estado)).length})
          </button>
          <button 
            className={filtroCliente === 'todos' ? 'active' : ''} 
            onClick={() => setFiltroCliente('todos')}
            style={{ fontSize: 12.5, padding: '5px 12px' }}
          >
            Historial completo ({pedidos.length})
          </button>
        </div>

        {pedidos.length === 0 ? (
          <div className="empty">Aún no hiciste pedidos.</div>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {pedidos
              .filter(p => filtroCliente === 'todos' || ['recibido', 'en_cola', 'imprimiendo', 'listo'].includes(p.estado))
              .map(p => (
              <div key={p.id} style={{ padding: 16, border: '1px solid var(--line)', borderRadius: 6, background: '#fff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, alignItems: 'center' }}>
                  <strong style={{ fontFamily: 'monospace', fontSize: 14 }}>{p.codigo}</strong>
                  <span className={`stamp-badge st-${p.estado}`} style={{ fontSize: 9, padding: '2px 6px' }}>
                    {estadoLabel[p.estado] || p.estado}
                  </span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--text)', marginBottom: 4 }}>
                  <b>
                    {p.archivos && p.archivos.length > 0
                      ? `${p.archivos.length} ${p.archivos.length === 1 ? 'archivo' : 'archivos'}`
                      : (p.fileName || '1 archivo')}
                  </b> {p.desc && `— ${p.desc}`}
                </div>
                {p.archivos && p.archivos.length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)', margin: '4px 0 6px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {p.archivos.map((a, i) => (
                      <div key={i}>
                        • <b>{a.nombre}</b> ({a.paginas} pág. · {a.copias} cop. · {a.color ? 'Color' : 'B/N'})
                        {Array.isArray(a.opciones) && a.opciones.length > 0 && (
                          <span style={{ marginLeft: 6, color: 'var(--stamp, #B23A2E)', fontWeight: 500 }}>
                            [{a.opciones.map(formatOpcionElegida).join(' · ')}]
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="meta-row" style={{ marginTop: 6 }}>
                  <span>{p.copias} {p.copias === 1 ? 'juego' : 'juegos'}</span>
                  <span>{p.paginas} pág.</span>
                  <span>{p.color ? 'Color' : 'B/N'}</span>
                  <span>{p.tamano} {p.dobleFaz ? '· Doble faz' : ''}</span>
                  <span><b>{fmt(p.precio)}</b></span>
                  {p.estado_pago && p.estado_pago !== 'pago_en_local' && (
                    <span style={{
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '1px 7px',
                      borderRadius: 999,
                      background: p.estado_pago === 'aprobado' ? '#E8F5E9' : p.estado_pago === 'rechazado' ? '#FEE2E2' : '#E6F1FB',
                      color: p.estado_pago === 'aprobado' ? '#2E7D32' : p.estado_pago === 'rechazado' ? '#991B1B' : '#185FA5',
                    }}>
                      {p.estado_pago === 'aprobado'
                        ? '✓ Pago aprobado'
                        : p.estado_pago === 'comprobante_enviado'
                        ? '⏳ Comprobante enviado'
                        : p.estado_pago === 'rechazado'
                        ? '✕ Pago rechazado'
                        : `Transferir ${fmt(p.monto_a_transferir ?? p.precio)}`}
                    </span>
                  )}
                </div>
                <div style={{ marginTop: 12, borderTop: '1px dashed var(--line)', paddingTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    className="btn"
                    style={{ fontSize: 11, padding: '6px 10px' }}
                    onClick={() => handleRepetir(p.id)}
                    disabled={loadingRepetir === p.id}
                  >
                    {loadingRepetir === p.id ? 'Repitiendo...' : 'Repetir pedido'}
                  </button>
                  {(p.token_seguimiento || p.token) && (
                    <a
                      href={`/seguimiento/${p.token_seguimiento || p.token}`}
                      className="btn"
                      style={{ fontSize: 11, padding: '6px 10px', textDecoration: 'none' }}
                    >
                      {p.estado_pago === 'pendiente' || p.estado_pago === 'rechazado'
                        ? '💳 Subir comprobante / Ver estado'
                        : 'Ver estado en vivo'}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default PanelCliente;
