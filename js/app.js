/*
 * Leitor de Patrimônio — lógica principal.
 */
(function () {
  'use strict';

  const VERSAO = '1.2.0';
  const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const BARCODE_POLYFILL = 'https://cdn.jsdelivr.net/npm/barcode-detector@2.3.1/dist/iife/pure.js';
  const ZXING_WASM = 'https://cdn.jsdelivr.net/npm/zxing-wasm@1.3.4/dist/reader/zxing_reader.wasm';
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const CONFIG_PADRAO = {
    remNome: '', remEmail: '',
    destinatarios: [],
    userNome: '', userEmail: '',
    url: '', token: '',
    som: true, vibrar: true, voz: true, continuo: false
  };

  const $ = (id) => document.getElementById(id);
  const estado = {
    bens: new Map(),
    lista: [],
    config: { ...CONFIG_PADRAO },
    atual: null,
    detector: null,
    stream: null,
    cameraAberta: false,
    lendo: false
  };

  // ------------------------------------------------------------------ util
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function status(el, texto, tipo) {
    el.textContent = texto || '';
    el.className = 'status-linha' + (tipo ? ' ' + tipo : '');
  }
  let toastTimer;
  function toast(texto, tipo) {
    const t = $('toast');
    t.textContent = texto;
    t.className = 'toast' + (tipo ? ' ' + tipo : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function agora() {
    return new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  }
  function carregarScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Falha ao carregar ' + src));
      document.head.appendChild(s);
    });
  }
  function bipe() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 1150; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(.15, ctx.currentTime);
      o.start(); o.stop(ctx.currentTime + .12);
      o.onended = () => ctx.close();
    } catch (_) { /* sem áudio */ }
  }

  // ------------------------------------------------------------------ voz
  // Usa a voz em português do próprio aparelho; nada é enviado pelo app.
  function falar(texto) {
    if (!('speechSynthesis' in window)) return false;
    const f = new SpeechSynthesisUtterance(texto);
    f.lang = 'pt-BR';
    const vozes = speechSynthesis.getVoices();
    const voz = vozes.find(v => /^pt[-_]BR/i.test(v.lang)) || vozes.find(v => /^pt/i.test(v.lang));
    if (voz) f.voice = voz;
    speechSynthesis.cancel();
    speechSynthesis.speak(f);
    return true;
  }
  function calar() {
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }
  // O iPhone só libera a fala depois de um toque: aproveita o toque em "Abrir câmera".
  function liberarVoz() {
    if (!estado.config.voz || estado.vozLiberada || !('speechSynthesis' in window)) return;
    const f = new SpeechSynthesisUtterance(' ');
    f.volume = 0;
    speechSynthesis.speak(f);
    estado.vozLiberada = true;
  }
  // Número dígito por dígito e nome em minúsculas, para a voz não soletrar.
  function textoFalado(bem) {
    const numero = bem.patrimonio.split('').join(' ');
    let nome = bem.nome.toLowerCase().replace(/\s*[—-]\s+|\s+[—-]\s*/g, ', ');
    if (nome.length > 110) nome = nome.slice(0, 110).replace(/\s+\S*$/, '');
    return `Patrimônio ${numero}. ${nome}.`;
  }
  function ouvirAtual() {
    if (estado.atual && !falar(textoFalado(estado.atual))) toast('Este navegador não tem voz', 'erro');
  }

  // ----------------------------------------------------------------- abas
  function irPara(idTela) {
    document.querySelectorAll('.tela').forEach(t => t.classList.toggle('ativa', t.id === idTela));
    document.querySelectorAll('.aba').forEach(a => {
      const ativa = a.dataset.tela === idTela;
      a.classList.toggle('ativa', ativa);
      a.setAttribute('aria-selected', ativa);
    });
    if (idTela !== 'tela-coletar') { pararCamera(); calar(); }
    if (idTela === 'tela-dados') renderHistorico();
    window.scrollTo(0, 0);
  }

  // --------------------------------------------------------------- acervo
  function indexar(bens) {
    estado.lista = bens;
    estado.bens = new Map(bens.map(b => [b.patrimonio.toUpperCase(), b]));
    for (const b of bens) {
      // permite achar também pelo número antigo, se ele não colidir
      const ant = (b.antigo || '').toUpperCase();
      if (ant && !estado.bens.has(ant)) estado.bens.set(ant, b);
    }
  }

  async function carregarAcervoSalvo() {
    const a = await DB.get('acervo');
    if (a && a.bens) {
      indexar(a.bens);
      atualizarInfoAcervo(a);
    } else {
      atualizarInfoAcervo(null);
    }
  }

  function atualizarInfoAcervo(a) {
    if (!a) {
      $('topo-acervo').textContent = 'Acervo não carregado';
      $('acervo-info').textContent = 'Nenhum acervo carregado. Carregue o PDF do relatório de bens móveis.';
      return;
    }
    const n = a.bens.length.toLocaleString('pt-BR');
    $('topo-acervo').textContent = `${n} bens · relatório de ${a.dataRelatorio || '—'}`;
    $('acervo-info').innerHTML = `<b>${n} bens</b> carregados do arquivo <b>${esc(a.arquivo)}</b>` +
      (a.dataRelatorio ? `, relatório emitido em <b>${esc(a.dataRelatorio)}</b>` : '') +
      `. Atualizado no aparelho em ${esc(a.carregadoEm)}.`;
  }

  async function importarPdf(arquivo) {
    if (!arquivo) return;
    const st = $('pdf-status'); const pr = $('pdf-progresso');
    if (!window.pdfjsLib) { status(st, 'Sem internet para abrir o leitor de PDF. Tente de novo conectado.', 'erro'); return; }
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    pr.hidden = false; pr.value = 0;
    status(st, 'Lendo o PDF…');
    try {
      const dados = new Uint8Array(await arquivo.arrayBuffer());
      const pdf = await pdfjsLib.getDocument({ data: dados }).promise;
      let dataRelatorio = '';
      try {
        const p1 = await (await pdf.getPage(1)).getTextContent();
        const m = p1.items.map(i => i.str).join(' ').match(/(\d{2}\/\d{2}\/\d{4})\s+\d{2}:\d{2}/);
        if (m) dataRelatorio = m[1];
      } catch (_) { /* opcional */ }
      const bens = await AcervoParser.parse(pdf, (p, total) => {
        pr.value = Math.round(p / total * 100);
        status(st, `Lendo página ${p} de ${total}…`);
      });
      if (!bens.length) throw new Error('Nenhum bem encontrado. Confira se é o “Relatório Analítico de Bens Móveis”.');
      const registro = { bens, arquivo: arquivo.name, dataRelatorio, carregadoEm: agora() };
      await DB.set('acervo', registro);
      indexar(bens);
      atualizarInfoAcervo(registro);
      status(st, `Pronto: ${bens.length.toLocaleString('pt-BR')} bens carregados.`, 'ok');
      toast('Acervo atualizado', 'ok');
      verificarConfiguracao();
    } catch (e) {
      console.error(e);
      status(st, 'Não foi possível ler o PDF: ' + e.message, 'erro');
    } finally {
      pr.hidden = true;
      $('pdf-input').value = '';
    }
  }

  // ------------------------------------------------------------- busca
  const TROCAS_OCR = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6' };

  function normalizar(txt) {
    return String(txt || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  // Tenta achar o bem a partir do texto lido (código de barras, OCR ou digitação).
  function localizar(texto) {
    const t = normalizar(texto);
    if (!t) return null;
    const m = estado.bens;
    if (m.has(t)) return m.get(t);
    // números sem zeros à esquerda (ex.: 9600 -> 00009600)
    if (/^\d+$/.test(t) && t.length < 8 && m.has(t.padStart(8, '0'))) return m.get(t.padStart(8, '0'));
    // código com sobras (ex.: "PRAP AP500550", "AP500550-1")
    const candidatos = t.match(/[A-Z]{0,3}\d{5,10}/g) || [];
    for (const c of candidatos) {
      if (m.has(c)) return m.get(c);
      if (/^\d+$/.test(c) && m.has(c.padStart(8, '0'))) return m.get(c.padStart(8, '0'));
    }
    // erros comuns de leitura de texto (O no lugar de 0 etc.) depois do prefixo
    const pref = t.match(/^([A-Z]{2})(.+)$/);
    if (pref) {
      const corrigido = pref[1] + pref[2].replace(/[A-Z]/g, ch => TROCAS_OCR[ch] || ch);
      if (m.has(corrigido)) return m.get(corrigido);
    }
    const soDigitos = t.replace(/[A-Z]/g, ch => TROCAS_OCR[ch] || ch);
    if (m.has(soDigitos)) return m.get(soDigitos);
    return null;
  }

  function sugerir(texto) {
    const t = normalizar(texto);
    const ul = $('sugestoes');
    if (t.length < 3 || !estado.lista.length) { ul.hidden = true; ul.innerHTML = ''; return; }
    const palavras = texto.trim().toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean);
    const achados = [];
    for (const b of estado.lista) {
      if (b.patrimonio.includes(t)) achados.push(b);
      else if (palavras.length && /[A-Z]{3}/.test(texto.toUpperCase())) {
        const alvo = b.descricao.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (palavras.every(p => alvo.includes(p))) achados.push(b);
      }
      if (achados.length >= 8) break;
    }
    if (!achados.length) { ul.hidden = true; ul.innerHTML = ''; return; }
    ul.innerHTML = achados.map(b =>
      `<li tabindex="0" data-p="${esc(b.patrimonio)}"><b>${esc(b.patrimonio)}</b>${esc(b.nome.slice(0, 80))}</li>`).join('');
    ul.hidden = false;
  }

  // ------------------------------------------------------------ resultado
  function mostrarBem(bem, origem) {
    estado.atual = bem;
    $('nao-encontrado').hidden = true;
    $('sugestoes').hidden = true;
    $('r-numero').textContent = bem.patrimonio;
    $('r-nome').textContent = bem.nome;
    $('r-descricao').textContent = bem.descricao;
    $('r-local').textContent = bem.localizacao || '—';
    $('r-antigo').textContent = bem.antigo && bem.antigo !== bem.patrimonio ? bem.antigo : '—';
    const sel = $('r-situacao');
    sel.textContent = bem.situacao || '';
    sel.hidden = !bem.situacao;
    sel.classList.toggle('alerta', !!bem.situacao && bem.situacao !== 'BOM' && bem.situacao !== 'ÓTIMO');
    status($('envio-status'), '');
    $('destino').value = '';
    $('destino').classList.remove('invalido');
    $('resultado').hidden = false;
    if (origem === 'camera') {
      if (estado.config.som) bipe();
      if (estado.config.vibrar && navigator.vibrate) navigator.vibrate(80);
      if (estado.config.voz) setTimeout(() => { if (estado.atual === bem) falar(textoFalado(bem)); }, 250);
    }
    $('resultado').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => $('destino').focus({ preventScroll: true }), 350);
  }

  function naoEncontrado(texto) {
    estado.atual = null;
    $('resultado').hidden = true;
    const box = $('nao-encontrado');
    if (!estado.lista.length) {
      box.innerHTML = 'O acervo ainda não foi carregado. Abra <button class="link" data-ir="tela-dados" type="button">Atualizações de dados</button> e carregue o PDF.';
    } else {
      box.innerHTML = `A plaqueta <b>${esc(texto)}</b> não está no acervo carregado. Confira o número ou carregue um PDF mais recente.`;
    }
    box.hidden = false;
  }

  function processarLeitura(texto, origem) {
    const bem = localizar(texto);
    if (bem) { mostrarBem(bem, origem); return true; }
    if (origem !== 'camera') naoEncontrado(texto);
    return false;
  }

  // --------------------------------------------------------------- câmera
  // Formatos de código de barras mais usados em plaquetas de patrimônio.
  const FORMATOS = ['code_128', 'code_39', 'code_93', 'codabar', 'itf', 'ean_13', 'ean_8', 'upc_a', 'qr_code', 'data_matrix'];

  // Usa o leitor nativo do aparelho quando existe (Android/Chrome) e, se não,
  // o zxing-cpp em WebAssembly (iPhone e outros).
  async function criarDetector() {
    if (estado.detector) return estado.detector;
    let Classe = null;
    if ('BarcodeDetector' in window) {
      try {
        const suportados = await window.BarcodeDetector.getSupportedFormats();
        if (suportados.includes('code_128')) Classe = window.BarcodeDetector;
      } catch (_) { /* usa o alternativo */ }
    }
    if (!Classe) {
      await carregarScript(BARCODE_POLYFILL);
      const api = window.BarcodeDetectionAPI;
      api.setZXingModuleOverrides({
        locateFile: (arquivo, prefixo) => arquivo.endsWith('.wasm') ? ZXING_WASM : prefixo + arquivo
      });
      Classe = api.BarcodeDetector;
    }
    let formatos = FORMATOS;
    try {
      const sup = await Classe.getSupportedFormats();
      formatos = FORMATOS.filter(f => sup.includes(f));
    } catch (_) { /* usa a lista padrão */ }
    estado.detector = new Classe({ formats: formatos });
    return estado.detector;
  }

  async function abrirCamera() {
    if (estado.cameraAberta) { pararCamera(); return; }
    calar();
    liberarVoz();
    const st = $('camera-status');
    $('resultado').hidden = true;
    $('nao-encontrado').hidden = true;
    estado.atual = null;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      status(st, 'Este navegador não libera a câmera. O app precisa estar em um endereço https.', 'erro');
      return;
    }
    const btn = $('btn-camera');
    btn.disabled = true;
    status(st, 'Abrindo a câmera…');
    try {
      const [stream, detector] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        }),
        criarDetector()
      ]);
      estado.stream = stream;
      const video = $('video');
      video.srcObject = stream;
      await video.play();
      estado.cameraAberta = true;
      $('leitor').hidden = false;
      $('leitor').classList.remove('lido');
      $('camera-parada').hidden = true;
      btn.textContent = 'Fechar câmera';
      $('btn-ocr').hidden = false;
      prepararLanterna(stream);
      status(st, 'Centralize o código de barras da plaqueta no retângulo.');
      lacoDeLeitura(video, detector);
    } catch (e) {
      console.error(e);
      pararCamera();
      const nome = e && e.name;
      const msg = nome === 'NotAllowedError' ? 'Permita o uso da câmera para este site nas configurações do navegador.'
        : nome === 'NotFoundError' ? 'Nenhuma câmera encontrada neste aparelho.'
        : /carregar/.test(e.message || '') ? 'Sem internet para carregar o leitor de código. Digite o número abaixo.'
        : 'Não foi possível abrir a câmera. Feche outros apps que estejam usando a câmera e tente de novo.';
      status(st, msg, 'erro');
    } finally {
      btn.disabled = false;
    }
  }

  // Analisa a faixa central do vídeo várias vezes por segundo.
  function lacoDeLeitura(video, detector) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let ultimo = '', vezes = 0, ocupado = false, ultimoAviso = '';
    const sessao = estado.sessaoCamera = (estado.sessaoCamera || 0) + 1;

    async function passo() {
      if (!estado.cameraAberta || sessao !== estado.sessaoCamera) return;
      if (!ocupado && video.readyState >= 2 && video.videoWidth) {
        ocupado = true;
        try {
          const w = video.videoWidth, h = video.videoHeight;
          const cw = Math.floor(w * 0.9), ch = Math.floor(h * 0.6);
          const escala = Math.min(1, 1280 / cw);
          canvas.width = Math.floor(cw * escala); canvas.height = Math.floor(ch * escala);
          ctx.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, canvas.width, canvas.height);
          const codigos = await detector.detect(canvas);
          for (const c of codigos) {
            const texto = (c.rawValue || '').trim();
            if (!texto) continue;
            // confirma com duas leituras iguais para evitar leitura errada
            if (texto === ultimo) vezes++; else { ultimo = texto; vezes = 1; }
            if (vezes < 2) continue;
            if (localizar(texto)) {
              $('leitor').classList.add('lido');
              pararCamera();
              processarLeitura(texto, 'camera');
              return;
            }
            if (texto !== ultimoAviso) {
              ultimoAviso = texto;
              status($('camera-status'), `Lido “${texto}”, mas não está no acervo. Confira a plaqueta ou digite o número.`, 'erro');
            }
          }
        } catch (e) {
          console.warn('Falha na leitura do quadro', e);
        } finally {
          ocupado = false;
        }
      }
      setTimeout(() => requestAnimationFrame(passo), 120);
    }
    requestAnimationFrame(passo);
  }

  function prepararLanterna(stream) {
    const btn = $('btn-lanterna');
    const track = stream.getVideoTracks()[0];
    const cap = track && track.getCapabilities ? track.getCapabilities() : {};
    btn.hidden = !cap.torch;
    btn.classList.remove('ligada');
    estado.lanterna = false;
  }

  async function alternarLanterna() {
    const track = estado.stream && estado.stream.getVideoTracks()[0];
    if (!track) return;
    try {
      estado.lanterna = !estado.lanterna;
      await track.applyConstraints({ advanced: [{ torch: estado.lanterna }] });
      $('btn-lanterna').classList.toggle('ligada', estado.lanterna);
    } catch (_) { toast('Lanterna indisponível'); }
  }

  function pararCamera() {
    estado.cameraAberta = false;
    estado.sessaoCamera = (estado.sessaoCamera || 0) + 1;
    if (estado.stream) {
      estado.stream.getTracks().forEach(t => t.stop());
      estado.stream = null;
    }
    const video = $('video');
    if (video) video.srcObject = null;
    $('leitor').hidden = true;
    $('camera-parada').hidden = false;
    $('btn-camera').textContent = 'Abrir câmera';
    $('btn-ocr').hidden = true;
    $('btn-lanterna').hidden = true;
    status($('camera-status'), '');
  }

  // Lê o número impresso na plaqueta (quando não há código de barras legível).
  async function lerTexto() {
    if (estado.lendo) return;
    const video = $('video');
    if (!estado.cameraAberta || !video.videoWidth) { status($('camera-status'), 'Abra a câmera primeiro.', 'erro'); return; }
    estado.lendo = true;
    const btn = $('btn-ocr'); btn.disabled = true;
    status($('camera-status'), 'Lendo o número escrito… (a primeira vez demora um pouco)');
    try {
      await carregarScript(TESSERACT);
      // recorta a faixa central, onde fica o retângulo de mira
      const w = video.videoWidth, h = video.videoHeight;
      const cw = Math.floor(w * 0.9), ch = Math.floor(h * 0.5);
      const c = document.createElement('canvas'); c.width = cw; c.height = ch;
      const ctx = c.getContext('2d');
      ctx.filter = 'grayscale(1) contrast(1.6)';
      ctx.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cw, ch);
      const worker = estado.ocr || (estado.ocr = await Tesseract.createWorker('eng'));
      await worker.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -' });
      const { data } = await worker.recognize(c);
      const texto = (data.text || '').toUpperCase();
      const partes = texto.split(/[\s-]+/).concat([texto.replace(/[\s-]+/g, '')]);
      const bem = partes.map(localizar).find(Boolean);
      if (bem) {
        pararCamera();
        mostrarBem(bem, 'camera');
      } else {
        const visto = texto.replace(/\s+/g, ' ').trim().slice(0, 40);
        status($('camera-status'), visto ? `Li “${visto}”, sem correspondência. Aproxime e tente de novo, ou digite.` : 'Não consegui ler. Aproxime a plaqueta e tente de novo.', 'erro');
      }
    } catch (e) {
      console.error(e);
      status($('camera-status'), 'Leitura de texto indisponível agora. Digite o número abaixo.', 'erro');
    } finally {
      estado.lendo = false; btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- config
  async function carregarConfig() {
    const c = await DB.get('config');
    estado.config = { ...CONFIG_PADRAO, ...(c || {}) };
    preencherFormConfig();
    verificarConfiguracao();
  }

  function preencherFormConfig() {
    const c = estado.config;
    $('cfg-rem-nome').value = c.remNome;
    $('cfg-rem-email').value = c.remEmail;
    $('cfg-dest').value = c.destinatarios.join('\n');
    $('cfg-user-nome').value = c.userNome;
    $('cfg-user-email').value = c.userEmail;
    $('cfg-url').value = c.url;
    $('cfg-token').value = c.token;
    $('cfg-som').checked = c.som;
    $('cfg-vibrar').checked = c.vibrar;
    $('cfg-voz').checked = c.voz;
    $('cfg-continuo').checked = c.continuo;
  }

  function lerFormConfig() {
    return {
      ...estado.config,
      remNome: $('cfg-rem-nome').value.trim(),
      remEmail: $('cfg-rem-email').value.trim(),
      destinatarios: $('cfg-dest').value.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean),
      userNome: $('cfg-user-nome').value.trim(),
      userEmail: $('cfg-user-email').value.trim(),
      url: $('cfg-url').value.trim(),
      token: $('cfg-token').value.trim(),
      som: $('cfg-som').checked,
      vibrar: $('cfg-vibrar').checked,
      voz: $('cfg-voz').checked,
      continuo: $('cfg-continuo').checked
    };
  }

  // Cada campo com o passo a que pertence e a mensagem de erro, se houver.
  function checarCampos(c) {
    const email = (v, vazio) => !v ? vazio : EMAIL_RE.test(v) ? '' : 'Confira este e-mail. Exemplo: nome@exemplo.com';
    const ruins = c.destinatarios.filter(e => !EMAIL_RE.test(e));
    return [
      { id: 'rem-nome', passo: 'setor', erro: c.remNome ? '' : 'Escreva o nome do setor.' },
      { id: 'rem-email', passo: 'setor', erro: email(c.remEmail, 'Escreva o e-mail do setor.') },
      { id: 'dest', passo: 'recebe', erro: !c.destinatarios.length ? 'Escreva pelo menos um e-mail.'
        : ruins.length ? `Confira: ${ruins.join(', ')}`
        : c.destinatarios.length > 5 ? 'Use no máximo 5 e-mails.' : '' },
      { id: 'user-nome', passo: 'coletor', erro: c.userNome ? '' : 'Escreva o nome do coletor.' },
      { id: 'user-email', passo: 'coletor', erro: email(c.userEmail, 'Escreva o e-mail do coletor.') },
      { id: 'url', passo: 'servico', erro: /^https:\/\/script\.google\.com\/.+\/exec$/.test(c.url) ? ''
        : c.url ? 'O endereço deve começar com https://script.google.com/ e terminar com /exec' : 'Cole o endereço do serviço.' },
      { id: 'token', passo: 'servico', erro: c.token ? '' : 'Digite a chave de acesso.' }
    ];
  }

  function validarConfig(c) {
    return checarCampos(c).filter(x => x.erro);
  }

  function mostrarErro(campo) {
    $('erro-' + campo.id).textContent = campo.erro;
    $('cfg-' + campo.id).classList.toggle('invalido', !!campo.erro);
  }

  async function salvarConfig(ev) {
    ev && ev.preventDefault();
    const c = lerFormConfig();
    estado.config = c;
    await DB.set('config', c);
    const campos = checarCampos(c);
    campos.forEach(mostrarErro);
    verificarConfiguracao();
    const erros = campos.filter(x => x.erro);
    if (erros.length) {
      status($('config-status'), 'Falta corrigir o que está em vermelho.', 'erro');
      if (erros.some(x => x.passo === 'servico')) $('passo-servico').open = true;
      const alvo = $('cfg-' + erros[0].id);
      alvo.focus({ preventScroll: true });
      alvo.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      status($('config-status'), 'Tudo salvo.', 'ok');
      toast('Tudo salvo', 'ok');
    }
    return erros;
  }

  // Guarda sozinho ao sair de cada campo, para ninguém perder o que digitou.
  async function salvarCampo(ev) {
    const id = ev.target.id.replace('cfg-', '');
    estado.config = lerFormConfig();
    await DB.set('config', estado.config);
    const campo = checarCampos(estado.config).find(x => x.id === id);
    if (campo) mostrarErro(campo);
    status($('config-status'), '');
    verificarConfiguracao();
  }

  async function salvarPreferencias() {
    estado.config = { ...estado.config, som: $('cfg-som').checked, vibrar: $('cfg-vibrar').checked, voz: $('cfg-voz').checked, continuo: $('cfg-continuo').checked };
    await DB.set('config', estado.config);
  }

  // Atualiza os selos "Pronto / Falta", o aviso inicial e o nome do coletor.
  function verificarConfiguracao() {
    const erros = validarConfig(estado.config);
    const passos = ['setor', 'recebe', 'coletor', 'servico', 'acervo'];
    const nomes = { setor: 'Setor que envia', recebe: 'Quem recebe', coletor: 'Coletor atual', servico: 'Ligação com o e-mail', acervo: 'Lista de bens' };
    const faltas = passos.filter(p => p === 'acervo' ? !estado.lista.length : erros.some(e => e.passo === p));
    for (const p of passos) {
      const falta = faltas.includes(p);
      const cartao = $('passo-' + p);
      cartao.classList.toggle('pronto', !falta);
      cartao.querySelector('.passo-selo').textContent = falta ? 'Falta' : 'Pronto';
    }
    const lista = faltas.map(p => nomes[p]).join(', ');
    $('resumo').textContent = faltas.length ? `Falta preencher: ${lista}.` : 'Tudo pronto. Já pode coletar.';
    $('resumo').classList.toggle('ok', !faltas.length);
    const box = $('aviso-config');
    box.hidden = !faltas.length;
    if (faltas.length) {
      box.innerHTML = `Antes de coletar, falta preencher: <b>${esc(lista)}</b>. <button class="link" data-ir="tela-dados" type="button">Preencher agora</button>`;
    }
    $('coletor-atual').hidden = !estado.config.userNome;
    $('coletor-nome').textContent = estado.config.userNome;
  }

  // ----------------------------------------------------------------- envio
  function montarPayload(bem, destino, teste) {
    const c = estado.config;
    return {
      token: c.token,
      teste: !!teste,
      destinatarios: c.destinatarios,
      usuario: { nome: c.userNome, email: c.userEmail },
      remetente: { nome: c.remNome, email: c.remEmail },
      bem: bem ? {
        patrimonio: bem.patrimonio, nome: bem.nome, descricao: bem.descricao,
        localizacao: bem.localizacao, situacao: bem.situacao
      } : null,
      destino,
      dataHora: agora()
    };
  }

  async function postar(payload) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      // text/plain evita a verificação prévia (CORS) do Google Apps Script
      const r = await fetch(estado.config.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
        redirect: 'follow'
      });
      const txt = await r.text();
      let j;
      try { j = JSON.parse(txt); } catch (_) {
        throw Object.assign(new Error('O serviço respondeu algo inesperado. Confira o endereço e se a implantação está como “Qualquer pessoa”.'), { definitivo: true });
      }
      if (!j.ok) throw Object.assign(new Error(j.erro || 'Falha no envio.'), { definitivo: true });
      return j;
    } finally { clearTimeout(t); }
  }

  async function enviar(ev) {
    ev.preventDefault();
    const bem = estado.atual;
    const destino = $('destino').value.trim();
    const st = $('envio-status');
    if (!bem) return;
    if (!destino) {
      $('destino').classList.add('invalido');
      status(st, 'Preencha a UL DESTINO.', 'erro');
      $('destino').focus();
      return;
    }
    const erros = validarConfig(estado.config);
    if (erros.length) {
      status(st, 'Falta preencher os dados em “Atualizações de dados”.', 'erro');
      return;
    }
    const btn = $('btn-enviar'); btn.disabled = true; btn.textContent = 'ENVIANDO…';
    const payload = montarPayload(bem, destino);
    const registro = {
      patrimonio: bem.patrimonio, nome: bem.nome, localizacao: bem.localizacao,
      destino, dataHora: payload.dataHora, usuario: estado.config.userEmail,
      situacaoEnvio: 'pendente', payload
    };
    try {
      if (!navigator.onLine) throw new Error('offline');
      const resp = await postar(payload);
      registro.situacaoEnvio = 'enviado';
      delete registro.payload;
      await DB.historico.adicionar(registro);
      lembrarDestino(destino);
      status(st, `Enviado para ${resp.enviados.join(', ')}.`, 'ok');
      toast('E-mails enviados', 'ok');
      if (estado.config.voz) falar('Enviado.');
      finalizarEnvio();
    } catch (e) {
      if (e.definitivo) {
        status(st, e.message, 'erro');
      } else {
        await DB.historico.adicionar(registro);
        lembrarDestino(destino);
        status(st, 'Sem conexão: o envio ficou guardado e será feito quando a internet voltar.', 'erro');
        toast('Guardado para enviar depois');
        atualizarPendentes();
        finalizarEnvio();
      }
    } finally {
      btn.disabled = false; btn.textContent = 'ENVIAR';
    }
  }

  function finalizarEnvio() {
    setTimeout(() => {
      $('resultado').hidden = true;
      estado.atual = null;
      $('manual').value = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (estado.config.continuo) abrirCamera();
    }, 1600);
  }

  async function reenviarPendentes(silencioso) {
    if (!navigator.onLine || validarConfig(estado.config).length) return;
    const todos = await DB.historico.todos();
    const pend = todos.filter(h => h.situacaoEnvio === 'pendente' && h.payload);
    let ok = 0;
    for (const h of pend) {
      try {
        h.payload.token = estado.config.token;
        await postar(h.payload);
        h.situacaoEnvio = 'enviado'; delete h.payload;
        await DB.historico.atualizar(h);
        ok++;
      } catch (_) { /* tenta depois */ }
    }
    if (ok && !silencioso) toast(`${ok} envio(s) pendente(s) concluído(s)`, 'ok');
    else if (ok) toast(`${ok} envio(s) pendente(s) enviados`, 'ok');
    atualizarPendentes();
    if ($('tela-dados').classList.contains('ativa')) renderHistorico();
  }

  async function testarEnvio() {
    const erros = await salvarConfig();
    if (erros.length) return;
    const st = $('config-status');
    status(st, 'Enviando e-mail de teste…');
    try {
      const r = await postar(montarPayload(null, '', true));
      status(st, `Teste enviado para ${r.enviados.join(', ')}. Confira as caixas de entrada (e o spam).`, 'ok');
    } catch (e) {
      status(st, 'O teste falhou: ' + (e.name === 'AbortError' ? 'o serviço demorou demais.' : e.message), 'erro');
    }
  }

  // -------------------------------------------------------------- destinos
  async function lembrarDestino(d) {
    const lista = (await DB.get('destinos')) || [];
    const nova = [d, ...lista.filter(x => x.toLowerCase() !== d.toLowerCase())].slice(0, 15);
    await DB.set('destinos', nova);
    renderDestinos(nova);
  }
  function renderDestinos(lista) {
    $('destinos-recentes').innerHTML = (lista || []).map(d => `<option value="${esc(d)}">`).join('');
  }

  // ------------------------------------------------------------- histórico
  async function atualizarPendentes() {
    const todos = await DB.historico.todos();
    const n = todos.filter(h => h.situacaoEnvio === 'pendente').length;
    const sel = $('pendentes');
    sel.hidden = !n; sel.textContent = `${n} pendente${n > 1 ? 's' : ''}`;
    $('btn-reenviar').hidden = !n;
  }

  async function renderHistorico() {
    const todos = (await DB.historico.todos()).reverse();
    const ul = $('historico');
    if (!todos.length) { ul.innerHTML = '<li class="vazio">Nenhum envio ainda.</li>'; }
    else ul.innerHTML = todos.slice(0, 200).map(h => `
      <li class="${h.situacaoEnvio === 'pendente' ? 'pendente' : ''}">
        <div class="h-linha"><span class="h-num">${esc(h.patrimonio)}</span><span class="h-data">${esc(h.dataHora)}</span></div>
        <div class="h-nome">${esc(h.nome.slice(0, 90))}</div>
        <div class="h-dest">→ ${esc(h.destino)}</div>
      </li>`).join('');
    atualizarPendentes();
  }

  async function exportarCsv() {
    const todos = await DB.historico.todos();
    if (!todos.length) { toast('Histórico vazio'); return; }
    const col = ['dataHora', 'patrimonio', 'nome', 'localizacao', 'destino', 'usuario', 'situacaoEnvio'];
    const cab = ['Data/hora', 'Patrimônio', 'Nome', 'Localização anterior', 'UL destino', 'Usuário', 'Envio'];
    const linhas = [cab].concat(todos.map(h => col.map(k => h[k] ?? '')))
      .map(l => l.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';'));
    baixar('\ufeff' + linhas.join('\r\n'), `movimentacoes-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
  }

  function baixar(conteudo, nome, tipo) {
    const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
    const a = document.createElement('a'); a.href = url; a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function limparHistorico() {
    const todos = await DB.historico.todos();
    const pend = todos.filter(h => h.situacaoEnvio === 'pendente').length;
    const msg = pend ? `Há ${pend} envio(s) pendente(s) que serão perdidos. Limpar mesmo assim?` : 'Apagar todo o histórico deste aparelho?';
    if (!confirm(msg)) return;
    await DB.historico.limpar();
    renderHistorico();
  }

  function exportarConfig() {
    const { token, ...semChave } = estado.config;
    const incluir = confirm('Incluir a chave de acesso no arquivo? (Só faça isso se for guardar o arquivo em local seguro.)');
    baixar(JSON.stringify(incluir ? estado.config : semChave, null, 2), 'leitor-patrimonio-config.json', 'application/json');
  }

  async function importarConfig(arquivo) {
    if (!arquivo) return;
    try {
      const c = JSON.parse(await arquivo.text());
      estado.config = { ...CONFIG_PADRAO, ...estado.config, ...c };
      await DB.set('config', estado.config);
      preencherFormConfig();
      verificarConfiguracao();
      toast('Configurações importadas', 'ok');
    } catch (_) {
      toast('Arquivo de configuração inválido', 'erro');
    } finally { $('cfg-import').value = ''; }
  }

  // ------------------------------------------------------------------ rede
  function atualizarRede() {
    const r = $('rede');
    r.classList.toggle('off', !navigator.onLine);
    r.title = navigator.onLine ? 'Conectado' : 'Sem internet';
    if (navigator.onLine) reenviarPendentes(true);
  }

  // ---------------------------------------------------------------- início
  function ligarEventos() {
    document.querySelectorAll('.aba').forEach(a => a.addEventListener('click', () => irPara(a.dataset.tela)));
    document.addEventListener('click', (e) => {
      const ir = e.target.closest('[data-ir]');
      if (!ir) return;
      irPara(ir.dataset.ir);
      if (ir.dataset.foco) {
        const alvo = $(ir.dataset.foco);
        alvo.focus({ preventScroll: true });
        alvo.select();
        alvo.scrollIntoView({ block: 'center' });
      }
    });
    $('btn-camera').addEventListener('click', abrirCamera);
    $('btn-ocr').addEventListener('click', lerTexto);
    $('btn-lanterna').addEventListener('click', alternarLanterna);
    $('btn-ouvir').addEventListener('click', ouvirAtual);
    $('btn-buscar').addEventListener('click', () => processarLeitura($('manual').value, 'manual'));
    $('manual').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); processarLeitura($('manual').value, 'manual'); } });
    $('manual').addEventListener('input', (e) => sugerir(e.target.value));
    $('sugestoes').addEventListener('click', (e) => {
      const li = e.target.closest('li'); if (!li) return;
      $('manual').value = li.dataset.p; processarLeitura(li.dataset.p, 'manual');
    });
    $('sugestoes').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.dataset.p) { $('manual').value = e.target.dataset.p; processarLeitura(e.target.dataset.p, 'manual'); }
    });
    $('destino').addEventListener('input', () => $('destino').classList.remove('invalido'));
    $('form-envio').addEventListener('submit', enviar);
    $('form-config').addEventListener('submit', salvarConfig);
    $('form-config').addEventListener('change', salvarCampo);
    $('btn-testar').addEventListener('click', testarEnvio);
    $('pdf-input').addEventListener('change', (e) => importarPdf(e.target.files[0]));
    ['cfg-som', 'cfg-vibrar', 'cfg-voz', 'cfg-continuo'].forEach(id => $(id).addEventListener('change', salvarPreferencias));
    $('btn-reenviar').addEventListener('click', () => reenviarPendentes(false));
    $('btn-csv').addEventListener('click', exportarCsv);
    $('btn-limpar').addEventListener('click', limparHistorico);
    $('btn-exportar').addEventListener('click', exportarConfig);
    $('cfg-import').addEventListener('change', (e) => importarConfig(e.target.files[0]));
    window.addEventListener('online', atualizarRede);
    window.addEventListener('offline', atualizarRede);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { pararCamera(); calar(); } });
  }

  async function iniciar() {
    $('versao').textContent = VERSAO;
    ligarEventos();
    try {
      await carregarAcervoSalvo();
      await carregarConfig();
      renderDestinos(await DB.get('destinos'));
      atualizarRede();
      atualizarPendentes();
    } catch (e) {
      console.error(e);
      toast('Erro ao abrir os dados do aparelho', 'erro');
    }
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(() => { /* opcional */ });
    }
  }

  // expõe para testes automatizados
  window.__leitor = { localizar, estado, indexar };
  document.addEventListener('DOMContentLoaded', iniciar);
})();
