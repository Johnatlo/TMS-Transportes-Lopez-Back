/**
 * Datos de carga de los viajes del Cuadro pagos que no tienen manifiesto
 * (31/12/2026), para el libro de consecutivos y el reporte a la UIAF
 * (transacciones multiples de carga): municipio de cargue y descargue,
 * producto, remitente y destinatario.
 *
 * Los viajes con manifiesto los traen de su remesa del RNDC; estos no tienen
 * nada de eso, asi que salen de reglas por cliente que dio la empresa:
 * - Cartones America urbano: Cali -> Cali, de Cartones America a Cartones
 *   America, papel corrugado.
 * - Coop. de la Sabana: Mosquera -> Mosquera, de la Cooperativa a la
 *   Cooperativa, rollos.
 * - TP Formulados urbano: pegante, de TP Formulados a TP Formulados (Cali,
 *   o Yumbo si la ruta lo dice).
 * - Aburra Limpio: Itagui -> Cali, a Cartones America, carton reciclado (como
 *   sus viajes con manifiesto). Tolua Maderas: triplex desde Yumbo.
 * No entran los reconocidos, los que "no se facturan" ni los viajes para
 * otras transportadoras: solo los facturados a nombre de la empresa (factura
 * de solo numeros, la de World Office). De los demas clientes facturados por
 * la empresa salen los municipios de la ruta escrita; lo que no se sepa queda
 * en `faltan`, para completarlo. Mas adelante saldra de la plantilla del viaje.
 */

/** Una persona (remitente o destinatario): tipo de documento (N = NIT), numero y nombre. */
export interface PersonaCarga {
  tipoId: string;
  nit: string;
  nombre: string;
}

/** Lo que el libro necesita de un viaje sin manifiesto. */
export interface ViajeSinManifiesto {
  empresa: string | null;
  rutaManual: string | null;
  concepto: string | null;
  facturaNumero: string | null;
  reconocidoDeViajeId: number | null;
  tarifaNombre: string | null;
  tarifaRazonSocial: string | null;
}

/** Lo escrito a mano para un viaje (campos vacios = los de la regla). */
export interface CargaManual {
  codMunicipioCargue: string | null;
  producto: string | null;
  remitenteTipoId: string | null;
  remitenteNit: string | null;
  remitenteNombre: string | null;
  codMunicipioDescargue: string | null;
  destinatarioTipoId: string | null;
  destinatarioNit: string | null;
  destinatarioNombre: string | null;
}

/** Codigo DIVIPOLA de 8 digitos ("25473" -> "25473000"); null si viene vacio. Error si no es un codigo. */
export function codigoMunicipio(v: unknown): string | null {
  const t = String(v ?? "").replace(/\s/g, "");
  if (!t) return null;
  if (/^\d{5}$/.test(t)) return `${t}000`;
  if (/^\d{8}$/.test(t)) return t;
  throw new Error("El codigo de municipio debe tener 5 u 8 digitos (DIVIPOLA).");
}

/** Lo escrito a mano manda sobre lo deducido; vuelve a calcular lo que falta. */
export function conCargaManual(d: DatosCarga, m: Partial<CargaManual> | null | undefined): DatosCarga {
  if (!m) return d;
  const persona = (tipo: string | null | undefined, nit: string | null | undefined, nombre: string | null | undefined, antes: PersonaCarga | null) =>
    nit || nombre ? { tipoId: tipo || antes?.tipoId || "N", nit: nit || antes?.nit || "", nombre: nombre || antes?.nombre || "" } : antes;
  const r = {
    cliente: d.cliente,
    codMunicipioCargue: m.codMunicipioCargue || d.codMunicipioCargue,
    codMunicipioDescargue: m.codMunicipioDescargue || d.codMunicipioDescargue,
    producto: m.producto || d.producto,
    remitente: persona(m.remitenteTipoId, m.remitenteNit, m.remitenteNombre, d.remitente),
    destinatario: persona(m.destinatarioTipoId, m.destinatarioNit, m.destinatarioNombre, d.destinatario),
  };
  const faltan: string[] = [];
  if (!r.codMunicipioCargue) faltan.push("municipio de cargue");
  if (!r.codMunicipioDescargue) faltan.push("municipio de descargue");
  if (!r.producto) faltan.push("producto");
  if (!r.remitente?.nit) faltan.push("remitente");
  if (!r.destinatario?.nit) faltan.push("destinatario");
  return { ...r, faltan };
}

/** Datos de carga deducidos (codigos DIVIPOLA de 8 digitos). */
export interface DatosCarga {
  cliente: PersonaCarga | null;
  codMunicipioCargue: string | null;
  codMunicipioDescargue: string | null;
  producto: string | null;
  remitente: PersonaCarga | null;
  destinatario: PersonaCarga | null;
  /** Lo que no se pudo deducir (para completarlo). */
  faltan: string[];
}

const CARTONES: PersonaCarga = { tipoId: "N", nit: "8600267594", nombre: "CARTONES AMERICA" };
const COOP_SABANA: PersonaCarga = { tipoId: "N", nit: "8320055691", nombre: "COOPERATIVA DE SERVICIOS DE CARGA DE LA SABANA" };
const TP_FORMULADOS: PersonaCarga = { tipoId: "N", nit: "9015639411", nombre: "TP PRODUCTOS FORMULADOS S.A.S" };
const ABURRA: PersonaCarga = { tipoId: "N", nit: "9003825907", nombre: "CORPORACION ABURRA LIMPIO" };
const TOLUA: PersonaCarga = { tipoId: "N", nit: "9010125058", nombre: "TOLUA MADERAS Y HERRAJES SAS" };

