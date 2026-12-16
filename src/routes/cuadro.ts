import { Router, type Response } from "express";
import { bombas, cuadro, ErrorCuadro, hoyColombia } from "../cuadro";
import { facturacion } from "../facturacion";
import { anticipos } from "../anticipos";
import { marcarRevisado, revisarAnticipos } from "../revisionAnticipos";
import { relacionesBomba } from "../relacionesBomba";
import { reportes } from "../reportes";
import { fechaVigencia } from "../vigencias";
import { importarAnticipos, propuestaAnticipos } from "../importaciones";
import { importarPagos, propuestaPagos } from "../importarPagos";
import { rolDePeticion } from "../accesos";
import { tarifasVigencias } from "../tarifasVigencias";

/**
 * Cuadro pagos de viajes (ver src/cuadro.ts). Montado en /api/cuadro con
 * sesion obligatoria.
 */
export const cuadroRouter = Router();

/**
 * Errores de validacion (ErrorCuadro) como 422 con su mensaje; lo demas sigue
 * al manejador general. Tambien lo usan las rutas de seguimiento.
 */
export async function responder(res: Response, fn: () => Promise<unknown>) {
  try {
    res.json(await fn());
  } catch (exc) {
    if (exc instanceof ErrorCuadro) return res.status(422).json({ error: exc.message });
    throw exc;
  }
}

/** GET /api/cuadro: todos los viajes del cuadro (sincroniza antes los manifiestos). */
cuadroRouter.get("/", async (_req, res) => {
  res.json(await cuadro.listar());
});

/** GET /api/cuadro/bombas: catalogo de bombas aliadas. */
cuadroRouter.get("/bombas", async (_req, res) => {
  res.json(await bombas.listar());
});
/** POST /api/cuadro/bombas: crea una bomba ({ nombre, ciudad }). Devuelve su id. */
cuadroRouter.post("/bombas", async (req, res) => {
  await responder(res, async () => ({ id: await bombas.crear(req.body ?? {}) }));
});
/** PUT /api/cuadro/bombas/:bombaId: cambia nombre, ciudad o activa; devuelve la lista. */
cuadroRouter.put("/bombas/:bombaId", async (req, res) => {
  await responder(res, async () => {
    await bombas.actualizar(Number(req.params.bombaId), req.body ?? {});
    return bombas.listar();
  });
});

// ---------- Cuadro de anticipos (ver src/anticipos.ts) ----------
/** GET /api/cuadro/anticipos: todos los tramos de anticipo (ida y vuelta), lo mas reciente primero. */
cuadroRouter.get("/anticipos", async (_req, res) => {
  res.json(await anticipos.cuadro());
});
/**
 * POST /api/cuadro/anticipos/importar/previa: propone el viaje de cada fila del
 * Excel de anticipos ({ filas }). No guarda nada.
 */
cuadroRouter.post("/anticipos/importar/previa", async (req, res) => {
  await responder(res, () => propuestaAnticipos(req.body?.filas));
});
/** POST /api/cuadro/anticipos/importar: carga las filas confirmadas ({ filas: [{ ...fila, viajeId }] }). */
cuadroRouter.post("/anticipos/importar", async (req, res) => {
  await responder(res, () => importarAnticipos(req.body?.filas, req.usuario?.id ?? null));
});
/**
 * POST /api/cuadro/pagos/importar/previa: propone que hacer con cada fila del
 * Excel de pagos de meses anteriores ({ filas }). No guarda nada. Solo el rol total.
 */
cuadroRouter.post("/pagos/importar/previa", async (req, res) => {
  await responder(res, () => {
    if (rolDePeticion(req) !== "TOTAL") throw new ErrorCuadro("Solo el rol de acceso total carga el Excel de pagos.");
    return propuestaPagos(req.body?.filas);
  });
});
/** POST /api/cuadro/pagos/importar: crea y completa los viajes confirmados ({ filas: [{ ...propuesta, accion }] }). Solo el rol total. */
cuadroRouter.post("/pagos/importar", async (req, res) => {
  await responder(res, () => {
    if (rolDePeticion(req) !== "TOTAL") throw new ErrorCuadro("Solo el rol de acceso total carga el Excel de pagos.");
    return importarPagos(req.body?.filas, req.usuario?.id ?? null);
  });
});
/**
 * GET /api/cuadro/anticipos/revisar: anticipos que probablemente estan en el
 * viaje equivocado (vueltas viejas o lejanas, vueltas sin ida, viajes con
 * varios anticipos, posibles duplicados), con los viajes propuestos.
 */
