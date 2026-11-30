'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Eye, CheckCircle2, XCircle, Clock, PlusCircle, Search, UserPlus, Receipt, Loader2, Send, ChevronLeft, ChevronRight, FileText, Copy, Check, Filter, X } from 'lucide-react';
import { Legalizacion } from '@/types/legalizaciones';
import { supabase, updateLegalizacionGastoPagoCruce } from '@/lib/supabase';
import { matchesItemSearch } from '@/lib/searchUtils';

interface GastosListProps {
  gastos: Legalizacion[];
  onSelectGasto: (gasto: Legalizacion) => void;
  onOpenNuevaModal: () => void;
  onUpdateStatus: (id: string, estado: Legalizacion['estado']) => void;
  onUpdateGestionContable?: (id: string, gestion: 'Por procesar' | 'Procesado') => void;
  onUpdatePagoCruce?: (id: string, gestionado: boolean) => void;
  defaultTab?: 'por_aprobar' | 'por_procesar' | 'historico';
  globalSearch?: string;
  onClearGlobalSearch?: () => void;
}

export const GastosList: React.FC<GastosListProps> = ({
  gastos,
  onSelectGasto,
  onOpenNuevaModal,
  onUpdateStatus,
  onUpdateGestionContable,
  onUpdatePagoCruce,
  defaultTab = 'por_aprobar',
  globalSearch = '',
  onClearGlobalSearch,
}) => {
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<'por_aprobar' | 'por_procesar' | 'historico'>(defaultTab);
  const [searchTerm, setSearchTerm] = useState('');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [localGestion, setLocalGestion] = useState<{ [id: string]: 'Por procesar' | 'Procesado' }>({});
  const [localPagoCruce, setLocalPagoCruce] = useState<{ [id: string]: boolean }>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [showColumnFilters, setShowColumnFilters] = useState(true);
  const [colFilters, setColFilters] = useState({
    solicitante: '',
    observaciones: '',
    anticipo: '',
    total: '',
    saldo: '',
    estado: '',
    gestion: '',
    pagoCruce: '',
    aprobador: '',
    fechaAprobacion: '',
    fechaProcesado: '',
    creacion: '',
  });

  const activeFilterCount = Object.values(colFilters).filter((v) => v.trim() !== '').length;

  const handleClearColumnFilters = () => {
    setColFilters({
      solicitante: '',
      observaciones: '',
      anticipo: '',
      total: '',
      saldo: '',
      estado: '',
      gestion: '',
      pagoCruce: '',
      aprobador: '',
      fechaAprobacion: '',
      fechaProcesado: '',
      creacion: '',
    });
  };

  const handleTogglePagoCruce = (id: string, currentVal: boolean, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const newVal = !currentVal;
    setLocalPagoCruce((prev) => ({ ...prev, [id]: newVal }));
    if (onUpdatePagoCruce) {
      onUpdatePagoCruce(id, newVal);
    } else {
      updateLegalizacionGastoPagoCruce(id, newVal);
    }
  };

  const handleCopyLink = (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const url = `${origin}/formulario-gastos/${id}`;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(url);
    }
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId(null);
    }, 2000);
  };

  const handleStatusChange = async (leg: Legalizacion, nuevoEstado: Legalizacion['estado']) => {
    if (nuevoEstado === leg.estado) return;
    onUpdateStatus(leg.id, nuevoEstado);

    if (nuevoEstado === 'aprobado' && !leg.sapDocEntry) {
      handleEnviarSAP(leg);
    }

    try {
      const link = typeof window !== 'undefined' ? `${window.location.origin}/formulario-gastos/${leg.id}` : '';
      fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          correo: leg.usuarioEmail,
          titulo: `Legalización de Gastos ${leg.codigo} - ${nuevoEstado === 'aprobado' ? 'Aprobada' : nuevoEstado === 'rechazado' ? 'Rechazada' : 'Actualizada'}`,
          contenido: `El estado de tu legalización de gastos ${leg.codigo} ha sido actualizado a ${nuevoEstado}.`,
          link: link,
        }),
      }).catch((e) => console.error('Error enviando notificación de estado:', e));
    } catch (e) {
      console.error(e);
    }
  };

  const isItemPorProcesar = (l: Legalizacion) => {
    if (!l) return false;
    const isAprobado = l.estado === 'aprobado' || l.estado === 'pagado';
    if (!isAprobado) return false;
    const gestion = String(localGestion[l.id] ?? l.gestionContable ?? '').toLowerCase().trim();
    return gestion !== 'procesado';
  };

  const prevPendingCountRef = useRef<number>((gastos || []).filter((l) => l && l.estado === 'pendiente').length);

  useEffect(() => {
    const currentPending = (gastos || []).filter((l) => l && l.estado === 'pendiente').length;
    if (activeTab === 'por_aprobar' && prevPendingCountRef.current > 0 && currentPending === 0) {
      setActiveTab('historico');
    }
    prevPendingCountRef.current = currentPending;
  }, [gastos, activeTab]);

  useEffect(() => {
    if (globalSearch && globalSearch.trim()) {
      const activeMatches = (gastos || []).filter((l) => {
        if (!l) return false;
        let mTab = true;
        if (activeTab === 'por_aprobar') mTab = l.estado === 'pendiente';
        else if (activeTab === 'por_procesar') mTab = isItemPorProcesar(l);
        return mTab && matchesItemSearch(l, globalSearch);
      });
      if (activeMatches.length === 0) {
        const hasHistoricoMatches = (gastos || []).some((l) => l && matchesItemSearch(l, globalSearch));
        if (hasHistoricoMatches) {
          setActiveTab('historico');
        }
      }
    }
  }, [globalSearch, gastos, activeTab]);

  const handleScroll = (direction: 'left' | 'right') => {
    if (tableContainerRef.current) {
      const amount = direction === 'left' ? -350 : 350;
      tableContainerRef.current.scrollBy({ left: amount, behavior: 'smooth' });
    }
  };

  const handleEnviarSAP = async (leg: Legalizacion) => {
    setSyncingId(leg.id);
    try {
      const res = await fetch('/api/sap/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(leg),
      });
      let data;
      try {
        data = await res.json();
      } catch (parseErr) {
        throw new Error(`La respuesta del servidor no es válida (posible error 500 o timeout). Estado HTTP: ${res.status}`);
      }
      if (data.success) {
        if (data.docEntry) {
          supabase
            .from('legalizaciones_gastos')
            .update({ sap_doc_entry: data.docEntry })
            .eq('id', leg.id)
            .then(() => {});
          leg.sapDocEntry = data.docEntry;
        }
        alert(`✅ Borrador de gasto creado exitosamente en SAP para ${leg.codigo} (DocEntry: ${data.docEntry || 'OK'})`);
      } else {
        alert(`❌ Error al enviar a SAP: ${data.message}`);
      }
    } catch (err: any) {
      alert(`❌ Error de conexión con SAP: ${err.message}`);
    } finally {
      setSyncingId(null);
    }
  };

  const formatCOP = (num: number) => {
    return new Intl.NumberFormat('es-CO', {
      style: 'currency',
      currency: 'COP',
      maximumFractionDigits: 0,
    }).format(num);
  };

  const formatFecha = (iso?: string) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('es-CO', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return iso;
    }
  };

  const formatHora = (iso?: string) => {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('es-CO', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return '';
    }
  };

  const filtered = (gastos || []).filter((l) => {
    if (!l) return false;
    let matchesTab = true;
    if (activeTab === 'por_aprobar') {
      matchesTab = l.estado === 'pendiente';
    } else if (activeTab === 'por_procesar') {
      matchesTab = isItemPorProcesar(l);
    } else if (activeTab === 'historico') {
      matchesTab = true;
    }

    const matchesLocalSearch = matchesItemSearch(l, searchTerm);
    const matchesGlobal = !globalSearch || matchesItemSearch(l, globalSearch);
    if (!matchesTab || !matchesLocalSearch || !matchesGlobal) return false;

    // Per-column filters
    if (colFilters.solicitante.trim()) {
      const q = colFilters.solicitante.toLowerCase();
      const match =
        (l.usuarioNombre || '').toLowerCase().includes(q) ||
        (l.usuarioEmail || '').toLowerCase().includes(q) ||
        (l.codigo || '').toLowerCase().includes(q);
      if (!match) return false;
    }

    if (colFilters.observaciones.trim()) {
      const q = colFilters.observaciones.toLowerCase();
      const match =
        (l.motivo || '').toLowerCase().includes(q) ||
        (l.centroCosto || '').toLowerCase().includes(q) ||
        (l.observacionesAprobacion || '').toLowerCase().includes(q);
      if (!match) return false;
    }

    if (colFilters.anticipo.trim()) {
      const q = colFilters.anticipo.replace(/[^0-9]/g, '');
      const valStr = String(l.anticipoRecibido ?? '');
      if (q && !valStr.includes(q)) return false;
    }

    if (colFilters.total.trim()) {
      const q = colFilters.total.replace(/[^0-9]/g, '');
      const valStr = String(l.totalGastos ?? '');
      if (q && !valStr.includes(q)) return false;
    }

    if (colFilters.saldo.trim()) {
      const q = colFilters.saldo.replace(/[^0-9-]/g, '');
      const valStr = String(l.saldoDiferencia ?? '');
      if (q && !valStr.includes(q)) return false;
    }

    if (colFilters.estado.trim()) {
      if ((l.estado || '').toLowerCase() !== colFilters.estado.toLowerCase()) return false;
    }

    if (colFilters.gestion.trim()) {
      const currentGestion = String(localGestion[l.id] ?? l.gestionContable ?? '').toLowerCase().trim() === 'procesado' ? 'Procesado' : 'Por procesar';
      if (currentGestion.toLowerCase() !== colFilters.gestion.toLowerCase()) return false;
    }

    if (colFilters.pagoCruce.trim()) {
      const isChecked = localPagoCruce[l.id] !== undefined ? localPagoCruce[l.id] : !!l.pagoCruceGestionado;
      if (colFilters.pagoCruce === 'si' && !isChecked) return false;
      if (colFilters.pagoCruce === 'no' && isChecked) return false;
    }

    if (colFilters.aprobador.trim()) {
      const q = colFilters.aprobador.toLowerCase();
      const match =
        (l.aprobadorNombre || '').toLowerCase().includes(q) ||
        (l.aprobadorEmail || '').toLowerCase().includes(q);
      if (!match) return false;
    }

    if (colFilters.fechaAprobacion.trim()) {
      const q = colFilters.fechaAprobacion.toLowerCase();
      const fp = l.fechaAprobacion || (l as any).fecha_aprobacion;
      const fStr = formatFecha(fp).toLowerCase();
      if (!fStr.includes(q) && !String(fp ?? '').toLowerCase().includes(q)) return false;
    }

    if (colFilters.fechaProcesado.trim()) {
      const q = colFilters.fechaProcesado.toLowerCase();
      const fp = l.fechaProcesado || (l as any).fecha_procesado;
      const fStr = formatFecha(fp).toLowerCase();
      if (!fStr.includes(q) && !String(fp ?? '').toLowerCase().includes(q)) return false;
    }

    if (colFilters.creacion.trim()) {
      const q = colFilters.creacion.toLowerCase();
      const sapStr = String(l.sapDocEntry || '').toLowerCase();
      const cod = String(l.codigo || '').toLowerCase();
      const fStr = formatFecha(l.created_at || l.fecha).toLowerCase();
      if (!sapStr.includes(q) && !cod.includes(q) && !fStr.includes(q) && !String(l.created_at ?? '').toLowerCase().includes(q)) return false;
    }

    return true;
  });

  const getStatusPill = (estado: Legalizacion['estado']) => {
    switch (estado) {
      case 'borrador':
        return (
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-300 flex items-center gap-1 w-fit">
            <FileText className="w-3 h-3 text-slate-500" /> Borrador
          </span>
        );
      case 'aprobado':
        return (
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1 w-fit">
            <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Aprobada
          </span>
        );
      case 'rechazado':
        return (
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 flex items-center gap-1 w-fit">
            <XCircle className="w-3 h-3 text-rose-600" /> Rechazada
          </span>
        );
      case 'pagado':
        return (
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1 w-fit">
            <CheckCircle2 className="w-3 h-3 text-blue-600" /> Liquidada
          </span>
        );
      default:
        return (
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1 w-fit">
            <Clock className="w-3 h-3 text-amber-600" /> Pendiente
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Header with Title & Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-blue-600">
            <Receipt className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 tracking-tight">
              Legalizaciones de Gastos
            </h2>
            <p className="text-xs text-slate-500">
              Control de gastos de viaje, viáticos y representación con imputación contable
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <a
            href="https://ingreso-provedores.vercel.app/registro?tipo=contado"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-semibold shadow-xs transition-colors"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Crear proveedor de contado</span>
          </a>
          <button
            onClick={onOpenNuevaModal}
            className="flex items-center gap-1.5 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-xs transition-colors"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            <span>Nueva</span>
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200 w-full sm:w-auto overflow-x-auto shrink-0">
          {[
            { id: 'por_aprobar', label: 'Por aprobar', count: (gastos || []).filter((l) => l && l.estado === 'pendiente' && (!globalSearch || matchesItemSearch(l, globalSearch))).length },
            { id: 'por_procesar', label: 'Por procesar', count: (gastos || []).filter((l) => l && isItemPorProcesar(l) && (!globalSearch || matchesItemSearch(l, globalSearch))).length },
            { id: 'historico', label: 'Histórico', count: (gastos || []).filter((l) => l && (!globalSearch || matchesItemSearch(l, globalSearch))).length },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all flex items-center gap-1.5 shrink-0 ${
                activeTab === tab.id
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <span>{tab.label}</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${activeTab === tab.id ? 'bg-white/20 text-white font-bold' : 'bg-slate-200 text-slate-700'}`}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {/* Botones de desplazamiento horizontal rápido */}
          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 shrink-0" title="Desplazar tabla horizontalmente">
            <button
              type="button"
              onClick={() => handleScroll('left')}
              className="p-1 hover:bg-white hover:shadow-xs rounded-lg text-slate-600 hover:text-blue-600 transition-all cursor-pointer"
              title="Desplazar a la izquierda"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-[10px] font-bold text-slate-400 px-0.5 select-none">&bull;</span>
            <button
              type="button"
              onClick={() => handleScroll('right')}
              className="p-1 hover:bg-white hover:shadow-xs rounded-lg text-slate-600 hover:text-blue-600 transition-all cursor-pointer"
              title="Desplazar a la derecha"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="relative w-full sm:w-60">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Buscar por código, solicitante, nit, factura..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 shadow-xs"
            />
          </div>

          {/* Botón Filtros por Columna */}
          <button
            type="button"
            onClick={() => setShowColumnFilters(!showColumnFilters)}
            className={`px-2.5 py-1.5 text-xs font-semibold rounded-xl border flex items-center gap-1.5 transition-all shrink-0 cursor-pointer ${
              activeFilterCount > 0
                ? 'bg-blue-50 border-blue-300 text-blue-700 shadow-xs'
                : showColumnFilters
                ? 'bg-slate-100 border-slate-300 text-slate-800'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
            title="Mostrar u ocultar filtros por columna"
          >
            <Filter className="w-3.5 h-3.5 text-blue-600" />
            <span className="hidden sm:inline">Filtros</span>
            {activeFilterCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-blue-600 text-white font-bold text-[10px]">
                {activeFilterCount}
              </span>
            )}
          </button>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={handleClearColumnFilters}
              className="px-2.5 py-1.5 text-xs font-bold rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 transition-all shrink-0 cursor-pointer flex items-center gap-1"
              title="Limpiar todos los filtros de columna"
            >
              <X className="w-3 h-3" />
              <span className="hidden sm:inline">Limpiar</span>
            </button>
          )}
        </div>
      </div>

      {/* Global Search Active Banner */}
      {globalSearch && (
        <div className="flex items-center justify-between px-4 py-2.5 bg-blue-50 border border-blue-200 rounded-2xl text-xs text-blue-900 shadow-xs animate-in fade-in">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-blue-600 shrink-0" />
            <span>
              Búsqueda global activa: <strong className="font-bold text-blue-950">"{globalSearch}"</strong> &bull;{' '}
              <span className="font-semibold text-blue-800">{filtered.length} coincidencias</span> en Legalizaciones de Gastos (revisando empleado, motivo, facturas, NITs y cada línea de gasto)
            </span>
          </div>
          {onClearGlobalSearch && (
            <button
              onClick={onClearGlobalSearch}
              className="px-2.5 py-1 text-xs font-bold text-blue-700 hover:text-blue-900 hover:bg-blue-100 rounded-xl transition-all cursor-pointer flex items-center gap-1 border border-blue-200 bg-white"
            >
              <X className="w-3.5 h-3.5" />
              <span>Limpiar búsqueda</span>
            </button>
          )}
        </div>
      )}

      {/* Main Table View */}
      <div 
        ref={tableContainerRef}
        className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-auto max-h-[calc(100vh-230px)] min-h-[380px] custom-scrollbar relative"
      >
        <table className="w-full text-left text-xs min-w-[1250px] whitespace-nowrap">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider font-semibold text-[10px] sticky top-0 z-10 shadow-xs backdrop-blur-xs">
            <tr>
              <th className="py-3.5 px-4 text-center">Acciones</th>
              <th className="py-3.5 px-4">Solicitante</th>
              <th className="py-3.5 px-4">Observaciones</th>
              <th className="py-3.5 px-4 text-right">Anticipo</th>
              <th className="py-3.5 px-4 text-right">Total Gastos</th>
              <th className="py-3.5 px-4 text-right">Saldo Neto</th>
              <th className="py-3.5 px-4">Estado</th>
              <th className="py-3.5 px-4">Gestión Contable</th>
              <th className="py-3.5 px-4 text-center">Se gestionó el pago o el cruce</th>
              <th className="py-3.5 px-4">Aprobador</th>
              <th className="py-3.5 px-4">Fecha de Aprobación</th>
              <th className="py-3.5 px-4">Fecha de Procesado</th>
              <th className="py-3.5 px-4 text-center">Borrador / Fecha Creación</th>
            </tr>
            {showColumnFilters && (
              <tr className="bg-slate-100/90 border-b border-slate-200 text-slate-700 font-normal">
                <th className="py-1 px-2 text-center">
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={handleClearColumnFilters}
                      className="text-[10px] text-rose-600 hover:text-rose-800 font-bold px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 cursor-pointer"
                      title="Limpiar filtros"
                    >
                      Limpiar
                    </button>
                  )}
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.solicitante}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, solicitante: e.target.value }))}
                    placeholder="Filtrar solicitante..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  />
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.observaciones}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, observaciones: e.target.value }))}
                    placeholder="Filtrar observaciones..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  />
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.anticipo}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, anticipo: e.target.value }))}
                    placeholder="Anticipo..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal text-right"
                  />
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.total}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, total: e.target.value }))}
                    placeholder="Total..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal text-right"
                  />
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.saldo}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, saldo: e.target.value }))}
                    placeholder="Saldo..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal text-right"
                  />
                </th>
                <th className="py-1 px-2">
                  <select
                    value={colFilters.estado}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, estado: e.target.value }))}
                    className="w-full px-1 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  >
                    <option value="">Todos</option>
                    <option value="aprobado">Aprobada</option>
                    <option value="pendiente">Pendiente</option>
                    <option value="rechazado">Rechazada</option>
                    <option value="pagado">Liquidada</option>
                    <option value="borrador">Borrador</option>
                  </select>
                </th>
                <th className="py-1 px-2">
                  <select
                    value={colFilters.gestion}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, gestion: e.target.value }))}
                    className="w-full px-1 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  >
                    <option value="">Todos</option>
                    <option value="Por procesar">Por procesar</option>
                    <option value="Procesado">Procesado</option>
                  </select>
                </th>
                <th className="py-1 px-2 text-center">
                  <select
                    value={colFilters.pagoCruce}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, pagoCruce: e.target.value }))}
                    className="w-full px-1 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal text-center"
                  >
                    <option value="">Todos</option>
                    <option value="si">Gestionado</option>
                    <option value="no">Pendiente</option>
                  </select>
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.aprobador}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, aprobador: e.target.value }))}
                    placeholder="Filtrar aprobador..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  />
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.fechaAprobacion}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, fechaAprobacion: e.target.value }))}
                    placeholder="Fecha aprob..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  />
                </th>
                <th className="py-1 px-2">
                  <input
                    type="text"
                    value={colFilters.fechaProcesado}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, fechaProcesado: e.target.value }))}
                    placeholder="Fecha proc..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal"
                  />
                </th>
                <th className="py-1 px-2 text-center">
                  <input
                    type="text"
                    value={colFilters.creacion}
                    onChange={(e) => setColFilters((prev) => ({ ...prev, creacion: e.target.value }))}
                    placeholder="Doc / Fecha..."
                    className="w-full px-2 py-0.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 font-normal text-center"
                  />
                </th>
              </tr>
            )}
          </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={13} className="py-12 text-center">
                    <div className="flex flex-col items-center justify-center space-y-3 max-w-md mx-auto text-slate-500">
                      <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-400">
                        <Clock className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="font-bold text-slate-800 text-xs">
                        {activeTab === 'por_aprobar'
                          ? '¡No hay legalizaciones de gastos por aprobar!'
                          : activeTab === 'por_procesar'
                          ? '¡No hay legalizaciones de gastos por procesar!'
                          : 'No se encontraron legalizaciones de gastos'}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {activeTab === 'por_aprobar'
                          ? 'Todas las legalizaciones han sido revisadas.'
                          : activeTab === 'por_procesar'
                          ? 'No hay legalizaciones de gastos aprobadas pendientes de gestión contable.'
                          : 'No se encontraron registros que coincidan con este filtro o búsqueda.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      {activeTab !== 'historico' && (
                        <button
                          onClick={() => setActiveTab('historico')}
                          className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold shadow-xs transition-all"
                        >
                          Ver Histórico ({gastos.length})
                        </button>
                      )}
                    </div>
                  </div>
                </td>
              </tr>
              ) : (
                filtered.map((leg) => {
                  const hasSap = !!leg.sapDocEntry;
                  const dateStr = leg.created_at ? new Date(leg.created_at).toLocaleDateString('es-CO', { year: 'numeric', month: '2-digit', day: '2-digit' }) : (leg.fecha || '-');
                  const timeStr = leg.created_at ? new Date(leg.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: true }) : '';

                  return (
                    <tr key={leg.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => onSelectGasto(leg)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-colors"
                            title="Ver Detalle"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {/* Botón Copiar link de aprobación */}
                          <button
                            onClick={(e) => handleCopyLink(leg.id, e)}
                            className={`p-1.5 rounded-lg border transition-all ${
                              copiedId === leg.id
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                                : 'bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-600 border-slate-200'
                            }`}
                            title={copiedId === leg.id ? '¡Link de aprobación copiado!' : 'Copiar link de aprobación'}
                          >
                            {copiedId === leg.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600 stroke-[2.5]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>

                          {/* Botón Enviar a SAP */}
                          <button
                            onClick={() => handleEnviarSAP(leg)}
                            disabled={syncingId === leg.id}
                            className="p-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 transition-colors disabled:opacity-50 flex items-center gap-1"
                            title="Enviar borrador a SAP Service Layer"
                          >
                            {syncingId === leg.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 font-semibold text-slate-900">
                        {leg.usuarioNombre}
                        <p className="text-[10px] text-slate-500 font-normal">{leg.usuarioEmail}</p>
                      </td>

                      <td className="py-3.5 px-4 max-w-xs">
                        <p className="truncate font-medium text-slate-800">{leg.motivo || 'Legalización de Gastos'}</p>
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono text-slate-500">
                        {formatCOP(leg.anticipoRecibido)}
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono font-bold text-slate-900">
                        {formatCOP(leg.totalGastos)}
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono font-bold">
                        <span className={leg.saldoDiferencia >= 0 ? 'text-emerald-600' : 'text-blue-600'}>
                          {formatCOP(leg.saldoDiferencia)}
                        </span>
                      </td>

                      <td className="py-3.5 px-4">
                        <select
                          value={leg.estado}
                          onChange={(e) => handleStatusChange(leg, e.target.value as Legalizacion['estado'])}
                          className={`text-[11px] font-bold rounded-lg px-2 py-1 border transition-all cursor-pointer shadow-xs focus:outline-none focus:ring-2 ${
                            leg.estado === 'aprobado'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300 focus:ring-emerald-500 hover:bg-emerald-100'
                              : leg.estado === 'rechazado'
                              ? 'bg-rose-50 text-rose-800 border-rose-300 focus:ring-rose-500 hover:bg-rose-100'
                              : leg.estado === 'pagado'
                              ? 'bg-blue-50 text-blue-800 border-blue-300 focus:ring-blue-500 hover:bg-blue-100'
                              : 'bg-amber-50 text-amber-800 border-amber-300 focus:ring-amber-500 hover:bg-amber-100'
                          }`}
                          title="Cambiar estado manualmente"
                        >
                          <option value="pendiente">⏳ Por aprobar</option>
                          <option value="aprobado">✅ Aprobado</option>
                          <option value="rechazado">❌ Rechazado</option>
                        </select>
                      </td>

                      <td className="py-3.5 px-4">
                        {(() => {
                          const currentGestion = String(localGestion[leg.id] ?? leg.gestionContable ?? '').toLowerCase().trim() === 'procesado' ? 'Procesado' : 'Por procesar';
                          return (
                            <select
                              value={currentGestion}
                              onChange={(e) => {
                                const val = e.target.value as 'Por procesar' | 'Procesado';
                                setLocalGestion((prev) => ({ ...prev, [leg.id]: val }));
                                onUpdateGestionContable?.(leg.id, val);
                              }}
                              className={`text-[11px] font-bold rounded-lg px-2.5 py-1 border transition-all cursor-pointer focus:outline-none focus:ring-2 shadow-xs ${
                                currentGestion === 'Procesado'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 focus:ring-emerald-500 hover:bg-emerald-100'
                                  : 'bg-amber-50 text-amber-800 border-amber-300 focus:ring-amber-500 hover:bg-amber-100'
                              }`}
                            >
                              <option value="Por procesar">⏳ Por procesar</option>
                              <option value="Procesado">✅ Procesado</option>
                            </select>
                          );
                        })()}
                      </td>

                      <td className="py-3.5 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                        {(() => {
                          const isChecked = localPagoCruce[leg.id] !== undefined ? localPagoCruce[leg.id] : !!leg.pagoCruceGestionado;
                          return (
                            <button
                              type="button"
                              onClick={(e) => handleTogglePagoCruce(leg.id, isChecked, e)}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-xs select-none ${
                                isChecked
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100 hover:border-emerald-400'
                                  : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100 hover:text-slate-700 hover:border-slate-300'
                              }`}
                              title={isChecked ? 'Clic para desmarcar (Pendiente)' : 'Clic para marcar (Gestionado)'}
                            >
                              <div
                                className={`w-4 h-4 rounded flex items-center justify-center border transition-all ${
                                  isChecked
                                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-2xs'
                                    : 'bg-white border-slate-300'
                                }`}
                              >
                                {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                              </div>
                              <span className="font-semibold">{isChecked ? 'Gestionado' : 'Pendiente'}</span>
                            </button>
                          );
                        })()}
                      </td>

                      <td className="py-3.5 px-4">
                        {leg.aprobadorNombre || leg.aprobadorEmail ? (
                          <div>
                            <p className="font-semibold text-slate-900">{leg.aprobadorNombre || '—'}</p>
                            {leg.aprobadorEmail && (
                              <p className="text-[10px] text-slate-500 font-normal">{leg.aprobadorEmail}</p>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px] font-mono">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-slate-700">
                        {leg.estado === 'aprobado' || leg.estado === 'pagado' ? (
                          <div>
                            <p className="font-semibold text-emerald-800">
                              {formatFecha(leg.fechaAprobacion || leg.updated_at)}
                            </p>
                            <p className="text-[10px] text-slate-400">
                              {formatHora(leg.fechaAprobacion || leg.updated_at)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px] font-mono">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-slate-700">
                        {String(localGestion[leg.id] ?? leg.gestionContable ?? '').toLowerCase().trim() === 'procesado' ? (
                          <div>
                            <p className="font-semibold text-blue-900">
                              {formatFecha(leg.fechaProcesado || leg.updated_at)}
                            </p>
                            <p className="text-[10px] text-slate-400">
                              {formatHora(leg.fechaProcesado || leg.updated_at)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px] font-mono">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-center">
                        <div className="flex flex-col items-center justify-center">
                          {hasSap ? (
                            <span className="font-mono font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded text-[11px] mb-0.5">
                              Doc: #{leg.sapDocEntry}
                            </span>
                          ) : (
                            <span className="font-mono font-bold text-blue-900 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded text-[11px] mb-0.5">
                              {leg.codigo}
                            </span>
                          )}
                          <span className="text-[10px] text-slate-400 font-medium">
                            {dateStr} {timeStr && `• ${timeStr}`}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };
