'use client';

import React, { useState, useEffect } from 'react';
import { X, CheckCircle2, XCircle, FileText, User, Building, Calendar, AlertCircle, Send, Database, Clock } from 'lucide-react';
import { TarjetaCredito } from '@/types/tarjetasCredito';
import { supabase, updateTarjetaCreditoGestionContable, fetchCuentasFromSupabase, fetchCentrosCostoFromSupabase } from '@/lib/supabase';
import { LineaGasto, CuentaContable, CentroCosto } from '@/types/legalizaciones';

interface TarjetaCreditoDetailModalProps {
  tarjetaCredito: TarjetaCredito | null;
  onClose: () => void;
  onUpdateStatus: (id: string, nuevoEstado: TarjetaCredito['estado'], observaciones?: string) => void;
  onUpdateGestionContable?: (id: string, nuevoGestion: 'Por procesar' | 'Procesado') => void;
}

export const TarjetaCreditoDetailModal: React.FC<TarjetaCreditoDetailModalProps> = ({
  tarjetaCredito,
  onClose,
  onUpdateStatus,
  onUpdateGestionContable,
}) => {
  const [observaciones, setObservaciones] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sapSyncing, setSapSyncing] = useState(false);
  const [sapResult, setSapResult] = useState<{ success: boolean; message: string; docEntry?: number } | null>(null);
  const [gestionContable, setGestionContable] = useState<'Por procesar' | 'Procesado'>(
    tarjetaCredito?.gestionContable || 'Por procesar'
  );
  const [isUpdatingGestion, setIsUpdatingGestion] = useState(false);
  const [editableLineas, setEditableLineas] = useState<LineaGasto[]>([]);
  const [cuentas, setCuentas] = useState<CuentaContable[]>([]);
  const [centros, setCentros] = useState<CentroCosto[]>([]);

  useEffect(() => {
    if (tarjetaCredito) {
      setGestionContable(tarjetaCredito.gestionContable || 'Por procesar');
      if (tarjetaCredito.lineas) setEditableLineas(tarjetaCredito.lineas);
    }
  }, [tarjetaCredito]);

  useEffect(() => {
    fetchCuentasFromSupabase().then(setCuentas);
    fetchCentrosCostoFromSupabase().then(setCentros);
  }, []);

  if (!tarjetaCredito) return null;

  const handleChangeGestionContable = async (nuevoValor: 'Por procesar' | 'Procesado') => {
    if (!tarjetaCredito) return;
    setIsUpdatingGestion(true);
    const nowIso = nuevoValor === 'Procesado' ? new Date().toISOString() : null;
    setGestionContable(nuevoValor);
    tarjetaCredito.gestionContable = nuevoValor;
    tarjetaCredito.fechaProcesado = nowIso || undefined;

    updateTarjetaCreditoGestionContable(tarjetaCredito.id, nuevoValor, nowIso);
    if (onUpdateGestionContable) {
      onUpdateGestionContable(tarjetaCredito.id, nuevoValor);
    }

    try {
      await supabase
        .from('legalizaciones_tarjetas_credito')
        .update({
          gestion_contable: nuevoValor,
          fecha_procesado: nowIso,
          updated_at: new Date().toISOString(),
        })
        .eq('id', tarjetaCredito.id);
    } catch (e) {
      console.warn('Error actualizando gestion_contable en Supabase:', e);
    } finally {
      setIsUpdatingGestion(false);
    }
  };

  const activeDocEntry = sapResult?.docEntry || tarjetaCredito.sapDocEntry;

  const formatCOP = (num: number) => {
    return new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency: 'COP',
      maximumFractionDigits: 0,
    }).format(num);
  };

  const getStatusBadge = (estado: TarjetaCredito['estado']) => {
    switch (estado) {
      case 'aprobado':
        return <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Aprobado</span>;
      case 'rechazado':
        return <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-1.5"><XCircle className="w-3.5 h-3.5 text-rose-600" /> Rechazado</span>;
      case 'pagado':
        return <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-blue-600" /> Liquidado</span>;
      default:
        return <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1.5"><AlertCircle className="w-3.5 h-3.5 text-amber-600" /> Pendiente de Revisión</span>;
    }
  };

  const getMatchedCentroValue = (rawConcepto?: string) => {
    if (!rawConcepto) return '';
    const trimmed = rawConcepto.trim();
    const match = centros.find(c =>
      c.codigo.toLowerCase() === trimmed.toLowerCase() ||
      `${c.codigo} - ${c.Título}`.toLowerCase() === trimmed.toLowerCase() ||
      trimmed.toLowerCase().startsWith(c.codigo.toLowerCase() + ' -') ||
      trimmed.toLowerCase().startsWith(c.codigo.toLowerCase() + ' ')
    );
    return match ? `${match.codigo} - ${match.Título}` : trimmed;
  };

  const getMatchedCuentaId = (lineId: string | number, fallbackId?: number | null, fallbackTitulo?: string) => {
    const line = editableLineas.find(el => el.id === lineId);
    const cId = line?.cuentaId ?? fallbackId;
    if (cId) return String(cId);
    const title = line?.cuentaTitulo || fallbackTitulo || '';
    if (title) {
      const matched = cuentas.find(c =>
        String(c.id) === title ||
        c.Título.toLowerCase() === title.toLowerCase() ||
        title.toLowerCase().startsWith(c.Título.toLowerCase()) ||
        c.Título.toLowerCase().startsWith(title.toLowerCase())
      );
      if (matched) return String(matched.id);
    }
    return '';
  };

  const handleAction = async (nuevoEstado: TarjetaCredito['estado']) => {
    setIsSubmitting(true);

    try {
      const link = typeof window !== 'undefined' ? `${window.location.origin}/formulario-tarjetas-credito/${tarjetaCredito.id}` : '';
      fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          correo: tarjetaCredito.usuarioEmail,
          titulo: `Legalización TC ${tarjetaCredito.codigo} - ${nuevoEstado === 'aprobado' ? 'Aprobada' : 'Rechazada'}`,
          contenido: `Tu legalización de tarjeta de crédito ${tarjetaCredito.codigo} ha sido ${nuevoEstado === 'aprobado' ? 'aprobada' : 'rechazada'}.${observaciones ? ` Observaciones: ${observaciones}` : ''}`,
          link: link,
        }),
      }).catch((e) => console.error('Error enviando notificación de estado:', e));
    } catch (e) {
      console.error(e);
    }

    // Guardar las líneas editadas en base de datos primero
    try {
      await supabase.from('legalizaciones_tarjetas_credito').update({ lineas: editableLineas }).eq('id', tarjetaCredito.id);
    } catch (e) {
      console.error('Error guardando lineas editadas:', e);
    }

    if (nuevoEstado === 'aprobado' && !tarjetaCredito.sapDocEntry) {
      await handleEnviarSAP(editableLineas);
      // wait a bit for user to see the success message before closing
      setTimeout(() => {
        onUpdateStatus(tarjetaCredito.id, nuevoEstado, observaciones);
        setIsSubmitting(false);
        onClose();
      }, 1500);
    } else {
      setTimeout(() => {
        onUpdateStatus(tarjetaCredito.id, nuevoEstado, observaciones);
        setIsSubmitting(false);
        onClose();
      }, 300);
    }
  };

  const handleEnviarSAP = async (updatedLineas?: LineaGasto[]) => {
    setSapSyncing(true);
    setSapResult(null);
    const tcToSave = updatedLineas ? { ...tarjetaCredito, lineas: updatedLineas } : tarjetaCredito;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 50000);

      const res = await fetch('/api/sap/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tcToSave),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      let data;
      try {
        data = await res.json();
      } catch (parseErr) {
        throw new Error(`La respuesta del servidor no es válida (posible error 500 o timeout). Estado HTTP: ${res.status}`);
      }

      setSapResult({
        success: data.success,
        message: data.message || (data.success ? 'Borrador creado en SAP Service Layer' : 'Error al conectar con SAP'),
        docEntry: data.docEntry,
      });

      if (data.success && data.docEntry) {
        tarjetaCredito.sapDocEntry = data.docEntry;
        try {
          await supabase
            .from('legalizaciones_tarjetas_credito')
            .update({ sap_doc_entry: data.docEntry, updated_at: new Date().toISOString() })
            .eq('id', tarjetaCredito.id);
        } catch (e) {
          console.warn('Error guardando sap_doc_entry en Supabase:', e);
        }
      }
    } catch (err: any) {
      setSapResult({
        success: false,
        message: err.message || 'Error de conexión con la API de SAP Service Layer',
      });
    } finally {
      setSapSyncing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-3xl w-full max-w-5xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-600">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900 font-mono">
                  {activeDocEntry ? `SAP #${activeDocEntry}` : tarjetaCredito.codigo}
                </h2>
                {activeDocEntry && (
                  <span className="text-xs text-slate-400 font-mono font-normal">
                    ({tarjetaCredito.codigo})
                  </span>
                )}
                {getStatusBadge(tarjetaCredito.estado)}
              </div>
              <p className="text-xs text-slate-500">{tarjetaCredito.motivo}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {/* SAP Service Layer Draft Output */}
          {sapSyncing && (
            <div className="p-3.5 rounded-2xl text-[11px] bg-blue-50 text-blue-800 border border-blue-200 flex items-center gap-2">
              <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
              Enviando automáticamente a SAP...
            </div>
          )}

          {sapResult && (
            <div
              className={`p-3.5 rounded-2xl text-xs flex items-center justify-between border ${
                sapResult.success
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-rose-50 text-rose-800 border-rose-200'
              }`}
            >
              <span>{sapResult.message}</span>
              {sapResult.docEntry && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-200 text-emerald-900 font-mono font-bold text-[10px]">
                  DocEntry: {sapResult.docEntry}
                </span>
              )}
            </div>
          )}

          {!sapResult && tarjetaCredito.sapDocEntry && (
            <div className="p-3.5 rounded-2xl text-xs flex flex-wrap items-center justify-between gap-2 border bg-emerald-50 text-emerald-800 border-emerald-200">
              <span className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Legalización registrada en SAP Business One
              </span>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-full bg-emerald-200 text-emerald-900 font-mono font-bold text-[10px]">
                  DocEntry: #{tarjetaCredito.sapDocEntry}
                </span>
                <button
                  type="button"
                  disabled={sapSyncing}
                  onClick={() => handleEnviarSAP(editableLineas)}
                  className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold text-[11px] flex items-center gap-1 shadow-xs transition-all cursor-pointer disabled:opacity-50"
                  title="Verifica si este DocEntry está duplicado con otra solicitud y, de ser así, crea un borrador nuevo en SAP"
                >
                  <Send className="w-3 h-3" />
                  <span>Enviar / Verificar en SAP</span>
                </button>
              </div>
            </div>
          )}

          {!sapResult && !tarjetaCredito.sapDocEntry && (
            <div className="p-3.5 rounded-2xl text-xs flex flex-wrap items-center justify-between gap-2 border bg-blue-50 text-blue-900 border-blue-200">
              <span className="flex items-center gap-1.5 font-medium">
                <Database className="w-4 h-4 text-blue-600" />
                Pendiente de crear borrador en SAP Business One
              </span>
              <button
                type="button"
                disabled={sapSyncing}
                onClick={() => handleEnviarSAP(editableLineas)}
                className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition-all cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Enviar Borrador a SAP B1</span>
              </button>
            </div>
          )}

          {/* Gestión Contable Box */}
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-3">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-xs ${
                  gestionContable === 'Procesado'
                    ? 'bg-emerald-100 text-emerald-700 border border-emerald-300'
                    : 'bg-amber-100 text-amber-800 border border-amber-300'
                }`}
              >
                {gestionContable === 'Procesado' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                ) : (
                  <Clock className="w-5 h-5 text-amber-600" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-slate-800">Gestión Contable:</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${
                      gestionContable === 'Procesado'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                        : 'bg-amber-50 text-amber-800 border-amber-300'
                    }`}
                  >
                    {gestionContable === 'Procesado' ? '✅ Procesado' : '⏳ Por procesar'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {gestionContable === 'Procesado'
                    ? `Marcado como procesado${tarjetaCredito.fechaProcesado ? ` (${new Date(tarjetaCredito.fechaProcesado).toLocaleDateString('es-CO')})` : ''}`
                    : 'Pendiente de registrar o asentar en contabilidad'}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={isUpdatingGestion}
              onClick={() =>
                handleChangeGestionContable(
                  gestionContable === 'Procesado' ? 'Por procesar' : 'Procesado'
                )
              }
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all shadow-sm flex items-center justify-center gap-2 ${
                gestionContable === 'Procesado'
                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/20'
              } disabled:opacity-50`}
            >
              {isUpdatingGestion ? (
                <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
              ) : gestionContable === 'Procesado' ? (
                <>
                  <Clock className="w-4 h-4" />
                  Cambiar a Por procesar
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
                  Marcar como Procesado
                </>
              )}
            </button>
          </div>

          {/* Main Attributes */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs">
            <div className="flex items-center gap-2.5">
              <User className="w-4 h-4 text-blue-600 shrink-0" />
              <div>
                <p className="text-slate-500 text-[10px]">Solicitante</p>
                <p className="font-semibold text-slate-900">{tarjetaCredito.usuarioNombre}</p>
                <p className="text-[10px] text-slate-500">{tarjetaCredito.usuarioEmail}</p>
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <Building className="w-4 h-4 text-blue-600 shrink-0" />
              <div>
                <p className="text-slate-500 text-[10px]">Centro de Costo</p>
                <p className="font-semibold text-slate-900">{tarjetaCredito.centroCosto}</p>
              </div>
            </div>
            <div className="flex items-center gap-2.5">
              <Calendar className="w-4 h-4 text-blue-600 shrink-0" />
              <div>
                <p className="text-slate-500 text-[10px]">Fecha de Registro</p>
                <p className="font-semibold text-slate-900">{tarjetaCredito.fecha}</p>
              </div>
            </div>
          </div>

          {/* Balance Cards */}
          <div className="grid grid-cols-3 gap-4">
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-slate-700">
              <p className="text-[11px] text-slate-500">Anticipo Recibido</p>
              <p className="text-base font-bold font-mono text-slate-900 mt-1">
                {formatCOP(tarjetaCredito.anticipoRecibido)}
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-slate-700">
              <p className="text-[11px] text-slate-500">Total Gastos Soportados</p>
              <p className="text-base font-bold font-mono text-blue-900 mt-1">
                {formatCOP(tarjetaCredito.totalGastos)}
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-slate-700">
              <p className="text-[11px] text-slate-500">Saldo Diferencia</p>
              <p className={`text-base font-bold font-mono mt-1 ${tarjetaCredito.saldoDiferencia >= 0 ? 'text-emerald-700' : 'text-blue-700'}`}>
                {formatCOP(tarjetaCredito.saldoDiferencia)}
              </p>
              <span className="text-[10px] text-slate-500 font-medium">
                {tarjetaCredito.saldoDiferencia >= 0 ? 'Pagar a Empleado' : 'Devolver a Empresa'}
              </span>
            </div>
          </div>

          {/* Line Items Table */}
          <div>
            <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider mb-3">
              Desglose de Comprobantes & Gastos ({tarjetaCredito.lineas.length})
            </h3>
            <div className="rounded-2xl border border-slate-200 overflow-x-auto bg-white shadow-xs">
              <table className="w-full text-left text-xs text-slate-700">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4 whitespace-nowrap">Fecha</th>
                    <th className="py-3 px-4 min-w-[300px]">Cuenta Contable</th>
                    <th className="py-3 px-4 min-w-[240px]">Concepto & Soporte</th>
                    <th className="py-3 px-4 whitespace-nowrap">NIT Proveedor</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Subtotal</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tarjetaCredito.lineas.map((linea) => (
                    <tr key={linea.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 whitespace-nowrap text-slate-500">{linea.fecha}</td>
                      <td className="py-3 px-4 font-mono text-[11px] font-bold text-blue-900 min-w-[300px]">
                        {tarjetaCredito.estado === 'pendiente' ? (() => {
                          const currentCuentaId = getMatchedCuentaId(linea.id, linea.cuentaId, linea.cuentaTitulo);
                          const activeCuenta = cuentas.find(c => String(c.id) === currentCuentaId);
                          return (
                            <select
                              value={currentCuentaId}
                              onChange={(e) => {
                                const val = e.target.value;
                                const acc = cuentas.find(c => String(c.id) === val);
                                setEditableLineas(prev => prev.map(l => l.id === linea.id ? { ...l, cuentaId: val ? Number(val) : null, cuentaTitulo: acc ? `${acc.Título} - ${acc.categoria}` : '' } : l));
                              }}
                              title={activeCuenta ? `${activeCuenta.Título} (${activeCuenta.categoria})` : 'Cuenta Contable'}
                              className="w-full min-w-[280px] text-xs py-1.5 px-2 border border-slate-300 rounded-lg bg-white text-slate-800 focus:border-blue-500 outline-none shadow-xs font-mono font-normal"
                            >
                              <option value="">-- Seleccione Cuenta Contable --</option>
                              {cuentas.map(c => (
                                <option key={c.id} value={c.id} title={`${c.Título} (${c.categoria})`}>
                                  {c.Título} ({c.categoria})
                                </option>
                              ))}
                            </select>
                          );
                        })() : (
                          editableLineas.find(el => el.id === linea.id)?.cuentaTitulo || linea.cuentaTitulo
                        )}
                      </td>
                      <td className="py-3 px-4 min-w-[240px]">
                        {tarjetaCredito.estado === 'pendiente' ? (() => {
                          const rawVal = editableLineas.find(el => el.id === linea.id)?.concepto || linea.concepto || '';
                          const currentVal = getMatchedCentroValue(rawVal);
                          return (
                            <div className="mb-1.5">
                              <select
                                value={currentVal}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEditableLineas(prev => prev.map(l => l.id === linea.id ? { ...l, concepto: val } : l));
                                }}
                                title={currentVal || 'Centro de Costo'}
                                className="w-full min-w-[220px] text-xs py-1.5 px-2 border border-slate-300 rounded-lg bg-white text-slate-800 focus:border-blue-500 outline-none shadow-xs font-medium"
                              >
                                <option value="">-- Seleccione Centro de Costo --</option>
                                {centros.map(c => {
                                  const full = `${c.codigo} - ${c.Título}`;
                                  return (
                                    <option key={c.codigo} value={full} title={full}>
                                      {full}
                                    </option>
                                  );
                                })}
                                {currentVal && !centros.some(c => `${c.codigo} - ${c.Título}` === currentVal || c.codigo === currentVal) && (
                                  <option value={currentVal} title={currentVal}>{currentVal}</option>
                                )}
                              </select>
                            </div>
                          );
                        })() : (
                          <p className="font-semibold text-slate-900">{editableLineas.find(el => el.id === linea.id)?.concepto || linea.concepto}</p>
                        )}
                        <span className="text-[10px] text-slate-500">Factura/Soporte: {linea.facturaNumero}</span>
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-slate-800">
                        {linea.proveedorNit || (linea as any).proveedor_nit || (linea as any).nit || (linea.proveedorNombre && !linea.proveedorNombre.toLowerCase().includes('proveedor varios') ? linea.proveedorNombre : '') || 'N/A'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-500">
                        {linea.moneda === 'USD' ? `$${Number(linea.valorSubtotal || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} USD` : formatCOP(linea.valorSubtotal)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                        {linea.moneda === 'USD' ? (
                          <span className="text-amber-900 font-bold">
                            ${Number(linea.valorTotal || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}{' '}
                            <span className="text-[10px] bg-amber-100 text-amber-800 font-extrabold px-1.5 py-0.5 rounded">USD</span>
                          </span>
                        ) : (
                          formatCOP(linea.valorTotal)
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Gallery of Attachments */}
          {tarjetaCredito.lineas.some(l => l.soporteUrl) && (
            <div className="p-5 rounded-2xl bg-white border border-slate-200 space-y-3 shadow-sm">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-600" /> Soportes y Documentos Adjuntos
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                {tarjetaCredito.lineas.filter(l => l.soporteUrl).map((linea, index) => {
                  const isImg = linea.soporteUrl?.match(/\.(jpeg|jpg|gif|png)$/i) || linea.soporteUrl?.startsWith('data:image/');
                  return (
                    <div key={linea.id} className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2 flex flex-col justify-between">
                      <div className="space-y-1">
                        <p className="font-bold text-slate-900 text-[11px] truncate">{linea.concepto || `Gasto #${index + 1}`}</p>
                        <p className="text-[10px] text-slate-500 font-mono">Proveedor NIT: {linea.proveedorNit || 'N/A'}</p>
                      </div>
                      {isImg ? (
                        <div className="w-full aspect-[4/3] rounded-lg border border-slate-200 overflow-hidden bg-white shadow-sm hover:shadow-md transition-shadow relative group">
                          <img
                            src={linea.soporteUrl}
                            alt={`Soporte ${linea.concepto}`}
                            className="w-full h-full object-cover cursor-zoom-in"
                            onClick={() => window.open(linea.soporteUrl, '_blank')}
                            title="Click para ampliar"
                          />
                        </div>
                      ) : (
                        <a
                          href={linea.soporteUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex flex-col items-center justify-center p-6 bg-white border border-slate-200 border-dashed rounded-lg hover:border-blue-500 hover:bg-blue-50/25 transition-colors gap-2 text-center cursor-pointer group"
                        >
                          <FileText className="w-8 h-8 text-blue-600 group-hover:scale-105 transition-transform" />
                          <span className="font-bold text-blue-600 text-[10px] group-hover:underline">Ver Documento Soporte</span>
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Observations & Approval trail */}
          {tarjetaCredito.observacionesAprobacion && (
            <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200 text-xs">
              <p className="text-[10px] font-bold uppercase text-blue-800">Notas de Auditoría / Aprobación</p>
              <p className="text-slate-800 mt-1 italic">&ldquo;{tarjetaCredito.observacionesAprobacion}&rdquo;</p>
            </div>
          )}

          {/* Approval Action Box */}
          {tarjetaCredito.estado === 'pendiente' && (
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
              <label className="block text-xs font-semibold text-slate-800">
                Observaciones del Aprobador / Comentario de Revisión:
              </label>
              <textarea
                value={observaciones}
                onChange={(e) => setObservaciones(e.target.value)}
                placeholder="Añadir observaciones o motivo de rechazo..."
                rows={2}
                className="w-full p-2.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600"
              />
              <div className="flex items-center justify-end gap-3 pt-1">
                <button
                  disabled={isSubmitting}
                  onClick={() => handleAction('rechazado')}
                  className="px-4 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                >
                  <XCircle className="w-4 h-4" /> Rechazar Legalización
                </button>
                <button
                  disabled={isSubmitting}
                  onClick={() => handleAction('aprobado')}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md shadow-blue-600/20 transition-all cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4 stroke-[2.5]" /> Aprobar Legalización
                </button>
              </div>
            </div>
          )}

          {/* Manual status change: Aprobado -> Rechazado */}
          {tarjetaCredito.estado === 'aprobado' && (
            <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500"></span>
                  <span className="text-xs font-bold text-slate-800">Esta legalización se encuentra Aprobada</span>
                </div>
                <span className="text-[11px] font-semibold text-amber-800 bg-amber-100/70 px-2.5 py-0.5 rounded-full border border-amber-200">
                  Cambio manual de estado
                </span>
              </div>
              <label className="block text-xs font-semibold text-slate-700">
                Motivo del cambio a Rechazado / Observaciones:
              </label>
              <textarea
                value={observaciones}
                onChange={(e) => setObservaciones(e.target.value)}
                placeholder="Indica el motivo por el cual se rechaza esta legalización de tarjeta previamente aprobada..."
                rows={2}
                className="w-full p-2.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-rose-500"
              />
              <div className="flex items-center justify-end gap-3 pt-1">
                <button
                  disabled={isSubmitting}
                  onClick={() => handleAction('rechazado')}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md shadow-rose-600/20 transition-all cursor-pointer disabled:opacity-50"
                >
                  <XCircle className="w-4 h-4" /> Cambiar estado a Rechazado
                </button>
              </div>
            </div>
          )}

          {/* Manual status change: Rechazado -> Aprobado */}
          {tarjetaCredito.estado === 'rechazado' && (
            <div className="p-4 rounded-2xl bg-rose-50/70 border border-rose-200 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500"></span>
                  <span className="text-xs font-bold text-rose-900">Esta legalización se encuentra Rechazada</span>
                </div>
                <span className="text-[11px] font-semibold text-rose-800 bg-rose-100/70 px-2.5 py-0.5 rounded-full border border-rose-200">
                  Cambio manual de estado
                </span>
              </div>
              <label className="block text-xs font-semibold text-slate-700">
                Observaciones del cambio de estado:
              </label>
              <textarea
                value={observaciones}
                onChange={(e) => setObservaciones(e.target.value)}
                placeholder="Añadir observaciones de re-aprobación o reconsideración..."
                rows={2}
                className="w-full p-2.5 text-xs bg-white border border-slate-200 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-500"
              />
              <div className="flex items-center justify-end gap-3 pt-1">
                <button
                  disabled={isSubmitting}
                  onClick={() => handleAction('pendiente')}
                  className="px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                >
                  <Clock className="w-4 h-4 text-amber-600" /> Cambiar a Pendiente
                </button>
                <button
                  disabled={isSubmitting}
                  onClick={() => handleAction('aprobado')}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-md shadow-emerald-600/20 transition-all cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4 stroke-[2.5]" /> Cambiar estado a Aprobado
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 font-medium">
          <span>Sincronizado con Supabase Backend & SAP Service Layer</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isUpdatingGestion}
              onClick={() =>
                handleChangeGestionContable(
                  gestionContable === 'Procesado' ? 'Por procesar' : 'Procesado'
                )
              }
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all border flex items-center gap-1.5 ${
                gestionContable === 'Procesado'
                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-300'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white border-transparent shadow-xs'
              } disabled:opacity-50`}
            >
              {isUpdatingGestion ? (
                <div className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin"></div>
              ) : gestionContable === 'Procesado' ? (
                <>
                  <Clock className="w-3.5 h-3.5" />
                  Cambiar a Por procesar
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Marcar como Procesado
                </>
              )}
            </button>
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-white hover:bg-slate-100 text-slate-700 rounded-xl border border-slate-200 transition-colors"
            >
              Cerrar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