cuadroRouter.get("/anticipos/revisar", async (_req, res) => {
  res.json(await revisarAnticipos());
});
/** POST /api/cuadro/anticipos/revisar/ok: marca un caso "esta bien asi" ({ clave }). Devuelve los casos. */
cuadroRouter.post("/anticipos/revisar/ok", async (req, res) => {
  await responder(res, async () => {
    await marcarRevisado(req.body?.clave, req.usuario?.id ?? null);
    return revisarAnticipos();
  });
});
/** GET /api/cuadro/anticipos/resumen: deuda, pagado, abonado por el socio, pendiente y cupo con la bomba. */
cuadroRouter.get("/anticipos/resumen", async (_req, res) => {
  res.json(await anticipos.resumen());
});
/**
 * PUT /api/cuadro/anticipos/parametros: cupo de credito con la bomba y precio
 * por galon sugerido ({ cupoBomba, precioGalonBomba }).
 * Va antes de /anticipos/:anticipoId para que "parametros" no se tome como id.
 */
cuadroRouter.put("/anticipos/parametros", async (req, res) => {
  await responder(res, () => anticipos.guardarParametrosBomba(req.body ?? {}));
});
/** GET /api/cuadro/anticipos/descuentos-galon?fecha=: descuento por galon de cada bomba vigente en esa fecha (hoy si no se da). */
cuadroRouter.get("/anticipos/descuentos-galon", async (req, res) => {
  res.json(await anticipos.descuentosGalon(fechaVigencia(req.query.fecha) ?? undefined));
});
/**
 * PUT /api/cuadro/anticipos/descuentos-galon: descuento por galon de las bombas
 * desde una fecha ({ vigenteDesde?, descuentos: [{ bombaId, descuentoGalon }] }).
 */
cuadroRouter.put("/anticipos/descuentos-galon", async (req, res) => {
  await responder(res, () => anticipos.guardarDescuentosGalon(req.body ?? {}));
});
/**
 * POST /api/cuadro/anticipos/juntar: junta dos tanqueos de la misma placa como
 * ida y vuelta ({ ida, vuelta }: ids de tanqueo). Devuelve el cuadro.
 */
cuadroRouter.post("/anticipos/juntar", async (req, res) => {
  await responder(res, async () => {
    await anticipos.juntarManual(Number(req.body?.ida), Number(req.body?.vuelta));
    return anticipos.cuadro();
  });
});
/** POST /api/cuadro/anticipos/separar/:tanqueoId: separa la vuelta de un tanqueo de ida y vuelta. */
cuadroRouter.post("/anticipos/separar/:tanqueoId", async (req, res) => {
  await responder(res, async () => {
    await anticipos.separarVuelta(Number(req.params.tanqueoId));
    return anticipos.cuadro();
  });
});

// ---------- Cruce con la bomba (ver src/relacionesBomba.ts) ----------
/** GET /api/cuadro/relaciones-bomba: facturas (relaciones de vales) de la bomba ya cruzadas. */
cuadroRouter.get("/relaciones-bomba", async (_req, res) => {
  res.json(await relacionesBomba.listar());
});
/** POST /api/cuadro/relaciones-bomba/previa: propone el tanqueo de cada vale ({ numero, vales }). No guarda. */
cuadroRouter.post("/relaciones-bomba/previa", async (req, res) => {
  await responder(res, () => relacionesBomba.proponer(req.body ?? {}));
});
/** POST /api/cuadro/relaciones-bomba: guarda la relacion y cruza los tanqueos ({ numero, fecha, nota, vales }). */
cuadroRouter.post("/relaciones-bomba", async (req, res) => {
  await responder(res, async () => {
    await relacionesBomba.guardar(req.body ?? {}, req.usuario?.id ?? null);
    return relacionesBomba.listar();
  });
});
/** PUT /api/cuadro/relaciones-bomba/:relacionId/pago: fecha de pago de la factura ({ fechaPago }; vacia la quita). */
cuadroRouter.put("/relaciones-bomba/:relacionId/pago", async (req, res) => {
  await responder(res, async () => {
    await relacionesBomba.pagar(Number(req.params.relacionId), req.body ?? {});
    return relacionesBomba.listar();
  });
});
/** PUT /api/cuadro/relaciones-bomba/:relacionId/vencimiento: fecha de vencimiento de la factura ({ fechaVencimiento }). */
cuadroRouter.put("/relaciones-bomba/:relacionId/vencimiento", async (req, res) => {
  await responder(res, async () => {
    await relacionesBomba.vencimiento(Number(req.params.relacionId), req.body ?? {});
    return relacionesBomba.listar();
  });
});
/**
 * GET /api/cuadro/reportes/bomba?desde=AAAA-MM-DD&hasta=AAAA-MM-DD: estado de
 * cuenta con la bomba (deuda al inicio, prestamos, abonos de los socios,
 * pagos de la empresa, deuda al final) y lo prestado por mes, bomba y empresa.
 */