/** Municipios que usan las reglas. */
export const MUNICIPIO = { CALI: "76001000", MOSQUERA: "25473000", YUMBO: "76892000", ITAGUI: "05360000", PEREIRA: "66001000" } as const;

/** Texto en mayusculas sin tildes. */
const normal = (t: string | null | undefined) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .trim();

/** true si la factura es de la empresa (World Office: solo numeros). */
export const facturaDeLaEmpresa = (f: string | null | undefined) => /^\s*\d+\s*$/.test(String(f ?? ""));

/**
 * "CALI-CALI", "yumbo -cali", "SOPO-MEDELLIN" -> [origen, destino] (null si no
 * se lee). "URBANO CALI" -> [CALI, CALI].
 */
export function puntasDeRuta(ruta: string | null | undefined): [string, string] | null {
  const r = normal(ruta).replace(/\d+$/, "");
  if (!r) return null;
  const urbano = r.match(/^URBANO\s+(.+)$/);
  if (urbano) return [urbano[1].trim(), urbano[1].trim()];
  const p = r.split(/\s*-\s*/).filter(Boolean);
  return p.length === 2 ? [p[0], p[1]] : null;
}

/**
 * Datos de carga de un viaje sin manifiesto, o null si el viaje no va en el
 * libro ni en el reporte (reconocido, no se factura, o de otra transportadora).
 * `municipioPorNombre` traduce "MEDELLIN" -> "05001000" para las rutas escritas.
 */
export function datosCargaSinManifiesto(v: ViajeSinManifiesto, municipioPorNombre: (nombre: string) => string | null = () => null): DatosCarga | null {
  const empresa = normal(v.empresa);
  const tarifa = `${normal(v.tarifaNombre)} ${normal(v.tarifaRazonSocial)}`;
  const factura = normal(v.facturaNumero);
  if (v.reconocidoDeViajeId || /RECONOCIDO/.test(`${empresa} ${normal(v.concepto)}`)) return null;
  if (/NO SE FACTURA/.test(factura)) return null;
  const puntas = puntasDeRuta(v.rutaManual);
  const codigo = (n: string | undefined) =>
    n ? (n === "CALI" ? MUNICIPIO.CALI : n === "YUMBO" ? MUNICIPIO.YUMBO : n === "MOSQUERA" ? MUNICIPIO.MOSQUERA : municipioPorNombre(n)) : null;
  const datos = (d: Omit<DatosCarga, "faltan">): DatosCarga => {
    const faltan: string[] = [];
    if (!d.codMunicipioCargue) faltan.push("municipio de cargue");
    if (!d.codMunicipioDescargue) faltan.push("municipio de descargue");
    if (!d.producto) faltan.push("producto");
    if (!d.remitente) faltan.push("remitente");
    if (!d.destinatario) faltan.push("destinatario");
    return { ...d, faltan };
  };

  if (/SABANA/.test(empresa) || /SABANA/.test(tarifa))
    return datos({
      cliente: COOP_SABANA,
      codMunicipioCargue: MUNICIPIO.MOSQUERA,
      codMunicipioDescargue: MUNICIPIO.MOSQUERA,
      producto: "ROLLOS",
      remitente: COOP_SABANA,
      destinatario: COOP_SABANA,
    });
  if (/FORMULADO/.test(empresa) || /PEGANTE|FORMULADO/.test(tarifa)) {
    const [o, d] = puntas ?? ["CALI", "CALI"];
    return datos({
      cliente: TP_FORMULADOS,
      codMunicipioCargue: codigo(o),
      codMunicipioDescargue: codigo(d),
      producto: "PEGANTE",
      remitente: TP_FORMULADOS,
      destinatario: TP_FORMULADOS,
    });
  }
  if (
    /CARTONES AMERICA|CORAME/.test(empresa) &&
    (/URBANO/.test(empresa) || /URBANO/.test(tarifa) || !puntas || (puntas[0] === "CALI" && puntas[1].startsWith("C")))
  )
    return datos({
      cliente: CARTONES,
      codMunicipioCargue: MUNICIPIO.CALI,
      codMunicipioDescargue: MUNICIPIO.CALI,
      producto: "PAPEL CORRUGADO",
      remitente: CARTONES,
      destinatario: CARTONES,
    });
  if (/ABURRA/.test(empresa))
    return datos({
      cliente: ABURRA,
      codMunicipioCargue: MUNICIPIO.ITAGUI,
      codMunicipioDescargue: MUNICIPIO.CALI,
      producto: "CARTON RECICLADO",
      remitente: ABURRA,
      destinatario: CARTONES,
    });
  if (/TOLUA/.test(empresa)) {
    const descargue = /PEREIRA/.test(tarifa) ? MUNICIPIO.PEREIRA : puntas ? codigo(puntas[1]) : null;
    return datos({
      cliente: TOLUA,
      codMunicipioCargue: MUNICIPIO.YUMBO,
      codMunicipioDescargue: descargue,
      producto: "TRIPLEX",
      remitente: TOLUA,
      destinatario: TOLUA,
    });
  }
  // Los demas: solo si los facturo la empresa (los de otras transportadoras no van).
  if (!facturaDeLaEmpresa(v.facturaNumero)) return null;
  return datos({
    cliente: v.empresa ? { tipoId: "N", nit: "", nombre: v.empresa } : null,
    codMunicipioCargue: puntas ? codigo(puntas[0]) : null,
    codMunicipioDescargue: puntas ? codigo(puntas[1]) : null,
    producto: null,
    remitente: null,
    destinatario: null,
  });
}
