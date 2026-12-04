# Auditoría A4a · PDF a pedido

**Veredicto: corregir antes de activar.** La firma vincula el PDF a un chat autorizado, pero una autorización antigua sigue vigente. Un período fuera del historial puede producir un PDF de ventas en cero y una falla de entrega puede dejar al solicitante sin aviso.

**Revisión del 3 de diciembre de 2026.** Base auditada `fb1120a711714fe3d3531691fe11037d0f835a9a`, merge del PR #31, en la copia de trabajo `cx/005-auditoria-a4a`. Se revisaron los cinco módulos de 005, sus dependencias en las rutas de lectura, dibujo y envío, el workflow, la consulta nueva y la spec, el plan y las tareas. El alcance termina en el receptor H1. El firmante del Worker, la resolución del lenguaje natural y los topes R3 corresponden a H2.

## Hallazgos

Las severidades consideran el efecto y quién puede producirlo. Todas las cifras y etiquetas de las reproducciones proceden de fixtures locales.

| ID | Severidad | Archivo:línea | Reproducción y efecto | Corrección sugerida |
|---|---|---|---|---|
| A4a-01 | Media | `reporte/firma.py:27`, `:76`; `reporte/a_pedido.py:196` | El mismo pedido de prueba, con idénticas entradas y HMAC, produjo un documento con el reloj original y otro 30 días después. No hay fecha de emisión ni estado de consumo. Sigue limitado al destino original mientras el secreto y la autorización sigan vigentes, pero puede volver a consultar existencias actuales y enviar sin una nueva petición del dueño. Hace falta capacidad de iniciar otra ejecución. | Para caducar pedidos antiguos, añadir una emisión firmada y validar antigüedad máxima y desfase futuro en el receptor. Para un único envío por petición dentro de la ventana, firmar además un ID aleatorio y reclamarlo atómicamente en almacenamiento privado compartido antes del envío. Distinguir el reintento tras fallo confirmado del resultado de entrega incierto. |
| A4a-02 | Media | `.github/workflows/pdf-a-pedido.yml:17`, `:58` | Los seis inputs son texto libre y entran en el entorno de todos los pasos, incluido checkout. El runner muestra ese entorno antes de la validación Python. Un error del emisor que ponga un nombre en un campo queda expuesto aunque la firma se rechace. Con entradas válidas se ven IDs, fechas, referencia y firma, no el ID del chat. Comprobación local del YAML y del código oficial del runner, sin ejecutar Actions. | Validar esquema y tipos **antes** de despachar en H2. Leer los campos desde el evento dentro del proceso que los necesita y retirar las seis variables del entorno global. Si R2 también debe proteger errores en despachos manuales, cambiar la interfaz pública para que solo transporte una referencia opaca a una solicitud guardada en privado, o recibir el despacho en privado. Una validación posterior no borra el evento. |
| A4a-03 | Media | `reporte/a_pedido.py:87`, `:201`; `spec/features/005-pdf-a-pedido/spec.md:14` | Con reloj Guatemala del 19/11/2026 y rol lector, tanto el 20/11/2026 como el 01/01/2000 produjeron un PDF con «VENDIÓ Q0» y código 0. El segundo precede incluso a las altas del catálogo de prueba. El usuario no puede distinguir un día fuera de cobertura de un día sin ventas. | Rechazar fechas futuras antes de consultar. Obtener el primer día cubierto de una consulta compartida sobre una función de reportes o del límite de negocio acordado y validarlo también para el diario reenviado. Tratar por separado una base sin historial. |
| A4a-04 | Media | `reporte/a_pedido.py:214`; `.github/workflows/pdf-a-pedido.yml:97` | Después de una falla de base, el simulador aceptó el aviso al administrador y rechazó el del chat. Python registró que faltaba un aviso y escribió `avisado=si`. El respaldo queda deshabilitado incluso si el fallo era transitorio. | Registrar confirmación por destinatario y reintentar solo los pendientes cuando corresponda. Mantener el texto alterno si falta la confirmación al administrador. |
| A4a-05 | Media | `.github/workflows/pdf-a-pedido.yml:66`, `:104` | Tras un checkout fallido en un runner nuevo, el respaldo depende de un módulo que todavía no existe. En un directorio vacío, el comando exacto del respaldo terminó con código 1 y `ModuleNotFoundError` antes de poder avisar. El margen del timeout no recupera el módulo. | Hacer que el respaldo pueda arrancar desde una fuente confiable independiente del checkout fallido. Mantener la verificación del destino antes de avisar y probar el arranque desde un workspace vacío. |
| A4a-06 | Baja | `reporte/aviso_pedido.py:72` | Un transporte de prueba que abrió la respuesta HTTP y devolvió `{"ok":false}` hizo que el respaldo imprimiera «Avisos enviados», terminara con 0 y dijera al chat que ya avisó al administrador. El emisor principal sí comprueba `ok`. Es un caso de respuesta anómala. | Leer un cuerpo acotado, validar JSON y exigir `ok is True` antes de confirmar. Las respuestas vacías o inválidas cuentan como fallo y conservan el aviso fijo. |
| A4a-07 | Baja | `reporte/textos_pedido.py:105` | Con categorías de prueba 1 y 3, el SQL de ventas solo devolvió la 1. Para la 3, el PDF añadió una fila «Preparadas / 0 / Q0» con constantes Python. El resultado coincide con la ausencia de ventas, pero contradice la procedencia exigida por R1. | Mostrar «Sin ventas registradas» cuando falte la fila, o hacer que una consulta compartida devuelva explícitamente los subtotales en cero de cada categoría solicitada. |
| A4a-08 | Baja | `reporte/a_pedido.py:205`; `reporte/telegram.py:113` | Una muestra con 51 MiB de relleno llegó íntegra al transporte simulado. El 413 produjo un intento de documento, dos avisos fijos y código 1. El rechazo se maneja, pero el proceso ya construyó y transmitió el multipart. | Comprobar los bytes antes de `sendDocument` y activar R5 inmediatamente si excede el límite del servicio. Si se acota también la generación, conservar una causa fija y evitar entregar un PDF parcial. |
| A4a-09 | Baja | `reporte/pdf_pedido.py:115`; `reporte/pdf.py:236` | Un importe sintético válido como `numeric(14,2)`, Q123,456,789,123.45, aparece como «Q123,456,789,123…» en el detalle de ventas. El PDF pierde los centavos de una fila aunque el SQL los entregue. | Ajustar el ancho o el tamaño de letra de las celdas numéricas y permitir una disposición alternativa para los importes largos. Comprobar la cifra completa en el texto del PDF. |
| A4a-10 | Baja | `reporte/pdf.py:423`, usado por `reporte/pdf_pedido.py:128` | Sin pérdidas ni alertas, un nombre de presentación que comienza con el signo menos tipográfico, «− Edición especial», salió en rojo. Las muestras versionadas sí cumplen. | Aplicar el color por significado de la celda y valor numérico. Mantener los nombres con el color normal aunque empiecen por ese signo. |
| A4a-11 | Baja, condicional | `reporte/a_pedido.py:186`; `reporte/telegram.py:33`; `reporte/datos.py:167` | Una conexión fallida a un socket local inexistente dejó la ruta del host con un marcador personal en el logger `psycopg` a nivel DEBUG. Con WARNING y en el registro propio de la aplicación, el marcador estuvo ausente. El workflow revisado no habilita DEBUG de Python. La prueba existente sustituye la conexión antes de entrar al driver. | Fijar un nivel seguro para el logger del driver en esta entrada o filtrar los campos sensibles antes de emitirlos. Probar la conexión fallida real con captura de los loggers, además de las excepciones simuladas. |

