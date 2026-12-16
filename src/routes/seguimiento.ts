import { Router } from "express";
import type { RowDataPacket } from "mysql2";
import { pool } from "../db";
import { filtroCuentas, rolDePeticion } from "../accesos";
import { ErrorCuadro } from "../cuadro";
import { seguimiento } from "../seguimiento";
import { responder } from "./cuadro";
import { importarCartera, propuestaCartera } from "../importaciones";
import { terceros } from "../terceros";
import { rentabilidad } from "../rentabilidad";
import { fechaVigencia } from "../vigencias";
import { liquidacionDuenos } from "../liquidacionDuenos";
import { excedentes } from "../excedentes";

/**
 * Seguimiento de papeles, facturacion y cartera (ver src/seguimiento.ts).
 * Montado en /api/seguimiento con sesion obligatoria.
 */
export const seguimientoRouter = Router();

/** GET /api/seguimiento/alertas: alertas de papeles, facturacion y cartera. */
seguimientoRouter.get("/alertas", async (_req, res) => {
  res.json(await seguimiento.alertas());
});

/** GET /api/seguimiento/papeles: viajes sin factura con su alerta de papeles y de facturacion. */
seguimientoRouter.get("/papeles", async (_req, res) => {
  res.json(await seguimiento.papeles());
});

/**
 * POST /api/seguimiento/papeles/:id: registra lo que se supo de los papeles
 * ({ estadoPapeles?, papelesTiene?, papelesCompletos?, papelesFaltan?, nota? }).
 * Devuelve el viaje del cuadro actualizado (404 si no existe).
 */
seguimientoRouter.post("/papeles/:id", async (req, res) => {
  await responder(res, async () => {
    const fila = await seguimiento.registrarPapeles(Number(req.params.id), req.body ?? {}, req.usuario?.id ?? null);
    if (!fila) throw new ErrorCuadro("Viaje no encontrado en el cuadro.");
    return fila;
  });
});

/**
 * GET /api/seguimiento/cartera?dueno=: facturas por cobrar, totales por cliente
 * y facturados sin datos. Con dueno (MAURICIO, CELSO, MILLER, LUISA o
 * TERCEROS), solo la parte de los vehiculos de ese dueno.
 */
seguimientoRouter.get("/cartera", async (req, res) => {
  res.json(await seguimiento.cartera(req.query.dueno ? String(req.query.dueno) : undefined));
});

/**
 * GET /api/seguimiento/anticipos-empresas: viajes con anticipo que da la
 * empresa (Zorro, Aburra Limpio, sin manifiesto) y lo que debe cada cliente.
 */
seguimientoRouter.get("/anticipos-empresas", async (_req, res) => {
  res.json(await seguimiento.anticiposEmpresas());
});

/** POST /api/seguimiento/anticipos-empresas/pago: la empresa pago el anticipo de esos viajes ({ ids, fecha }). */
seguimientoRouter.post("/anticipos-empresas/pago", async (req, res) => {
  await responder(res, async () => ({ pagados: await seguimiento.pagarAnticiposEmpresa(req.body ?? {}) }));
});

/**
 * GET /api/seguimiento/terceros: viajes de vehiculos terceros con lo que se
 * les paga (valor pactado - anticipos - retenciones si aplican) y el resumen
 * por tercero.
 */
seguimientoRouter.get("/terceros", async (_req, res) => {
  res.json(await terceros.listar());
});

/**
 * POST /api/seguimiento/terceros/nombres/previa: a que vehiculos se le pone
 * cada nombre de la Matriz Terceros ({ terceros: [{ nombre, cedula, placas }] }).
 * No guarda.
 */
seguimientoRouter.post("/terceros/nombres/previa", async (req, res) => {
  await responder(res, () => terceros.proponerNombres(req.body?.terceros));
});

/** POST /api/seguimiento/terceros/nombres: pone esos nombres como titular de los vehiculos. */
seguimientoRouter.post("/terceros/nombres", async (req, res) => {
  await responder(res, () => terceros.importarNombres(req.body?.terceros));
});

/**
 * GET /api/seguimiento/rentabilidad: todos los viajes no anulados con su grupo
 * (TERCEROS, CELSO, MAURICIO...) y lo que deja cada uno (ver src/rentabilidad.ts).
 */
seguimientoRouter.get("/rentabilidad", async (req, res) => {
  // Cada rol ve las cuentas de sus vehiculos (M&C: los suyos y los que ven todos).
  const ve = await filtroCuentas(rolDePeticion(req));
  res.json((await rentabilidad.listar()).filter((f) => ve(f.placa)));
});

/**
 * GET /api/seguimiento/rentabilidad/excedentes: los acuerdos de excedente con su
 * control (viajes, factura, acordado, diferencia y saldo que se le debe al
 * cliente) y las tarifas de la matriz (ver src/excedentes.ts).
 */
seguimientoRouter.get("/rentabilidad/excedentes", async (_req, res) => {
  res.json(await excedentes.listar());
});

