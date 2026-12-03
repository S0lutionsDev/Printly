import { useEffect, useState } from 'react';
import { apiFetch, getApiUrl } from '../utils';

const PAGO_BADGE = {
  pendiente: { label: 'Pendiente de transferencia', bg: '#FEF3C7', color: '#92400E', border: '#FCD34D' },
  comprobante_enviado: { label: 'Comprobante enviado · En verificación', bg: '#E6F1FB', color: '#185FA5', border: '#93C5FD' },
  aprobado: { label: 'Pago verificado y aprobado', bg: '#E8F5E9', color: '#2E7D32', border: '#86EFAC' },
  rechazado: { label: 'Comprobante rechazado · Reenviar', bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5' },
  pago_en_local: { label: 'Pago presencial al retirar', bg: '#EDEBE4', color: '#5F5E5A', border: '#D8D2C2' },
};

function PagoTransferenciaBox({ pedido, token, onUpdated }) {
  const cuentas = Array.isArray(pedido?.cuentas_cobro) ? pedido.cuentas_cobro : [];
  const politica = pedido?.politica_pago || 'solo_local';
  const estadoPago = pedido?.estado_pago || 'pendiente';
  const tok = token || pedido?.token_seguimiento || pedido?.token;

  const [cuentaSel, setCuentaSel] = useState(cuentas[0]?.alias || '');
  const [referencia, setReferencia] = useState('');
  const [archivo, setArchivo] = useState(null);
  const [copiadoTexto, setCopiadoTexto] = useState('');
  const [subiendo, setSubiendo] = useState(false);
  const [errMsg, setErrMsg] = useState('');
  const [okMsg, setOkMsg] = useState('');

  useEffect(() => {
    if (!cuentaSel && cuentas.length > 0) {
      setCuentaSel(cuentas[0].alias);
    }
  }, [cuentas, cuentaSel]);

  if (!pedido) return null;
  if (politica === 'solo_local' && estadoPago === 'pago_en_local') {
    return (
      <div style={{
        margin: '14px auto',
        padding: '10px 14px',
        background: 'var(--paper, #f9fafb)',
        border: '1px solid var(--line, #e5e7eb)',
        borderRadius: 8,
        fontSize: 13,
        color: 'var(--text-dim)',
        textAlign: 'center',
      }}>
        💵 Este pedido se abona presencialmente al retirar en el local.
      </div>
    );
  }

  const fmt = (n) => '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const monto = pedido.monto_a_transferir ?? pedido.precio_estimado ?? 0;
  const pctSena = pedido.porcentaje_sena || 100;
  const badge = PAGO_BADGE[estadoPago] || PAGO_BADGE.pendiente;
  const bloqueado = estadoPago === 'aprobado' || ['cancelado', 'expirado'].includes(pedido.estado);

  const copiar = async (valor, etiqueta) => {
    try {
      await navigator.clipboard.writeText(valor);
      setCopiadoTexto(etiqueta);
      setTimeout(() => setCopiadoTexto(''), 2000);
    } catch {
      setCopiadoTexto('');
    }
  };

  const handleSubir = async (e) => {
    e.preventDefault();
    if (!archivo || !tok) {
      setErrMsg('Seleccioná la imagen o PDF de tu comprobante.');
      return;
    }
    setErrMsg('');
    setOkMsg('');
    setSubiendo(true);
    try {
      const fd = new FormData();
      fd.append('comprobante', archivo);
      fd.append('alias_usado', cuentaSel || '');
      fd.append('referencia_pago', referencia.trim());
      const res = await apiFetch(`/api/pedidos/seguimiento/${tok}/comprobante`, {
        method: 'POST',
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || 'No se pudo subir el comprobante.');
      }
      setArchivo(null);
      setReferencia('');
      setOkMsg(data.message || 'Comprobante enviado correctamente.');
      if (onUpdated) onUpdated(data);
    } catch (err) {
      setErrMsg(err.message);
    } finally {
      setSubiendo(false);
    }
  };

  const waRaw = (pedido.sucursal_whatsapp || pedido.whatsapp_contacto || '').replace(/\D/g, '');
  const waHref = waRaw
    ? `https://wa.me/${waRaw}?text=${encodeURIComponent(`Hola! Acabo de enviar el pedido ${pedido.codigo} por ${fmt(monto)}.`)}`
    : null;

  return (
    <div style={{
      margin: '16px auto',
      textAlign: 'left',
      background: '#fff',
      border: '1px solid var(--line, #D8D2C2)',
      borderRadius: 10,
      padding: 16,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--text-dim)', fontWeight: 700 }}>
            {pctSena < 100 ? `Seña para transferir (${pctSena}%)` : 'Monto a transferir'}
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--stamp, #B23A2E)' }}>
            {fmt(monto)}
            {pctSena < 100 && (
              <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-dim)', marginLeft: 8 }}>
                (Total {fmt(pedido.precio_estimado)})
              </span>
            )}
          </div>
        </div>
        <span style={{
          fontSize: 12,
          fontWeight: 600,
          padding: '4px 10px',
          borderRadius: 999,
          background: badge.bg,
          color: badge.color,
          border: `1px solid ${badge.border}`,
        }}>
          {badge.label}
        </span>
      </div>

      {estadoPago === 'rechazado' && pedido.motivo_rechazo_pago && (
        <div style={{ padding: '10px 12px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#991B1B', borderRadius: 6, fontSize: 13, marginBottom: 12 }}>
          <b>Motivo del rechazo:</b> {pedido.motivo_rechazo_pago}. Subí un nuevo comprobante para validarlo.
        </div>
      )}

      {cuentas.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-dim)' }}>
            Alias disponibles para transferir:
          </div>
          {cuentas.map((c) => {
            const seleccionada = cuentaSel === c.alias;
            return (
              <div
                key={c.id || c.alias}
                onClick={() => setCuentaSel(c.alias)}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: seleccionada ? '1.5px solid var(--stamp, #B23A2E)' : '1px solid var(--line, #D8D2C2)',
                  background: seleccionada ? 'var(--paper, #FBF9F4)' : '#fff',
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ fontSize: 13 }}>
                  <div style={{ fontWeight: 700, color: 'var(--ink, #14181F)' }}>
                    {c.etiqueta} {c.principal ? '★' : ''}
                  </div>
                  <div style={{ fontFamily: 'monospace', fontSize: 14, color: 'var(--stamp, #B23A2E)', fontWeight: 700, marginTop: 2 }}>
                    {c.alias}
                  </div>
                  {c.cbu_cvu && <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>CBU/CVU: {c.cbu_cvu}</div>}
                  {c.titular && <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>Titular: {c.titular}</div>}
                  {c.instrucciones && <div style={{ fontSize: 11.5, color: 'var(--text-dim)', marginTop: 2 }}>{c.instrucciones}</div>}
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 12, padding: '5px 10px' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setCuentaSel(c.alias);
                    copiar(c.alias, c.alias);
                  }}
                >
                  {copiadoTexto === c.alias ? '✓ Copiado' : '📋 Copiar alias'}
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ padding: 10, background: 'var(--paper-dim)', borderRadius: 6, fontSize: 12.5, color: 'var(--text-dim)', marginBottom: 12 }}>
          El comercio aún no cargó un alias público. Consultá en mostrador o por WhatsApp antes de transferir.
        </div>
      )}

      {pedido.tiene_comprobante && tok && (
        <div style={{ fontSize: 12.5, padding: '8px 10px', background: '#F8FAFC', borderRadius: 6, border: '1px solid var(--line)', marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span>
            📄 Adjunto: <b>{pedido.comprobante_nombre || 'comprobante'}</b>
            {pedido.referencia_pago ? ` · Op. ${pedido.referencia_pago}` : ''}
          </span>
          <a
            href={getApiUrl(`/api/pedidos/seguimiento/${tok}/comprobante`)}
            target="_blank"
            rel="noopener noreferrer"
            className="btn"
            style={{ fontSize: 11.5, padding: '3px 9px', textDecoration: 'none' }}
          >
            Ver comprobante
          </a>
        </div>
      )}

      {errMsg && (
        <div style={{ padding: 8, marginBottom: 10, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 12.5 }}>
          ⚠️ {errMsg}
        </div>
      )}
      {okMsg && (
        <div style={{ padding: 8, marginBottom: 10, background: '#E8F5E9', color: '#1B5E20', borderRadius: 6, fontSize: 12.5 }}>
          ✓ {okMsg}
        </div>
      )}

      {!bloqueado && tok && (
        <form onSubmit={handleSubir} style={{ borderTop: '1px dashed var(--line)', paddingTop: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
            {pedido.tiene_comprobante ? 'Actualizar / reenviar comprobante' : 'Subir comprobante de transferencia (JPG, PNG o PDF)'}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg"
              onChange={(e) => setArchivo(e.target.files?.[0] || null)}
              style={{ fontSize: 12.5 }}
            />
            <input
              type="text"
              placeholder="Nro. de operación o referencia (opcional)"
              value={referencia}
              onChange={(e) => setReferencia(e.target.value)}
              maxLength={80}
              style={{ fontSize: 13 }}
            />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="submit" className="btn stamp" disabled={subiendo || !archivo} style={{ flex: 1 }}>
                {subiendo ? 'Verificando y subiendo...' : '📤 Enviar comprobante'}
              </button>
              {waHref && (
                <a
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn"
                  style={{ textDecoration: 'none', fontSize: 13 }}
                >
                  💬 WhatsApp
                </a>
              )}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

export default PagoTransferenciaBox;
