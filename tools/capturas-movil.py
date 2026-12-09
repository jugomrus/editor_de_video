#!/usr/bin/env python3
"""Capturas y medidas del editor en móvil (vertical y horizontal) y en PC.

Uso: python3 tools/capturas-movil.py CARPETA_DE_SALIDA
Sirve el repositorio con un servidor estático local, abre el editor con
Playwright, carga tools/fixture-movil.json y guarda capturas PNG y medidas.json.
"""
import asyncio
import functools
import http.server
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading

from playwright.async_api import async_playwright

REPO = pathlib.Path(__file__).resolve().parent.parent
FIXTURE = REPO / 'tools' / 'fixture-movil.json'
VISTAS = [
    ('movil-vertical', {'width': 390, 'height': 844}, True),
    ('movil-horizontal', {'width': 844, 'height': 390}, True),
    ('pc', {'width': 1280, 'height': 800}, False),
]

MEDIDAS = """() => {
  const rect = node => {
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top + scrollY), ancho: Math.round(r.width), alto: Math.round(r.height) };
  };
  const dentro = node => {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1;
  };
  const scroller = document.getElementById('scroller');
  const etiqueta = document.querySelector('#board [data-track-label]');
  const etiquetaAncho = etiqueta ? etiqueta.getBoundingClientRect().width : 0;
  const filas = [...document.querySelectorAll('#board .lane')].filter(lane => {
    const r = lane.getBoundingClientRect(), s = scroller.getBoundingClientRect();
    return r.top >= s.top - 1 && r.bottom <= s.bottom + 1;
  });
  const tirador = [...document.querySelectorAll('.trimHandle')].find(h => h.getClientRects().length);
  const zona = tirador ? getComputedStyle(tirador, '::after') : null;
  const anchoTirador = tirador ? tirador.getBoundingClientRect().width : 0;
  const zonaTactil = zona && zona.content !== 'none' ? anchoTirador - parseFloat(zona.left) - parseFloat(zona.right) : anchoTirador || null;
  return {
    altoDocumento: document.documentElement.scrollHeight,
    ventana: { ancho: innerWidth, alto: innerHeight },
    modoMovil: document.body.classList.contains('modoMovil'),
    previewStage: rect(document.getElementById('previewStage')),
    scroller: rect(scroller),
    timeline: rect(document.querySelector('.timeline')),
    primerLane: rect(document.querySelector('#board .lane')),
    primeraEtiqueta: rect(etiqueta),
    anchoUtilClips: Math.round(scroller.clientWidth - etiquetaAncho),
    pistasVisibles: filas.length,
    zoom: Math.round(state.zoom * 1000) / 1000,
    posicionDeslizadorZoom: Number(document.getElementById('zoom').value),
    anchoTrimHandle: tirador ? Math.round(anchoTirador * 10) / 10 : null,
    zonaTactilTrimHandle: zonaTactil === null ? null : Math.round(zonaTactil * 10) / 10,
    trimHandlesVisibles: [...document.querySelectorAll('.trimHandle')].filter(h => h.getClientRects().length).length,
    anchoPlayheadThumb: rect(document.getElementById('playheadThumb'))?.ancho ?? null,
    previewYScrollerVisibles: dentro(document.getElementById('previewStage')) && dentro(scroller),
  };
}"""

HOJA = """() => {
  const caja = node => { if (!node) return null; const r = node.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), ancho: Math.round(r.width), alto: Math.round(r.height) }; };
  const barra = document.getElementById('toolMenus');
  return {
    hoja: caja(document.querySelector('.toolBody:popover-open')),
    barra: caja(barra), barraDesborda: barra.scrollWidth > barra.clientWidth + 1,
    botones: [...barra.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.dataset.corto || b.textContent),
    vistaPrevia: caja(document.getElementById('previewStage')),
  };
}"""


def video_de_prueba():
    """Vídeo real de 20 s (patrón de prueba con contador) para las miniaturas; None sin ffmpeg."""
    if not shutil.which('ffmpeg'):
        return None
    ruta = pathlib.Path(tempfile.mkdtemp()) / 'patron.mp4'
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=20:size=640x360:rate=30',
                    '-pix_fmt', 'yuv420p', str(ruta)], check=True)
    return ruta


async def capturar_miniaturas(pagina, salida, nombre, video):
    """Importa el vídeo real, lo coloca al final de la pista principal y captura sus miniaturas."""
    await pagina.set_input_files('#mediaInput', str(video))
    for _ in range(100):
        if await pagina.evaluate("!busy && state.assets.some(a => a.name === 'patron.mp4' && a.url)"):
            break
        await pagina.wait_for_timeout(200)
    datos = await pagina.evaluate("""async () => {
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      const medio = state.assets.find(a => a.name === 'patron.mp4');
      if (!medio) return null;
      insertClip(medio.id, 0, 46);
      document.getElementById('clear').click();
      seek(52);
      await new Promise(r => setTimeout(r, 2500));
      const tiempos = [];
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now(); renderTimeline(); await Promise.resolve(); tiempos.push(performance.now() - t0);
      }
      const lienzos = [...document.querySelectorAll('canvas.miniaturasClip:not([hidden])')];
      return { lienzos: lienzos.length, renderTimelineMs: Math.round(Math.max(...tiempos) * 100) / 100 };
    }""")
    await pagina.screenshot(path=str(salida / (nombre + '-miniaturas.png')))
    return datos