cuadroRouter.get("/reportes/bomba", async (req, res) => {
  await responder(res, () => reportes.bomba(req.query as Record<string, unknown>, hoyColombia()));
});
/** GET /api/cuadro/pagos-bomba: pagos a la bomba (facturas de la quincena menos abonos de los socios). */
cuadroRouter.get("/pagos-bomba", async (_req, res) => {
  res.json(await relacionesBomba.pagos());
});
/** POST /api/cuadro/pagos-bomba: registra el pago ({ relaciones, abonos, fecha, referencia }). Devuelve los pagos. */
cuadroRouter.post("/pagos-bomba", async (req, res) => {
  await responder(res, async () => {
    await relacionesBomba.registrarPago(req.body ?? {}, req.usuario?.id ?? null);
    return relacionesBomba.pagos();
  });
});
/** DELETE /api/cuadro/pagos-bomba/:pagoId: deshace un pago a la bomba. */
cuadroRouter.delete("/pagos-bomba/:pagoId", async (req, res) => {
  await responder(res, async () => {
    await relacionesBomba.borrarPago(Number(req.params.pagoId));
    return relacionesBomba.pagos();
  });
});
/** DELETE /api/cuadro/relaciones-bomba/:relacionId: borra la relacion y deshace el cruce. */
cuadroRouter.delete("/relaciones-bomba/:relacionId", async (req, res) => {
  await responder(res, async () => {
    await relacionesBomba.borrar(Number(req.params.relacionId));
    return relacionesBomba.listar();
  });
});

/** GET /api/cuadro/abonos-socio: abonos del socio a la bomba, con sus viajes. */
cuadroRouter.get("/abonos-socio", async (_req, res) => {
  res.json(await anticipos.abonos());
});
/** POST /api/cuadro/abonos-socio: registra un abono ({ socio, fecha, nota, viajes: [{ cuadroViajeId, valor }] }). */
cuadroRouter.post("/abonos-socio", async (req, res) => {
  await responder(res, async () => {
    await anticipos.registrarAbono(req.body ?? {}, req.usuario?.id ?? null);
    return anticipos.abonos();
  });
});
/** PUT /api/cuadro/abonos-socio/:abonoId/cruce: lo marca cruzado o por cruzar ({ cruzado, fecha }). Devuelve los abonos. */
cuadroRouter.put("/abonos-socio/:abonoId/cruce", async (req, res) => {
  await responder(res, async () => {
    await anticipos.marcarCruceAbono(Number(req.params.abonoId), req.body ?? {});
    return anticipos.abonos();
  });
});
/** DELETE /api/cuadro/abonos-socio/:abonoId: borra un abono. */
cuadroRouter.delete("/abonos-socio/:abonoId", async (req, res) => {
  await anticipos.borrarAbono(Number(req.params.abonoId));
  res.json(await anticipos.abonos());
});
/** PUT /api/cuadro/anticipos/:anticipoId: fecha de pago, nota, viaje o datos del cruce (galones, precio y descuento: recalcula el combustible) de un tramo. */
cuadroRouter.put("/anticipos/:anticipoId", async (req, res) => {
  await responder(res, async () => {
    await anticipos.actualizarTramo(Number(req.params.anticipoId), req.body ?? {});
    return anticipos.cuadro();
  });
});
/**
 * DELETE /api/cuadro/anticipos/:anticipoId: borra un tramo de anticipo desde
 * el cuadro de anticipos (por ejemplo, uno mal creado). Como el Cuadro pagos
 * y la Rentabilidad suman los anticipos de esta tabla, tambien sale de alli.
 * Si es la ida, se va con ella la vuelta que aun no tiene viaje.
 */
