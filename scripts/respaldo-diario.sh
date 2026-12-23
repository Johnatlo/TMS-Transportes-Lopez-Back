#!/usr/bin/env bash
# Copia de seguridad diaria de la base de SOFI (ver DEPLOY.md, seccion 8).
#
# 1. Saca el volcado de MySQL desde el contenedor y revisa que este completo.
# 2. Lo comprime y lo cifra (AES-256) con la clave de /root/.sofi-respaldo-clave.
# 3. Guarda la copia en /opt/respaldos/diarios (se conservan DIAS_SERVIDOR dias).
# 4. Manda por Taildrop al PC de la oficina las copias que aun no le llegaron
#    (si el PC esta apagado, las manda la noche siguiente).
# 5. Anota el resultado en la tabla respaldos: si falla, avisa "Sofi te cuenta".
#
# Lo corre el cron (/etc/cron.d/sofi-respaldo). Tambien se puede correr a mano:
#   /opt/tms/scripts/respaldo-diario.sh
set -uo pipefail

REPO=/opt/tms
DIR=/opt/respaldos/diarios
CLAVE=/root/.sofi-respaldo-clave
DESTINO=${SOFI_RESPALDO_DESTINO:-servidor-lopez}
DIAS_SERVIDOR=14

cd "$REPO" || exit 1
D=(docker compose --env-file .env.production)
umask 077
mkdir -p "$DIR"

inicio=$(date -u '+%F %T')
nombre="SOFI-copia-$(TZ=America/Bogota date '+%F_%H%M').sql.gz"
tmp="$DIR/.$nombre.tmp"
ok=0
bytes=0
mensaje=""

# Anota una fila en la tabla respaldos (los textos no llevan comillas).
anotar() {
  local m=${4//\'/}
  "${D[@]}" exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' <<SQL >/dev/null 2>&1
INSERT INTO respaldos (inicio, fin, ok, archivo, bytes, enviadoPc, mensaje)
VALUES ('$inicio', UTC_TIMESTAMP(), $1, '$2', $3, $5, '${m:0:480}');
SQL
}

if [ ! -s "$CLAVE" ]; then
  mensaje="Falta la clave de cifrado ($CLAVE)."
else
  if "${D[@]}" exec -T mysql sh -c \
    'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers --events --hex-blob "$MYSQL_DATABASE"' \
    2>"$tmp.err" | gzip >"$tmp"; then
    # mysqldump termina con "-- Dump completed": si no esta, el volcado quedo cortado.
    if zcat "$tmp" | tail -n 1 | grep -q "Dump completed"; then
      if gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$CLAVE" \
        --symmetric --cipher-algo AES256 -o "$DIR/$nombre.gpg" "$tmp"; then
        ok=1
        bytes=$(stat -c %s "$DIR/$nombre.gpg")
      else
        mensaje="No se pudo cifrar la copia."
      fi
    else
      mensaje="El volcado quedo incompleto: $(grep -v -i password "$tmp.err" | tail -n 1)"
    fi
  else
    mensaje="Fallo mysqldump: $(grep -v -i password "$tmp.err" | tail -n 1)"
  fi
fi
rm -f "$tmp" "$tmp.err"

# Manda al PC de la oficina las copias sin enviar (marca: archivo .enviado).
enviado=0
pendientes=0
for f in "$DIR"/SOFI-copia-*.sql.gz.gpg; do
  [ -e "$f" ] || continue
  [ -e "$f.enviado" ] && continue
  if timeout 600 tailscale file cp "$f" "$DESTINO:" >/dev/null 2>&1; then
    touch "$f.enviado"
  else
    pendientes=$((pendientes + 1))
  fi
done
[ $ok = 1 ] && [ -e "$DIR/$nombre.gpg.enviado" ] && enviado=1
if [ $pendientes -gt 0 ]; then
  mensaje="${mensaje:+$mensaje }No se pudieron mandar $pendientes copia(s) a $DESTINO (se reintenta la proxima noche)."
fi

# En el servidor quedan las de los ultimos DIAS_SERVIDOR dias (las del PC no se tocan).
find "$DIR" -name 'SOFI-copia-*.sql.gz.gpg*' -mtime +$DIAS_SERVIDOR -delete

anotar "$ok" "$([ $ok = 1 ] && echo "$nombre.gpg")" "$bytes" "$mensaje" "$enviado"
echo "$(date -u '+%F %T') ok=$ok enviado=$enviado bytes=$bytes ${mensaje}"
[ $ok = 1 ]
