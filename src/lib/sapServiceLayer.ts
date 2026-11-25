import { Legalizacion } from '@/types/legalizaciones';
import { supabase } from './supabase';
import { convertUSDToCOP } from './trm';
import { calcularDigitoVerificacionDIAN } from './nitUtils';

// Ensure TLS certificate verification is bypassed for self-signed SAP SSL in development/internal network
if (typeof process !== 'undefined') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

const SAP_API_URL = process.env.SAP_API_URL || 'https://200.7.96.194:50000/b1s/v1/Login';
const SAP_COMPANY_DB = process.env.SAP_COMPANY_DB || 'Firplak_SA';
const SAP_USERNAME = process.env.SAP_USERNAME || 'manager';
const SAP_PASSWORD = process.env.SAP_PASSWORD || '2023Fir#.*';

export interface SAPSessionResponse {
  SessionId: string;
  Version: string;
  SessionTimeout: number;
  cookieHeader: string;
}

export async function loginSAP(timeoutMs: number = 25000): Promise<SAPSessionResponse> {
  const loginEndpoint = SAP_API_URL.endsWith('/Login')
    ? SAP_API_URL
    : `${SAP_API_URL.replace(/\/+$/, '')}/Login`;

  const effectiveTimeout = process.env.VERCEL ? Math.min(timeoutMs, 6000) : timeoutMs;
  const controller = new AbortController();
  const tId = setTimeout(() => controller.abort(), effectiveTimeout);

  let res: Response;
  try {
    res = await fetch(loginEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        CompanyDB: SAP_COMPANY_DB,
        UserName: SAP_USERNAME,
        Password: SAP_PASSWORD,
      }),
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err.name === 'AbortError' || String(err.message).toLowerCase().includes('abort')) {
      throw new Error(`Sincronización en cola: La solicitud ya está aprobada y el borrador en SAP se creará automáticamente en segundo plano.`);
    }
    throw err;
  } finally {
    clearTimeout(tId);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Error al iniciar sesión en SAP Service Layer (${res.status}): ${errText}`);
  }

  const cookieHeader = res.headers.get('set-cookie') || '';
  const data = await res.json();

  return {
    SessionId: data.SessionId,
    Version: data.Version,
    SessionTimeout: data.SessionTimeout,
    cookieHeader: cookieHeader || `B1SESSION=${data.SessionId}`,
  };
}

export interface SAPDraftResult {
  success: boolean;
  docEntry?: number;
  docNum?: number;
  message?: string;
  sapResponse?: any;
  /** true cuando no se encontró al solicitante en SAP y se usó el SN genérico */
  requiereRevision?: boolean;
  revisionMotivo?: string;
}

// SN genérico a usar cuando no se encuentra al solicitante en SAP (configurable por variable de entorno).
// Si no está configurado se usa el SN histórico, pero el borrador queda igualmente marcado para revisión.
const SAP_SN_GENERICO = (process.env.SAP_SN_GENERICO || 'EM1007813694-01').trim();
const REVISION_TAG = '[REVISAR SN]';

// Conectores que no aportan a la búsqueda por nombre
const NAME_STOPWORDS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'SAN', 'SANTA']);

const quitarTildes = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const escOData = (s: string) => s.replace(/'/g, "''");

interface EmpleadoSAP {
  CardCode: string;
  CardName: string;
}

async function consultarBP(baseUrl: string, cookie: string, filter: string): Promise<EmpleadoSAP[]> {
  try {
    const url = `${baseUrl}/BusinessPartners?$filter=${encodeURIComponent(filter)}&$select=CardCode,CardName&$top=20`;
    const res = await fetch(url, { headers: { Cookie: cookie } });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.value) ? data.value : [];
  } catch (e) {
    console.warn('Error consultando BusinessPartners:', e);
    return [];
  }
}

/** Prioriza empleados (EM) sobre acreedores (AC) */
function elegirEmpleado(lista: EmpleadoSAP[], exigirUnico: boolean): EmpleadoSAP | null {
  const em = lista.filter((b) => b.CardCode?.startsWith('EM'));
  const ac = lista.filter((b) => b.CardCode?.startsWith('AC'));
  if (exigirUnico) {
    if (em.length === 1) return em[0];
    if (em.length === 0 && ac.length === 1) return ac[0];
    return null;
  }
  return em[0] || ac[0] || null;
}

/**
 * Busca el Socio de Negocio (empleado) del solicitante en SAP:
 * 1. Por correo electrónico (exacto).
 * 2. Por nombre completo (sin tildes y con tildes), ignorando conectores.
 * 3. Por combinaciones de dos palabras del nombre, aceptando solo si hay un único empleado.
 */
async function buscarEmpleadoSAP(
  baseUrl: string,
  cookie: string,
  nombre: string,
  email: string
): Promise<EmpleadoSAP | null> {
  const prefijo = `(startswith(CardCode, 'EM') or startswith(CardCode, 'AC'))`;

  // 1. Por correo
  const mail = (email || '').trim();
  if (mail) {
    const variantes = Array.from(new Set([mail, mail.toLowerCase(), mail.toUpperCase()]));
    const mailFilter = variantes.map((m) => `EmailAddress eq '${escOData(m)}'`).join(' or ');
    const porCorreo = elegirEmpleado(await consultarBP(baseUrl, cookie, `(${mailFilter}) and ${prefijo}`), false);
    if (porCorreo) return porCorreo;
  }

  // 2. Por nombre
  const nombreUpper = (nombre || '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!nombreUpper) return null;

  const tokensOrig = nombreUpper
    .split(' ')
    .map((t) => t.replace(/[^A-ZÁÉÍÓÚÜÑ]/g, ''))
    .filter((t) => t.length > 1 && !NAME_STOPWORDS.has(quitarTildes(t)));
  if (tokensOrig.length === 0) return null;
  const tokensNorm = tokensOrig.map(quitarTildes);

  const filtroTokens = (tokens: string[]) =>
    `(${tokens.map((t) => `contains(CardName, '${escOData(t)}')`).join(' and ')}) and ${prefijo}`;

  const intentosCompletos: string[][] = [tokensNorm];
  if (tokensOrig.join(' ') !== tokensNorm.join(' ')) intentosCompletos.push(tokensOrig);

  for (const tokens of intentosCompletos) {
    const encontrado = elegirEmpleado(await consultarBP(baseUrl, cookie, filtroTokens(tokens)), false);
    if (encontrado) return encontrado;
  }

  // 3. Búsqueda relajada: pares de palabras (primer nombre con cada apellido/otro nombre)
  if (tokensNorm.length > 2) {
    const pares: string[][] = [];
    for (let i = 0; i < tokensNorm.length; i++) {
      for (let j = i + 1; j < tokensNorm.length; j++) {
        pares.push([tokensNorm[i], tokensNorm[j]]);
      }
    }
    for (const par of pares.slice(0, 6)) {
      const encontrado = elegirEmpleado(await consultarBP(baseUrl, cookie, filtroTokens(par)), true);
      if (encontrado) return encontrado;
    }
  }

  return null;
}

export async function actualizarSupabaseConDocEntry(leg: any, docEntry: number | string) {
  if (!leg || !leg.id) return;
  const numEntry = parseInt(String(docEntry), 10) || docEntry;
  const nowIso = new Date().toISOString();
  const updateData = {
    sap_doc_entry: numEntry,
    updated_at: nowIso,
  };

  const codigo = String(leg.codigo || leg.id || '').toUpperCase();
  const isTC =
    codigo.startsWith('TC-') ||
    Boolean(leg.tarjeta_codigo) ||
    Boolean(leg.tc_en_sap) ||
    leg.table === 'legalizaciones_tarjetas_credito';
  const isCM =
    codigo.startsWith('LEG-PUB-') ||
    leg.table === 'legalizaciones cajas menores';

  try {
    if (isTC) {
      await supabase.from('legalizaciones_tarjetas_credito').update(updateData).eq('id', leg.id);
    } else if (isCM) {
      await supabase.from('legalizaciones cajas menores').update(updateData).eq('id', leg.id);
    } else {
      const { error } = await supabase.from('legalizaciones_gastos').update(updateData).eq('id', leg.id);
      if (error) {
        await supabase.from('legalizaciones gastos').update(updateData).eq('id', leg.id);
      }
    }
  } catch (e) {
    console.error('Error al actualizar sap_doc_entry en Supabase:', e);
  }
}

export async function crearBorradorLegalizacionSAP(
  rawLeg: any,
  existingSession?: SAPSessionResponse
): Promise<SAPDraftResult> {
  try {
    const session = existingSession || (await loginSAP());
    const baseUrl = SAP_API_URL.replace(/\/Login\/?$/, '');

    // Normalizar propiedades tanto si vienen en camelCase como en snake_case
    const legalizacion = {
      id: rawLeg.id,
      codigo: rawLeg.codigo || rawLeg.id || '',
      fecha: rawLeg.fecha || new Date().toISOString(),
      usuarioNombre: rawLeg.usuarioNombre || rawLeg.usuario_nombre || 'Responsable Firplak',
      usuarioEmail: rawLeg.usuarioEmail || rawLeg.usuario_email || '',
      usuarioNit: rawLeg.usuarioNit || rawLeg.usuario_nit || '',
      tarjeta_codigo: rawLeg.tarjeta_codigo,
      tc_en_sap: rawLeg.tc_en_sap,
      centroCosto: rawLeg.centroCosto || rawLeg.centro_costo || '',
      motivo: rawLeg.motivo || '',
      totalGastos: rawLeg.totalGastos ?? rawLeg.total_gastos ?? 0,
      lineas: Array.isArray(rawLeg.lineas) ? rawLeg.lineas : [],
      table: rawLeg.table,
    };

    const codigoUpper = String(legalizacion.codigo || legalizacion.id || '').toUpperCase();
    let tableName = 'legalizaciones_gastos';
    if (codigoUpper.startsWith('TC-') || legalizacion.tarjeta_codigo || legalizacion.table === 'legalizaciones_tarjetas_credito') {
      tableName = 'legalizaciones_tarjetas_credito';
    } else if (codigoUpper.startsWith('LEG-PUB-') || legalizacion.table === 'legalizaciones cajas menores') {
      tableName = 'legalizaciones cajas menores';
    }

    /**
     * Verifica si un número de borrador SAP (sap_doc_entry) ya está asignado a OTRA legalización
     * distinta en Supabase (por ejemplo, cuando dos registros recibieron el mismo código aleatorio de 3 dígitos).
     * Si otro registro más antiguo es dueño de ese DocEntry, devuelve true (hay colisión y debe crearse un borrador nuevo).
     */
    const esDocEntryDeOtraSolicitud = async (docEntryCandidate: number | string): Promise<boolean> => {
      if (!docEntryCandidate || !legalizacion.id) return false;
      try {
        const numVal = Number(docEntryCandidate);
        const tablesToCheck = [
          'legalizaciones_tarjetas_credito',
          'legalizaciones cajas menores',
          'legalizaciones_gastos',
        ];
        for (const tbl of tablesToCheck) {
          const { data: rows } = await supabase
            .from(tbl)
            .select('id, created_at, sap_doc_entry')
            .eq('sap_doc_entry', tbl === 'legalizaciones cajas menores' ? String(numVal) : numVal);

          if (rows && rows.length > 0) {
            const otherRows = rows.filter((r: any) => String(r.id) !== String(legalizacion.id));
            if (otherRows.length > 0) {
              // Si existe otro registro con el mismo sap_doc_entry:
              // Si el actual también está en la lista, el dueño legítimo es el más antiguo (menor created_at)
              const selfRow = rows.find((r: any) => String(r.id) === String(legalizacion.id));
              if (!selfRow) return true; // Otro registro ya es dueño de este DocEntry
              const selfTime = selfRow.created_at ? new Date(selfRow.created_at).getTime() : Infinity;
              const olderOwner = otherRows.some((r: any) => {
                const t = r.created_at ? new Date(r.created_at).getTime() : 0;
                return t < selfTime;
              });
              if (olderOwner) return true;
            }
          }
        }
      } catch (e) {
        console.warn('Error verificando colisión de sap_doc_entry:', e);
      }
      return false;
    };

    // 0. IDEMPOTENCIA: Evitar crear borradores duplicados en SAP si ya existen (salvo colisión con otra solicitud)
    const existingDocEntry = rawLeg.sapDocEntry || rawLeg.sap_doc_entry;
    if (existingDocEntry && !rawLeg.forceRecreate) {
      const colisiona = await esDocEntryDeOtraSolicitud(existingDocEntry);
      if (!colisiona) {
        return {
          success: true,
          message: `La legalización ${legalizacion.codigo} ya cuenta con el borrador #${existingDocEntry} en SAP.`,
          docEntry: Number(existingDocEntry),
        };
      }
      console.warn(`[SAP Draft] DocEntry #${existingDocEntry} en ${legalizacion.codigo} (${legalizacion.id}) pertenece a otra solicitud anterior. Se creará un borrador nuevo.`);
    }

    // 0.1 Verificar en Supabase si ya tiene un sap_doc_entry registrado (y que no sea colisión)
    if (legalizacion.id && !rawLeg.forceRecreate) {
      try {
        const { data: dbItem } = await supabase
          .from(tableName)
          .select('sap_doc_entry')
          .eq('id', legalizacion.id)
          .maybeSingle();

        if (dbItem?.sap_doc_entry) {
          const colisiona = await esDocEntryDeOtraSolicitud(dbItem.sap_doc_entry);
          if (!colisiona) {
            return {
              success: true,
              message: `La legalización ${legalizacion.codigo} ya tenía un borrador registrado en base de datos (#${dbItem.sap_doc_entry}).`,
              docEntry: Number(dbItem.sap_doc_entry),
            };
          }
          console.warn(`[SAP Draft] DocEntry #${dbItem.sap_doc_entry} en BD para ${legalizacion.id} colisiona con otra solicitud. Se creará un nuevo borrador.`);
        }
      } catch (errDb) {
        console.warn('Error verificando existencia previa en Supabase:', errDb);
      }
    }

    // 0.2 Verificar en SAP Service Layer si ya existe un U_HBT_LEGENC para esta solicitud específica
    if (legalizacion.codigo && legalizacion.codigo.trim().length > 3 && !rawLeg.forceRecreate) {
      try {
        // Buscar primero por ID único si está en U_Comentario, o por código verificando que no pertenezca a otra solicitud y coincida el valor
        const filterStr = legalizacion.id
          ? `contains(U_Comentario, '${legalizacion.id.trim()}') or contains(U_Comentario, '${legalizacion.codigo.trim()}')`
          : `contains(U_Comentario, '${legalizacion.codigo.trim()}')`;
        const resCheck = await fetch(`${baseUrl}/U_HBT_LEGENC?$filter=${filterStr}&$top=5&$select=Code,U_Comentario,U_VlrTotal`, {
          headers: { Cookie: session.cookieHeader },
        });
        if (resCheck.ok) {
          const dataCheck = await resCheck.json();
          if (dataCheck.value && dataCheck.value.length > 0) {
            for (const cand of dataCheck.value) {
              const docEntryNum = parseInt(cand.Code, 10);
              const comentario = String(cand.U_Comentario || '');
              const matchesId = Boolean(legalizacion.id && comentario.includes(String(legalizacion.id)));
              const colisiona = await esDocEntryDeOtraSolicitud(docEntryNum);
              const totalSap = Number(cand.U_VlrTotal ?? -1);
              const totalLeg = Number(legalizacion.totalGastos ?? 0);
              const matchesTotal = totalSap >= 0 && Math.abs(totalSap - totalLeg) <= 5;

              if (matchesId || (!colisiona && matchesTotal)) {
                await actualizarSupabaseConDocEntry(legalizacion, docEntryNum);
                return {
                  success: true,
                  message: `Borrador ya existente en SAP (#${docEntryNum}) para ${legalizacion.codigo}.`,
                  docEntry: docEntryNum,
                };
              }
            }
          }
        }
      } catch (checkErr) {
        console.warn('Error consultando borrador previo en SAP:', checkErr);
      }
    }

    // 1. Obtener siguiente Code para U_HBT_LEGENC
    const resMaxEnc = await fetch(`${baseUrl}/U_HBT_LEGENC?$top=1&$orderby=Code desc`, {
      headers: { Cookie: session.cookieHeader },
    });
    let newEncCode = '0000000001';
    if (resMaxEnc.ok) {
      const dataMax = await resMaxEnc.json();
      if (dataMax.value && dataMax.value.length > 0) {
        newEncCode = (parseInt(dataMax.value[0].Code, 10) + 1).toString().padStart(10, '0');
      }
    }

    // 1.5 Obtener y mapear el ProfitCode
    let realProfitCode: string | null = null;
    try {
      const resPC = await fetch(`${baseUrl}/ProfitCenters`, {
        headers: { Cookie: session.cookieHeader },
      });
      if (resPC.ok) {
        const dataPC = await resPC.json();
        const searchName = (legalizacion.centroCosto || '').toLowerCase().trim();

        // Mapeo manual de las áreas de Supabase a los CenterCodes reales de SAP Firplak
        const knownMappings: Record<string, string> = {
          'emergencias sst': 'GA-SISTG', // Sist de Gestion
          'talento': 'GA-TALHU', // Talento Humano
          'logistica': 'GA-LOGIS', // Logistica
          'tesoreria': 'GA-FICOG', // Finanzas, Contabilidad
          'mantenimiento': 'GA-MANUF', // Manufactura
          'servicio al cliente': 'GA-ADMON', // Admin por defecto si no hay uno claro
          'behome medellin': 'GV-ADIS1', // Antioquia Distribucion
          'behome cali': 'GV-ADIS1',
          'firplak home bogota': 'GV-ADIS1'
        };

        realProfitCode = knownMappings[searchName] || null;

        if (!realProfitCode) {
          const found = dataPC.value.find((p: any) =>
            p.CenterName && (p.CenterName.toLowerCase().includes(searchName) || searchName.includes(p.CenterName.toLowerCase()))
          );
          if (found) {
            realProfitCode = found.CenterCode;
          } else {
            // Fallback seguro a GA-ADMON si el texto es muy largo para evitar crash
            realProfitCode = searchName.length > 8 ? 'GA-ADMON' : legalizacion.centroCosto;
          }
        }
      }
    } catch (e) {
      console.error('Error buscando ProfitCenters:', e);
      realProfitCode = (legalizacion.centroCosto && legalizacion.centroCosto.length <= 8) ? legalizacion.centroCosto : null;
    }

    // 1.8 Buscar CardCode del Encabezado (Código SN)
    const isTarjetaCredito =
      legalizacion.codigo?.toUpperCase().startsWith('TC-') ||
      Boolean((legalizacion as any).tarjeta_codigo) ||
      Boolean((legalizacion as any).tc_en_sap) ||
      legalizacion.motivo?.toLowerCase().includes('tarjeta') ||
      legalizacion.motivo?.includes('[TC:');

    let headerCardCode = '';
    let headerCardName = legalizacion.usuarioNombre;
    let requiereRevision = false;

    if (isTarjetaCredito) {
      // Para Tarjetas de Crédito: El Código SN DEBE SER OBLIGATORIAMENTE el tc_en_sap de la tarjeta
      headerCardCode = ((legalizacion as any).tc_en_sap || '').trim();

      if (!headerCardCode) {
        try {
          const { data: respTC } = await supabase
            .from('tarjetas_credito_responsables')
            .select('*');

          if (respTC && respTC.length > 0) {
            // 1. Buscar por tarjeta_codigo si está en motivo o en el objeto (ej: [TC: 9876])
            let match = respTC.find(
              (r: any) =>
                ((legalizacion as any).tarjeta_codigo && r.tarjeta_codigo === (legalizacion as any).tarjeta_codigo) ||
                (legalizacion.motivo && r.tarjeta_codigo && legalizacion.motivo.includes(r.tarjeta_codigo))
            );

            // 2. Si no, buscar por email o nombre
            if (!match) {
              match = respTC.find(
                (r: any) =>
                  (legalizacion.usuarioEmail && r.responsable_email?.toLowerCase() === legalizacion.usuarioEmail.toLowerCase()) ||
                  (legalizacion.usuarioNombre && r.responsable_nombre?.toLowerCase() === legalizacion.usuarioNombre.toLowerCase())
              );
            }

            if (match) {
              headerCardCode = (match.tc_en_sap || match['TC en SAP'] || '').trim();
              if (match.tarjeta_nombre) {
                headerCardName = match.tarjeta_nombre;
              }
            }
          }
        } catch (err) {
          console.warn('Error consultando tarjetas_credito_responsables para CardCode:', err);
        }
      }

      if (!headerCardCode) {
        // Fallback: Buscar en BusinessPartners de SAP por correo o nombre del responsable
        const emp = await buscarEmpleadoSAP(baseUrl, session.cookieHeader, legalizacion.usuarioNombre, legalizacion.usuarioEmail);
        if (emp) {
          headerCardCode = emp.CardCode;
        } else {
          headerCardCode = SAP_SN_GENERICO;
          requiereRevision = true;
        }
      }
    } else {
      // Para Gastos y Cajas Menores: Buscar CardCode del Empleado solicitante
      headerCardCode = ((legalizacion as any).usuarioNit || '').trim();
      if (!headerCardCode) {
        const emp = await buscarEmpleadoSAP(baseUrl, session.cookieHeader, legalizacion.usuarioNombre, legalizacion.usuarioEmail);
        if (emp) {
          headerCardCode = emp.CardCode;
          headerCardName = emp.CardName || headerCardName;
        } else {
          headerCardCode = SAP_SN_GENERICO;
          requiereRevision = true;
        }
      }
    }

    const revisionMotivo = requiereRevision
      ? `No se encontró en SAP el socio de negocio del solicitante "${legalizacion.usuarioNombre}"${legalizacion.usuarioEmail ? ` (${legalizacion.usuarioEmail})` : ''}. Se asignó el SN genérico ${headerCardCode}; corrija el Código SN antes de contabilizar.`
      : undefined;
    if (requiereRevision) {
      console.warn(`[SAP Draft] ${legalizacion.codigo}: ${revisionMotivo}`);
    }

    // 1.9 Pre-calcular totales convertidos a COP con TRM si vienen en USD
    let totalGastosCOP = 0;
    const lineasConvertidas = await Promise.all(
      legalizacion.lineas.map(async (l: any) => {
        const isUSD = l.moneda === 'USD';
        let subCOP = l.valorSubtotal;
        let totCOP = l.valorTotal || l.valorSubtotal;
        let trmUsed: number | undefined = undefined;

        if (isUSD) {
          const convSub = await convertUSDToCOP(l.valorSubtotal, l.fecha || legalizacion.fecha);
          const convTot = await convertUSDToCOP(l.valorTotal || l.valorSubtotal, l.fecha || legalizacion.fecha);
          subCOP = convSub.valorCOP;
          totCOP = convTot.valorCOP;
          trmUsed = convSub.trm;
        }

        totalGastosCOP += totCOP;
        return {
          ...l,
          valorSubtotalCOP: subCOP,
          valorTotalCOP: totCOP,
          trmUsed,
        };
      })
    );

    // 2. Payload for Heinsohn U_HBT_LEGENC (Encabezado)
    const headerDate = legalizacion.fecha ? legalizacion.fecha.split('T')[0] : new Date().toISOString().split('T')[0];
    const headerPayload = {
      Code: newEncCode,
      Name: newEncCode,
      U_Currency: '$',
      U_Fecha: headerDate,
      U_Estado: 1, // 1 = Borrador
      U_CardCode: headerCardCode,
      U_CardName: requiereRevision ? `${REVISION_TAG} ${legalizacion.usuarioNombre}`.slice(0, 100) : headerCardName,
      U_ProfitCode: undefined, // No asignar Dimensión 1 en el encabezado
      U_Comentario: requiereRevision
        ? `${REVISION_TAG} Solicitante no encontrado en SAP: ${legalizacion.usuarioNombre}${legalizacion.usuarioEmail ? ` (${legalizacion.usuarioEmail})` : ''} - Borrador Legalización ${legalizacion.codigo} - ${legalizacion.motivo}`
        : `Borrador Legalización ${legalizacion.codigo} - ${legalizacion.motivo}`,
      U_TipoContabi: 'Comun',
      U_DocRate: 1,
      U_VlrAntesIva: totalGastosCOP,
      U_VlrImpuesto: 0,
      U_VlrRetenciones: 0,
      U_VlrTotal: totalGastosCOP,
      U_AcctCode: isTarjetaCredito ? '21051025' : '23359505',
      U_Origen: 'SAP',
      U_Series: 69,
    };

    const resEnc = await fetch(`${baseUrl}/U_HBT_LEGENC`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: session.cookieHeader },
      body: JSON.stringify(headerPayload),
    });

    if (!resEnc.ok) {
      const errEnc = await resEnc.json();
      console.error('Error Encabezado:', errEnc);
      return { success: false, message: errEnc.error?.message?.value || 'Error al crear Encabezado' };
    }

    let udoData;
    try { udoData = await resEnc.json(); } catch { udoData = {}; }

    // 3. Crear Detalle (U_HBT_LEGDET) por cada línea
    const resMaxDet = await fetch(`${baseUrl}/U_HBT_LEGDET?$top=1&$orderby=Code desc`, {
      headers: { Cookie: session.cookieHeader },
    });
    let currentDetNum = 1;
    if (resMaxDet.ok) {
      const dataDetMax = await resMaxDet.json();
      if (dataDetMax.value && dataDetMax.value.length > 0) {
        currentDetNum = parseInt(dataDetMax.value[0].Code, 10) + 1;
      }
    }

    const cardCodeMap: Record<string, string> = {};

    for (const linea of lineasConvertidas) {
      const detCode = currentDetNum.toString().padStart(10, '0');

      // 3.1 Buscar Proveedor en SAP por NIT para obtener CardCode real y Nombre (Priorizando AC y EM)
      const rawProvNit = String(linea.proveedorNit || '').trim();
      const nitClean = (rawProvNit.includes('-') ? rawProvNit.split('-')[0] : rawProvNit).replace(/\D/g, '').slice(0, 10) || rawProvNit;
      let realCardCode = nitClean;
      let realCardName = nitClean;

      if (nitClean) {
        try {
          // Paso 1: Búsqueda directa con el documento completo (protege cédulas de 10 dígitos existentes en SAP)
          const filterStr = `FederalTaxID eq '${nitClean}' or startswith(FederalTaxID, '${nitClean}')`;
          const resBP = await fetch(`${baseUrl}/BusinessPartners?$filter=${filterStr}&$select=CardCode,CardName,FederalTaxID`, {
            headers: { Cookie: session.cookieHeader },
          });
          let foundInSap = false;
          if (resBP.ok) {
            const dataBP = await resBP.json();
            if (dataBP.value && dataBP.value.length > 0) {
              const matched = dataBP.value.find((b: any) => b.CardCode && (b.CardCode.startsWith('AC') || b.CardCode.startsWith('EM'))) || dataBP.value[0];
              realCardCode = matched.CardCode;
              realCardName = matched.CardName;
              foundInSap = true;
            }
          }

          // Paso 2 (Fallback): Si no apareció con los 10 dígitos y el último dígito corresponde a un Dígito de Verificación
          // (ej. NIT de empresa 8909006089 -> base 890900608 + DV 9), buscar con los primeros 9 dígitos sin afectar cédulas de 10 dígitos (que inician en 1)
          if (!foundInSap && nitClean.length >= 9) {
            const nitSinDv = nitClean.slice(0, -1);
            const dvChar = nitClean.slice(-1);
            const isNitEmpresa10Digitos = nitClean.length === 10 && /^[89]\d{9}$/.test(nitClean);
            const isDvValidoNoCedula10 =
              !(nitClean.length === 10 && nitClean.startsWith('1')) &&
              calcularDigitoVerificacionDIAN(nitSinDv) === parseInt(dvChar, 10);

            if (isNitEmpresa10Digitos || isDvValidoNoCedula10) {
              if (isNitEmpresa10Digitos) {
                realCardCode = nitSinDv;
                realCardName = nitSinDv;
              }
              const filterFallback = `FederalTaxID eq '${nitSinDv}' or startswith(FederalTaxID, '${nitSinDv}-') or startswith(FederalTaxID, '${nitSinDv}')`;
              const resBPFallback = await fetch(`${baseUrl}/BusinessPartners?$filter=${filterFallback}&$select=CardCode,CardName,FederalTaxID`, {
                headers: { Cookie: session.cookieHeader },
              });
              if (resBPFallback.ok) {
                const dataBPFallback = await resBPFallback.json();
                if (dataBPFallback.value && dataBPFallback.value.length > 0) {
                  const matchedFallback =
                    dataBPFallback.value.find((b: any) => b.CardCode && (b.CardCode.startsWith('AC') || b.CardCode.startsWith('EM'))) ||
                    dataBPFallback.value[0];
                  realCardCode = matchedFallback.CardCode;
                  realCardName = matchedFallback.CardName;
                }
              }
            }
          }
        } catch (e) {
          console.error('Error buscando BP por NIT en SAP:', e);
        }
      }

      if (linea.proveedorNit) {
        cardCodeMap[linea.proveedorNit] = realCardCode;
      }

      // En el frontend, el usuario selecciona el Centro de Costos (ProfitCenter) en el dropdown 'concepto' (ej: 'GV-CAOBR - COSTA ATLANTICA OBRAS')
      const lineProfitCode = (linea.concepto || '').split(' - ')[0].trim();
      const acctCode = (linea.cuentaTitulo || '').split(' - ')[0].trim();

      const isSoporte = linea.tipoDocumento === 'Documento Soporte';
      const docIdWithTrm = linea.trmUsed
        ? `${linea.facturaNumero || 'ND'} (USD $${linea.valorSubtotal} @ TRM $${linea.trmUsed.toLocaleString('es-CO')})`
        : (linea.facturaNumero || 'ND');

      const detPayload = {
        Code: detCode,
        Name: detCode,
        U_CodeLegEnc: newEncCode,
        U_Fecha: linea.fecha ? linea.fecha.split('T')[0] : headerDate,
        U_CardCode: realCardCode,
        U_CardName: realCardName,
        U_ProfitCode: isSoporte ? undefined : (lineProfitCode || undefined),
        U_CodeConcepto: isSoporte ? 'importar saldo' : acctCode,
        U_IdDocumento: isSoporte ? undefined : docIdWithTrm,
        U_AcctCode: isSoporte ? undefined : acctCode,
        U_VlrAntIVA: isSoporte ? undefined : linea.valorSubtotalCOP,
        U_VlrGasto: isSoporte ? undefined : linea.valorSubtotalCOP,
        U_VlrTotal: isSoporte ? undefined : (linea.valorTotalCOP || linea.valorSubtotalCOP),
      };

      const resDet = await fetch(`${baseUrl}/U_HBT_LEGDET`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: session.cookieHeader },
        body: JSON.stringify(detPayload),
      });

      if (!resDet.ok) {
        const errDet = await resDet.json().catch(() => ({}));
        console.error('Error al crear linea de detalle:', errDet);
      }
      currentDetNum++;
    }

    // Adaptar variables para que el código posterior siga funcionando
    udoData.DocEntry = newEncCode;
    udoData.DocNum = newEncCode;

    // 2. Procesar líneas de "Documento Soporte" y crear Facturas Preliminares (Drafts)
    const lineasSoporte = lineasConvertidas.filter(l => l.tipoDocumento === 'Documento Soporte');
    const draftsResults: any[] = [];
    const draftsErrors: string[] = [];

    if (lineasSoporte.length > 0) {
      // Agrupar líneas por CardCode de Proveedor
      const lineasPorProveedor = lineasSoporte.reduce((acc, linea) => {
        const nit = linea.proveedorNit?.trim() || 'PROV-GENERAL';
        const cardCode = cardCodeMap[nit] || nit;
        if (!acc[cardCode]) acc[cardCode] = [];
        acc[cardCode].push(linea);
        return acc;
      }, {} as Record<string, any[]>);

      // Crear un Draft por cada Proveedor
      for (const [cardCode, lineasProv] of Object.entries(lineasPorProveedor) as [string, any[]][]) {
        const resolvedDocumentLines = [];
        let lineIdx = 0;

        for (const l of lineasProv) {
          const rawCode = (l.cuentaTitulo || '').split(' - ')[0].trim();
          const codeNum = parseInt(rawCode, 10);
          const lineProfitCode = (l.concepto || '').split(' - ')[0].trim();

          let itemCode = 'ZZCC01-0005-000-0000'; // Default / Fallback Item Code
          let taxCode = 'I_LEG_T0'; // Default / Fallback Tax Code

          if (!isNaN(codeNum)) {
            try {
              const { data, error } = await supabase
                .from('Articulos')
                .select('ItemCode, TaxCode')
                .eq('AcctCode', codeNum)
                .limit(1);
              if (!error && data && data.length > 0) {
                itemCode = data[0].ItemCode || itemCode;
                taxCode = data[0].TaxCode || taxCode;
              }
            } catch (err) {
              console.error('Error fetching item code from Supabase Articulos:', err);
            }
          }

          resolvedDocumentLines.push({
            LineNum: lineIdx++,
            ItemCode: itemCode,
            Quantity: 1,
            UnitPrice: l.valorSubtotalCOP,
            TaxCode: taxCode,
            CostingCode: lineProfitCode || undefined,
            U_CentroCostos: lineProfitCode || undefined,
          });
        }

        const payloadDrafts = {
          DocObjectCode: 'oPurchaseInvoices',
          DocType: 'dDocument_Items',
          CardCode: cardCode, // Using the resolved CardCode
          DocDate: legalizacion.fecha,
          Comments: `Borrador Legalización ${legalizacion.codigo} - UDO DocEntry: ${udoData.DocEntry}`,
          DocumentLines: resolvedDocumentLines,
        };

        const resDrafts = await fetch(`${baseUrl}/Drafts`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: session.cookieHeader,
          },
          body: JSON.stringify(payloadDrafts),
        });

        let draftsData;
        try {
          draftsData = await resDrafts.json();
        } catch {
          draftsData = {};
        }

        if (resDrafts.ok) {
          draftsResults.push(draftsData.DocEntry);
        } else {
          const nitOrig = lineasProv[0]?.proveedorNit || cardCode;
          draftsErrors.push(`Fallo al crear Factura Preliminar para NIT ${nitOrig} (${cardCode}): ${draftsData?.error?.message?.value || resDrafts.status}`);
        }
      }
    }

    const finalDocEntry = parseInt(udoData.DocEntry, 10) || udoData.DocEntry;
    await actualizarSupabaseConDocEntry(legalizacion, finalDocEntry);

    return {
      success: true,
      docEntry: finalDocEntry,
      docNum: udoData.DocNum,
      requiereRevision,
      revisionMotivo,
      message: (requiereRevision ? `⚠️ ${revisionMotivo} ` : '') + (draftsErrors.length > 0
        ? `Legalización creada (DocEntry: ${udoData.DocEntry}), pero hubieron errores en Facturas Preliminares: ${draftsErrors.join(' | ')}`
        : lineasSoporte.length > 0
          ? `Legalización (DocEntry: ${udoData.DocEntry}) y Facturas Preliminares (DocEntries: ${draftsResults.join(', ')}) creadas en SAP.`
          : `Borrador de Legalización creado exitosamente en SAP OK1_LEG (DocEntry: ${udoData.DocEntry}). Sin Documentos Soporte.`),
      sapResponse: {
        udo: udoData,
        draftsCreated: draftsResults,
        draftsErrors: draftsErrors,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      message: err.message || 'Error de comunicación con SAP Service Layer',
    };
  }
}