cuadroRouter.delete("/anticipos/:anticipoId", async (req, res) => {
  await responder(res, async () => {
    await anticipos.borrarTramo(Number(req.params.anticipoId));
    return anticipos.cuadro();
  });
});
/** PUT /api/cuadro/tanqueos/:tanqueoId: factura de la bomba (numero, fecha) o la bomba del tanqueo. */
cuadroRouter.put("/tanqueos/:tanqueoId", async (req, res) => {
  await responder(res, async () => {
    await anticipos.actualizarTanqueo(Number(req.params.tanqueoId), req.body ?? {});
    return anticipos.cuadro();
  });
});

// ---------- Envio a facturacion y matriz de fletes (ver src/facturacion.ts) ----------
/** GET /api/cuadro/tarifas: la matriz de fletes. */
cuadroRouter.get("/tarifas", async (_req, res) => {
  res.json(await facturacion.tarifas());
});
/**
 * PUT /api/cuadro/tarifas: reemplaza la matriz completa con la importada del
 * Excel ({ tarifas: [{ nombre, razonSocial, valor, tipo, pesoMinimoKg, observaciones }] }).
 */
cuadroRouter.put("/tarifas", async (req, res) => {
  await responder(res, async () => ({ importadas: await facturacion.reemplazarTarifas(req.body?.tarifas, req.body?.vigenteDesde) }));
});
/** POST /api/cuadro/tarifas: agrega una tarifa a la matriz ({ nombre, razonSocial, valor, tipo, ... }). */
cuadroRouter.post("/tarifas", async (req, res) => {
  await responder(res, () => facturacion.crearTarifa(req.body ?? {}));
});
/** PUT /api/cuadro/tarifas/:tarifaId: cambia una tarifa y la devuelve (404 si no existe). */
cuadroRouter.put("/tarifas/:tarifaId", async (req, res) => {
  await responder(res, async () => {
    const t = await facturacion.actualizarTarifa(Number(req.params.tarifaId), req.body ?? {});
    if (!t) throw new ErrorCuadro("Tarifa no encontrada.");
    return t;
  });
});
/** El valor acordado (acuerdos de excedente) lo cambian el rol total y el administrativo. */
const puedeCambiarAcordado = (req: Parameters<typeof rolDePeticion>[0]) => ["TOTAL", "ADMINISTRATIVO"].includes(rolDePeticion(req) ?? "");

/**
 * PUT /api/cuadro/tarifas/:tarifaId/vigencias: agrega (o corrige, misma fecha) un
 * valor de la tarifa desde una fecha ({ desde, valor, valorAcordado?, tipoAcordado? }).
 * Devuelve la matriz. Ver src/tarifasVigencias.ts.
 */