El código oficial del runner combina el entorno del job y del paso y muestra cada valor al preparar las acciones. Esto fundamenta A4a-02. La lectura de un log público por sí sola no otorga permiso de reejecución. GitHub exige escritura para reejecutar. [Carga del entorno](https://github.com/actions/runner/blob/main/src/Runner.Worker/ActionRunner.cs) · [Salida del runner](https://github.com/actions/runner/blob/main/src/Runner.Worker/Handlers/Handler.cs) · [Permisos de reejecución](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)

Telegram documenta 50 MB para enviar un documento con el servicio que usa este cliente. El caso de 51 MiB supera el límite bajo ambas convenciones de unidades. [Telegram Bot API, sendDocument](https://core.telegram.org/bots/api#senddocument)

## Lo que está bien

1. HMAC-SHA256 coincide con los dos vectores del plan. Tanto la firma como las referencias se comparan con `hmac.compare_digest`, recorriendo toda la lista de destinos.
2. Un pedido válido envía un solo documento al solicitante, incluido el administrador fuera de la lista de dueños. Una firma inválida o un destino desconocido terminan antes de abrir la base o enviar.
3. Todos los comandos de shell son fijos. El token del job tiene `contents: read`, checkout descarta las credenciales y el documento solo viaja por el transporte del chat.
4. CA-2 cuadra al centavo entre días, detalle y total. La lectura usa funciones de reportes en una transacción de solo lectura y las pruebas del rol verifican la restricción de acceso a las tablas.
5. El diario a pedido reutiliza el generador diario y evita sus marcas de idempotencia. Los workflows tienen grupos de concurrencia distintos y las muestras versionadas cumplen el estilo.

## Cobertura y evidencia

**Firma y entradas.** La serialización tiene cinco claves en orden fijo, incluyendo las vacías, con UTF-8, saltos LF entre campos y sin LF final (plan §1.1). Cambiar el orden de inserción de un diccionario deja el mensaje idéntico. Reordenar IDs, añadir un espacio, repetir un ID o cambiar mayúsculas altera los bytes firmados. Los espacios de los extremos del **secreto** sí se recortan. Los IDs firmados repetidos se deduplican preservando el primer orden, después de comprobar el máximo de elementos. Un elemento vacío dentro de una lista se rechaza. Las dos listas vacías con la misma fecha piden el diario. Una clave opcional ausente se lee como valor vacío. Un parámetro repetido con la misma **clave** no existe como dos valores en el mapping/entorno que recibe H1. El futuro emisor debe rechazar duplicados antes de reducir su representación a un mapa. Las mayúsculas de una referencia o firma son significativas. Los saltos dentro de valores quedan fuera de la gramática de los pedidos válidos.

Se contaron una comparación de firma y dos de referencia tanto con el chat al inicio como al final de una lista de dos. La comprobación cubre la primitiva y el recorrido. La duración total depende también de la longitud de los datos y del número de chats. Sin secreto, con vacío, solo espacios o longitud insuficiente, la autenticación falla. Con token y administrador configurados, el secreto vacío produce código 1, ningún PDF ni lectura de base y un aviso fijo solo al administrador. Una firma incorrecta o una firma válida cuya referencia no coincide con ningún chat produce código 0 y cero envíos.

**Flujo, archivos y registros.** Hay un grupo por `github.run_id`, sin cancelación, que permite pedidos concurrentes y no implementa un tope por chat. El límite es de 10 minutos por job, con 1/2/2/3/1 minutos por paso. Los secretos se declaran solo en generación y respaldo según su función. En el camino normal, el contenido, el nombre y la leyenda del PDF están dentro del multipart simulado. El directorio de ejecución quedó vacío y la salida de la aplicación fue exactamente:

```text
[reporte] Paso 1 de 2: leer la base y armar el PDF.
[reporte] Paso 2 de 2: enviar al chat que lo pidió.
[reporte] Listo.
```

En los fallos ensayados con aviso, el único archivo del directorio fue el equivalente de `GITHUB_OUTPUT`, con `avisado=si` y un salto de línea. Se capturaron stdout, stderr, el registro de aplicación y los loggers de Python. No aparecieron los valores sintéticos de token, DSN, secreto HMAC, chat, nombre, importe, descripción HTTP ni la URL de Telegram en esos casos. A4a-02 y A4a-11 delimitan esta conclusión. El YAML no sube un PDF ni ejecuta `upload-artifact`. La caché pip de setup-python corresponde a dependencias. El estado interno de un runner alojado por GitHub no se observó.

**Exactitud.** Con el fixture de referencia, Cervezas por sí sola dio Q275 y Cubetazos Q300. Con los dos IDs firmados, tanto el PDF como el SQL dieron Q575, 17 presentaciones vendidas y 27 unidades base. Las barras del 17 al 19 de noviembre dieron Q0, Q575 y Q0. La petición por base, por su presentación y por ambas devolvió el mismo texto de PDF. En el fixture con centavos, se cruzaron las sumas por importe, cantidad y unidades con las consultas independientes de ventas por base y por categoría. La muestra semanal dio Q4,484.50. H1 consume los IDs recibidos. Que H2 envíe **ambos** al interpretar «cervezas» sigue siendo una condición de integración. Un intervalo de 92 días inclusivos pasó, mientras que 93 días y las fechas invertidas fallaron con avisos. El límite inferior y el futuro se detallan en A4a-03.

**Robustez y estilo.** Base caída y 403 en el documento produjeron los textos fijos de R5. Cuatro 503 consecutivos agotaron el intento inicial y los tres reintentos, tras los cuales se avisó. Con 503 y luego 200 el documento terminó con éxito. El 413 se cubre en A4a-08. El escenario de DEBUG empleó el driver real contra un socket local inexistente. Se extrajo el texto de las 23 páginas de las siete muestras y se inspeccionaron sus fragmentos por color. Ninguna contiene comillas angulares. También se renderizaron y revisaron las tres páginas a pedido. La muestra 6 tiene en rojo el rótulo de pérdidas y dos costos. La 7 tiene en rojo el rótulo y un costo en la segunda página.


## Reproducción local

Se ejecutaron **806 pruebas del repositorio** con resultado satisfactorio (650 de `reporte/pruebas` y 156 de la selección SQL). Se omitieron las dos tareas optativas que regeneran las muestras. Las comprobaciones adicionales de este informe también pasaron. Aquí, un `assert` sobre un defecto documenta el comportamiento **observado** en el commit auditado. Python 3.12.16, PostgreSQL 17.10, dependencias fijadas en el repo, actionlint 1.7.12 y Poppler. Toda la entrega se simuló con `httpx.MockTransport` o un doble de `urlopen`. El job hospedado, el tiempo real de entrega y los servicios de producción quedan sin medir.

Desde la raíz del commit auditado, con Python 3.12 activo, los binarios de PostgreSQL en PATH y un clúster **nuevo** creado por estos comandos:

```sh
python -m pip install -r reporte/requirements.txt -r .github/ci/requirements.txt
export TZ=America/Guatemala
export PYTHONPATH="$PWD" PYTHONDONTWRITEBYTECODE=1
export A4A_SOCKET="$(mktemp -d /tmp/a4a.XXXXXXXX)" A4A_PORT=55647
initdb -A trust -U postgres -D "$A4A_SOCKET/pg"
pg_ctl -D "$A4A_SOCKET/pg" -l "$A4A_SOCKET/postgres.log" \
  -o "-c listen_addresses='' -k $A4A_SOCKET -p $A4A_PORT" -w start
export PRUEBAS_ADMIN_URL="host=$A4A_SOCKET port=$A4A_PORT user=postgres dbname=postgres"
export PRUEBAS_CONSERVAR=1
actionlint .github/workflows/pdf-a-pedido.yml
python -m pytest -q -p no:cacheprovider reporte/pruebas
python -m pytest -q -p no:cacheprovider db/pruebas/test_pdf_pedido.py \
  db/pruebas/test_reportes_ca8_seguridad.py db/pruebas/test_consultas_referencia.py \
  db/pruebas/test_reporte_pdf.py
```

El siguiente comando extrae los cinco bloques Python de este mismo informe y los ejecuta en procesos separados. El rol propietario solo prepara los fixtures de la suite. El bloque de lectura se conecta como `reportes_lector` por el socket privado.

```sh
python - <<'PYTHON'
import pathlib
import re
import subprocess
import sys
archivo = pathlib.Path("spec/features/005-pdf-a-pedido/auditoria-a4a.md")
bloques = re.findall(r"^```python\n(.*?)^```$", archivo.read_text(), re.M | re.S)
assert len(bloques) == 5
for bloque in bloques:
    subprocess.run([sys.executable, "-c", bloque], check=True)
PYTHON
pg_ctl -D "$A4A_SOCKET/pg" -m fast -w stop
```

<details>
<summary>1. Entradas y respaldo del workflow</summary>

```python
from pathlib import Path
import yaml
w = yaml.safe_load(Path(".github/workflows/pdf-a-pedido.yml").read_text())
j = w["jobs"]["pdf"]
assert all("${{" not in paso["run"] for paso in j["steps"] if "run" in paso)
assert all(v["type"] == "string" for v in w[True]["workflow_dispatch"]["inputs"].values())
assert j["env"]["ENTRADA_PRODUCTOS"] == "${{ inputs.productos }}"
assert j["steps"][0]["uses"].startswith("actions/checkout@")
assert j["steps"][-1]["run"] == "python -m reporte.aviso_pedido"
assert "avisado != 'si'" in j["steps"][-1]["if"]
```

</details>

<details>
<summary>2. Firma, destino, registro, archivos y fallas de entrega</summary>

```python
import contextlib
import io
import logging
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from reporte import a_pedido, aviso_pedido, firma
from reporte.pruebas.test_a_pedido import (
    ADMIN, BIEN, DUENOS, SECRETO, TOKEN, URL, Corrida, Simulado, UrlFalsa,
)

def corrida(codigos=(), error=None, **opciones):
    with TemporaryDirectory() as tmp, contextlib.chdir(tmp):
        raiz = Path(tmp)
        respuestas = [(c, {"ok": c == 200, "description": "TESTIGO_DEL_CUERPO"}) for c in codigos]
        c = Corrida(raiz, error=error, telegram=Simulado(*respuestas))
        consola = io.StringIO()
        logger = logging.getLogger()
        nivel = logger.level
        handler = logging.StreamHandler(consola)
        logger.setLevel(logging.DEBUG)
        logger.addHandler(handler)
        try:
            with contextlib.redirect_stdout(consola), contextlib.redirect_stderr(consola):
                rc = c(**opciones)
        finally:
            logger.removeHandler(handler)
            logger.setLevel(nivel)
        registro = consola.getvalue() + c.salida.getvalue()
        for valor in [TOKEN, URL, SECRETO, ADMIN, *DUENOS, "Gallo", "Cubetazo", "Q500",
                      "TESTIGO_DEL_CUERPO", "PERSONA_DE_PRUEBA", "Traceback", "api.telegram.org"]:
            assert valor not in registro
        restos = {p.name: p.read_bytes() for p in raiz.iterdir()}
        return rc, c, restos

rc, c, restos = corrida()
assert rc == 0 and restos == {} and c.enviados == [("sendDocument", DUENOS[0], "")]
assert c.salida.getvalue().splitlines() == [
    "[reporte] Paso 1 de 2: leer la base y armar el PDF.",
    "[reporte] Paso 2 de 2: enviar al chat que lo pidió.", "[reporte] Listo."]
for codigos, error, intentos_doc in [
    ((), RuntimeError("PERSONA_DE_PRUEBA"), 0), ((403,), None, 1),
    ((503,)*4, None, 4), ((503,200), None, 2),
]:
    rc, c, restos = corrida(codigos, error)
    assert sum(m == "sendDocument" for m, _, _ in c.enviados) == intentos_doc
    if codigos == (503,200):
        assert rc == 0 and not restos
    else:
        assert rc == 1 and restos == {"salida-del-paso": b"avisado=si\n"}
        assert [t for _, _, t in c.enviados[-2:]] == [aviso_pedido.PARA_JULIO, aviso_pedido.PARA_EL_CHAT]

rc, c, restos = corrida((200,403), RuntimeError("PERSONA_DE_PRUEBA"))
assert rc == 1 and "No salieron todos" in c.salida.getvalue()
assert restos == {"salida-del-paso": b"avisado=si\n"}

# PDF de muestra válido con un comentario de relleno, sin guardar el documento.
from reporte.pruebas.test_flujo_pdf_a_pedido import FLUJO
muestra = next((FLUJO.parents[2] / "reporte/muestras").glob("muestra-6*.pdf")).read_bytes()
documento = muestra.replace(b"%%EOF", b"%" + b"." * (51 * 1024**2) + b"\n%%EOF")
with patch.object(a_pedido, "armar", return_value=("muestra.pdf", documento, "")):
    rc, c, restos = corrida((413,))
    assert rc == 1 and len(c.telegram.llamadas[0].read()) > len(documento)
    assert [t for _, _, t in c.enviados[-2:]] == [aviso_pedido.PARA_JULIO, aviso_pedido.PARA_EL_CHAT]

from reporte.pruebas.test_firma import _entorno
from reporte.pruebas.test_generar import ENTORNO
ambiente = {**ENTORNO, **_entorno(), "TELEGRAM_CHAT_IDS": "123456789"}
class SinConfirmar(UrlFalsa):
    def __call__(self, *args, **kwargs):
        super().__call__(*args, **kwargs)
        return io.BytesIO(b'{"ok":false}')
url = SinConfirmar()
salida = io.StringIO()
assert aviso_pedido.main(entorno=ambiente, abrir_url=url, salida=salida) == 0
assert len(url.llamadas) == 2 and "Avisos enviados" in salida.getvalue()

# Estado de un runner nuevo si no se ha descargado el repositorio.
with TemporaryDirectory() as tmp:
    p = subprocess.run([sys.executable, "-m", "reporte.aviso_pedido"], cwd=tmp,
                       env={"PATH": os.defpath}, capture_output=True)
    assert p.returncode == 1 and b"ModuleNotFoundError" in p.stderr

campos = {**BIEN, "destino_ref": firma.referencia(SECRETO, DUENOS[0])}
assert firma.mensaje(campos) == firma.mensaje(dict(reversed(campos.items())))
for ids in ("1,2", "2,1", "1,1", " 1", "1,", "UNO"):
    assert firma.firmar(SECRETO, {**campos, "productos": ids}) != firma.firmar(SECRETO, campos)
assert "fecha_emision" not in firma.ENTRADAS and len(firma.ENTRADAS) == 5
for clave in ("", " ", None):
    e = dict(ambiente)
    if clave is None:
        e.pop(firma.SECRETO_ENV)
    else:
        e[firma.SECRETO_ENV] = clave
    try:
        firma.secreto_de(e)
    except firma.ErrorSecreto:
        pass
    else:
        raise AssertionError("secreto inválido aceptado")

import hmac
from datetime import timedelta
from reporte.pruebas.test_a_pedido import JUEVES
for solicitante in (DUENOS[0], ADMIN):
    candidatos = [DUENOS[0], ADMIN]
    campos = {**BIEN, "destino_ref": firma.referencia(SECRETO, solicitante)}
    e = {firma.SECRETO_ENV: SECRETO, "ENTRADA_FIRMA": firma.firmar(SECRETO, campos),
         **{f"ENTRADA_{k.upper()}": v for k, v in campos.items()}}
    with patch.object(hmac, "compare_digest", wraps=hmac.compare_digest) as comparacion:
        assert firma.chat_del_pedido(e, candidatos) == solicitante
        assert comparacion.call_count == 1 + len(candidatos)
    del e["ENTRADA_CATEGORIAS"]
    assert firma.entradas_de(e)["categorias"] == ""
    assert firma.chat_del_pedido(e, candidatos) == solicitante
assert a_pedido.validar({**BIEN, "productos":"1,2,1"}).productos == (1,2)
assert firma.firmar(SECRETO, {**campos, "productos":"2,1"}) != firma.firmar(SECRETO, {**campos, "productos":"1,2"})
assert firma.firmar(SECRETO, {**campos, "destino_ref":campos["destino_ref"].swapcase()}) != firma.firmar(SECRETO, campos)
for desplazamiento in (0,30):
    rc, c, _ = corrida(ahora=JUEVES + timedelta(days=desplazamiento))
    assert rc == 0 and len(c.enviados) == 1
```

</details>

<details>
<summary>3. Fechas, presentaciones y categorías contra el lector local</summary>

```python
import io
import os
import re
from datetime import date, timedelta
from decimal import Decimal

from reporte import a_pedido, datos, firma, textos_pedido
from reporte.pruebas.ayudas_texto import texto_pdf
from reporte.pruebas.test_a_pedido import ADMIN, DUENOS, JUEVES, SECRETO, TOKEN, Simulado

s = os.environ["A4A_SOCKET"]
assert s.startswith("/") and os.path.isdir(s)
local = f"host={s} port={int(os.environ['A4A_PORT'])} user=reportes_lector dbname=reportes_pruebas"
dia = date(2026, 11, 18)

def pedir(productos, categorias, desde, hasta):
    entradas = dict(productos=productos, categorias=categorias, desde=desde.isoformat(), hasta=hasta.isoformat(),
                    destino_ref=firma.referencia(SECRETO, DUENOS[0]))
    env = {"REPORTES_DATABASE_URL": local, "REPORTES_ROL": "reportes_lector",
           "TELEGRAM_CHAT_IDS": DUENOS[0], "TELEGRAM_CHAT_ID_ADMIN": ADMIN,
           "TELEGRAM_BOT_TOKEN": TOKEN, firma.SECRETO_ENV: SECRETO, "ENTRADA_FIRMA": firma.firmar(SECRETO, entradas),
           **{f"ENTRADA_{k.upper()}": v for k, v in entradas.items()}}
    t = Simulado()
    rc = a_pedido.main(entorno=env, ahora=JUEVES, salida=io.StringIO(), cliente_http=t.cliente())
    if rc:
        assert all(r.url.path.endswith("/sendMessage") for r in t.llamadas)
        return None
    assert len(t.llamadas) == 1 and t.llamadas[0].url.path.endswith("/sendDocument")
    return texto_pdf(re.search(rb"%PDF.*%%EOF", t.llamadas[0].read(), re.S)[0])

for fecha in (date(2000,1,1), date(2026,11,20)):
    assert "VENDIÓ Q0" in pedir("1", "", fecha, fecha)
assert pedir("1","",dia - timedelta(days=91),dia)
assert pedir("1","",dia - timedelta(days=92),dia) is None
assert pedir("1","",dia + timedelta(days=1),dia) is None
assert pedir("1","",dia,dia) == pedir("1,3","",dia,dia) == pedir("3","",dia,dia)
for ids,total in (("1","275"),("2","300"),("1,2","575")):
    txt = pedir("",ids,dia-timedelta(days=1),dia+timedelta(days=1))
    assert "VENDIÓ Q"+total in txt and f"Mar 17 Q0 Mié 18 Q{total} Jue 19 Q0" in txt
with datos.abrir(local, "reportes_lector") as lector:
    leido = a_pedido.leer(lector,a_pedido.Pedido((),(1,3),dia,dia))
    assert {f["categoria_id"] for f in leido["ventas"]} == {1}
    filas = textos_pedido.armar(leido,dia,dia,JUEVES).ventas
    assert any(f.celdas == ("Preparadas","0","Q0") for f in filas)
print("Límites, presentaciones, categorías, desglose y origen de los ceros verificados")
```

</details>

<details>
<summary>4. Diagnóstico de una conexión local fallida</summary>

```python
import io
import logging
import tempfile
from pathlib import Path
from unittest.mock import patch
from reporte import datos
from reporte.pruebas.test_a_pedido import Corrida

with tempfile.TemporaryDirectory() as tmp:
    c = Corrida(Path(tmp))
    directorio = Path(tmp) / "PERSONA_DE_PRUEBA"
    url = f"host={directorio} port=55704 dbname=postgres user=reportes_lector"
    captura = io.StringIO()
    with patch.object(c, "abrir", datos.abrir):
        logger = logging.getLogger("psycopg")
        anterior = logger.level
        handler = logging.StreamHandler(captura)
        logger.addHandler(handler)
        try:
            for nivel, aparece in ((logging.WARNING,False),(logging.DEBUG,True)):
                logger.setLevel(nivel)
                captura.seek(0)
                captura.truncate()
                assert c(entorno={"REPORTES_DATABASE_URL":url}) == 1
                assert ("PERSONA_DE_PRUEBA" in captura.getvalue()) == aparece
                assert "PERSONA_DE_PRUEBA" not in c.salida.getvalue()
        finally:
            logger.setLevel(anterior)
            logger.removeHandler(handler)
print("Diagnóstico de conexión confirmado en el nivel DEBUG del logger psycopg")
```

</details>

<details>
<summary>5. Texto y colores del PDF entregado</summary>

```python
import io
import re
import subprocess
import xml.etree.ElementTree as ET
from decimal import Decimal
from pathlib import Path
from reporte import a_pedido, pdf_pedido, textos_pedido
from reporte.pruebas.ayudas_texto import texto_pdf
from reporte.pruebas.test_a_pedido import D, JUEVES, DatosPedido, dp
def colores(documento):
    from tempfile import NamedTemporaryFile
    with NamedTemporaryFile(suffix=".pdf") as f:
        f.write(documento)
        f.flush()
        xml = subprocess.check_output(["pdftohtml","-q","-xml","-i","-stdout",f.name])
    r = ET.fromstring(xml)
    fuentes = {x.get("id"):x.get("color") for x in r.iter("fontspec")}
    return ["".join(x.itertext()).strip() for x in r.iter("text") if fuentes[x.get("font")] == "#d92d20"]
for f in sorted(Path("reporte/muestras").glob("*.pdf")):
    doc = f.read_bytes()
    assert not re.search("[«»]", texto_pdf(doc))
    print(f.stem, colores(doc))
leido = a_pedido.leer(DatosPedido(dp.referencia()), a_pedido.Pedido((1,),(),D,D))
leido["perdidas"] = []
leido["ventas"][0]["producto"] = "− Edición especial"
leido["ventas"][0]["importe"] = Decimal("123456789123.45")
leido["por_dia"][0]["total_importe"] = leido["ventas"][0]["importe"] + leido["ventas"][1]["importe"]
leido["por_dia"][0]["importe"] = leido["por_dia"][0]["total_importe"]
doc = pdf_pedido.dibujar(textos_pedido.armar(leido,D,D,JUEVES))
assert colores(doc) == ["− Edición especial"]
print(texto_pdf(doc).partition("VENTAS POR PRESENTACIÓN")[2].partition("EXISTENCIAS DE HOY")[0])
tabla = texto_pdf(doc).partition("VENTAS POR PRESENTACIÓN")[2].partition("EXISTENCIAS DE HOY")[0]
assert "Q123,456,789,123…" in tabla and "Q123,456,789,123.45" not in tabla
```

</details>