/** PUT /api/seguimiento/rentabilidad/excedentes/acuerdos: crea o cambia el acuerdo de un cliente ({ id?, cliente, desde, saldoInicial, nota }). */
seguimientoRouter.put("/rentabilidad/excedentes/acuerdos", async (req, res) => {
  await responder(res, async () => {
    await excedentes.guardarAcuerdo(req.body ?? {});
    return excedentes.listar();
  });
});

/** GET /api/seguimiento/rentabilidad/matrices?fecha=: comisiones y retenciones por cliente como rigen en esa fecha (hoy si no se da). */
seguimientoRouter.get("/rentabilidad/matrices", async (req, res) => {
  res.json(await rentabilidad.matrices(fechaVigencia(req.query.fecha) ?? undefined));
});

/**
 * PUT /api/seguimiento/rentabilidad/matrices: guarda las matrices desde una
 * fecha ({ vigenteDesde?, comisiones?, retenciones? }); los viajes anteriores
 * conservan sus valores.
 */
seguimientoRouter.put("/rentabilidad/matrices", async (req, res) => {
  await responder(res, () => rentabilidad.guardarMatrices(req.body ?? {}));
});

/** GET /api/seguimiento/rentabilidad/parametros: el "% empresa" (carros de Transportes Lopez) y los despachos por tonelada (Cartones America). */
seguimientoRouter.get("/rentabilidad/parametros", async (_req, res) => {
  res.json(await rentabilidad.parametros());
});

/**
 * PUT /api/seguimiento/rentabilidad/parametros: cambia el "% empresa", los
 * despachos por tonelada y desde que fecha cuenta cada uno ({ pctEmpresa?,
 * pctEmpresaDesde?, despachosPorTon?, despachosDesde? }). Solo el rol total.
 */
seguimientoRouter.put("/rentabilidad/parametros", async (req, res) => {
  await responder(res, async () => {
    if (rolDePeticion(req) !== "TOTAL") throw new ErrorCuadro("Solo el rol total cambia estos valores.");
    await rentabilidad.guardarParametros(req.body ?? {});
    return rentabilidad.parametros();
  });
});

/** GET /api/seguimiento/rentabilidad/liquidaciones: liquidaciones a los duenos ya registradas. */
seguimientoRouter.get("/rentabilidad/liquidaciones", async (req, res) => {
  // Solo las liquidaciones cuyos viajes son todos de vehiculos que el rol ve.
  const ve = await filtroCuentas(rolDePeticion(req));
  res.json((await liquidacionDuenos.listar()).filter((l) => l.filas.every((f) => ve(f.placa))));
});

/**
 * GET /api/seguimiento/rentabilidad/liquidaciones/gastos?grupo=&desde=&hasta=:
 * gastos de los carros del grupo sin descontar al dueno (solo los carros que el rol ve).
 */
seguimientoRouter.get("/rentabilidad/liquidaciones/gastos", async (req, res) => {
  await responder(res, async () => {
    const ve = await filtroCuentas(rolDePeticion(req));
    const p = await liquidacionDuenos.gastosPendientes(String(req.query.grupo ?? ""), String(req.query.desde ?? ""), String(req.query.hasta ?? ""));
    return { ...p, gastos: p.gastos.filter((g) => ve(g.placa)) };
  });
});

/**
 * POST /api/seguimiento/rentabilidad/liquidaciones: registra la liquidacion a un
 * dueno, marca sus viajes como pagados y los gastos elegidos como descontados
 * ({ grupo, nombre?, fecha, ids, conceptos, pagado?, gastos?, gastosDesde? }).
 */
seguimientoRouter.post("/rentabilidad/liquidaciones", async (req, res) => {
  await responder(res, async () => {
    // El rol solo liquida viajes de los vehiculos cuyas cuentas ve.
    const ve = await filtroCuentas(rolDePeticion(req));
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number);
    const ajenos = (await rentabilidad.listar()).filter((f) => ids.includes(f.id) && !ve(f.placa));
    if (ajenos.length) throw new ErrorCuadro("Hay viajes de vehiculos que tu usuario no puede liquidar.");
    const gastos = (Array.isArray(req.body?.gastos) ? req.body.gastos : []) as Array<{ vehiculoId?: unknown }>;
    if (gastos.length) {
      const [vs] = await pool.query<RowDataPacket[]>("SELECT id, placa FROM vehiculos WHERE id IN (?)", [gastos.map((g) => Number(g.vehiculoId) || 0)]);
      if (vs.some((v) => !ve(String(v.placa)))) throw new ErrorCuadro("Hay gastos de vehiculos que tu usuario no puede liquidar.");
    }
    return liquidacionDuenos.registrar(req.body ?? {});
  });
});