cuadroRouter.put("/tarifas/:tarifaId/vigencias", async (req, res) => {
  await responder(res, async () => {
    await tarifasVigencias.guardar(Number(req.params.tarifaId), req.body ?? {}, req.usuario?.id ?? null, puedeCambiarAcordado(req));
    return facturacion.tarifas();
  });
});
/** DELETE /api/cuadro/tarifas/:tarifaId/vigencias/:id: borra un valor (rige el anterior). Devuelve la matriz. */
cuadroRouter.delete("/tarifas/:tarifaId/vigencias/:id", async (req, res) => {
  await responder(res, async () => {
    await tarifasVigencias.borrar(Number(req.params.tarifaId), Number(req.params.id), puedeCambiarAcordado(req));
    return facturacion.tarifas();
  });
});
/** GET /api/cuadro/tarifas/:tarifaId/recalculo: viajes de la tarifa con un flete distinto al de la vigencia de su fecha. */
cuadroRouter.get("/tarifas/:tarifaId/recalculo", async (req, res) => {
  await responder(res, () => tarifasVigencias.recalculo(Number(req.params.tarifaId)));
});
/** POST /api/cuadro/tarifas/:tarifaId/recalculo: pone en esos viajes ({ ids }) el flete de su vigencia (no los facturados). */
cuadroRouter.post("/tarifas/:tarifaId/recalculo", async (req, res) => {
  await responder(res, async () => ({ cambiados: await tarifasVigencias.aplicarRecalculo(Number(req.params.tarifaId), req.body?.ids) }));
});
/** POST /api/cuadro/por-facturar/:id/quitar: quita el viaje del envio a facturacion ({ motivo }); no se factura. */
cuadroRouter.post("/por-facturar/:id/quitar", async (req, res) => {
  await responder(res, async () => {
    await facturacion.quitarDelEnvio(Number(req.params.id), req.body?.motivo, req.usuario?.id ?? null);
    return { ok: true };
  });
});
/** DELETE /api/cuadro/por-facturar/:id/quitar: devuelve el viaje al envio a facturacion. */
cuadroRouter.delete("/por-facturar/:id/quitar", async (req, res) => {
  await responder(res, async () => {
    await facturacion.devolverAlEnvio(Number(req.params.id));
    return { ok: true };
  });
});
/** GET /api/cuadro/por-facturar: viajes listos para facturar (y los ya enviados sin fecha de factura), y los quitados del envio. */
cuadroRouter.get("/por-facturar", async (_req, res) => {
  res.json(await facturacion.porFacturar());
});
/**
 * POST /api/cuadro/enviar-facturacion: guarda en cada viaje lo que va en el
 * cuadro de la contadora ({ filas: [{ id, tarifaFleteId, tipo, valorTon,
 * pesoFacturadoKg, total, remision, notaFactura, facturaNumero }] }).
 */
cuadroRouter.post("/enviar-facturacion", async (req, res) => {
  await responder(res, async () => ({ guardados: await facturacion.guardarEnvio(req.body?.filas) }));
});

/** Asigna una misma factura a varios viajes. */
cuadroRouter.post("/facturar", async (req, res) => {
  const b = req.body ?? {};
  await responder(res, async () => ({
    actualizados: await cuadro.facturar((Array.isArray(b.ids) ? b.ids : []).map(Number), b),
  }));
});

/** GET /api/cuadro/:id: un viaje con sus anticipos y notas (404 si no existe). */
cuadroRouter.get("/:id", async (req, res) => {
  const fila = await cuadro.obtener(Number(req.params.id));
  if (!fila) return res.status(404).json({ error: "Viaje no encontrado en el cuadro." });
  res.json(fila);
});

/**
 * POST /api/cuadro: crea un viaje sin manifiesto (urbano o planillado por el
 * cliente). Placa, empresa y fecha obligatorias. Devuelve el viaje creado.
 */
cuadroRouter.post("/", async (req, res) => {
  await responder(res, async () => cuadro.obtener(await cuadro.crear(req.body ?? {}, req.usuario?.id ?? null)));
});

/**
 * PUT /api/cuadro/:id: guarda los campos enviados (papeles, flete, factura,
 * pagos...) y devuelve el viaje actualizado.
 */
cuadroRouter.put("/:id", async (req, res) => {
  const id = Number(req.params.id);
  await responder(res, async () => {
    await cuadro.actualizar(id, req.body ?? {});
    return cuadro.obtener(id);
  });
});

/** POST /api/cuadro/:id/confirmar-flete: deja como revisado el flete que puso SOFI (no cambia el valor). */
cuadroRouter.post("/:id/confirmar-flete", async (req, res) => {
  const id = Number(req.params.id);
  await responder(res, async () => {
    await cuadro.confirmarFlete(id);
    return cuadro.obtener(id);
  });
});

/**
 * POST /api/cuadro/:id/unir: une un viaje anulado con su reemplazo ({ nuevaId }),
 * lo que sugiere el detalle del anulado. Devuelve el viaje que queda.
 */
cuadroRouter.post("/:id/unir", async (req, res) => {
  await responder(res, async () => {
    const id = await cuadro.unirConReemplazo(Number(req.params.id), Number(req.body?.nuevaId));
    return cuadro.obtener(id);
  });
});

