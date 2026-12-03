import { useState } from 'react';
import { getApiUrl, apiFetch, formatOpcionElegida } from '../utils';

const ESTADO_LABEL = { 
  recibido: 'Recibido', 
  en_cola: 'En cola', 
  imprimiendo: 'Imprimiendo', 
  listo: 'Listo para retirar', 
  entregado: 'Entregado',
  cancelado: 'Cancelado',
  expirado: 'Expirado'
};

function Ticket({ pedido, onUpdateEstado, onUpdatePago, onOcultar }) {
  const fmt = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const d = new Date(pedido.creado);
  const timeStr = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const [abriendoComp, setAbriendoComp] = useState(false);
  const [rechazarAbierto, setRechazarAbierto] = useState(false);
  const [motivoRechazo, setMotivoRechazo] = useState('');
  const [guardandoPago, setGuardandoPago] = useState(false);

  const verComprobante = async () => {
    if (!pedido.tiene_comprobante || abriendoComp) return;
    setAbriendoComp(true);
    try {
      const res = await apiFetch(`/api/pedidos/${pedido.id}/comprobante`);
      if (!res.ok) throw new Error('No se pudo abrir el comprobante.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank');
      if (w) w.focus();
    } catch (err) {
      alert(err.message);
    } finally {
      setAbriendoComp(false);
    }
  };

  const handlePago = async (estadoPago, motivo = null) => {
    if (!onUpdatePago || guardandoPago) return;
    setGuardandoPago(true);
    try {
      await onUpdatePago(pedido.id, estadoPago, motivo);
      setRechazarAbierto(false);
      setMotivoRechazo('');
    } finally {
      setGuardandoPago(false);
    }
  };

  // Lista de archivos con soporte multi-archivo y compatibilidad con pedidos antiguos
  const [archivos, setArchivos] = useState(() => {
    if (pedido.archivos && pedido.archivos.length > 0) {
      return pedido.archivos;
    }
    if (pedido.fileId) {
      return [{
        id: pedido.fileId,
        nombre: pedido.fileName || 'documento.pdf',
        paginas: parseInt(pedido.paginas, 10) || 1,
        copias: parseInt(pedido.copias, 10) || 1,
        color: pedido.color,
        tamano: pedido.tamano || 'A4',
        dobleFaz: pedido.dobleFaz,
        subtotal: pedido.precio,
        impreso: false
      }];
    }
    return [];
  });

  const [imprimiendoTodos, setImprimiendoTodos] = useState(false);
  const [avisoSinImprimir, setAvisoSinImprimir] = useState(false);
  const [cambiandoEstado, setCambiandoEstado] = useState(false);

  const hasFiles = archivos.length > 0;
  const archivosPendientes = archivos.filter((a) => !a.impreso);
  const todosImpresos = hasFiles && archivosPendientes.length === 0;

  const intentarMarcarListo = () => {
    if (hasFiles && archivosPendientes.length > 0) {
      setAvisoSinImprimir(true);
      return;
    }
    setAvisoSinImprimir(false);
    onUpdateEstado(pedido.id, 'listo');
  };

  const previewArchivo = (archivo) => {
    if (!archivo.id) return;
    const url = getApiUrl(`/api/archivos/${archivo.id}?token=${pedido.token}`);
    window.open(url, '_blank');
  };

  const imprimirArchivo = async (archivo) => {
    if (!archivo.id) return;
    try {
      const fileUrl = getApiUrl(`/api/archivos/${archivo.id}?token=${pedido.token}`);
      const res = await apiFetch(fileUrl);
      if (!res.ok) throw new Error('No se pudo obtener el archivo para imprimir');
      
      const buffer = await res.arrayBuffer();
      const ext = archivo.nombre.toLowerCase().split('.').pop();
      let mime = 'application/pdf';
      if (ext === 'png') mime = 'image/png';
      else if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';

      const blob = new Blob([buffer], { type: mime });
      const blobUrl = URL.createObjectURL(blob);

      if (mime === 'application/pdf') {
        const w = window.open(blobUrl, '_blank');
        if (w) w.focus();
      } else {
        const frame = document.getElementById('printFrame');
        if (frame) {
          const doc = frame.contentDocument || frame.contentWindow.document;
          doc.open();
          doc.write(`
            <!DOCTYPE html>
            <html>
            <head>
              <title>${archivo.nombre}</title>
              <style>
                @page { size: auto; margin: 10mm; }
                html, body {
                  margin: 0; padding: 0; width: 100%; height: 100%;
                  display: flex; justify-content: center; align-items: center;
                }
                img {
                  max-width: 100%; max-height: 100%; width: auto; height: auto;
                  object-fit: contain; display: block; margin: auto;
                }
              </style>
            </head>
            <body>
              <img src="${blobUrl}" onload="window.focus(); window.print();" />
            </body>
            </html>
          `);
          doc.close();
        } else {
          const w = window.open(blobUrl, '_blank');
          if (w) w.focus();
        }
      }

      // Marcar como impreso en UI y persistir en backend si todavía no estaba impreso
      marcarImpresoLocal(archivo.id, true);
      if (!archivo.impreso) {
        apiFetch(`/api/pedidos/${pedido.id}/archivos/${archivo.id}/impreso`, {
          method: 'PATCH',
        }).catch(() => {});
      }

      // Transición automática al comenzar impresión
      if (pedido.estado === 'recibido' || pedido.estado === 'en_cola') {
        onUpdateEstado(pedido.id, 'imprimiendo');
      }
    } catch (err) {
      console.error('Error al imprimir archivo:', err);
      const url = getApiUrl(`/api/archivos/${archivo.id}?token=${pedido.token}`);
      window.open(url, '_blank');
    }
  };

  const imprimirLista = async (lista) => {
    if (!lista.length || imprimiendoTodos) return;
    setImprimiendoTodos(true);
    try {
      for (const a of lista) {
        await imprimirArchivo(a);
        await new Promise(r => setTimeout(r, 600));
      }
    } finally {
      setImprimiendoTodos(false);
    }
  };

  const imprimirTodos = () => imprimirLista(archivos);
  const imprimirPendientes = () => {
    setAvisoSinImprimir(false);
    return imprimirLista(archivosPendientes);
  };

  const marcarImpresoLocal = (archivoId, nuevoEstado) => {
    setArchivos(prev => prev.map(a => a.id === archivoId ? { ...a, impreso: nuevoEstado } : a));
  };

  const toggleImpreso = async (archivoId) => {
    try {
      const res = await apiFetch(`/api/pedidos/${pedido.id}/archivos/${archivoId}/impreso`, {
        method: 'PATCH'
      });
      if (res.ok) {
        const data = await res.json();
        marcarImpresoLocal(archivoId, data.impreso);
      }
    } catch (err) {
      console.error('Error al actualizar impreso:', err);
    }
  };

  return (
    <div className={`ticket ${pedido.estado === 'listo' ? 'ticket-ready' : ''}`}>
      <div className="ticket-head">
        <div>
          <div className="ticket-code">{pedido.codigo} · {timeStr}</div>
          <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <b>{pedido.nombre}</b>
            <span className={`badge-tipo badge-${pedido.tipo}`}>{pedido.tipo}</span>
            {pedido.contacto && (
              <span style={{ fontSize: 12, color: 'var(--text-dim)', background: '#F1F5F9', padding: '2px 6px', borderRadius: 4 }}>
                {pedido.contacto}
              </span>
            )}
          </div>
        </div>
        <span className={`stamp-badge st-${pedido.estado}`}>
          {ESTADO_LABEL[pedido.estado] || pedido.estado}
        </span>
      </div>

      <div className="ticket-body">
        {pedido.desc ? (
          <div style={{ marginBottom: 8, fontStyle: 'italic', color: 'var(--text)' }}>
            "{pedido.desc}"
            {(() => {
              const urlMatch = pedido.desc.match(/https?:\/\/[^\s)]+/);
              if (!urlMatch) return null;
              return (
                <div style={{ marginTop: 6, fontStyle: 'normal' }}>
                  <a
                    href={urlMatch[0]}
                    target="_blank"
                    rel="noreferrer"
                    className="btn"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, padding: '4px 10px', textDecoration: 'none' }}
                  >
                    🔗 Abrir enlace externo ↗
                  </a>
                </div>
              );
            })()}
          </div>
        ) : null}

        <div className="meta-row" style={{ marginBottom: 12 }}>
          <span><b>Total: {fmt(pedido.precio)}</b></span>
          <span>{archivos.length} {archivos.length === 1 ? 'archivo' : 'archivos'}</span>
          <span>{pedido.sucursal_nombre}</span>
        </div>

        {(pedido.tiene_comprobante || (pedido.politica_pago && pedido.politica_pago !== 'solo_local')) && (
          <div style={{
            padding: '10px 12px',
            marginBottom: 12,
            borderRadius: 8,
            background: pedido.estado_pago === 'aprobado' ? '#E8F5E9' : pedido.estado_pago === 'comprobante_enviado' ? '#EFF6FF' : pedido.estado_pago === 'rechazado' ? '#FEF2F2' : '#F8FAFC',
            border: pedido.estado_pago === 'comprobante_enviado' ? '1px solid #93C5FD' : '1px solid var(--line)',
            fontSize: 12.5,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div>
                <b>
                  {pedido.estado_pago === 'aprobado'
                    ? '✓ Pago verificado'
                    : pedido.estado_pago === 'comprobante_enviado'
                    ? '💳 Comprobante pendiente de revisión'
                    : pedido.estado_pago === 'rechazado'
                    ? '✕ Comprobante rechazado'
                    : '💳 Pago por transferencia pendiente'}
                </b>
                <span style={{ marginLeft: 8, color: 'var(--text-dim)' }}>
                  Transferir: {fmt(pedido.monto_a_transferir ?? pedido.precio)}
                  {pedido.alias_usado ? ` · Alias: ${pedido.alias_usado}` : ''}
                  {pedido.referencia_pago ? ` · Ref: ${pedido.referencia_pago}` : ''}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {pedido.tiene_comprobante && (
                  <button type="button" className="btn" style={{ fontSize: 11.5, padding: '4px 9px' }} onClick={verComprobante} disabled={abriendoComp}>
                    {abriendoComp ? 'Abriendo...' : '🧾 Ver comprobante'}
                  </button>
                )}
                {pedido.tiene_comprobante && pedido.estado_pago !== 'aprobado' && (
                  <button
                    type="button"
                    className="btn btn-listo"
                    style={{ fontSize: 11.5, padding: '4px 9px' }}
                    disabled={guardandoPago}
                    onClick={() => handlePago('aprobado')}
                  >
                    ✓ Aprobar pago
                  </button>
                )}
                {pedido.tiene_comprobante && pedido.estado_pago !== 'rechazado' && pedido.estado_pago !== 'aprobado' && (
                  <button
                    type="button"
                    className="btn"
                    style={{ fontSize: 11.5, padding: '4px 9px', color: '#991B1B', borderColor: '#FCA5A5', background: '#fff' }}
                    disabled={guardandoPago}
                    onClick={() => setRechazarAbierto((v) => !v)}
                  >
                    ✕ Rechazar
                  </button>
                )}
              </div>
            </div>

            {pedido.comprobante_metadata && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {pedido.comprobante_metadata.duplicado_de_codigo && (
                  <span style={{ background: '#FEF3C7', color: '#92400E', border: '1px solid #FCD34D', borderRadius: 4, padding: '2px 7px', fontWeight: 600 }}>
                    ⚠️ Posible comprobante duplicado (igual al pedido {pedido.comprobante_metadata.duplicado_de_codigo})
                  </span>
                )}
                {pedido.comprobante_metadata.monto_detectado_coincide && (
                  <span style={{ background: '#DCFCE7', color: '#166534', borderRadius: 4, padding: '2px 7px' }}>
                    ✓ Monto detectado en PDF
                  </span>
                )}
                {pedido.comprobante_metadata.alias_o_titular_detectado && (
                  <span style={{ background: '#DCFCE7', color: '#166534', borderRadius: 4, padding: '2px 7px' }}>
                    ✓ Coincide: {pedido.comprobante_metadata.alias_o_titular_detectado}
                  </span>
                )}
              </div>
            )}

            {pedido.motivo_rechazo_pago && (
              <div style={{ marginTop: 6, color: '#991B1B' }}>
                Motivo: {pedido.motivo_rechazo_pago}
              </div>
            )}

            {rechazarAbierto && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <input
                  type="text"
                  placeholder="Motivo del rechazo (ej: monto menor o comprobante ilegible)"
                  value={motivoRechazo}
                  onChange={(e) => setMotivoRechazo(e.target.value)}
                  style={{ flex: 1, fontSize: 12, padding: '5px 8px' }}
                />
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 12, padding: '4px 10px', background: '#991B1B', color: '#fff' }}
                  disabled={guardandoPago || !motivoRechazo.trim()}
                  onClick={() => handlePago('rechazado', motivoRechazo)}
                >
                  Confirmar
                </button>
              </div>
            )}
          </div>
        )}

        {/* Lista de archivos detallada */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, margin: '10px 0' }}>
          {archivos.map((a, idx) => (
            <div 
              key={a.id || idx}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '8px 12px',
                background: a.impreso ? 'var(--ok-bg, #E8F5E9)' : 'var(--paper-dim, #EDE9DE)',
                borderRadius: 6,
                fontSize: 13,
                border: a.impreso ? '1px solid #A5D6A7' : '1px solid var(--line, #D8D2C2)',
                transition: 'all 0.2s ease'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
                <input 
                  type="checkbox"
                  checked={Boolean(a.impreso)}
                  onChange={() => toggleImpreso(a.id)}
                  title={a.impreso ? 'Marcar como pendiente' : 'Marcar como impreso'}
                  style={{ cursor: 'pointer', width: 16, height: 16 }}
                />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, textDecoration: a.impreso ? 'line-through' : 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {a.nombre}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-dim)', marginTop: 2 }}>
                    {a.paginas} {a.paginas === 1 ? 'pág' : 'págs'} · {a.copias} {a.copias === 1 ? 'copia' : 'copias'} · {a.color ? 'Color' : 'B/N'} · {a.tamano} {a.dobleFaz ? '· Doble faz' : ''}
                    {a.subtotal ? ` · ${fmt(a.subtotal)}` : ''}
                  </div>
                  {Array.isArray(a.opciones) && a.opciones.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 5 }}>
                      {a.opciones.map((op, opIdx) => (
                        <span
                          key={op.id || opIdx}
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: '#fff',
                            border: '1px solid var(--stamp-dim, #E7C9C2)',
                            color: 'var(--stamp, #B23A2E)',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {formatOpcionElegida(op)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button
                  className="btn"
                  style={{ fontSize: 11, padding: '4px 8px' }}
                  onClick={() => previewArchivo(a)}
                  disabled={!a.id}
                  title="Vista previa"
                >
                  👁️
                </button>
                <button
                  className="btn stamp"
                  style={{ fontSize: 11, padding: '4px 8px' }}
                  onClick={() => imprimirArchivo(a)}
                  disabled={!a.id || pedido.estado === 'entregado'}
                  title="Imprimir este archivo"
                >
                  🖨️ Imprimir
                </button>
              </div>
            </div>
          ))}

          {!hasFiles && (
            <div style={{ fontSize: 13, color: '#9CA3AF', padding: '8px', background: 'var(--paper-dim)', borderRadius: 6 }}>
              Sin archivos disponibles (fueron purgados o no se adjuntaron).
            </div>
          )}
        </div>

        {/* Sugerencia de marcar como Listo si todos están impresos */}
        {todosImpresos && pedido.estado !== 'listo' && pedido.estado !== 'entregado' && (
          <div style={{
            margin: '8px 0',
            padding: '8px 12px',
            background: 'var(--ok-bg, #E8F5E9)',
            border: '1px solid #81C784',
            borderRadius: 6,
            fontSize: 13,
            color: '#1B5E20',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}>
            <span>✓ Todos los archivos están impresos</span>
            <button
              className="btn btn-listo"
              style={{ fontSize: 12, padding: '4px 10px' }}
              onClick={() => onUpdateEstado(pedido.id, 'listo')}
            >
              Marcar como Listo →
            </button>
          </div>
        )}
        {/* Confirmación si hay archivos sin imprimir al tocar Listo */}
        {avisoSinImprimir && archivosPendientes.length > 0 && pedido.estado !== 'listo' && pedido.estado !== 'entregado' && (
          <div style={{
            margin: '8px 0',
            padding: '10px 12px',
            background: '#FEF3C7',
            border: '1px solid #F59E0B',
            borderRadius: 8,
            fontSize: 13,
            color: '#92400E',
          }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              ⚠️ Faltan {archivosPendientes.length} {archivosPendientes.length === 1 ? 'archivo' : 'archivos'} por imprimir o tildar:
            </div>
            <div style={{ fontSize: 12, marginBottom: 8 }}>
              {archivosPendientes.map(a => a.nombre).join(', ')}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn stamp"
                style={{ fontSize: 12, padding: '4px 10px' }}
                disabled={imprimiendoTodos}
                onClick={imprimirPendientes}
              >
                🖨️ Imprimir pendientes
              </button>
              <button
                type="button"
                className="btn"
                disabled={cambiandoEstado}
                style={{ fontSize: 12, padding: '4px 10px', background: '#fff', borderColor: '#F59E0B', color: '#92400E' }}
                onClick={async () => {
                  setCambiandoEstado(true);
                  try {
                    const ok = await onUpdateEstado(pedido.id, 'listo');
                    if (ok !== false) setAvisoSinImprimir(false);
                  } finally {
                    setCambiandoEstado(false);
                  }
                }}
              >
                {cambiandoEstado ? 'Marcando...' : 'Marcar Listo igual'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 10px' }}
                onClick={() => setAvisoSinImprimir(false)}
              >
                Seguir en cola
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="ticket-actions">
        {archivos.length > 1 && (
          <button 
            className="btn stamp" 
            onClick={imprimirTodos}
            disabled={!hasFiles || imprimiendoTodos || pedido.estado === 'entregado'}
            title="Imprimir todos los archivos en serie"
          >
            {imprimiendoTodos ? 'Imprimiendo todos...' : '🖨️ Imprimir todos'}
          </button>
        )}

        {pedido.estado !== 'listo' && pedido.estado !== 'entregado' && pedido.estado !== 'cancelado' && (
          <>
            <button 
              className="btn btn-listo" 
              onClick={intentarMarcarListo}
              title={archivosPendientes.length > 0 ? `Faltan ${archivosPendientes.length} archivo(s) sin imprimir` : 'Marcar pedido como listo para retirar'}
            >
              ✓ Listo
            </button>
            <button 
              className="btn" 
              style={{ color: '#991B1B', borderColor: '#FCA5A5', background: '#FEF2F2' }}
              onClick={() => {
                if (window.confirm(`¿Seguro que querés cancelar el pedido ${pedido.codigo}?`)) {
                  onUpdateEstado(pedido.id, 'cancelado');
                }
              }}
              title="Cancelar este pedido"
            >
              ✕ Cancelar
            </button>
          </>
        )}

        {pedido.estado === 'listo' && (
          <>
            <button 
              className="btn btn-nolisto" 
              onClick={() => onUpdateEstado(pedido.id, 'imprimiendo')}
              title="Volver a poner en preparación"
            >
              ✕ No listo
            </button>
            <button 
              className="btn primary" 
              onClick={() => onUpdateEstado(pedido.id, 'entregado')}
              title="Marcar como entregado al cliente"
            >
              📦 Entregar
            </button>
            <button 
              className="btn" 
              style={{ color: '#991B1B', borderColor: '#FCA5A5', background: '#FEF2F2' }}
              onClick={() => {
                if (window.confirm(`¿Seguro que querés cancelar el pedido ${pedido.codigo}?`)) {
                  onUpdateEstado(pedido.id, 'cancelado');
                }
              }}
              title="Cancelar este pedido"
            >
              ✕ Cancelar
            </button>
          </>
        )}

        {pedido.estado === 'entregado' && (
          <button 
            className="btn btn-nolisto" 
            onClick={() => onUpdateEstado(pedido.id, 'listo')}
            title="Reabrir pedido a listo"
          >
            ↩ Reabrir
          </button>
        )}

        {pedido.estado === 'cancelado' && (
          <button 
            className="btn" 
            onClick={() => onUpdateEstado(pedido.id, 'recibido')}
            title="Reactivar pedido a recibido"
          >
            ↩ Reactivar
          </button>
        )}

        {onOcultar && (
          <button 
            className="btn" 
            style={{ fontSize: 11.5, color: 'var(--text-dim)', padding: '5px 8px', marginLeft: 'auto' }}
            onClick={() => onOcultar(pedido.id)}
            title="Ocultar de esta vista"
          >
            👁️‍🗨️ Ocultar
          </button>
        )}
      </div>
    </div>
  );
}

export default Ticket;