/** DELETE /api/seguimiento/rentabilidad/liquidaciones/:id: anula la ultima liquidacion de un grupo. */
seguimientoRouter.delete("/rentabilidad/liquidaciones/:id", async (req, res) => {
  await responder(res, async () => {
    const ve = await filtroCuentas(rolDePeticion(req));
    const liq = (await liquidacionDuenos.listar()).find((l) => l.id === Number(req.params.id));
    if (liq && !liq.filas.every((f) => ve(f.placa))) throw new ErrorCuadro("Tu usuario no puede anular esta liquidacion.");
    await liquidacionDuenos.anular(Number(req.params.id));
    return { ok: true };
  });
});

/** POST /api/seguimiento/terceros/pago: se le pago al tercero esos viajes ({ ids, fecha, cuentaCobro? }). */
seguimientoRouter.post("/terceros/pago", async (req, res) => {
  await responder(res, async () => ({ pagados: await terceros.pagar(req.body ?? {}) }));
});

/** GET /api/seguimiento/notas-credito[?facturaNumero=&empresa=]: las notas credito (todas o las de una factura). */
seguimientoRouter.get("/notas-credito", async (req, res) => {
  await responder(res, () => seguimiento.notasCredito({ facturaNumero: req.query.facturaNumero, empresa: req.query.empresa }));
});
/** POST /api/seguimiento/notas-credito: registra la nota credito de una factura anulada ({ numero, fecha, empresa, facturaAnulada, facturaReemplazo?, valor?, motivo? }). */
seguimientoRouter.post("/notas-credito", async (req, res) => {
  await responder(res, async () => {
    await seguimiento.agregarNotaCredito(req.body ?? {}, req.usuario?.id ?? null);
    return seguimiento.notasCredito();
  });
});
/** DELETE /api/seguimiento/notas-credito/:id: borra una nota credito (si se digito mal). */
seguimientoRouter.delete("/notas-credito/:id", async (req, res) => {
  await responder(res, async () => {
    await seguimiento.borrarNotaCredito(Number(req.params.id));
    return seguimiento.notasCredito();
  });
});
/** GET /api/seguimiento/cartera/anticipos?facturaNumero=&empresa=: los anticipos del cliente de una factura. */
seguimientoRouter.get("/cartera/anticipos", async (req, res) => {
  await responder(res, () => seguimiento.registrosAnticipoCliente(req.query.facturaNumero, req.query.empresa));
});
/** POST /api/seguimiento/cartera/anticipos: registra un anticipo del cliente ({ facturaNumero, empresa, valor, fecha }). */
seguimientoRouter.post("/cartera/anticipos", async (req, res) => {
  await responder(res, async () => {
    await seguimiento.agregarAnticipoCliente(req.body ?? {}, req.usuario?.id ?? null);
    return seguimiento.registrosAnticipoCliente(req.body?.facturaNumero, req.body?.empresa);
  });
});
/** DELETE /api/seguimiento/cartera/anticipos/:id: borra un anticipo del cliente (si se digito mal). */
seguimientoRouter.delete("/cartera/anticipos/:id", async (req, res) => {
  await responder(res, async () => {
    await seguimiento.borrarAnticipoCliente(Number(req.params.id));
    return { ok: true };
  });
});

/**
 * POST /api/seguimiento/cartera/importar/previa: propone como cargar cada
 * factura del Excel "Cartera Total" ({ facturas }): saldo sin viaje o ligada a
 * sus viajes. No guarda nada.
 */
seguimientoRouter.post("/cartera/importar/previa", async (req, res) => {
  await responder(res, () => propuestaCartera(req.body?.facturas));
});

/** POST /api/seguimiento/cartera/importar: carga las facturas confirmadas ({ facturas }). */
seguimientoRouter.post("/cartera/importar", async (req, res) => {
  await responder(res, () => importarCartera(req.body?.facturas));
});

/** PUT /api/seguimiento/cartera/plazos: plazo y contacto de cobro de un cliente. */
seguimientoRouter.put("/cartera/plazos", async (req, res) => {
  await responder(res, async () => {
    await seguimiento.guardarPlazo(req.body ?? {});
    return seguimiento.plazos();
  });
});

/** GET /api/seguimiento/cartera/gestiones?factura=&empresa=: gestiones de cobro de una factura. */
seguimientoRouter.get("/cartera/gestiones", async (req, res) => {
  res.json(await seguimiento.gestiones(String(req.query.factura ?? ""), String(req.query.empresa ?? "")));
});

/**
 * POST /api/seguimiento/cartera/gestiones: anota una gestion de cobro
 * ({ facturaNumero, empresa, texto, compromisoPago? }). Devuelve las de esa factura.
 */
seguimientoRouter.post("/cartera/gestiones", async (req, res) => {
  const b = req.body ?? {};
  await responder(res, async () => {
    await seguimiento.agregarGestion(b, req.usuario?.id ?? null);
    return seguimiento.gestiones(String(b.facturaNumero).trim(), String(b.empresa).trim());
  });
});

/** POST /api/seguimiento/cartera/pago: pago de una factura ({ facturaNumero, empresa, fecha }). */
seguimientoRouter.post("/cartera/pago", async (req, res) => {
  await responder(res, async () => ({ viajes: await seguimiento.registrarPago(req.body ?? {}) }));
});