/**
 * POST /api/cuadro/:id/tarifa: pone el flete de una tarifa de la matriz
 * elegida a mano ({ tarifaFleteId }) y devuelve el viaje actualizado.
 */
cuadroRouter.post("/:id/tarifa", async (req, res) => {
  const id = Number(req.params.id);
  await responder(res, async () => {
    await cuadro.aplicarTarifa(id, Number(req.body?.tarifaFleteId));
    return cuadro.obtener(id);
  });
});

/**
 * DELETE /api/cuadro/:id: borra un viaje creado a mano. Los que tienen
 * manifiesto no se borran aqui (409): se anulan desde Viajes.
 */
cuadroRouter.delete("/:id", async (req, res) => {
  const borrado = await cuadro.borrar(Number(req.params.id));
  if (!borrado) {
    return res.status(409).json({ error: "Solo se borran viajes creados a mano; los que tienen manifiesto se anulan desde Viajes." });
  }
  res.json({ ok: true });
});

/**
 * POST /api/cuadro/:id/revision: marca o quita la revision de CONTABILIDAD o
 * GERENCIA ({ quien, revisado, fecha? }), con el usuario y la hora. Con
 * fecha ("AAAA-MM-DD") queda revisado ese dia (o se le cambia la fecha).
 */
cuadroRouter.post("/:id/revision", async (req, res) => {
  const id = Number(req.params.id);
  const quien = req.body?.quien === "GERENCIA" ? "GERENCIA" : req.body?.quien === "RENTABILIDAD" ? "RENTABILIDAD" : "CONTABILIDAD";
  await responder(res, async () => {
    await cuadro.revisar(id, quien, req.usuario?.id ?? null, req.body?.revisado !== false, req.body?.fecha);
    return cuadro.obtener(id);
  });
});

/** POST /api/cuadro/:id/notas: agrega una nota ({ texto }) con su autor. */
cuadroRouter.post("/:id/notas", async (req, res) => {
  const id = Number(req.params.id);
  await responder(res, async () => {
    await cuadro.agregarNota(id, String(req.body?.texto ?? ""), req.usuario?.id ?? null);
    return cuadro.obtener(id);
  });
});
/** DELETE /api/cuadro/:id/notas/:notaId: borra una nota. */
cuadroRouter.delete("/:id/notas/:notaId", async (req, res) => {
  const id = Number(req.params.id);
  await cuadro.borrarNota(id, Number(req.params.notaId));
  res.json(await cuadro.obtener(id));
});

/**
 * POST /api/cuadro/:id/anticipos/revisar: avisos si el anticipo se repite con
 * los de la misma placa ese dia (mismo valor, o suma de otros). No guarda.
 */
cuadroRouter.post("/:id/anticipos/revisar", async (req, res) => {
  await responder(res, async () => ({ avisos: await anticipos.revisarRepetido(Number(req.params.id), req.body ?? {}) }));
});
/**
 * POST /api/cuadro/:id/anticipos: registra un anticipo de bomba
 * ({ bombaId, valor, fecha, fechaPago?, nota? }).
 */
cuadroRouter.post("/:id/anticipos", async (req, res) => {
  const id = Number(req.params.id);
  await responder(res, async () => {
    await cuadro.agregarAnticipo(id, req.body ?? {}, req.usuario?.id ?? null);
    return cuadro.obtener(id);
  });
});
/**
 * PUT /api/cuadro/:id/anticipos/:anticipoId: cambia la fecha de pago a la
 * bomba y/o la nota del anticipo.
 */
cuadroRouter.put("/:id/anticipos/:anticipoId", async (req, res) => {
  const id = Number(req.params.id);
  await responder(res, async () => {
    await cuadro.actualizarAnticipo(id, Number(req.params.anticipoId), req.body ?? {});
    return cuadro.obtener(id);
  });
});
/** DELETE /api/cuadro/:id/anticipos/:anticipoId: quita un anticipo. */
cuadroRouter.delete("/:id/anticipos/:anticipoId", async (req, res) => {
  const id = Number(req.params.id);
  await cuadro.borrarAnticipo(id, Number(req.params.anticipoId));
  res.json(await cuadro.obtener(id));
});