def servidor():
    class Silencioso(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    manejador = functools.partial(Silencioso, directory=str(REPO))
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), manejador)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


async def capturar(navegador, base, salida, nombre, viewport, tactil, video=None):
    contexto = await navegador.new_context(viewport=viewport, has_touch=tactil, is_mobile=tactil,
                                           device_scale_factor=1, locale='es-ES', reduced_motion='reduce')
    pagina = await contexto.new_page()
    errores = []
    pagina.on('pageerror', lambda error: errores.append(str(error)))
    await pagina.goto(base + '/Editor%20de%20video.html')
    await pagina.wait_for_function("typeof openProject === 'function' && !busy && !document.getElementById('open').disabled")
    await pagina.evaluate("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
    proyecto = FIXTURE.read_text(encoding='utf-8')
    await pagina.evaluate("""async texto => {
      window.confirm = () => true;
      const abierto = await openProject(new File([texto], 'p.json'), false, false);
      if (!abierto || !state.clips.length) throw new Error('No se pudo abrir el proyecto de prueba');
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
    }""", proyecto)
    await pagina.wait_for_timeout(600)
    await pagina.evaluate("scrollTo(0, 0)")
    medidas = {'inicial': await pagina.evaluate(MEDIDAS)}
    await pagina.screenshot(path=str(salida / (nombre + '-pantalla.png')))
    await pagina.screenshot(path=str(salida / (nombre + '-completa.png')), full_page=True)
    await pagina.evaluate("document.getElementById('scroller').scrollIntoView({ block: 'end' })")
    await pagina.screenshot(path=str(salida / (nombre + '-linea-de-tiempo.png')))
    await pagina.evaluate("""() => {
      const clip = state.clips.filter(item => item.track === 0).sort((a, b) => a.start - b.start)[1];
      if (clip) chooseClip(clip, false);
      scrollTo(0, 0);
    }""")
    await pagina.wait_for_timeout(200)
    medidas['conSeleccion'] = await pagina.evaluate(MEDIDAS)
    await pagina.screenshot(path=str(salida / (nombre + '-seleccion.png')))
    if tactil:
        # Barra contextual con un clip seleccionado: menú «Más» y panel de volumen como hoja inferior.
        for sufijo, selector in [('clip-menu-mas', '.botonMasBarra'), ('clip-panel-volumen', '.accionMovil[data-accion=volumen]'),
                                 ('clip-panel-animacion', '.accionMovil[data-accion=animacion]')]:
            if not await pagina.evaluate("s => { const boton = document.querySelector(s); boton?.click(); return Boolean(boton); }", selector):
                continue
            await pagina.wait_for_timeout(200)
            medidas[sufijo] = await pagina.evaluate(HOJA)
            await pagina.screenshot(path=str(salida / (nombre + '-' + sufijo + '.png')))
            await pagina.keyboard.press('Escape')
            await pagina.wait_for_timeout(100)
        await pagina.evaluate("document.getElementById('clear').click()")
        await pagina.wait_for_timeout(100)
        for sufijo, selector in [('medios', '.botonMedios'), ('menu-anadir', '.botonAnadirMovil'),
                                 ('menu-mas', '.botonMasMovil'), ('montaje', '#tab-montage')]:
            # Los botones del modo móvil no existen en versiones anteriores del editor.
            if not await pagina.evaluate("s => { const boton = document.querySelector(s); boton?.click(); return Boolean(boton); }", selector):
                continue
            await pagina.wait_for_timeout(200)
            await pagina.screenshot(path=str(salida / (nombre + '-' + sufijo + '.png')))
            await pagina.keyboard.press('Escape')
            await pagina.mouse.click(5, 5)
            await pagina.wait_for_timeout(100)
        if video:
            medidas['miniaturas'] = await capturar_miniaturas(pagina, salida, nombre, video)
    medidas['errores'] = errores
    await contexto.close()
    return medidas


async def principal(salida):
    salida.mkdir(parents=True, exist_ok=True)
    httpd = servidor()
    base = 'http://127.0.0.1:%d' % httpd.server_address[1]
    resultado = {}
    video = video_de_prueba()
    try:
        async with async_playwright() as p:
            navegador = await p.chromium.launch()
            for nombre, viewport, tactil in VISTAS:
                resultado[nombre] = await capturar(navegador, base, salida, nombre, viewport, tactil, video)
            await navegador.close()
    finally:
        httpd.shutdown()
    (salida / 'medidas.json').write_text(json.dumps(resultado, ensure_ascii=False, indent=1), encoding='utf-8')
    print(json.dumps(resultado, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Uso: python3 tools/capturas-movil.py CARPETA_DE_SALIDA')
    asyncio.run(principal(pathlib.Path(sys.argv[1]).resolve()))
